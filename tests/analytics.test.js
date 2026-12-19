'use strict';

/** Website analytics: event endpoint privacy rules, script on every public page, weekly report. */

const fs = require('fs');
const path = require('path');
const eventApi = require('../api/analytics/event');
const { buildReport, change, duration, lastFullWeek, isMondaySixLondon } = require('../lib/analytics-report');

const root = path.join(__dirname, '..');
let failed = 0;
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error('FAIL:', msg); } else { console.log('ok:', msg); }
}
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

// Script on every public page, not on admin
['index.html', 'coaching/index.html', 'consultancy/index.html', 'approach/index.html', 'contact/index.html', 'privacy/index.html', 'system-check/index.html',
  'performance-enquiry/index.html', '404.html', 'publications/index.html', 'publications/understand-the-human/index.html'
].forEach((f) => assert((read(f).match(/<script src="\/assets\/analytics\.js"><\/script>/g) || []).length === 1, `${f} loads analytics once`));
['admin/index.html', 'admin/login/index.html', 'admin/leads/index.html', 'admin/lead/index.html'].forEach((f) => {
  assert(!read(f).includes('analytics.js'), `${f} has no analytics`);
});
const client = read('assets/analytics.js').replace(/\/\*[\s\S]*?\*\//g, '');
assert(!/document\.cookie|localStorage|sessionStorage/.test(client), 'client analytics uses no cookies or storage');
assert(/doNotTrack/.test(client) && /globalPrivacyControl/.test(client), 'client respects DNT and GPC');
assert(read('privacy/index.html').includes('cookieless analytics'), 'privacy notice describes analytics');

// Endpoint rules
assert(eventApi.toRow({ event: 'sale_completed' }) === null, 'unknown events rejected (no sale events from the site)');
const row = eventApi.toRow({
  event: 'purchase_click', path: '/publications/understand-the-human', publication_id: 'NP-001', referrer_host: 'linkedin.com',
  campaign: { utm_source: 'li', utm_campaign: 'launch' }, device: 'mobile',
  props: { href: 'https://payhip.com/b/aw0sn?x=1', label: 'Purchase', placement: 'hero' }, ip: '1.2.3.4', ua: 'x', email: 'a@b.c'
});
assert(row && row.event_name === 'purchase_click' && row.outbound_host === 'payhip.com' && row.placement === 'hero', 'purchase click stored as intent with outbound host');
assert(row.device === 'mobile' && row.utm_campaign === 'launch', 'device and campaign kept');
assert(!JSON.stringify(row).includes('1.2.3.4') && !JSON.stringify(row).includes('a@b.c'), 'no IP or personal data stored');
assert(eventApi.toRow({ event: 'page_view', device: 'fridge' }).device === null, 'unknown device ignored');
['page_view', 'enquiry_start', 'system_check_start', 'outbound_payhip', 'preview_open'].forEach((e) => assert(eventApi.ALLOWED_EVENTS.has(e), `endpoint accepts ${e}`));

// Weekly report
assert(change(10, 5) === '+100%' && change(5, 10) === '-50%' && change(3, 0) === 'new' && change(0, 0) === '', 'change formatting');
const current = {
  page_views: 120,
  top_pages: [{ path: '/', views: 60 }, { path: '/publications/understand-the-human', views: 30 }],
  sources: [{ source: 'direct', views: 70 }, { source: 'linkedin.com', views: 40 }],
  campaigns: [{ campaign: 'li / social / launch', views: 12 }],
  by_day: [{ day: '2026-12-14', views: 20 }],
  devices: { mobile: 70, desktop: 50 },
  events: { purchase_click: 9, outbound_payhip: 9, enquiry_start: 4, system_check_start: 3, preview_open: 6 },
  enquiries: { total: 2, individual: 1, organisational: 1 },
  system_checks: 1,
  confirmed_book_sales: 0
};
const report = buildReport(current, { page_views: 100, events: {}, enquiries: {} }, { from: new Date('2026-12-14T00:00:00Z'), to: new Date('2026-12-21T00:00:00Z') });
assert(report.subject.includes('120 page views') && report.subject.includes('0 visits') && report.subject.includes('2 enquiries'), 'subject summarises the week');
assert(report.html.includes('linkedin.com') && report.html.includes('+20%') && report.html.includes('Book page views'), 'report shows sources and changes');
assert(report.html.includes('intent, not sales') && report.text.includes('Purchase clicks are not sales'), 'report never calls clicks sales');
const empty = buildReport({}, {}, { from: new Date(), to: new Date() });
assert(empty.subject.includes('0 page views') && !empty.html.includes('undefined') && !empty.html.includes('NaN'), 'empty week renders cleanly');

// Engagement events
const eng = eventApi.toRow({
  event: 'page_engagement', path: '/coaching', device: 'desktop',
  props: { engaged_ms: 99999999, scroll_pct: 140, sections: { tiers: 42000, 'Bad Key!<script>': 3000, junk: 'x', neg: -5 } }
});
assert(eng && eng.engaged_ms === 1800000 && eng.scroll_pct === 100, 'engaged time and scroll are capped');
assert(eng.sections.tiers === 42000 && eng.sections['bad-key-script'] === 3000 && !('junk' in eng.sections) && !('neg' in eng.sections), 'section names cleaned, bad values dropped');
assert(eng.is_entry === null, 'engagement rows are not visits');
assert(eventApi.toRow({ event: 'page_view', props: { entry: true } }).is_entry === true, 'landing page view marked as visit');
assert(eventApi.toRow({ event: 'page_view', props: { entry: 'yes' } }).is_entry === false, 'only a real true marks a visit');
assert(eventApi.toRow({ event: 'page_view', props: { engaged_ms: 5000 } }).engaged_ms === null, 'page views carry no time');
const sectionsCap = {};
for (let i = 0; i < 40; i += 1) sectionsCap['s' + i] = 1000;
assert(Object.keys(eventApi.toRow({ event: 'page_engagement', props: { engaged_ms: 1000, sections: sectionsCap } }).sections).length === 20, 'at most 20 sections per event');
assert(/visibilityState/.test(client) && /page_engagement/.test(client) && /IDLE_MS/.test(client), 'client sends engaged time only while visible and active');

// Time formatting and the London Monday 06:00 schedule
assert(duration(0) === '0s' && duration(45000) === '45s' && duration(75000) === '1m 15s' && duration(3720000) === '1h 02m', 'duration formatting');
assert(isMondaySixLondon(new Date('2026-12-21T06:00:00Z')) && !isMondaySixLondon(new Date('2026-12-21T05:00:00Z')), 'winter (GMT): 06:00 UTC run sends, 05:00 skips');
assert(isMondaySixLondon(new Date('2027-06-07T05:10:00Z')) && !isMondaySixLondon(new Date('2027-06-07T06:10:00Z')), 'summer (BST): 05:00 UTC run sends, 06:00 skips');
assert(!isMondaySixLondon(new Date('2026-12-22T06:00:00Z')), 'not on Tuesdays');
const wk = lastFullWeek(new Date('2026-12-21T06:00:00Z'));
assert(wk.from.toISOString() === '2026-12-14T00:00:00.000Z' && wk.to.toISOString() === '2026-12-21T00:00:00.000Z' && wk.prevFrom.toISOString() === '2026-12-07T00:00:00.000Z', 'winter week is Monday 00:00 to Monday 00:00 London');
const wkSummer = lastFullWeek(new Date('2027-06-07T05:00:00Z'));
assert(wkSummer.from.toISOString() === '2027-05-30T23:00:00.000Z' && wkSummer.to.toISOString() === '2027-06-06T23:00:00.000Z', 'summer week follows BST midnight');
const wkClocks = lastFullWeek(new Date('2027-04-05T05:00:00Z'));
assert(wkClocks.from.toISOString() === '2027-03-28T23:00:00.000Z' && wkClocks.prevFrom.toISOString() === '2027-03-22T00:00:00.000Z' && wkClocks.to.toISOString() === '2027-04-04T23:00:00.000Z', 'week across the clock change');

const timed = buildReport(Object.assign({}, current, {
  visits: 50, engaged_ms: 50 * 150000,
  top_pages: [{ path: '/', views: 60, engaged_ms: 3000000, scroll_pct: 70 }, { path: '/coaching', views: 20, engaged_ms: 3600000, scroll_pct: 85 }],
  top_sections: [{ path: '/coaching', section: 'tiers', engaged_ms: 1800000 }],
  entry_pages: [{ path: '/', visits: 40 }]
}), { visits: 40, engaged_ms: 40 * 100000, page_views: 100 }, { from: new Date('2026-12-14T00:00:00Z'), to: new Date('2026-12-21T00:00:00Z') });
assert(timed.subject.includes('50 visits') && timed.subject.includes('2h 05m on site'), 'subject has visits and time on site');
assert(timed.html.includes('Average time on site per visit') && timed.html.includes('2m 30s') && timed.html.includes('1m 40s'), 'average time per visit, this week and last');
assert(timed.html.includes('Time spent by page') && timed.html.includes('3m 00s') && timed.html.includes('85%'), 'time per page with average and scroll');
assert(timed.html.includes('/coaching › Tiers') && timed.html.includes('24%'), 'most-read sections with share of time');
assert(timed.html.includes('Most time was spent on /coaching'), 'highlights name the page with most time');
assert(timed.html.includes('Sunday 20 Dec 2026'), 'week ends Sunday');
assert(timed.text.includes('Most-read areas') && !timed.html.includes('NaN') && !timed.html.includes('undefined'), 'text version and clean output');

const vercel = JSON.parse(read('vercel.json'));
const weekly = vercel.crons.filter((c) => c.path.startsWith('/api/analytics/weekly-report'));
assert(weekly.length === 2 && weekly.every((c) => c.path.includes('scheduled=1')), 'two scheduled weekly calls');
assert(weekly.map((c) => c.schedule).sort().join(',') === '0 5 * * 1,0 6 * * 1', 'Mondays at 05:00 and 06:00 UTC (06:00 London in summer and winter)');
assert(read('supabase/migrations/010_engagement_time.sql').includes('top_sections'), 'time summary in migration 010');
assert(read('supabase/migrations/007_site_analytics.sql').includes('site_analytics_summary'), 'summary function in migration');

// Admin dashboard
assert(read('admin/analytics/index.html').includes('/assets/admin-analytics.js') && !read('admin/analytics/index.html').includes('/assets/analytics.js'), 'admin analytics page loads the dashboard, not public tracking');
['admin/index.html', 'admin/enquiries/index.html', 'admin/leads/index.html', 'admin/lead/index.html'].forEach((f) => assert(read(f).includes('href="/admin/analytics"'), `${f} links to Website analytics`));
const dash = read('assets/admin-analytics.js');
assert(dash.includes("rpc('admin_site_analytics_summary'") && !/from\('site_events'\)/.test(dash), 'dashboard reads aggregates only, never raw events');
assert(dash.includes('requireAdmin'), 'dashboard requires an admin session');
const m011 = read('supabase/migrations/011_admin_site_analytics.sql');
assert(m011.includes('is_nordr_admin()') && m011.includes('to authenticated') && /from public, anon/.test(m011), 'admin summary checks admin in the database, not granted to anon');

if (failed) { console.error(`\n${failed} analytics check(s) failed`); process.exit(1); }
console.log('\nAll analytics checks passed.');
