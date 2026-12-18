'use strict';

/**
 * POST /api/performance-enquiry/submit
 *
 * 1. Origin, size, honeypot, timing and rate-limit checks.
 * 2. Full server-side validation against the shared questionnaire definition.
 * 3. Store in Supabase BEFORE any email (duplicate-safe via idempotency key).
 * 4. Send the business notification + respondent acknowledgement, record status.
 * 5. After replying, send the internal enquiry analysis email in the background
 *    (Claude when ANTHROPIC_API_KEY is set, otherwise rule-based).
 * 6. Only report success once the enquiry is safely stored (or, if the database
 *    is unavailable, once the business notification has been accepted).
 */

const enquiry = require('../../lib/performance-enquiry');
const services = require('../../lib/enquiry-services');
const { waitUntil } = require('@vercel/functions');

const MAX_BODY_BYTES = 64 * 1024;
const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_MAX = 8;
const DB_MAX_PER_HOUR = 5;
const GENERIC_ERROR = "We couldn't submit your enquiry just now. Your answers are still saved in this browser, so please try again in a moment. If the problem continues, email contact@nordrperformance.com.";

/** @type {Map<string, number[]>} Best-effort per-instance limiter; the database enforces the real limit. */
const buckets = new Map();

function clientIp(req) {
  const f = req.headers['x-forwarded-for'];
  if (typeof f === 'string' && f.length) return f.split(',')[0].trim();
  return req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '';
}

