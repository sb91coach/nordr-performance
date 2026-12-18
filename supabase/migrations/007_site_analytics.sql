-- 007 Site analytics: anonymous, cookieless page views and interactions across the
-- website, plus one summary function for the weekly email report.
-- Run in the Supabase SQL Editor after 006. Safe to run more than once.
--
-- Nothing personal is stored: no IP address, user agent, cookie or visitor id.
-- purchase_click / outbound_payhip are purchase INTENT, never sales.

create table if not exists public.site_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  event_name text not null,
  path text,
  publication_id text,
  referrer_host text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  ref text,
  label text,
  placement text,
  outbound_host text,
  device text check (device in ('mobile', 'tablet', 'desktop'))
);
create index if not exists site_events_time on public.site_events (created_at desc);
create index if not exists site_events_name_time on public.site_events (event_name, created_at desc);

alter table public.site_events enable row level security;
do $$
begin
  if to_regprocedure('public.is_nordr_admin()') is not null then
    execute 'drop policy if exists site_events_admin_select on public.site_events';
    execute 'create policy site_events_admin_select on public.site_events for select to authenticated using (public.is_nordr_admin())';
    execute 'grant select on table public.site_events to authenticated';
  end if;
end;
$$;
grant select, insert, delete on table public.site_events to service_role;
grant usage on all sequences in schema public to service_role;

-- Summary for one period, used by /api/analytics/weekly-report.
create or replace function public.site_analytics_summary(p_from timestamptz, p_to timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with ev as (
    select * from public.site_events where created_at >= p_from and created_at < p_to
  ),
  views as (select * from ev where event_name = 'page_view')
  select jsonb_build_object(
    'page_views', (select count(*) from views),
    'by_day', coalesce((select jsonb_agg(jsonb_build_object('day', d, 'views', n) order by d)
      from (select (created_at at time zone 'Europe/London')::date as d, count(*) as n from views group by 1) x), '[]'::jsonb),
    'top_pages', coalesce((select jsonb_agg(jsonb_build_object('path', path, 'views', n) order by n desc)
      from (select coalesce(path, '/') as path, count(*) as n from views group by 1 order by 2 desc limit 10) x), '[]'::jsonb),
    'sources', coalesce((select jsonb_agg(jsonb_build_object('source', s, 'views', n) order by n desc)
      from (select coalesce(nullif(referrer_host, ''), 'direct') as s, count(*) as n from views
            where coalesce(referrer_host, '') <> 'internal' group by 1 order by 2 desc limit 10) x), '[]'::jsonb),
    'campaigns', coalesce((select jsonb_agg(jsonb_build_object('campaign', c, 'views', n) order by n desc)
      from (select concat_ws(' / ', utm_source, utm_medium, utm_campaign) as c, count(*) as n from views
            where utm_source is not null or utm_campaign is not null group by 1 order by 2 desc limit 10) x), '[]'::jsonb),
    'devices', coalesce((select jsonb_object_agg(coalesce(device, 'unknown'), n)
      from (select device, count(*) as n from views group by 1) x), '{}'::jsonb),
    'events', coalesce((select jsonb_object_agg(event_name, n)
      from (select event_name, count(*) as n from ev where event_name <> 'page_view' group by 1) x), '{}'::jsonb),
    'enquiries', jsonb_build_object(
      'total', (select count(*) from public.performance_enquiries where created_at >= p_from and created_at < p_to and status <> 'spam'),
      'individual', (select count(*) from public.performance_enquiries where created_at >= p_from and created_at < p_to and status <> 'spam' and enquiry_type = 'individual'),
      'organisational', (select count(*) from public.performance_enquiries where created_at >= p_from and created_at < p_to and status <> 'spam' and enquiry_type = 'organisational')
    ),
    'system_checks', (select count(*) from public.system_check_submissions where created_at >= p_from and created_at < p_to),
    'confirmed_book_sales', (select count(*) from public.publication_sales where sold_at >= p_from and sold_at < p_to)
  );
$$;

revoke all on function public.site_analytics_summary(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.site_analytics_summary(timestamptz, timestamptz) to service_role;

notify pgrst, 'reload schema';
