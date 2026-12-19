-- 009 Engaged time for the weekly website report: visits, time on site, time per page
-- and per page section. Run in the Supabase SQL Editor after 007. Safe to run more than once.
--
-- Still anonymous and cookieless: no IP address, user agent, cookie or visitor id.
-- A "visit" is a page view that arrived from outside the site (not a reload, not a click
-- between pages). Engaged time only counts while the page is visible and in use.

alter table public.site_events add column if not exists is_entry boolean;
alter table public.site_events add column if not exists engaged_ms integer
  check (engaged_ms is null or engaged_ms between 0 and 1800000);
alter table public.site_events add column if not exists sections jsonb;
alter table public.site_events add column if not exists scroll_pct smallint
  check (scroll_pct is null or scroll_pct between 0 and 100);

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
  views as (select * from ev where event_name = 'page_view'),
  engaged as (select * from ev where event_name = 'page_engagement' and coalesce(engaged_ms, 0) > 0),
  page_stats as (
    select p.path, p.views, coalesce(e.ms, 0) as ms, e.scroll
    from (select coalesce(path, '/') as path, count(*) as views from views group by 1) p
    left join (select coalesce(path, '/') as path, sum(engaged_ms) as ms, round(avg(scroll_pct)) as scroll
               from ev where event_name = 'page_engagement' group by 1) e using (path)
  ),
  section_stats as (
    select coalesce(e.path, '/') as path, s.key as section, sum((s.value)::bigint) as ms
    from engaged e, jsonb_each_text(coalesce(e.sections, '{}'::jsonb)) s
    where s.value ~ '^[0-9]+$'
    group by 1, 2
  )
  select jsonb_build_object(
    'page_views', (select count(*) from views),
    'visits', (select count(*) from views where is_entry is true),
    'visits_tracked', (select count(*) > 0 from views where is_entry is not null),
    'engaged_ms', (select coalesce(sum(engaged_ms), 0) from engaged),
    'by_day', coalesce((select jsonb_agg(jsonb_build_object('day', d, 'views', n, 'visits', v, 'engaged_ms', m) order by d)
      from (select (created_at at time zone 'Europe/London')::date as d,
                   count(*) filter (where event_name = 'page_view') as n,
                   count(*) filter (where event_name = 'page_view' and is_entry is true) as v,
                   coalesce(sum(engaged_ms) filter (where event_name = 'page_engagement'), 0) as m
            from ev where event_name in ('page_view', 'page_engagement') group by 1) x
      where n > 0 or m > 0), '[]'::jsonb),
    'top_pages', coalesce((select jsonb_agg(jsonb_build_object('path', path, 'views', views, 'engaged_ms', ms, 'scroll_pct', scroll) order by views desc, ms desc)
      from (select * from page_stats order by views desc, ms desc limit 15) x), '[]'::jsonb),
    'top_sections', coalesce((select jsonb_agg(jsonb_build_object('path', path, 'section', section, 'engaged_ms', ms) order by ms desc)
      from (select * from section_stats order by ms desc limit 15) x), '[]'::jsonb),
    'entry_pages', coalesce((select jsonb_agg(jsonb_build_object('path', path, 'visits', n) order by n desc)
      from (select coalesce(path, '/') as path, count(*) as n from views where is_entry is true group by 1 order by 2 desc limit 10) x), '[]'::jsonb),
    'sources', coalesce((select jsonb_agg(jsonb_build_object('source', s, 'views', n) order by n desc)
      from (select coalesce(nullif(referrer_host, ''), 'direct') as s, count(*) as n from views
            where coalesce(referrer_host, '') <> 'internal' group by 1 order by 2 desc limit 10) x), '[]'::jsonb),
    'campaigns', coalesce((select jsonb_agg(jsonb_build_object('campaign', c, 'views', n) order by n desc)
      from (select concat_ws(' / ', utm_source, utm_medium, utm_campaign) as c, count(*) as n from views
            where utm_source is not null or utm_campaign is not null group by 1 order by 2 desc limit 10) x), '[]'::jsonb),
    'devices', coalesce((select jsonb_object_agg(coalesce(device, 'unknown'), n)
      from (select device, count(*) as n from views group by 1) x), '{}'::jsonb),
    'events', coalesce((select jsonb_object_agg(event_name, n)
      from (select event_name, count(*) as n from ev where event_name not in ('page_view', 'page_engagement') group by 1) x), '{}'::jsonb),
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
