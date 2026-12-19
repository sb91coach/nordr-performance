'use strict';

/**
 * In-memory stand-in for Supabase (PostgREST) and the Resend email API, so the
 * enquiry endpoint can be tested end to end without credentials.
 * Implements only what the enquiry system uses.
 */

const http = require('http');
const crypto = require('crypto');

function createFakeServices() {
  const state = {
    rows: [],
    emails: [],
    webhooks: [],
    failEmails: false,
    failDb: false,
    rpcCalls: 0,
    // Simulates a database where migration 008 (analysis columns) has been run.
    analysisColumns: true,
    // Fake Anthropic Messages API: 'ok' | 'refusal' | 'error'
    aiMode: 'ok',
    aiRequests: [],
    aiDelayMs: 0
  };

  const AI_RESULT = {
    headline: 'AI headline: wants a structured plan for P Company.',
    priority: 'High',
    priority_reason: 'Wants to start within a month and the budget fits.',
    overview: 'An infantry soldier preparing for selection.',
    goals: ['Pass P Company comfortably'],
    constraints: ['Shift work'],
    fit: { recommendation: 'PRECISION (£159/month).', rationale: 'Shift work needs frequent changes.', budget_alignment: 'Budget of £150-£200 covers PRECISION.' },
    flags: [],
    next_steps: ['Email within 2 working days.', 'Book a call.'],
    call_questions: ['How far ahead do you know your shifts?'],
    suggested_message: 'Hi Alex, thanks for your enquiry.'
  };

  function send(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body === undefined ? '' : JSON.stringify(body));
  }

  function rpc(payload, maxPerHour) {
    const byKey = state.rows.find((r) => r.idempotency_key === payload.idempotency_key);
    if (byKey) return { id: byKey.id, reference: byKey.reference, duplicate: true };
    const tenMin = Date.now() - 10 * 60 * 1000;
    const recent = state.rows.find((r) => r.email === payload.email.toLowerCase() && r.enquiry_type === payload.enquiry_type && r._created > tenMin);
    if (recent) return { id: recent.id, reference: recent.reference, duplicate: true };
    if (payload.ip_hash) {
      const n = state.rows.filter((r) => r.ip_hash === payload.ip_hash && r._created > Date.now() - 3600 * 1000).length;
      if (n >= maxPerHour) return { rate_limited: true };
    }
    const row = Object.assign({
      id: crypto.randomUUID(), status: 'new', notification_attempts: 0, acknowledgement_attempts: 0, nexus_attempts: 0,
      created_at: new Date().toISOString(), _created: Date.now()
    }, state.analysisColumns ? { analysis_status: 'pending', analysis_attempts: 0 } : {}, payload);
    row.email = payload.email.toLowerCase();
    // Like the real function: only link an Org System Check we can verify. The fake has none.
    row.system_check_submission_id = null;
    row.system_check_share_consent = false;
    state.rows.push(row);
    return { id: row.id, reference: row.reference, duplicate: false };
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : null;
      const url = new URL(req.url, 'http://x');

      if (url.pathname === '/emails') {
        if (state.failEmails) return send(res, 500, { name: 'internal_error', message: 'Simulated outage' });
        state.emails.push({ headers: req.headers, body: body });
        return send(res, 200, { id: 'em_' + state.emails.length });
      }
      if (url.pathname === '/v1/messages') {
        state.aiRequests.push({ headers: req.headers, body: body, query: url.search });
        if (state.aiMode === 'error') return send(res, 500, { type: 'error', error: { type: 'api_error', message: 'Simulated AI outage' } });
        const refusal = state.aiMode === 'refusal';
        return setTimeout(() => send(res, 200, {
          id: 'msg_fake', type: 'message', role: 'assistant', model: body.model,
          content: refusal ? [] : [{ type: 'text', text: JSON.stringify(AI_RESULT) }],
          stop_reason: refusal ? 'refusal' : 'end_turn', stop_sequence: null,
          usage: { input_tokens: 1200, output_tokens: 400 }
        }), state.aiDelayMs || 0);
      }
      if (url.pathname === '/nexus') {
        state.webhooks.push({ headers: req.headers, body: body, raw: raw });
        return send(res, 200, { ok: true });
      }
      if (state.failDb) return send(res, 500, { message: 'Simulated database outage' });
      if (url.pathname === '/rest/v1/rpc/create_performance_enquiry') {
        state.rpcCalls++;
        return send(res, 200, rpc(body.payload, body.max_per_hour));
      }
      if (url.pathname === '/rest/v1/performance_enquiries') {
        const idEq = url.searchParams.get('id');
        if (req.method === 'PATCH' && idEq) {
          const row = state.rows.find((r) => 'eq.' + r.id === idEq);
          if (!state.analysisColumns && Object.keys(body).some((k) => k.startsWith('analysis'))) {
            return send(res, 400, { code: 'PGRST204', message: "Could not find the 'analysis' column" });
          }
          if (row) Object.assign(row, body);
          return send(res, 204);
        }
        if (req.method === 'GET') {
          let rows = state.rows.slice();
          const or = url.searchParams.get('or');
          if (or) {
            if (or.includes('analysis_status') && !state.analysisColumns) return send(res, 400, { code: '42703', message: 'column performance_enquiries.analysis_status does not exist' });
            const out = (v) => ['pending', 'failed'].includes(v);
            rows = rows.filter((r) => out(r.notification_status) || out(r.acknowledgement_status) || out(r.nexus_sync_status) || (or.includes('analysis_status') && out(r.analysis_status)));
          }
          const statusIn = url.searchParams.get('status');
          if (statusIn && statusIn.startsWith('in.(')) {
            const allowed = statusIn.slice(4, -1).split(',');
            rows = rows.filter((r) => allowed.includes(r.status || 'new'));
          }
          const createdGt = url.searchParams.get('created_at');
          if (createdGt && createdGt.startsWith('gt.')) rows = rows.filter((r) => r.created_at > createdGt.slice(3));
          return send(res, 200, rows);
        }
      }
      send(res, 404, { message: 'not found' });
    });
  });

  return { server, state };
}

module.exports = { createFakeServices };
