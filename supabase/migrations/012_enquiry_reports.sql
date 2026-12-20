-- 012 Enquiry reports and follow-up emails.
--
-- Lets NORDR, from /admin/enquiries:
--   - draft and send a follow-up call request to an enquirer,
--   - build, edit and send a report (individual: Performance Map and plan;
--     organisation: Initial Performance Review),
--   - see on the tracker who has been followed up and which reports are out.
--
-- All writes go through the server (/api/admin/enquiry-actions) with the
-- service role, after it has checked the signed-in user is a NORDR admin.
-- Signed-in admins can read; nobody else can read or write.
--
-- Run in the Supabase SQL Editor AFTER 004, 005 and 009. Safe to run more than once.

alter table public.performance_enquiries
  add column if not exists report jsonb null,
  add column if not exists report_status text not null default 'none',
  add column if not exists report_updated_at timestamptz null,
  add column if not exists report_sent_at timestamptz null,
  add column if not exists call_request_sent_at timestamptz null,
  add column if not exists last_contacted_at timestamptz null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'performance_enquiries_report_status_check'
      and conrelid = 'public.performance_enquiries'::regclass
  ) then
    alter table public.performance_enquiries
      add constraint performance_enquiries_report_status_check
      check (report_status in ('none', 'draft', 'sent'));
  end if;
end $$;

-- A record of every email NORDR sends to an enquirer from the admin.
create table if not exists public.enquiry_emails (
  id uuid primary key default gen_random_uuid(),
  enquiry_id uuid not null references public.performance_enquiries(id) on delete cascade,
  kind text not null check (kind in ('call_request', 'report')),
  to_email text not null,
  subject text not null,
  body_text text not null,
  resend_id text null,
  sent_by uuid null,
  sent_at timestamptz not null default now()
);

create index if not exists enquiry_emails_enquiry_idx on public.enquiry_emails (enquiry_id, sent_at desc);

alter table public.enquiry_emails enable row level security;
revoke all on table public.enquiry_emails from anon;
revoke all on table public.enquiry_emails from authenticated;

do $$
begin
  if to_regprocedure('public.is_nordr_admin()') is null then
    raise notice 'Migration 004 (admin workbench) is not installed yet: run it, then run this file again.';
    return;
  end if;
  execute 'drop policy if exists enquiry_emails_admin_select on public.enquiry_emails';
  execute 'create policy enquiry_emails_admin_select on public.enquiry_emails for select to authenticated using (public.is_nordr_admin())';
  execute 'grant select on table public.enquiry_emails to authenticated';
end;
$$;

notify pgrst, 'reload schema';
