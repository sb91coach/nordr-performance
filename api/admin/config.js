'use strict';

/**
 * Public admin bootstrap config.
 * Returns only values that are safe for the browser (URL + anon key).
 * Never returns the service-role key.
 */
// Public (anon) key for the NORDR Supabase project. Safe to ship: it is the
// browser key, and row level security keeps every table closed to it (admin
// data needs a signed-in user listed in admin_users). Used only when the
// SUPABASE_ANON_KEY env var is not set and SUPABASE_URL is this project.
const NORDR_PROJECT_REF = 'fdgdytbniurctrgfdmkv';
const NORDR_PUBLIC_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZkZ2R5dGJuaXVyY3RyZ2ZkbWt2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODg3MTA5MzUsImV4cCI6MjEwNDI4NjkzNX0.FSZmxH0DAIqtUoO9fls4026gn-_HXiPKf9iD9eLh3BU';

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.end(JSON.stringify({ ok: false, error: 'Method not allowed.' }));
    return;
  }

  const url = String(process.env.SUPABASE_URL || '').trim().replace(/^["']+|["']+$/g, '');
  let anon = String(process.env.SUPABASE_ANON_KEY || '').trim().replace(/^["']+|["']+$/g, '');
  if (!anon && url.includes(NORDR_PROJECT_REF + '.supabase.co')) {
    anon = NORDR_PUBLIC_ANON_KEY;
  }

  if (!url || !anon) {
    res.statusCode = 503;
    res.end(JSON.stringify({
      ok: false,
      error: 'Admin configuration is incomplete. SUPABASE_URL and SUPABASE_ANON_KEY are required.'
    }));
    return;
  }

  let origin;
  try {
    origin = new URL(url).origin;
  } catch (e) {
    res.statusCode = 503;
    res.end(JSON.stringify({ ok: false, error: 'Admin configuration is invalid.' }));
    return;
  }

  res.statusCode = 200;
  res.end(JSON.stringify({
    ok: true,
    supabaseUrl: origin,
    supabaseAnonKey: anon
  }));
};
