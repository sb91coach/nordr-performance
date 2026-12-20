'use strict';

/**
 * Network services for the Performance Enquiry system:
 *   - Supabase (PostgREST, service role, server-side only)
 *   - Transactional email (Resend HTTP API)
 *   - NORDR NEXUS outbound webhook (optional, off until configured)
 *
 * Every credential is read from environment variables on the server. Nothing
 * here is ever sent to the browser.
 */

const crypto = require('crypto');
const enquiry = require('./performance-enquiry');
const analysis = require('./enquiry-analysis');

const DEFAULT_NOTIFY_TO = 'contact@nordrperformance.com';
const DEFAULT_FROM = 'NORDR Performance <enquiries@nordrperformance.com>';
const MAX_ATTEMPTS = 6;

function env(name) {
  return String(process.env[name] || '').trim().replace(/^["']+|["']+$/g, '');
}

// ------------------------------------------------------------------ Supabase

function supabaseConfig() {
  const url = env('SUPABASE_URL');
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return null;
  try {
    return { base: new URL(url).origin, key: key };
  } catch (e) {
    return null;
  }
}

async function supabaseFetch(cfg, path, options) {
  options = options || {};
  const res = await fetch(cfg.base + path, {
    method: options.method || 'GET',
    headers: Object.assign({
      apikey: cfg.key,
      Authorization: 'Bearer ' + cfg.key,
      'Content-Type': 'application/json'
    }, options.headers || {}),
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(options.timeout || 8000)
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
  return { ok: res.ok, status: res.status, data: data, text: text };
}

async function createEnquiryRecord(cfg, record, maxPerHour) {
  return supabaseFetch(cfg, '/rest/v1/rpc/create_performance_enquiry', {
    method: 'POST',
    body: { payload: record, max_per_hour: maxPerHour }
  });
}

async function getEnquiry(cfg, id) {
  const r = await supabaseFetch(cfg, '/rest/v1/performance_enquiries?id=eq.' + encodeURIComponent(id) + '&select=*');
  return r.ok && Array.isArray(r.data) && r.data[0] ? r.data[0] : null;
}

async function updateEnquiry(cfg, id, patch) {
  return supabaseFetch(cfg, '/rest/v1/performance_enquiries?id=eq.' + encodeURIComponent(id), {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: patch
  });
}

/**
 * Enquiries with an email, analysis or NEXUS delivery still outstanding.
 * Falls back to the pre-analysis filter if migration 008 has not been run yet.
 */
async function listUndelivered(cfg, limit) {
  const base = 'notification_status.in.(pending,failed),acknowledgement_status.in.(pending,failed),nexus_sync_status.in.(pending,failed)';
  const older = 'created_at=lt.' + encodeURIComponent(new Date(Date.now() - 60 * 1000).toISOString());
  const query = (filter) => supabaseFetch(cfg, '/rest/v1/performance_enquiries?or=(' + filter + ')&' + older +
    '&status=neq.spam&order=created_at.asc&limit=' + (limit || 20) + '&select=*');
  let r = await query(base + ',analysis_status.in.(pending,failed)');
  if (!r.ok && r.status === 400) r = await query(base);
  return r.ok && Array.isArray(r.data) ? r.data : null;
}

/** Enquiries created after `since`, oldest first, excluding spam (for NEXUS pull). */
async function supabaseFetchExport(cfg, since, limit) {
  const r = await supabaseFetch(cfg, '/rest/v1/performance_enquiries?created_at=gt.' + encodeURIComponent(since) +
    '&status=neq.spam&order=created_at.asc&limit=' + limit + '&select=*');
  return r.ok && Array.isArray(r.data) ? r.data : null;
}

// --------------------------------------------------------------------- Email

function emailConfig() {
  const key = env('RESEND_API_KEY');
  if (!key) return null;
  return {
    key: key,
    from: env('ENQUIRY_FROM_EMAIL') || DEFAULT_FROM,
    notifyTo: (env('ENQUIRY_NOTIFY_EMAIL') || DEFAULT_NOTIFY_TO).split(',').map((s) => s.trim()).filter(Boolean),
    ackReplyTo: env('ENQUIRY_REPLY_TO_EMAIL') || (env('ENQUIRY_NOTIFY_EMAIL') || DEFAULT_NOTIFY_TO).split(',')[0].trim()
  };
}

/** Send one email through Resend. Idempotency key stops double sends on retry. */
async function sendEmail(cfg, msg) {
  try {
    const res = await fetch(env('RESEND_API_URL') || 'https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + cfg.key,
        'Content-Type': 'application/json',
        'Idempotency-Key': msg.idempotencyKey
      },
      body: JSON.stringify({
        from: cfg.from,
        to: msg.to,
        reply_to: msg.replyTo,
        bcc: msg.bcc && msg.bcc.length ? msg.bcc : undefined,
        subject: msg.subject,
        html: msg.html,
        text: msg.text
      }),
      signal: AbortSignal.timeout(10000)
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch (e) { data = null; }
    if (!res.ok) {
      return { ok: false, error: 'HTTP ' + res.status + ': ' + String((data && (data.message || data.name)) || text).slice(0, 300) };
    }
    return { ok: true, id: data && data.id ? data.id : null };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err).slice(0, 300) };
  }
}

// ---------------------------------------------------------------- NEXUS hook

function nexusConfig() {
  const url = env('NEXUS_ENQUIRY_WEBHOOK_URL');
  const secret = env('NEXUS_ENQUIRY_WEBHOOK_SECRET');
  if (!url || !secret) return null;
  return { url: url, secret: secret };
}

function signNexus(secret, timestamp, body) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(timestamp + '.' + body).digest('hex');
}

async function sendToNexus(cfg, payload) {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-NORDR-Event': 'performance_enquiry.created',
        'X-NORDR-Timestamp': ts,
        'X-NORDR-Signature': signNexus(cfg.secret, ts, body),
        'Idempotency-Key': payload.reference
      },
      body: body,
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) return { ok: false, error: 'HTTP ' + res.status };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err).slice(0, 300) };
  }
}

