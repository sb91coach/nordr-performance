'use strict';

/**
 * GET /api/performance-enquiry/nexus-export?since=<ISO timestamp>&limit=<1-100>
 *
 * Pull endpoint for a future NORDR NEXUS integration. Returns enquiries in the
 * documented nordr.performance_enquiry v1.0 structure, oldest first.
 * Disabled (404) until NEXUS_ENQUIRY_EXPORT_TOKEN is set.
 *
 * Auth: Authorization: Bearer <NEXUS_ENQUIRY_EXPORT_TOKEN>
 * See docs/NEXUS_ENQUIRY_INTEGRATION.md.
 */

const crypto = require('crypto');
const services = require('../../lib/enquiry-services');
const enquiry = require('../../lib/performance-enquiry');

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

module.exports = async function handler(req, res) {
  const token = services.env('NEXUS_ENQUIRY_EXPORT_TOKEN');
  if (!token) { json(res, 404, { ok: false, error: 'Not enabled.' }); return; }
  if (req.method !== 'GET') { json(res, 405, { ok: false, error: 'Method not allowed.' }); return; }

  const a = Buffer.from(String(req.headers.authorization || ''));
  const b = Buffer.from('Bearer ' + token);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) { json(res, 401, { ok: false, error: 'Unauthorised.' }); return; }

  const db = services.supabaseConfig();
  if (!db) { json(res, 503, { ok: false, error: 'Database is not configured.' }); return; }

  const url = new URL(req.url, 'http://localhost');
  const sinceRaw = url.searchParams.get('since');
  const since = sinceRaw && !isNaN(Date.parse(sinceRaw)) ? new Date(sinceRaw).toISOString() : '1970-01-01T00:00:00.000Z';
  const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 1), 100);

  const r = await services.supabaseFetchExport(db, since, limit);
  if (!r) { json(res, 502, { ok: false, error: 'Could not read enquiries.' }); return; }
  const items = r.map(enquiry.nexusPayload);
  json(res, 200, {
    ok: true,
    schema: 'nordr.performance_enquiry',
    schema_version: '1.0',
    count: items.length,
    next_since: items.length ? r[r.length - 1].created_at : null,
    items: items
  });
};
