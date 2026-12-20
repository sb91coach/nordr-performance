'use strict';

/**
 * GET|POST /api/performance-enquiry/follow-ups
 *
 * Daily follow-up reminder. Emails the NORDR inbox the enquiries that need
 * action today (see assets/enquiry-pipeline.js for the rules). Sends nothing
 * when nothing is due.
 *
 * Auth: Authorization: Bearer <CRON_SECRET> (Vercel Cron adds it).
 * ?dry=1 returns what would be sent without sending.
 */

const crypto = require('crypto');
const services = require('../../lib/enquiry-services');
const followups = require('../../lib/enquiry-followups');

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function authorised(req) {
  const secret = services.env('CRON_SECRET');
  if (!secret) return false;
  const a = Buffer.from(String(req.headers.authorization || ''));
  const b = Buffer.from('Bearer ' + secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const OPEN = 'status=in.(new,in_review,contacted,discovery_booked,proposal_sent)';
const FIELDS = 'id,reference,enquiry_type,status,full_name,first_name,email,phone,organisation,preferred_contact_method,created_at,system_check_submission_id';

async function listOpen(db) {
  // Full pipeline fields need migration 009; fall back to the basics without it.
  let r = await services.supabaseFetch(db, '/rest/v1/performance_enquiries?' + OPEN +
    '&order=created_at.asc&limit=200&select=' + FIELDS + ',next_action,follow_up_date,status_changed_at');
  if (!r.ok && r.status === 400) {
    r = await services.supabaseFetch(db, '/rest/v1/performance_enquiries?' + OPEN + '&order=created_at.asc&limit=200&select=' + FIELDS);
  }
  return r.ok && Array.isArray(r.data) ? r.data : null;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') { json(res, 405, { ok: false, error: 'Method not allowed.' }); return; }
  if (!authorised(req)) { json(res, 401, { ok: false, error: 'Unauthorised.' }); return; }

  const db = services.supabaseConfig();
  if (!db) { json(res, 503, { ok: false, error: 'Database is not configured.' }); return; }

  const rows = await listOpen(db);
  if (!rows) { json(res, 502, { ok: false, error: 'Could not read enquiries.' }); return; }

  // Org System Check leads too (best effort: skipped if the read fails).
  const sc = await services.supabaseFetch(db, '/rest/v1/system_check_submissions?order=created_at.asc&limit=200' +
    '&select=id,created_at,contacts(first_name,last_name,work_email,organisation),consultancy_cases(engagement_status,next_action,follow_up_date,updated_at)');
  const all = rows.concat(sc.ok && Array.isArray(sc.data) ? followups.systemCheckRows(sc.data, rows) : []);

  const now = new Date();
  const due = followups.dueFollowUps(all, now);
  const summary = due.map((d) => ({ reference: d.row.reference, kind: d.kind }));
  if (!due.length) { json(res, 200, { ok: true, due: 0, sent: false }); return; }

  const dry = /^(1|true)$/.test(String((req.query && req.query.dry) || new URL(req.url, 'http://x').searchParams.get('dry') || ''));
  if (dry) { json(res, 200, { ok: true, due: due.length, sent: false, items: summary }); return; }

  const mail = services.emailConfig();
  if (!mail) { json(res, 503, { ok: false, error: 'Email is not configured.', due: due.length }); return; }

  const m = followups.renderReminderEmail(due, now);
  const sent = await services.sendEmail(mail, {
    to: mail.notifyTo,
    replyTo: mail.ackReplyTo,
    subject: m.subject,
    html: m.html,
    text: m.text,
    idempotencyKey: 'nordr-followups-' + now.toISOString().slice(0, 10)
  });
  json(res, sent.ok ? 200 : 502, { ok: sent.ok, due: due.length, sent: sent.ok, items: summary, error: sent.ok ? undefined : sent.error });
};
