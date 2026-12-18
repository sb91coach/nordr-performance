# Website analytics and weekly report

First-party, cookieless analytics on every public page, plus a weekly traffic email.
No paid services: Supabase stores events, Vercel Cron runs the report, Resend sends it.

## What is recorded

`assets/analytics.js` (loaded on every public page) sends events to `/api/analytics/event`,
which stores them in `site_events`:

| Event | When |
| --- | --- |
| `page_view` | every page load |
| `enquiry_start` | Begin pressed on the Performance Enquiry |
| `enquiry_link_click` | a link to the Performance Enquiry from another page |
| `system_check_start` | Begin pressed on the System Check |
| `purchase_click`, `outbound_payhip` | a Payhip purchase link (intent, never a sale) |
| `preview_open`, `chapter_expand`, … | book page interactions |
| `coaching_enquiry_click`, `consultancy_enquiry_click` | service links on the book page |

Each row holds the page path, the referring site's hostname, UTM tags, a broad device type and,
for clicks, the button label and placement. No cookies, IP address, user agent or visitor id.
Do Not Track / Global Privacy Control visitors, bots and localhost are not recorded.
Enquiry and System Check *submissions* are counted from their own tables, not from browser events.

## Weekly email

`/api/analytics/weekly-report` runs every Monday at 08:00 UTC (Vercel Cron, `vercel.json`).
It calls the `site_analytics_summary()` database function for the last 7 days and the 7 before,
and emails a comparison: page views, sources, top pages, campaigns, devices, book page views,
purchase clicks, Payhip visits, enquiry starts and submissions (individual / organisational),
System Check starts and completions, and confirmed book sales (once Payhip data is connected).

## Setup

1. In Supabase SQL Editor run `supabase/migrations/006_publications.sql`, then `007_site_analytics.sql`.
2. In Vercel environment variables (already needed for enquiries): `SUPABASE_URL`,
   `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `CRON_SECRET`.
3. Optional: `ANALYTICS_REPORT_TO` (comma-separated). Otherwise the report goes to
   `ENQUIRY_NOTIFY_EMAIL`, then contact@nordrperformance.com.
4. To send a report now: `curl -H "Authorization: Bearer $CRON_SECRET" https://nordrperformance.com/api/analytics/weekly-report`

`ANALYTICS_DISABLED=true` stops storing events without removing anything.
