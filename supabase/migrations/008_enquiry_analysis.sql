-- 008 Enquiry analysis: delivery status and stored briefing for the internal
-- analysis email sent to the NORDR inbox after each new enquiry.
-- Run in the Supabase SQL Editor after 005. Safe to run more than once.
--
-- The analysis is advisory and internal. It is never sent to the respondent.
-- Enquiries that already exist when this runs are marked 'skipped' so the
-- daily retry job does not send analyses for old enquiries.

alter table public.performance_enquiries
  add column if not exists analysis_status text not null default 'skipped',
  add column if not exists analysis_attempts integer not null default 0,
  add column if not exists analysis_last_error text null,
  add column if not exists analysis_message_id text null,
  add column if not exists analysis_sent_at timestamptz null,
  add column if not exists analysis_source text null,
  add column if not exists analysis jsonb null;

-- New enquiries start as pending.
alter table public.performance_enquiries alter column analysis_status set default 'pending';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'performance_enquiries_analysis_status_check'
      and conrelid = 'public.performance_enquiries'::regclass
  ) then
    alter table public.performance_enquiries
      add constraint performance_enquiries_analysis_status_check
      check (analysis_status in ('pending', 'sent', 'failed', 'not_configured', 'skipped'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'performance_enquiries_analysis_source_check'
      and conrelid = 'public.performance_enquiries'::regclass
  ) then
    alter table public.performance_enquiries
      add constraint performance_enquiries_analysis_source_check
      check (analysis_source is null or analysis_source in ('claude', 'rules'));
  end if;
end $$;

-- Make the new columns visible to PostgREST straight away.
notify pgrst, 'reload schema';
