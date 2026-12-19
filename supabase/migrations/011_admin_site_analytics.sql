-- 011 Website analytics in NORDR Admin (/admin/analytics).
-- Lets a signed-in NORDR admin read the same aggregate summary the Monday email uses.
-- Needs 004 (is_nordr_admin) and 010. Safe to run more than once.
--
-- Returns aggregates only (counts and times per page, section, source, day). Raw event rows
-- stay private to the service role.

create or replace function public.admin_site_analytics_summary(p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_nordr_admin() then
    raise exception 'Not authorised' using errcode = '42501';
  end if;
  if p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception 'Invalid period' using errcode = '22023';
  end if;
  return public.site_analytics_summary(p_from, p_to);
end;
$$;

revoke all on function public.admin_site_analytics_summary(timestamptz, timestamptz) from public, anon;
grant execute on function public.admin_site_analytics_summary(timestamptz, timestamptz) to authenticated;

notify pgrst, 'reload schema';