// ------------------------------------------------------------------ Delivery

/**
 * Send whatever is still outstanding for one stored enquiry row: the business
 * notification, the respondent acknowledgement and the NEXUS webhook. Updates
 * the row with each result when a database is available. Returns the patch.
 */
async function deliver(row, opts) {
  opts = opts || {};
  const db = opts.db === undefined ? supabaseConfig() : opts.db;
  const mail = opts.mail === undefined ? emailConfig() : opts.mail;
  const nexus = opts.nexus === undefined ? nexusConfig() : opts.nexus;
  const now = new Date().toISOString();
  const patch = {};

  const needs = (status, attempts) => (status === 'pending' || status === 'failed' || status === 'not_configured') && (attempts || 0) < MAX_ATTEMPTS;

  if (needs(row.notification_status, row.notification_attempts)) {
    if (!mail) {
      patch.notification_status = 'not_configured';
    } else {
      const m = enquiry.renderBusinessEmail(row);
      const r = await sendEmail(mail, {
        to: mail.notifyTo, replyTo: row.email, subject: m.subject, html: m.html, text: m.text,
        idempotencyKey: (row.idempotency_key || row.reference) + '-notify'
      });
      patch.notification_attempts = (row.notification_attempts || 0) + 1;
      patch.notification_status = r.ok ? 'sent' : 'failed';
      patch.notification_last_error = r.ok ? null : r.error;
      if (r.ok) { patch.notification_sent_at = now; patch.notification_message_id = r.id; }
    }
  }

  if (needs(row.acknowledgement_status, row.acknowledgement_attempts)) {
    if (!mail) {
      patch.acknowledgement_status = 'not_configured';
    } else {
      const m = enquiry.renderAcknowledgementEmail(row);
      const r = await sendEmail(mail, {
        to: [row.email], replyTo: mail.ackReplyTo, subject: m.subject, html: m.html, text: m.text,
        idempotencyKey: (row.idempotency_key || row.reference) + '-ack'
      });
      patch.acknowledgement_attempts = (row.acknowledgement_attempts || 0) + 1;
      patch.acknowledgement_status = r.ok ? 'sent' : 'failed';
      patch.acknowledgement_last_error = r.ok ? null : r.error;
      if (r.ok) { patch.acknowledgement_sent_at = now; patch.acknowledgement_message_id = r.id; }
    }
  }

  if (nexus && needs(row.nexus_sync_status === 'not_configured' ? 'pending' : row.nexus_sync_status, row.nexus_attempts)) {
    const merged = Object.assign({}, row, patch);
    const r = await sendToNexus(nexus, enquiry.nexusPayload(merged));
    patch.nexus_attempts = (row.nexus_attempts || 0) + 1;
    patch.nexus_sync_status = r.ok ? 'sent' : 'failed';
    patch.nexus_last_error = r.ok ? null : r.error;
    if (r.ok) patch.nexus_synced_at = now;
  }

  if (db && row.id && Object.keys(patch).length) {
    const u = await updateEnquiry(db, row.id, patch);
    if (!u.ok) console.error('performance_enquiry delivery status update failed', { status: u.status, ref: row.reference });
  }
  return patch;
}

