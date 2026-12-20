'use strict';

/**
 * GET|POST /api/analytics/weekly-report
 *
 * Emails a summary of last week (Monday to Sunday, London time): visits, page views, time on
 * site, time per page and per section, sources, book and Payhip clicks, enquiry and System
 * Check starts and submissions, compared with the week before. Sent through Resend.
 * Opens with a Follow-ups section: leads that need Sam now, not yet contacted, reports still
 * to send, and follow-up dates in the coming week (lib/pipeline-digest.js).
 *
 * Auth: Authorization: Bearer <CRON_SECRET>. Vercel Cron sends it automatically.
 * Schedule: every Monday at 06:00 London time. Vercel Cron runs in UTC, so vercel.json calls
 * this at 05:00 UTC (06:00 in British Summer Time) and 06:00 UTC (06:00 in winter) with
 * ?scheduled=1; only the call that lands in the 06:00 London hour sends. Run by hand without
 * ?scheduled=1 to send straight away.
 * Recipient: ANALYTICS_REPORT_TO, else ENQUIRY_NOTIFY_EMAIL, else contact@nordrperformance.com.
 * Needs supabase/migrations/007_site_analytics.sql.
 */

const crypto = require('crypto');
const services = require('../../lib/enquiry-services');
const { buildReport, lastFullWeek, isMondaySixLondon } = require('../../lib/analytics-report');
const digest = require('../../lib/pipeline-digest');

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function authorised(req) {
  const secret = services.env('CRON_SECRET');
  if (!secret) return false;
  const given = Buffer.from(String(req.headers.authorization || ''));
  const expected = Buffer.from('Bearer ' + secret);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

function recipients() {
  const raw = services.env('ANALYTICS_REPORT_TO') || services.env('ENQUIRY_NOTIFY_EMAIL') || 'contact@nordrperformance.com';
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

async function summary(db, from, to) {
  const r = await services.supabaseFetch(db, '/rest/v1/rpc/site_analytics_summary', {
    method: 'POST',
    body: { p_from: from.toISOString(), p_to: to.toISOString() },
    timeout: 15000
  });
  if (!r.ok) throw new Error('site_analytics_summary failed: HTTP ' + r.status + ' ' + String(r.text).slice(0, 200));
  return r.data || {};
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') { json(res, 405, { ok: false, error: 'Method not allowed.' }); return; }
  if (!authorised(req)) { json(res, 401, { ok: false, error: 'Unauthorised.' }); return; }

  const now = new Date();
  const url = new URL(req.url || '/', 'https://nordrperformance.com');
  if (url.searchParams.get('scheduled') === '1' && !isMondaySixLondon(now)) {
    json(res, 200, { ok: true, skipped: 'Not 06:00 on Monday in London; the other scheduled run sends.' });
    return;
  }

  const db = services.supabaseConfig();
  if (!db) { json(res, 503, { ok: false, error: 'Database is not configured.' }); return; }
  const mail = services.emailConfig();
  if (!mail) { json(res, 503, { ok: false, error: 'Email is not configured (RESEND_API_KEY).' }); return; }

  const { from, to, prevFrom } = lastFullWeek(now);

  let current;
  let previous;
  try {
    [current, previous] = await Promise.all([summary(db, from, to), summary(db, prevFrom, from)]);
  } catch (err) {
    json(res, 502, { ok: false, error: String(err.message || err).slice(0, 300) });
    return;
  }

  // Follow-ups (enquiries + Org System Check leads). Best effort: the website report still sends without it.
  let followUps = null;
  try {
    const rows = await digest.loadPipeline(services, db);
    if (rows) followUps = digest.renderDigest(digest.buildDigest(rows, now));
  } catch (err) {
    console.error('weekly report: follow-ups section skipped', String(err && err.message || err));
  }

  const report = buildReport(current, previous, { from, to }, followUps);
  const sent = await services.sendEmail(mail, {
    to: recipients(),
    replyTo: mail.ackReplyTo,
    subject: report.subject,
    html: report.html,
    text: report.text,
    idempotencyKey: 'nordr-weekly-report-' + to.toISOString().slice(0, 10) + (url.searchParams.get('scheduled') === '1' ? '' : '-manual-' + now.toISOString().slice(0, 16))
  });
  if (!sent.ok) { json(res, 502, { ok: false, error: sent.error }); return; }
  json(res, 200, { ok: true, email_id: sent.id, week_from: from.toISOString(), week_to: to.toISOString(), visits: current.visits || 0, page_views: current.page_views || 0, follow_ups: followUps ? true : false });
};
