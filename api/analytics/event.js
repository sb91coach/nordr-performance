'use strict';

/**
 * POST /api/analytics/event
 *
 * Receives anonymous, cookieless website events from assets/analytics.js and stores
 * them in public.site_events (supabase/migrations/007_site_analytics.sql).
 *
 * On whenever Supabase is configured. Set ANALYTICS_DISABLED=true in Vercel to stop
 * storing. No IP address, user agent, cookie or visitor identifier is stored (the IP is
 * only held in memory for a short rate limit). Purchase clicks are intent, never sales.
 */

const services = require('../../lib/enquiry-services');

const MAX_BODY_BYTES = 4 * 1024;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 60;

const ALLOWED_EVENTS = new Set([
  'page_view',
  'page_engagement',
  'enquiry_start',
  'enquiry_link_click',
  'system_check_start',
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
const DEVICES = new Set(['mobile', 'tablet', 'desktop']);
const MAX_ENGAGED_MS = 30 * 60 * 1000;
const MAX_SECTIONS = 20;
// Columns added by migration 009. If it has not been run yet, rows are stored without them.
const ENGAGEMENT_COLUMNS = ['is_entry', 'engaged_ms', 'sections', 'scroll_pct'];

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
  if (buckets.size > 5000) buckets.clear();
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

function clampInt(value, min, max) {
  const x = Math.round(Number(value));
  if (!Number.isFinite(x)) return null;
  return Math.min(max, Math.max(min, x));
}

/** Section name -> engaged milliseconds, cleaned and capped. */
function cleanSections(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const out = {};
  let count = 0;
  for (const [key, value] of Object.entries(input)) {
    if (count >= MAX_SECTIONS) break;
    const name = String(key).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    const ms = clampInt(value, 0, MAX_ENGAGED_MS);
    if (!name || !ms) continue;
    out[name] = (out[name] || 0) + ms;
    count += 1;
  }
  return count ? out : null;
}

function looksLikeBot(req) {
  return /bot|crawl|spider|slurp|preview|headless|lighthouse|monitor/i.test(String(req.headers['user-agent'] || ''));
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
  const device = clip(input.device, 10);
  const engagement = event === 'page_engagement';
  return {
    event_name: event,
    path: clip(input.path, 200),
    publication_id: clip(input.publication_id, 32),
    referrer_host: clip(input.referrer_host, 120),
    utm_source: clip(campaign.utm_source, 100),
    utm_medium: clip(campaign.utm_medium, 100),
    utm_campaign: clip(campaign.utm_campaign, 100),
    utm_content: clip(campaign.utm_content, 100),
    ref: clip(campaign.ref, 100),
    label: clip(props.label, 80),
    placement: clip(props.placement, 40),
    outbound_host: outboundHost,
    device: DEVICES.has(device) ? device : null,
    is_entry: event === 'page_view' ? props.entry === true : null,
    engaged_ms: engagement ? clampInt(props.engaged_ms, 0, MAX_ENGAGED_MS) : null,
    sections: engagement ? cleanSections(props.sections) : null,
    scroll_pct: engagement ? clampInt(props.scroll_pct, 0, 100) : null
  };
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

async function insert(db, row) {
  const r = await services.supabaseFetch(db, '/rest/v1/site_events', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: row,
    timeout: 4000
  });
  return r.ok;
}

async function handler(req, res) {
  if (req.method !== 'POST') { send(res, 405, { ok: false }); return; }

  const forwarded = req.headers['x-forwarded-for'];
  const ip = typeof forwarded === 'string' && forwarded ? forwarded.split(',')[0].trim() : 'unknown';
  if (rateLimited(ip)) { send(res, 429, { ok: false }); return; }

  const row = toRow(await readBody(req));
  if (!row) { send(res, 400, { ok: false, error: 'Unknown event.' }); return; }

  const db = services.supabaseConfig();
  if (services.env('ANALYTICS_DISABLED') === 'true' || !db || looksLikeBot(req)) {
    send(res, 202, { ok: true, stored: false });
    return;
  }
  let stored = false;
  try {
    stored = await insert(db, row);
    if (!stored && row.event_name !== 'page_engagement') {
      // Probably migration 009 is not applied yet: keep counting page views without the new columns.
      const legacy = Object.assign({}, row);
      ENGAGEMENT_COLUMNS.forEach((c) => { delete legacy[c]; });
      stored = await insert(db, legacy);
    }
  } catch (e) {
    stored = false;
  }
  send(res, stored ? 201 : 202, { ok: true, stored });
}

module.exports = handler;
module.exports.toRow = toRow;
module.exports.ALLOWED_EVENTS = ALLOWED_EVENTS;