/**
 * Send the internal enquiry analysis email to the NORDR inbox (never to the
 * respondent). Runs after deliver(), usually in the background once the
 * respondent has had their confirmation. Reuses a stored analysis on retry so
 * the AI is only asked once per enquiry.
 *
 * Rows read from a database that has not had migration 008 have no
 * analysis_status column; those are skipped so nothing is sent twice.
 */
async function deliverAnalysis(row, opts) {
  opts = opts || {};
  if (analysis.analysisMode() === 'off') return {};
  if (!('analysis_status' in row)) return {};
  const status = row.analysis_status;
  if (!(status === 'pending' || status === 'failed' || status === 'not_configured') || (row.analysis_attempts || 0) >= MAX_ATTEMPTS) return {};
  const db = opts.db === undefined ? supabaseConfig() : opts.db;
  const mail = opts.mail === undefined ? emailConfig() : opts.mail;
  const patch = {};

  if (!mail) {
    patch.analysis_status = 'not_configured';
  } else {
    const an = row.analysis && row.analysis.headline ? row.analysis : await analysis.analyseEnquiry(row);
    patch.analysis = an;
    patch.analysis_source = an.source;
    const m = analysis.renderAnalysisEmail(row, an);
    const r = await sendEmail(mail, {
      to: mail.notifyTo, subject: m.subject, html: m.html, text: m.text,
      idempotencyKey: (row.idempotency_key || row.reference) + '-analysis'
    });
    patch.analysis_attempts = (row.analysis_attempts || 0) + 1;
    patch.analysis_status = r.ok ? 'sent' : 'failed';
    patch.analysis_last_error = r.ok ? null : r.error;
    if (r.ok) { patch.analysis_sent_at = new Date().toISOString(); patch.analysis_message_id = r.id; }
  }

  if (db && row.id) {
    const u = await updateEnquiry(db, row.id, patch);
    if (!u.ok) console.error('performance_enquiry analysis status update failed (has migration 008 been run?)', { status: u.status, ref: row.reference });
  }
  return patch;
}

module.exports = {
  env,
  supabaseConfig,
  supabaseFetch,
  emailConfig,
  nexusConfig,
  createEnquiryRecord,
  getEnquiry,
  updateEnquiry,
  listUndelivered,
  supabaseFetchExport,
  sendEmail,
  sendToNexus,
  signNexus,
  deliver,
  deliverAnalysis,
  MAX_ATTEMPTS
};
