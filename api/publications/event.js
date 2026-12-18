'use strict';

/**
 * POST /api/publications/event
 *
 * Receives anonymous, cookieless publication events from assets/publications.js
 * and stores them in public.publication_events for NORDR NEXUS reporting.
 *
 * Off by default. Stores nothing unless PUBLICATION_EVENTS_ENABLED=true and the
 * Supabase migration 006_publications.sql has been run. No IP address, user agent
 * or visitor identifier is stored. Purchase clicks are stored as intent, never as sales.
 */

const https = require('https');

const MAX_BODY_BYTES = 4 * 1024;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 60;
const ALLOWED_EVENTS = new Set([
  'publication_view',
  'publication_card_click',
  'publication_feature_click',
  'explore_click',
  'chapter_expand',
  'quote_navigate',
  'figure_view',
  'figure_zoom',
  'preview_open',
  'preview_page',
  'preview_end',
  'purchase_click',
  'outbound_payhip',
  'coaching_enquiry_click',
  'consultancy_enquiry_click',
  'linkedin_click'
]);

/** @type {Map<string, number[]>} */
const buckets = new Map();

function clip(value, max) {
  if (value == null) return null;
  const s = String(value).trim();
  return s ? s.slice(0, max) : null;
}

function rateLimited(key) {
  const now = Date.now();
  const arr = (buckets.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS);
  arr.push(now);
  buckets.set(key, arr);
  return arr.length > RATE_MAX;
}

function readBody(req) {
  if (req.body != null && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return Promise.resolve(req.body);
  if (typeof req.body === 'string') {
    try { return Promise.resolve(JSON.parse(req.body)); } catch (e) { return Promise.resolve(null); }
  }
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) { resolve(null); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')); } catch (e) { resolve(null); }
    });
    req.on('error', () => resolve(null));
  });
}

/** Turn a client event into the row we store. Returns null if the event is not allowed. */
function toRow(input) {
  if (!input || typeof input !== 'object') return null;
  const event = clip(input.event, 64);
  if (!event || !ALLOWED_EVENTS.has(event)) return null;
  const campaign = input.campaign && typeof input.campaign === 'object' ? input.campaign : {};
  const props = input.props && typeof input.props === 'object' ? input.props : {};
  let outboundHost = null;
  if (props.href) {
    try { outboundHost = new URL(String(props.href)).hostname; } catch (e) { outboundHost = null; }
  }
  return {
    event_name: event,
    publication_id: clip(input.publication_id, 32),
    publication_slug: clip(input.publication_slug, 80),
    path: clip(input.path, 200),
    referrer_host: clip(input.referrer_host, 120),
    utm_source: clip(campaign.utm_source, 100),
    utm_medium: clip(campaign.utm_medium, 100),
    utm_campaign: clip(campaign.utm_campaign, 100),
    utm_content: clip(campaign.utm_content, 100),
    ref: clip(campaign.ref, 100),
    label: clip(props.label, 80),
    placement: clip(props.placement, 40),
    outbound_host: outboundHost,
    embedded_checkout: props.embedded === true
  };
}

function insert(row) {
  const base = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const body = JSON.stringify(row);
  const u = new URL(base + '/rest/v1/publication_events');
  return new Promise((resolve) => {
    const req = https.request({
      hostname: u.hostname,
      path: u.pathname,
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
        'Content-Length': Buffer.byteLength(body)
      }
    }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode >= 200 && res.statusCode < 300)); });
    req.on('error', () => resolve(false));
    req.setTimeout(4000, () => { req.destroy(); resolve(false); });
    req.write(body);
    req.end();
  });
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

async function handler(req, res) {
  if (req.method !== 'POST') { send(res, 405, { ok: false }); return; }

  const forwarded = req.headers['x-forwarded-for'];
  const ip = typeof forwarded === 'string' && forwarded ? forwarded.split(',')[0].trim() : 'unknown';
  if (rateLimited(ip)) { send(res, 429, { ok: false }); return; }

  const row = toRow(await readBody(req));
  if (!row) { send(res, 400, { ok: false, error: 'Unknown event.' }); return; }

  if (process.env.PUBLICATION_EVENTS_ENABLED !== 'true' || !process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    send(res, 202, { ok: true, stored: false });
    return;
  }
  const stored = await insert(row);
  send(res, stored ? 201 : 202, { ok: true, stored });
}

module.exports = handler;
module.exports.toRow = toRow;
module.exports.ALLOWED_EVENTS = ALLOWED_EVENTS;
