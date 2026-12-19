-- 009 Enquiry pipeline: lets NORDR track every Performance Enquiry from
-- "new" to "won" in the admin workbench (/admin/enquiries), and feeds the
-- daily follow-up reminder email.
--
-- Run in the Supabase SQL Editor AFTER 004 (admin workbench) and 005.
-- Safe to run more than once.

-- Pipeline fields (internal only, never shown to the enquirer).
alter table public.performance_enquiries
  add column if not exists next_action text null,
  add column if not exists follow_up_date date null,
  add column if not exists internal_notes text null,
  add column if not exists won_service text null,
  add column if not exists monthly_value numeric(10,2) null,
  add column if not exists project_value numeric(10,2) null,
  add column if not exists lost_reason text null,
  add column if not exists status_changed_at timestamptz null,
  add column if not exists first_contacted_at timestamptz null,
  add column if not exists converted_at timestamptz null;

update public.performance_enquiries
  set status_changed_at = coalesce(status_changed_at, created_at);

-- Allow a "nurture" stage (not ready now, keep in touch).
alter table public.performance_enquiries drop constraint if exists performance_enquiries_status_check;
alter table public.performance_enquiries add constraint performance_enquiries_status_check
  check (status in (
    'new', 'in_review', 'contacted', 'discovery_booked', 'proposal_sent',
    'converted', 'nurture', 'closed', 'spam'
  ));

-- Stamp stage changes automatically.
create or replace function public.performance_enquiries_track_status()
returns trigger
language plpgsql
as $$
begin
  if new.status is distinct from old.status then
    new.status_changed_at := now();
    if new.status in ('contacted', 'discovery_booked', 'proposal_sent', 'converted')
       and new.first_contacted_at is null then
      new.first_contacted_at := now();
    end if;
    if new.status = 'converted' and new.converted_at is null then
      new.converted_at := now();
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists performance_enquiries_track_status on public.performance_enquiries;
create trigger performance_enquiries_track_status
  before update on public.performance_enquiries
  for each row execute function public.performance_enquiries_track_status();

create index if not exists performance_enquiries_pipeline_idx
  on public.performance_enquiries (status, follow_up_date);

-- Admin access: signed-in NORDR admins can read enquiries and update only the
-- pipeline fields. Needs migration 004 (is_nordr_admin).
do $$
begin
  if to_regprocedure('public.is_nordr_admin()') is null then
    raise notice 'Migration 004 (admin workbench) is not installed yet: run it, then run this file again.';
    return;
  end if;
  execute 'drop policy if exists performance_enquiries_admin_select on public.performance_enquiries';
  execute 'create policy performance_enquiries_admin_select on public.performance_enquiries for select to authenticated using (public.is_nordr_admin())';
  execute 'drop policy if exists performance_enquiries_admin_update on public.performance_enquiries';
  execute 'create policy performance_enquiries_admin_update on public.performance_enquiries for update to authenticated using (public.is_nordr_admin()) with check (public.is_nordr_admin())';
  execute 'grant select on table public.performance_enquiries to authenticated';
  execute 'revoke update on table public.performance_enquiries from authenticated';
  execute 'grant update (status, next_action, follow_up_date, internal_notes, won_service, monthly_value, project_value, lost_reason) on table public.performance_enquiries to authenticated';
end;
$$;
