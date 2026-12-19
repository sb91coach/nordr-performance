# Website analytics and weekly report

First-party, cookieless analytics on every public page, plus a weekly traffic email.
No paid services: Supabase stores events, Vercel Cron runs the report, Resend sends it.

## What is recorded

`assets/analytics.js` (loaded on every public page) sends events to `/api/analytics/event`,
which stores them in `site_events`:

| Event | When |
| --- | --- |
| `page_view` | every page load (marked as a visit when it arrived from outside the site, not a reload) |
| `page_engagement` | when the page is hidden or closed: engaged time, time per section, scroll depth |
| `enquiry_start` | Begin pressed on the Performance Enquiry |
| `enquiry_link_click` | a link to the Performance Enquiry from another page |
| `system_check_start` | Begin pressed on the Org System Check |
| `purchase_click`, `outbound_payhip` | a Payhip purchase link (intent, never a sale) |
| `preview_open`, `chapter_expand`, … | book page interactions |
| `coaching_enquiry_click`, `consultancy_enquiry_click` | service links on the book page |

Engaged time only counts while the tab is visible and the visitor has scrolled, clicked, typed
or moved in the last 30 seconds (capped at 30 minutes per page). Each second goes to the section
in the middle of the screen, named from the section's `data-section`, `id`, or heading.
Give a section `data-section="name"` to control its name in the report.

Each row holds the page path, the referring site's hostname, UTM tags, a broad device type and,
for clicks, the button label and placement. No cookies, IP address, user agent or visitor id.
Do Not Track / Global Privacy Control visitors, bots and localhost are not recorded.
Enquiry and Org System Check *submissions* are counted from their own tables, not from browser events.

## Weekly email

`/api/analytics/weekly-report` emails every Monday at 06:00 London time and covers the previous
Monday to Sunday (London), compared with the week before:

- visits, page views, pages per visit, average time on site per visit, total time on site,
  average time per page view;
- time spent by page (views, total time, average per view, average scroll depth);
- most-read areas (page sections by time, with share of all time on site);
- landing pages, sources, campaigns, days, devices;
- book page views, purchase clicks, Payhip visits, enquiry and Org System Check starts and
  submissions, confirmed book sales (once Payhip data is connected).

Vercel Cron runs in UTC, so `vercel.json` calls the report at 05:00 and 06:00 UTC on Mondays with
`?scheduled=1`; only the call that falls in the 06:00 London hour sends (05:00 UTC in British
Summer Time, 06:00 UTC in winter). On the Vercel Hobby plan a cron can fire at any minute within
its hour, so the email arrives between 06:00 and 06:59.

## Setup

1. In Supabase SQL Editor run `supabase/migrations/006_publications.sql`, then `007_site_analytics.sql`,
   then `010_engagement_time.sql` (visits and time). Until 010 is run, page views are still stored
   and the report shows visits and time as 0.
2. In Vercel environment variables (already needed for enquiries): `SUPABASE_URL`,
   `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `CRON_SECRET`.
3. Optional: `ANALYTICS_REPORT_TO` (comma-separated). Otherwise the report goes to
   `ENQUIRY_NOTIFY_EMAIL`, then contact@nordrperformance.com.
4. To send a report now (last full week): `curl -H "Authorization: Bearer $CRON_SECRET" https://nordrperformance.com/api/analytics/weekly-report`

`ANALYTICS_DISABLED=true` stops storing events without removing anything.

## In NORDR Admin

`/admin/analytics` (the **Website** tab in the admin menu) shows the same figures as the Monday
email for any period: last 7 days, last full week, this week, last 30 days, this month, last
month, each compared with the period before. It reads aggregates only, through
`admin_site_analytics_summary()`, which checks `is_nordr_admin()` inside the database.
Run `supabase/migrations/011_admin_site_analytics.sql` once (after 004 and 010).
