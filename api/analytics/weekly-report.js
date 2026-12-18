'use strict';

/**
 * GET|POST /api/analytics/weekly-report
 *
 * Emails a summary of the last 7 days of website traffic (page views, sources, pages,
 * book and Payhip clicks, enquiry and System Check starts and submissions) through Resend.
 *
 * Auth: Authorization: Bearer <CRON_SECRET>. Vercel Cron sends it automatically.
 * Scheduled for Monday mornings in vercel.json; can also be run by hand.
 * Recipient: ANALYTICS_REPORT_TO, else ENQUIRY_NOTIFY_EMAIL, else contact@nordrperformance.com.
 * Needs supabase/migrations/007_site_analytics.sql.
 */

const crypto = require('crypto');
const services = require('../../lib/enquiry-services');
const { buildReport } = require('../../lib/analytics-report');

const DAY = 24 * 60 * 60 * 1000;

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

  const db = services.supabaseConfig();
  if (!db) { json(res, 503, { ok: false, error: 'Database is not configured.' }); return; }
  const mail = services.emailConfig();
  if (!mail) { json(res, 503, { ok: false, error: 'Email is not configured (RESEND_API_KEY).' }); return; }

  const to = new Date(Math.floor(Date.now() / (60 * 60 * 1000)) * 60 * 60 * 1000);
  const from = new Date(to.getTime() - 7 * DAY);
  const prevFrom = new Date(from.getTime() - 7 * DAY);

  let current;
  let previous;
  try {
    [current, previous] = await Promise.all([summary(db, from, to), summary(db, prevFrom, from)]);
  } catch (err) {
    json(res, 502, { ok: false, error: String(err.message || err).slice(0, 300) });
    return;
  }

  const report = buildReport(current, previous, { from, to });
  const sent = await services.sendEmail(mail, {
    to: recipients(),
    replyTo: mail.ackReplyTo,
    subject: report.subject,
    html: report.html,
    text: report.text,
    idempotencyKey: 'nordr-weekly-report-' + to.toISOString().slice(0, 13)
  });
  if (!sent.ok) { json(res, 502, { ok: false, error: sent.error }); return; }
  json(res, 200, { ok: true, email_id: sent.id, page_views: current.page_views || 0 });
};
