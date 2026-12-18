'use strict';

/**
 * GET|POST /api/performance-enquiry/retry
 *
 * Re-attempts any enquiry email (business notification, acknowledgement or
 * internal analysis) or NEXUS webhook that is pending or failed, up to 6 attempts each.
 *
 * Auth: Authorization: Bearer <CRON_SECRET>. Vercel Cron sends this header
 * automatically when CRON_SECRET is set in the project's environment.
 * Scheduled daily in vercel.json; can also be called by hand.
 */

const crypto = require('crypto');
const services = require('../../lib/enquiry-services');

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function authorised(req) {
  const secret = services.env('CRON_SECRET');
  if (!secret) return false;
  const given = String(req.headers.authorization || '');
  const expected = 'Bearer ' + secret;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') { json(res, 405, { ok: false, error: 'Method not allowed.' }); return; }
  if (!authorised(req)) { json(res, 401, { ok: false, error: 'Unauthorised.' }); return; }

  const db = services.supabaseConfig();
  if (!db) { json(res, 503, { ok: false, error: 'Database is not configured.' }); return; }

  const rows = await services.listUndelivered(db, 20);
  if (!rows) { json(res, 502, { ok: false, error: 'Could not read pending enquiries.' }); return; }

  const results = [];
  for (const row of rows) {
    try {
      const patch = await services.deliver(row, { db: db });
      const ap = await services.deliverAnalysis(row, { db: db });
      results.push({ reference: row.reference, notification: patch.notification_status || row.notification_status, acknowledgement: patch.acknowledgement_status || row.acknowledgement_status, analysis: ap.analysis_status || row.analysis_status || null, nexus: patch.nexus_sync_status || row.nexus_sync_status });
    } catch (e) {
      results.push({ reference: row.reference, error: 'delivery error' });
    }
  }
  json(res, 200, { ok: true, processed: results.length, results: results });
};
