'use strict';

/** Website analytics: event endpoint privacy rules, script on every public page, weekly report. */

const fs = require('fs');
const path = require('path');
const eventApi = require('../api/analytics/event');
const { buildReport, change } = require('../lib/analytics-report');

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
const report = buildReport(current, { page_views: 100, events: {}, enquiries: {} }, { from: new Date('2026-12-14T08:00:00Z'), to: new Date('2026-12-21T08:00:00Z') });
assert(report.subject.includes('120 page views') && report.subject.includes('2 enquiries'), 'subject summarises the week');
assert(report.html.includes('linkedin.com') && report.html.includes('+20%') && report.html.includes('Book page views'), 'report shows sources and changes');
assert(report.html.includes('intent, not sales') && report.text.includes('Purchase clicks are not sales'), 'report never calls clicks sales');
const empty = buildReport({}, {}, { from: new Date(), to: new Date() });
assert(empty.subject.includes('0 page views') && !empty.html.includes('undefined') && !empty.html.includes('NaN'), 'empty week renders cleanly');

const vercel = JSON.parse(read('vercel.json'));
assert(vercel.crons.some((c) => c.path === '/api/analytics/weekly-report' && c.schedule === '0 8 * * 1'), 'weekly cron on Mondays');
assert(read('supabase/migrations/007_site_analytics.sql').includes('site_analytics_summary'), 'summary function in migration');

if (failed) { console.error(`\n${failed} analytics check(s) failed`); process.exit(1); }
console.log('\nAll analytics checks passed.');
