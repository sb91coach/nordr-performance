-- NORDR Performance — Performance Enquiry storage
-- Migration: 005_performance_enquiries.sql
--
-- Run in Supabase SQL Editor (SQL → New query → paste → Run) after 001–004.
-- Safe to re-run. Contains no secrets.
--
-- Principles
-- - Every enquiry is stored BEFORE any email is attempted.
-- - Email delivery status is recorded per message so failures can be retried.
-- - Duplicate submissions are prevented by an idempotency key from the browser
--   and by a short same-email/same-type window.
-- - Public/anon clients have no access. Writes go through the server
--   (service_role) only; authorised NORDR admins can read.

create extension if not exists pgcrypto;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table if not exists public.performance_enquiries (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  idempotency_key text not null unique,
  enquiry_type text not null check (enquiry_type in ('individual', 'organisational')),
  support_type text not null,
  support_type_label text null,
  status text not null default 'new' check (status in (
    'new', 'in_review', 'contacted', 'discovery_booked', 'proposal_sent', 'converted', 'closed', 'spam'
  )),
  questionnaire_version text not null,

  -- Contact information
  full_name text not null,
  first_name text null,
  email text not null,
  phone text null,
  location text null,
  organisation text null,
  job_title text null,
  organisation_website text null,
  preferred_contact_method text null,
  preferred_contact_times text null,

  -- Questionnaire
  responses jsonb not null default '[]'::jsonb,
  objectives text null,
  service_requirements text null,
  budget_range text null,
  anticipated_start text null,
  referral_source text null,

  -- Consent records
  privacy_acknowledged boolean not null,
  privacy_notice_version text not null,
  privacy_acknowledged_at timestamptz not null,
  marketing_consent boolean not null default false,
  marketing_consent_at timestamptz null,

  -- Optional System Check link (only with the respondent's permission)
  system_check_submission_id uuid null,
  system_check_share_consent boolean not null default false,
  system_check_share_consent_at timestamptz null,
  system_check_summary jsonb null,

  -- Routing for NORDR NEXUS (Coaching Manager / Consultancy Manager)
  routed_to_agent text null,
  routed_to_role text null,

  -- Email delivery
  notification_status text not null default 'pending' check (notification_status in ('pending', 'sent', 'failed', 'not_configured')),
  notification_attempts integer not null default 0,
  notification_last_error text null,
  notification_message_id text null,
  notification_sent_at timestamptz null,
  acknowledgement_status text not null default 'pending' check (acknowledgement_status in ('pending', 'sent', 'failed', 'not_configured')),
  acknowledgement_attempts integer not null default 0,
  acknowledgement_last_error text null,
  acknowledgement_message_id text null,
  acknowledgement_sent_at timestamptz null,

  -- NORDR NEXUS webhook (not yet operational; stays 'not_configured' until set up)
  nexus_sync_status text not null default 'not_configured' check (nexus_sync_status in ('not_configured', 'pending', 'sent', 'failed')),
  nexus_attempts integer not null default 0,
  nexus_last_error text null,
  nexus_synced_at timestamptz null,

  -- Abuse protection (salted hash, never the raw IP address)
  ip_hash text null,

  submitted_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.performance_enquiries is
  'Performance enquiries from /performance-enquiry. Stored before email delivery; one row per enquiry.';

create index if not exists performance_enquiries_created_idx on public.performance_enquiries (created_at desc);
create index if not exists performance_enquiries_email_idx on public.performance_enquiries (lower(email), enquiry_type, created_at desc);
create index if not exists performance_enquiries_ip_idx on public.performance_enquiries (ip_hash, created_at desc);
create index if not exists performance_enquiries_delivery_idx on public.performance_enquiries (notification_status, acknowledgement_status, nexus_sync_status);

drop trigger if exists performance_enquiries_set_updated_at on public.performance_enquiries;
create trigger performance_enquiries_set_updated_at
  before update on public.performance_enquiries
  for each row execute function public.set_updated_at();

alter table public.performance_enquiries enable row level security;
revoke all on table public.performance_enquiries from anon, authenticated;

-- Admin read access, if the admin workbench (migration 004) is installed.
do $$
begin
  if to_regprocedure('public.is_nordr_admin()') is not null then
    execute 'drop policy if exists performance_enquiries_admin_select on public.performance_enquiries';
    execute 'create policy performance_enquiries_admin_select on public.performance_enquiries for select to authenticated using (public.is_nordr_admin())';
    execute 'grant select on table public.performance_enquiries to authenticated';
  end if;
end;
$$;

grant select, insert, update on table public.performance_enquiries to service_role;

-- ---------------------------------------------------------------------------
-- create_performance_enquiry(payload, max_per_hour)
-- Atomic insert with duplicate prevention and rate limiting.
-- Returns { id, reference, duplicate, rate_limited, notification_status,
--           acknowledgement_status }.
-- ---------------------------------------------------------------------------
create or replace function public.create_performance_enquiry(payload jsonb, max_per_hour integer default 5)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing public.performance_enquiries;
  v_new public.performance_enquiries;
  v_recent integer;
  v_sc_id uuid;
  v_sc_ok boolean := false;
begin
  if payload is null or coalesce(payload->>'idempotency_key', '') = '' or coalesce(payload->>'email', '') = '' then
    raise exception 'Invalid enquiry payload';
  end if;

  -- 1. Same browser submission seen before: return it, do not insert again.
  select * into v_existing from public.performance_enquiries
  where idempotency_key = payload->>'idempotency_key';
  if found then
    return jsonb_build_object('id', v_existing.id, 'reference', v_existing.reference, 'duplicate', true,
      'notification_status', v_existing.notification_status, 'acknowledgement_status', v_existing.acknowledgement_status);
  end if;

  -- 2. Same person, same enquiry type, within ten minutes: treat as a duplicate.
  select * into v_existing from public.performance_enquiries
  where lower(email) = lower(payload->>'email')
    and enquiry_type = payload->>'enquiry_type'
    and created_at > now() - interval '10 minutes'
  order by created_at desc limit 1;
  if found then
    return jsonb_build_object('id', v_existing.id, 'reference', v_existing.reference, 'duplicate', true,
      'notification_status', v_existing.notification_status, 'acknowledgement_status', v_existing.acknowledgement_status);
  end if;

  -- 3. Rate limit per (hashed) client address.
  if coalesce(payload->>'ip_hash', '') <> '' then
    select count(*) into v_recent from public.performance_enquiries
    where ip_hash = payload->>'ip_hash' and created_at > now() - interval '1 hour';
    if v_recent >= max_per_hour then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;

  -- 4. Only link a System Check submission that belongs to the same email.
  if coalesce(payload->>'system_check_submission_id', '') <> ''
     and to_regclass('public.system_check_submissions') is not null
     and to_regclass('public.contacts') is not null then
    v_sc_id := (payload->>'system_check_submission_id')::uuid;
    execute 'select exists (select 1 from public.system_check_submissions s join public.contacts c on c.id = s.contact_id
             where s.id = $1 and lower(c.work_email) = lower($2))'
      into v_sc_ok using v_sc_id, payload->>'email';
  end if;

  insert into public.performance_enquiries (
    reference, idempotency_key, enquiry_type, support_type, support_type_label, status, questionnaire_version,
    full_name, first_name, email, phone, location, organisation, job_title, organisation_website,
    preferred_contact_method, preferred_contact_times,
    responses, objectives, service_requirements, budget_range, anticipated_start, referral_source,
    privacy_acknowledged, privacy_notice_version, privacy_acknowledged_at, marketing_consent, marketing_consent_at,
    system_check_submission_id, system_check_share_consent, system_check_share_consent_at, system_check_summary,
    routed_to_agent, routed_to_role, ip_hash, submitted_at,
    notification_status, acknowledgement_status, nexus_sync_status
  ) values (
    payload->>'reference',
    payload->>'idempotency_key',
    payload->>'enquiry_type',
    payload->>'support_type',
    payload->>'support_type_label',
    'new',
    payload->>'questionnaire_version',
    payload->>'full_name',
    payload->>'first_name',
    lower(payload->>'email'),
    nullif(payload->>'phone', ''),
    nullif(payload->>'location', ''),
    nullif(payload->>'organisation', ''),
    nullif(payload->>'job_title', ''),
    nullif(payload->>'organisation_website', ''),
    nullif(payload->>'preferred_contact_method', ''),
    nullif(payload->>'preferred_contact_times', ''),
    coalesce(payload->'responses', '[]'::jsonb),
    nullif(payload->>'objectives', ''),
    nullif(payload->>'service_requirements', ''),
    nullif(payload->>'budget_range', ''),
    nullif(payload->>'anticipated_start', ''),
    nullif(payload->>'referral_source', ''),
    coalesce((payload->>'privacy_acknowledged')::boolean, false),
    payload->>'privacy_notice_version',
    coalesce((payload->>'privacy_acknowledged_at')::timestamptz, now()),
    coalesce((payload->>'marketing_consent')::boolean, false),
    case when coalesce((payload->>'marketing_consent')::boolean, false)
      then coalesce((payload->>'marketing_consent_at')::timestamptz, now()) else null end,
    case when v_sc_ok then v_sc_id else null end,
    v_sc_ok and coalesce((payload->>'system_check_share_consent')::boolean, false),
    case when v_sc_ok then (payload->>'system_check_share_consent_at')::timestamptz else null end,
    case when v_sc_ok then payload->'system_check_summary' else null end,
    payload->>'routed_to_agent',
    payload->>'routed_to_role',
    nullif(payload->>'ip_hash', ''),
    coalesce((payload->>'submitted_at')::timestamptz, now()),
    coalesce(nullif(payload->>'notification_status', ''), 'pending'),
    coalesce(nullif(payload->>'acknowledgement_status', ''), 'pending'),
    coalesce(nullif(payload->>'nexus_sync_status', ''), 'not_configured')
  )
  returning * into v_new;

  if not v_new.privacy_acknowledged then
    raise exception 'Privacy acknowledgement is required';
  end if;

  return jsonb_build_object('id', v_new.id, 'reference', v_new.reference, 'duplicate', false,
    'system_check_linked', v_sc_ok,
    'notification_status', v_new.notification_status, 'acknowledgement_status', v_new.acknowledgement_status);
end;
$$;

revoke all on function public.create_performance_enquiry(jsonb, integer) from public;
revoke all on function public.create_performance_enquiry(jsonb, integer) from anon, authenticated;
grant execute on function public.create_performance_enquiry(jsonb, integer) to service_role;

notify pgrst, 'reload schema';