function limited(key) {
  const now = Date.now();
  const arr = (buckets.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (arr.length >= RATE_MAX) { buckets.set(key, arr); return true; }
  arr.push(now);
  buckets.set(key, arr);
  if (buckets.size > 5000) buckets.clear();
  return false;
}

function allowedOrigin(origin) {
  const list = [
    'https://nordrperformance.com',
    'https://www.nordrperformance.com',
    'http://localhost:3000',
    'http://127.0.0.1:3000'
  ].concat(services.env('ALLOWED_ORIGINS').split(',').map((s) => s.trim()).filter(Boolean));
  if (!origin) return true;
  if (list.includes(origin)) return true;
  // Vercel preview deployments of this project
  return /^https:\/\/nordr-performance[a-z0-9-]*\.vercel\.app$/i.test(origin);
}

function readBody(req) {
  if (req.body != null && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return Promise.resolve(req.body);
  if (typeof req.body === 'string') {
    if (req.body.length > MAX_BODY_BYTES) return Promise.reject(Object.assign(new Error('too large'), { statusCode: 413 }));
    try { return Promise.resolve(JSON.parse(req.body)); } catch (e) { return Promise.reject(Object.assign(new Error('bad json'), { statusCode: 400 })); }
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) { reject(Object.assign(new Error('too large'), { statusCode: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(Object.assign(new Error('bad json'), { statusCode: 400 })); }
    });
    req.on('error', reject);
  });
}

/**
 * Keep the function alive for work that runs after the response is sent
 * (Vercel waitUntil). Outside Vercel the promise simply runs to completion.
 */
function inBackground(promise) {
  const p = promise.catch((e) => console.error('performance_enquiry background task failed', e && e.message));
  try { waitUntil(p); } catch (e) { /* not on Vercel */ }
  return p;
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

async function handler(req, res) {
  const origin = req.headers.origin || '';
  if (origin && allowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }
  if (req.method !== 'POST') { json(res, 405, { ok: false, error: 'Method not allowed.' }); return; }
  if (origin && !allowedOrigin(origin)) { json(res, 403, { ok: false, error: 'Forbidden.' }); return; }
  const ctype = String(req.headers['content-type'] || '');
  if (!/application\/json/i.test(ctype)) { json(res, 415, { ok: false, error: 'Unsupported content type.' }); return; }

  const ip = clientIp(req);
  if (limited(ip || 'unknown')) {
    json(res, 429, { ok: false, error: 'Too many submissions from this connection. Please wait a little and try again.' });
    return;
  }

  let body;
  try {
    body = await readBody(req);
  } catch (err) {
    json(res, err.statusCode === 413 ? 413 : 400, { ok: false, error: err.statusCode === 413 ? 'Your enquiry is too long to submit.' : 'Malformed submission.' });
    return;
  }

  const v = enquiry.validateSubmission(body);
  if (!v.ok) {
    if (v.spam) console.warn('performance_enquiry rejected as likely spam');
    json(res, v.spam ? 400 : 422, { ok: false, error: v.error, field: v.field || null });
    return;
  }

  const salt = services.env('ENQUIRY_IP_SALT') || services.env('SUPABASE_SERVICE_ROLE_KEY').slice(-16);
  const submittedAt = new Date();
  const record = enquiry.buildRecord(v.value, {
    reference: enquiry.generateReference(v.value.type, submittedAt),
    submittedAt: submittedAt.toISOString(),
    ipHash: enquiry.hashIp(ip, salt)
  });
  if (services.nexusConfig()) record.nexus_sync_status = 'pending';

  const db = services.supabaseConfig();
  const mail = services.emailConfig();

  // ---- 1. Store first.
  if (db) {
    let stored = null;
    for (let attempt = 0; attempt < 2 && !stored; attempt++) {
      let r;
      try {
        r = await services.createEnquiryRecord(db, record, DB_MAX_PER_HOUR);
      } catch (e) {
        r = { ok: false, status: 0, text: String(e && e.message) };
      }
      if (r.ok && r.data) { stored = r.data; break; }
      // Reference collision (astronomically rare): regenerate and retry once.
      if (/performance_enquiries_reference_key/.test(r.text || '')) {
        record.reference = enquiry.generateReference(v.value.type, submittedAt);
        continue;
      }
      console.error('create_performance_enquiry failed', { status: r.status, body: String(r.text || '').slice(0, 300) });
      break;
    }

    if (stored && stored.rate_limited) {
      json(res, 429, { ok: false, error: 'We have received several enquiries from this connection recently. Please try again later or email contact@nordrperformance.com.' });
      return;
    }

    if (stored && stored.id) {
      if (!stored.duplicate) {
        const row = Object.assign({}, record, {
          id: stored.id,
          reference: stored.reference,
          notification_status: 'pending',
          acknowledgement_status: 'pending',
          notification_attempts: 0,
          acknowledgement_attempts: 0,
          nexus_attempts: 0,
          analysis_status: 'pending',
          analysis_attempts: 0
        });
        try {
          await services.deliver(row, { db: db, mail: mail });
        } catch (e) {
          // Stored safely; the retry job will pick this up.
          console.error('performance_enquiry delivery error', e && e.message);
        }
        json(res, 200, { ok: true, reference: stored.reference, type: v.value.type, duplicate: false });
        inBackground(services.deliverAnalysis(row, { db: db, mail: mail }));
        return;
      }
      json(res, 200, { ok: true, reference: stored.reference, type: v.value.type, duplicate: true });
      return;
    }
    // Database failed: fall through to email-only so the enquiry is not lost.
  }

  // ---- 2. No database available: the business email is the record of receipt.
  if (!mail) {
    console.error('performance_enquiry: neither database nor email is configured');
    json(res, 503, { ok: false, error: GENERIC_ERROR });
    return;
  }
  const emailOnly = Object.assign({}, record, {
    notification_status: 'pending', acknowledgement_status: 'pending', nexus_sync_status: 'not_configured',
    analysis_status: 'pending', analysis_attempts: 0
  });
  const patch = await services.deliver(emailOnly, { db: null, mail: mail, nexus: null });
  if (patch.notification_status === 'sent') {
    console.warn('performance_enquiry delivered by email only (database unavailable)', record.reference);
    json(res, 200, { ok: true, reference: record.reference, type: v.value.type, duplicate: false });
    inBackground(services.deliverAnalysis(emailOnly, { db: null, mail: mail }));
    return;
  }
  json(res, 502, { ok: false, error: GENERIC_ERROR });
}

module.exports = handler;
module.exports._test = { allowedOrigin: allowedOrigin, buckets: buckets };
