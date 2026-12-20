'use strict';

/**
 * POST /api/admin/enquiry-actions
 *
 * Follow-up tools for /admin/enquiries. Signed-in NORDR admins only: the
 * browser sends its Supabase session token, and this checks it with Supabase
 * Auth and the admin_users table before doing anything.
 *
 * Body: { action, id, ... }
 *   prepare            -> quick review, call request draft, saved report, email history
 *   build_report       -> { focus? } drafts a report (Claude or rules) and saves it as a draft
 *   save_report        -> { report } saves an edited draft
 *   send_call_request  -> { subject, body } emails the enquirer, copy to the NORDR inbox
 *   send_report        -> { report } emails the report to the enquirer, copy to the NORDR inbox
 *   preview            -> { kind: 'report'|'call_request', ... } the email as it will look
 *
 * Nothing is sent to an enquirer unless the admin pressed Send for that email.
 * Needs migration 012 (report columns + enquiry_emails).
 */

const crypto = require('crypto');
const services = require('../../lib/enquiry-services');
const reports = require('../../lib/enquiry-reports');

const MAX_BODY_BYTES = 128 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRE_CONTACT = ['new', 'in_review'];

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

function readBody(req) {
  if (req.body != null && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return Promise.resolve(req.body);
  if (typeof req.body === 'string') {
    try { return Promise.resolve(JSON.parse(req.body)); } catch (e) { return Promise.reject(new Error('bad json')); }
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}

/** Returns the admin's user id, or null. */
async function adminUser(db, req) {
  const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
  if (!m) return null;
  try {
    const res = await fetch(db.base + '/auth/v1/user', {
      headers: { apikey: db.key, Authorization: 'Bearer ' + m[1].trim() },
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) return null;
    const user = await res.json().catch(() => null);
    if (!user || !UUID_RE.test(String(user.id || ''))) return null;
    const r = await services.supabaseFetch(db, '/rest/v1/admin_users?user_id=eq.' + user.id + '&select=user_id');
    return r.ok && Array.isArray(r.data) && r.data.length ? user.id : null;
  } catch (e) {
    return null;
  }
}

async function history(db, id) {
  const r = await services.supabaseFetch(db, '/rest/v1/enquiry_emails?enquiry_id=eq.' + id +
    '&order=sent_at.desc&limit=50&select=id,kind,to_email,subject,sent_at');
  return r.ok && Array.isArray(r.data) ? r.data : [];
}

function str(v, max) { return String(v == null ? '' : v).replace(/\r\n/g, '\n').trim().slice(0, max); }

function idemKey(parts) {
  return 'nordr-admin-' + crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 40);
}

async function sendToEnquirer(db, row, userId, kind, msg) {
  const mail = services.emailConfig();
  if (!mail) return { status: 503, body: { ok: false, error: 'Email is not configured on the server (RESEND_API_KEY).' } };
  const sent = await services.sendEmail(mail, {
    to: [row.email],
    bcc: mail.notifyTo,
    replyTo: mail.ackReplyTo,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    idempotencyKey: idemKey([row.id, kind, msg.subject, msg.text])
  });
  if (!sent.ok) return { status: 502, body: { ok: false, error: 'The email did not send: ' + sent.error } };

  const now = new Date().toISOString();
  await services.supabaseFetch(db, '/rest/v1/enquiry_emails', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: { enquiry_id: row.id, kind: kind, to_email: row.email, subject: msg.subject, body_text: msg.text.slice(0, 50000), resend_id: sent.id, sent_by: userId }
  });
  const patch = { last_contacted_at: now };
  if (PRE_CONTACT.includes(row.status || 'new')) patch.status = 'contacted';
  if (kind === 'call_request') patch.call_request_sent_at = now;
  if (kind === 'report') Object.assign(patch, { report_status: 'sent', report_sent_at: now, report: msg.report, report_updated_at: now });
  await services.updateEnquiry(db, row.id, patch);
  return { status: 200, body: { ok: true, sent_at: now, to: row.email, patch: patch } };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { json(res, 405, { ok: false, error: 'Method not allowed.' }); return; }

  const db = services.supabaseConfig();
  if (!db) { json(res, 503, { ok: false, error: 'Database is not configured.' }); return; }

  const userId = await adminUser(db, req);
  if (!userId) { json(res, 401, { ok: false, error: 'Please sign in to the admin again.' }); return; }

  let body;
  try { body = await readBody(req); } catch (e) { json(res, 400, { ok: false, error: 'Malformed request.' }); return; }

  const id = String(body.id || '');
  if (!UUID_RE.test(id)) { json(res, 400, { ok: false, error: 'Unknown enquiry.' }); return; }
  const row = await services.getEnquiry(db, id);
  if (!row) { json(res, 404, { ok: false, error: 'Enquiry not found.' }); return; }

  const action = String(body.action || '');

  if (action === 'prepare') {
    json(res, 200, {
      ok: true,
      review: reports.quickReview(row),
      call_request: reports.callRequestDraft(row),
      report: row.report || null,
      report_status: row.report_status || 'none',
      report_sent_at: row.report_sent_at || null,
      history: await history(db, id)
    });
    return;
  }

  if (action === 'build_report') {
    const report = await reports.buildReport(row, { focus: str(body.focus, 1000) });
    const now = new Date().toISOString();
    const saved = await services.updateEnquiry(db, id, { report: report, report_status: 'draft', report_updated_at: now });
    json(res, 200, { ok: true, report: report, report_status: 'draft', saved: saved.ok, warning: saved.ok ? undefined : 'Built, but not saved. Check migration 012 has been run.' });
    return;
  }

  if (action === 'save_report') {
    const report = reports.sanitiseReport(body.report, row);
    if (!report) { json(res, 400, { ok: false, error: 'The report needs at least one section with a heading and text.' }); return; }
    const saved = await services.updateEnquiry(db, id, { report: report, report_status: 'draft', report_updated_at: new Date().toISOString() });
    if (!saved.ok) { json(res, 502, { ok: false, error: 'Could not save. Check migration 012 has been run.' }); return; }
    json(res, 200, { ok: true, report: report, report_status: 'draft' });
    return;
  }

  if (action === 'preview') {
    let msg;
    if (body.kind === 'report') {
      const report = reports.sanitiseReport(body.report, row);
      if (!report) { json(res, 400, { ok: false, error: 'The report needs at least one section with a heading and text.' }); return; }
      msg = reports.renderReportEmail(row, report);
    } else {
      msg = reports.renderCallRequestEmail(row, str(body.subject, 200) || '(no subject)', str(body.body, 8000));
    }
    json(res, 200, { ok: true, subject: msg.subject, html: msg.html, to: row.email });
    return;
  }

  if (action === 'send_call_request') {
    const subject = str(body.subject, 200);
    const text = str(body.body, 8000);
    if (!subject || text.length < 20) { json(res, 400, { ok: false, error: 'Add a subject and a message first.' }); return; }
    const msg = reports.renderCallRequestEmail(row, subject, text);
    const out = await sendToEnquirer(db, row, userId, 'call_request', msg);
    json(res, out.status, out.body);
    return;
  }

  if (action === 'send_report') {
    const report = reports.sanitiseReport(body.report, row);
    if (!report) { json(res, 400, { ok: false, error: 'The report needs at least one section with a heading and text.' }); return; }
    const msg = Object.assign(reports.renderReportEmail(row, report), { report: report });
    const out = await sendToEnquirer(db, row, userId, 'report', msg);
    json(res, out.status, out.body);
    return;
  }

  json(res, 400, { ok: false, error: 'Unknown action.' });
};
