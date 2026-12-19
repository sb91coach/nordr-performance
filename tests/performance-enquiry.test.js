'use strict';

/**
 * Performance Enquiry tests: questionnaire logic, server-side validation,
 * record/email building, and the submit/retry endpoints end to end against
 * in-memory stand-ins for Supabase and the email API.
 *
 *   node tests/performance-enquiry.test.js
 */

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');

const enquiry = require('../lib/performance-enquiry');
const Q = enquiry.Q;
const { createFakeServices } = require('./fake-services');

let passed = 0;
let failed = 0;
const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

// --------------------------------------------------------------- Fixtures

function individualAnswers(extra) {
  return Object.assign({
    A01: 'Alex Morgan', A02: 'Alex@Example.com', A03: 'Bristol', A04: 'individual_coaching',
    B01: '25_34', B02: 'military_or_defence', B03: 'Infantry soldier', B04: 'shift_work',
    B05: ['increase_maximal_strength', 'improve_load_carriage_performance'], B06: 'improve_load_carriage_performance',
    B07: 'yes', B07a: 'P Company', B07b: { mode: 'approx', value: '2027-05' },
    B08: 'Pass P Company comfortably.', B09: 'intermediate', B10: '3_4_days',
    B11: ['strength_training', 'running', 'load_carriage'], B12: 'self_programmed', B13: 6,
    B14: ['running_performance'], B15: ['lack_of_training_structure', 'shift_patterns'], B16: '4_6_hours',
    B17: ['fully_equipped_commercial_gym'], B19: 'no', B20: ['individualised_programming', 'accountability'],
    B21: 'precision', B22: '150_200', B23: 'within_the_next_month', B24: 'A clear plan I stick to.',
    D01: 'instagram', D02: 'email', D03: ['weekday_evenings'], D04: { privacy: true, marketing: false }
  }, extra || {});
}

function orgAnswers(extra) {
  return Object.assign({
    A01: 'Jordan Lee', A02: 'jordan.lee@service.example', A03: 'Manchester', A04: 'organisational_consultancy',
    C01: 'Example Fire and Rescue', C02: 'Head of Wellbeing', C03: 'example-fire.org.uk', C04: 'fire_and_rescue',
    C05: '501_1_000', C06: '101_250', C07: ['workforce_readiness', 'performance_monitoring_and_analytics'],
    C08: 'workforce_readiness', C09: 'Readiness varies across stations.', C12: 'informal_or_limited_provision',
    C14: ['physical_assessment_data'], C16: 4, C18: ['improved_workforce_readiness'], C19: 'Consistent readiness standard.',
    C21: ['initial_discovery_consultation'], C23: '15k_30k', C24: 'within_three_months', C25: 'project_lead',
    D01: 'linkedin', D02: 'telephone', D02a: '+44 7700 900123', D04: { privacy: true, marketing: true }
  }, extra || {});
}

function body(answers, extra) {
  return Object.assign({
    idempotencyKey: crypto.randomUUID(),
    startedAt: Date.now() - 120000,
    answers: answers,
    others: {},
    website: ''
  }, extra || {});
}

// ---------------------------------------------------- Questionnaire logic

test('every question has a unique id and a known type', () => {
  const ids = new Set();
  const types = ['single', 'multi', 'text', 'longtext', 'email', 'url', 'tel', 'scale', 'date', 'services', 'consent'];
  Q.QUESTIONS.forEach((q) => {
    assert(!ids.has(q.id), 'duplicate id ' + q.id);
    ids.add(q.id);
    assert(types.includes(q.type), q.id + ' type');
    if (q.type === 'single' || q.type === 'multi') assert(q.optionsFrom || (q.options && q.options.length), q.id + ' options');
    if (q.other) assert(q.options.some((o) => o.value === q.other), q.id + ' other option exists');
    if (q.options) {
      const values = q.options.map((o) => o.value);
      assert.strictEqual(new Set(values).size, values.length, q.id + ' option values unique');
    }
  });
});

test('spec question ids are all present', () => {
  const expected = ['A01', 'A02', 'A03', 'A04'];
  for (let i = 1; i <= 25; i++) expected.push('B' + String(i).padStart(2, '0'));
  expected.push('B07a', 'B07b', 'B19a');
  for (let i = 1; i <= 28; i++) expected.push('C' + String(i).padStart(2, '0'));
  expected.push('D01', 'D02', 'D02a', 'D03', 'D04');
  expected.forEach((id) => assert(Q.BY_ID[id], 'missing ' + id));
});

test('coaching prices come from settings (BASE 129, PRECISION 159, EDGE 199)', () => {
  const s = Q.SETTINGS.coachingServices;
  assert.deepStrictEqual(s.map((x) => [x.name, x.price]), [['BASE', 129], ['PRECISION', 159], ['EDGE', 199], ['UNSURE', null]]);
  assert.strictEqual(Q.displayAnswer(Q.BY_ID.B21, 'edge', {}, {}).indexOf('EDGE (£199 per month)'), 0);
});

test('A04 routes individual coaching to Section B and everything else to Section C', () => {
  assert.strictEqual(Q.pathwayFor('individual_coaching'), 'individual');
  ['organisational_consultancy', 'workshops_education', 'research_collaboration', 'technology_systems', 'other']
    .forEach((v) => assert.strictEqual(Q.pathwayFor(v), 'organisational'));
  const ind = Q.visibleQuestions(individualAnswers()).map((q) => q.id);
  assert(ind.includes('B01') && !ind.includes('C01'));
  const org = Q.visibleQuestions(orgAnswers()).map((q) => q.id);
  assert(org.includes('C01') && !org.includes('B01'));
});

test('conditional follow-ups appear only when triggered', () => {
  let ids = Q.visibleQuestions(individualAnswers({ B07: 'no', B19: 'no' })).map((q) => q.id);
  assert(!ids.includes('B07a') && !ids.includes('B07b') && !ids.includes('B19a'));
  ids = Q.visibleQuestions(individualAnswers({ B07: 'yes', B19: 'yes' })).map((q) => q.id);
  assert(ids.includes('B07a') && ids.includes('B07b') && ids.includes('B19a'));
  ids = Q.visibleQuestions(orgAnswers({ D02: 'email' })).map((q) => q.id);
  assert(!ids.includes('D02a'));
  ids = Q.visibleQuestions(orgAnswers({ D02: 'telephone' })).map((q) => q.id);
  assert(ids.includes('D02a'));
});

test('under-18 stops the individual pathway after B01', () => {
  const ids = Q.visibleQuestions(individualAnswers({ B01: 'under_18' })).map((q) => q.id);
  assert(!ids.includes('B02') && !ids.includes('B21'));
});

test('B06 and C08 only offer the options selected earlier', () => {
  const o = Q.optionsFor(Q.BY_ID.B06, { B05: ['improve_endurance', 'other'] }, { B05: 'Hill running' });
  assert.deepStrictEqual(o.map((x) => x.value), ['improve_endurance', 'other']);
  assert.strictEqual(o[1].label, 'Other: Hill running');
  const c = Q.optionsFor(Q.BY_ID.C08, { C07: ['dashboard_development'] }, {});
  assert.deepStrictEqual(c.map((x) => x.value), ['dashboard_development']);
});

test('progress total changes with the active pathway', () => {
  const a = Q.visibleQuestions(individualAnswers({ B07: 'no', B19: 'no' })).length;
  const b = Q.visibleQuestions(individualAnswers({ B07: 'yes', B19: 'yes' })).length;
  assert.strictEqual(b, a + 3);
});

// -------------------------------------------------------- Server validation

test('valid individual submission passes and normalises', () => {
  const r = enquiry.validateSubmission(body(individualAnswers()));
  assert(r.ok, r.error);
  assert.strictEqual(r.value.type, 'individual');
  assert.strictEqual(r.value.contact.email, 'alex@example.com');
  assert.strictEqual(r.value.contact.first_name, 'Alex');
  assert.strictEqual(r.value.consent.marketing, false);
});

test('valid organisational submission passes; website normalised', () => {
  const r = enquiry.validateSubmission(body(orgAnswers()));
  assert(r.ok, r.error);
  assert.strictEqual(r.value.type, 'organisational');
  assert.strictEqual(r.value.contact.website, 'https://example-fire.org.uk');
  assert.strictEqual(r.value.contact.phone, '+44 7700 900123');
});

test('answers from the other pathway are discarded server-side', () => {
  const r = enquiry.validateSubmission(body(orgAnswers({ B05: ['improve_endurance'], B21: 'edge' })));
  assert(r.ok);
  assert(!('B05' in r.value.answers) && !('B21' in r.value.answers));
});

test('hidden follow-ups are discarded (B07a when B07 = no)', () => {
  const r = enquiry.validateSubmission(body(individualAnswers({ B07: 'no' })));
  assert(r.ok);
  assert(!('B07a' in r.value.answers) && !('B07b' in r.value.answers));
});

const rejects = [
  ['missing required answer', () => individualAnswers({ B08: '' }), 'B08'],
  ['invalid email', () => individualAnswers({ A02: 'not-an-email' }), 'A02'],
  ['telephone without number', () => orgAnswers({ D02a: '' }), 'D02a'],
  ['invalid phone', () => orgAnswers({ D02a: 'call me' }), 'D02a'],
  ['under 18', () => individualAnswers({ B01: 'under_18' }), 'B01'],
  ['unknown option', () => individualAnswers({ B09: 'expert' }), 'B09'],
  ['B06 not among B05 selections', () => individualAnswers({ B06: 'improve_endurance' }), 'B06'],
  ['other selected without text', () => individualAnswers({ B02: 'other' }), 'B02'],
  ['exclusive option combined', () => individualAnswers({ B11: ['no_structured_training', 'running'] }), 'B11'],
  ['scale out of range', () => individualAnswers({ B13: 11 }), 'B13'],
  ['bad date', () => individualAnswers({ B07b: { mode: 'exact', value: 'soon' } }), 'B07b'],
  ['privacy not acknowledged', () => individualAnswers({ D04: { privacy: false, marketing: true } }), 'D04'],
  ['missing pathway', () => individualAnswers({ A04: '' }), 'A04'],
  ['bad website', () => orgAnswers({ C03: 'not a site' }), 'C03']
];
rejects.forEach(([name, make, field]) => {
  test('rejects: ' + name, () => {
    const r = enquiry.validateSubmission(body(make()));
    assert(!r.ok, 'should fail');
    assert.strictEqual(r.field, field, r.error);
  });
});

test('other text is accepted and shown in answers', () => {
  const r = enquiry.validateSubmission(body(individualAnswers({ B02: 'other' }), { others: { B02: 'Mountain rescue volunteer' } }));
  assert(r.ok, r.error);
  const rec = enquiry.buildRecord(r.value, { reference: 'NE-C-261218-TEST1', submittedAt: new Date().toISOString() });
  const b02 = rec.responses.find((x) => x.id === 'B02');
  assert.strictEqual(b02.answer, 'Other: Mountain rescue volunteer');
});

test('spam: honeypot and too-fast submissions are rejected', () => {
  assert(enquiry.validateSubmission(body(individualAnswers(), { website: 'http://spam' })).spam);
  assert(enquiry.validateSubmission(body(individualAnswers(), { startedAt: Date.now() - 2000 })).spam);
});

test('overlong text is rejected, not silently cut', () => {
  const r = enquiry.validateSubmission(body(individualAnswers({ B08: 'x'.repeat(2001) })));
  assert(!r.ok && r.field === 'B08');
});

test('Org System Check data only travels with explicit consent', () => {
  const sc = { submissionId: crypto.randomUUID(), summary: { dimensions: { objective: { status: 'Developing', confidence: 'High' } }, priorities: ['Q1'] } };
  let r = enquiry.validateSubmission(body(orgAnswers(), { systemCheck: Object.assign({ consent: false }, sc) }));
  assert(r.ok && r.value.systemCheck === null);
  r = enquiry.validateSubmission(body(orgAnswers(), { systemCheck: Object.assign({ consent: true }, sc) }));
  assert(r.ok && r.value.systemCheck && r.value.systemCheck.summary.dimensions.objective.status === 'Developing');
});

// ------------------------------------------------------- Records and emails

test('reference format and uniqueness', () => {
  const refs = new Set();
  for (let i = 0; i < 500; i++) refs.add(enquiry.generateReference('individual', new Date('2026-12-18T10:00:00Z')));
  assert(refs.size === 500);
  assert(/^NE-C-261218-[A-Z2-9]{5}$/.test([...refs][0]));
  assert(/^NE-O-/.test(enquiry.generateReference('organisational')));
});

function record(answers, extra) {
  const v = enquiry.validateSubmission(body(answers, extra));
  assert(v.ok, v.error);
  return enquiry.buildRecord(v.value, { reference: enquiry.generateReference(v.value.type), submittedAt: '2026-12-18T18:30:00.000Z' });
}

test('record carries category, budget, timeframe, objectives, services, consent and routing', () => {
  const r = record(individualAnswers());
  assert.strictEqual(r.enquiry_type, 'individual');
  assert.strictEqual(r.routed_to_agent, 'FORGE');
  assert.strictEqual(r.routed_to_role, 'Coaching Manager');
  assert.strictEqual(r.budget_range, '£150-£200');
  assert(/Event or assessment date: Approximately May 2027/.test(r.anticipated_start));
  assert(/Within the next month/.test(r.anticipated_start));
  assert(/PRECISION \(£159 per month\)/.test(r.service_requirements));
  assert(/Pass P Company/.test(r.objectives));
  assert.strictEqual(r.privacy_acknowledged, true);
  assert.strictEqual(r.marketing_consent, false);
  assert.strictEqual(r.marketing_consent_at, null);
  const o = record(orgAnswers());
  assert.strictEqual(o.routed_to_agent, 'VECTOR');
  assert.strictEqual(o.routed_to_role, 'Consultancy Manager');
  assert.strictEqual(o.marketing_consent, true);
});

test('business email: subject lines, every response, key fields', () => {
  const r = record(individualAnswers());
  const m = enquiry.renderBusinessEmail(r);
  assert.strictEqual(m.subject, 'NORDR | New Individual Coaching Enquiry');
  ['Reference', 'Submitted', 'Enquiry category', 'Performance objectives', 'Service requirements', 'Budget', 'Timeframe', 'Preferred contact method', r.reference, 'alex@example.com']
    .forEach((s) => assert(m.html.includes(s) && m.text.includes(s), 'missing ' + s));
  r.responses.forEach((x) => assert(m.text.includes(x.question), 'missing question ' + x.id));
  const o = enquiry.renderBusinessEmail(record(orgAnswers()));
  assert.strictEqual(o.subject, 'NORDR | New Organisational Consultancy Enquiry');
  assert(o.html.includes('Example Fire and Rescue'));
  const w = enquiry.renderBusinessEmail(record(orgAnswers({ A04: 'workshops_education' })));
  assert.strictEqual(w.subject, 'NORDR | New Organisational Consultancy Enquiry');
  assert(w.html.includes('Workshops and professional education'));
});

test('emails escape user input', () => {
  const r = record(individualAnswers({ B08: '<script>alert(1)</script>' }));
  const m = enquiry.renderBusinessEmail(r);
  assert(!m.html.includes('<script>alert(1)'));
  assert(m.html.includes('&lt;script&gt;'));
});

test('acknowledgement email: reference, no answers repeated', () => {
  const r = record(individualAnswers());
  const m = enquiry.renderAcknowledgementEmail(r);
  assert(m.subject.includes(r.reference));
  assert(m.text.includes('Thank you, Alex.'));
  assert(!m.text.includes('Pass P Company'));
});

test('NEXUS payload has the documented structure', () => {
  const p = enquiry.nexusPayload(Object.assign({ id: crypto.randomUUID() }, record(orgAnswers())));
  ['enquiry_id', 'reference', 'submitted_at', 'enquiry_type', 'contact', 'responses', 'budget_range', 'anticipated_start', 'enquiry_status', 'consent', 'referral_source', 'email_delivery', 'routing']
    .forEach((k) => assert(k in p, 'missing ' + k));
  assert.strictEqual(p.schema, 'nordr.performance_enquiry');
  assert.strictEqual(p.routing.agent_id, 'VECTOR');
});

// --------------------------------------------------------- Endpoint (E2E)

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function post(port, pathName, payload, headers) {
  const data = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathName, method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }, headers || {}) }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

function get(port, pathName, headers) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: pathName, headers: headers || {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') }));
    }).on('error', reject);
  });
}

async function withEnv(vars, fn) {
  const saved = {};
  Object.keys(vars).forEach((k) => { saved[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k]; });
  try { return await fn(); } finally {
    Object.keys(saved).forEach((k) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
  }
}

let fake, fakePort, site, sitePort;
let ipCounter = 0;
function freshIp() { ipCounter++; return '10.0.' + Math.floor(ipCounter / 250) + '.' + (ipCounter % 250); }

function envFor(extra) {
  return Object.assign({
    SUPABASE_URL: 'http://127.0.0.1:' + fakePort,
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
    RESEND_API_KEY: 're_test',
    RESEND_API_URL: 'http://127.0.0.1:' + fakePort + '/emails',
    ENQUIRY_NOTIFY_EMAIL: 'contact@nordrperformance.com',
    ENQUIRY_FROM_EMAIL: 'NORDR Performance <enquiries@nordrperformance.com>',
    CRON_SECRET: 'cron-secret',
    NEXUS_ENQUIRY_WEBHOOK_URL: null,
    NEXUS_ENQUIRY_WEBHOOK_SECRET: null,
    // Analysis email is covered by its own tests below.
    ENQUIRY_ANALYSIS: 'off',
    ANTHROPIC_API_KEY: null,
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + fakePort,
    ENQUIRY_ANALYSIS_MODEL: null
  }, extra || {});
}

async function waitFor(check, ms) {
  const end = Date.now() + (ms || 8000);
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timed out waiting');
}

const analysisEmails = (ref) => fake.state.emails.filter((e) => /Enquiry analysis/.test(e.body.subject) && (!ref || e.body.subject.includes(ref)));

test('E2E: individual enquiry is stored, then both emails sent with correct reply-to', async () => {
  await withEnv(envFor(), async () => {
    fake.state.emails = [];
    const res = await post(sitePort, '/api/performance-enquiry/submit', body(individualAnswers({ A02: 'e2e1@example.com' })), { 'X-Forwarded-For': freshIp() });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert(/^NE-C-/.test(res.body.reference));
    const row = fake.state.rows.find((r) => r.reference === res.body.reference);
    assert(row, 'stored');
    assert.strictEqual(fake.state.emails.length, 2);
    const [biz, ack] = fake.state.emails;
    assert.deepStrictEqual(biz.body.to, ['contact@nordrperformance.com']);
    assert.strictEqual(biz.body.reply_to, 'e2e1@example.com');
    assert.strictEqual(biz.body.subject, 'NORDR | New Individual Coaching Enquiry');
    assert.deepStrictEqual(ack.body.to, ['e2e1@example.com']);
    assert(biz.headers['idempotency-key']);
    assert.strictEqual(row.notification_status, 'sent');
    assert.strictEqual(row.acknowledgement_status, 'sent');
    assert.strictEqual(row.ip_hash.length, 32);
  });
});

test('E2E: duplicate submission (same idempotency key) returns same reference, no new emails', async () => {
  await withEnv(envFor(), async () => {
    const b = body(orgAnswers({ A02: 'dup@example.com' }));
    const ip = freshIp();
    const first = await post(sitePort, '/api/performance-enquiry/submit', b, { 'X-Forwarded-For': ip });
    const before = fake.state.emails.length;
    const second = await post(sitePort, '/api/performance-enquiry/submit', b, { 'X-Forwarded-For': ip });
    assert.strictEqual(second.status, 200);
    assert.strictEqual(second.body.reference, first.body.reference);
    assert.strictEqual(second.body.duplicate, true);
    assert.strictEqual(fake.state.emails.length, before);
    assert.strictEqual(fake.state.rows.filter((r) => r.email === 'dup@example.com').length, 1);
  });
});

test('E2E: email outage still confirms receipt (stored) and the retry job delivers later', async () => {
  await withEnv(envFor(), async () => {
    fake.state.failEmails = true;
    const res = await post(sitePort, '/api/performance-enquiry/submit', body(individualAnswers({ A02: 'retry@example.com' })), { 'X-Forwarded-For': freshIp() });
    assert.strictEqual(res.status, 200);
    const row = fake.state.rows.find((r) => r.reference === res.body.reference);
    assert.strictEqual(row.notification_status, 'failed');
    assert(/Simulated outage/.test(row.notification_last_error));
    fake.state.failEmails = false;
    const unauth = await get(sitePort, '/api/performance-enquiry/retry', { Authorization: 'Bearer wrong' });
    assert.strictEqual(unauth.status, 401);
    const r = await get(sitePort, '/api/performance-enquiry/retry', { Authorization: 'Bearer cron-secret' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(row.notification_status, 'sent');
    assert.strictEqual(row.acknowledgement_status, 'sent');
    assert.strictEqual(row.notification_attempts, 2);
  });
});

test('E2E: database outage falls back to email so the enquiry is not lost', async () => {
  await withEnv(envFor(), async () => {
    fake.state.failDb = true;
    const before = fake.state.emails.length;
    const res = await post(sitePort, '/api/performance-enquiry/submit', body(orgAnswers({ A02: 'dbdown@example.com' })), { 'X-Forwarded-For': freshIp() });
    fake.state.failDb = false;
    assert.strictEqual(res.status, 200);
    assert(fake.state.emails.length >= before + 1);
  });
});

test('E2E: database and email both down returns an error (no false success)', async () => {
  await withEnv(envFor(), async () => {
    fake.state.failDb = true; fake.state.failEmails = true;
    const res = await post(sitePort, '/api/performance-enquiry/submit', body(orgAnswers({ A02: 'alldown@example.com' })), { 'X-Forwarded-For': freshIp() });
    fake.state.failDb = false; fake.state.failEmails = false;
    assert.strictEqual(res.status, 502);
    assert.strictEqual(res.body.ok, false);
  });
});

test('E2E: nothing configured returns 503', async () => {
  await withEnv(envFor({ SUPABASE_URL: null, RESEND_API_KEY: null }), async () => {
    const res = await post(sitePort, '/api/performance-enquiry/submit', body(orgAnswers({ A02: 'none@example.com' })), { 'X-Forwarded-For': freshIp() });
    assert.strictEqual(res.status, 503);
  });
});

test('E2E: validation errors return 422 with the field', async () => {
  await withEnv(envFor(), async () => {
    const res = await post(sitePort, '/api/performance-enquiry/submit', body(individualAnswers({ A02: 'bad' })), { 'X-Forwarded-For': freshIp() });
    assert.strictEqual(res.status, 422);
    assert.strictEqual(res.body.field, 'A02');
  });
});

test('E2E: database rate limit (5 per hour per connection)', async () => {
  await withEnv(envFor(), async () => {
    const ip = freshIp();
    let last;
    for (let i = 0; i < 6; i++) {
      last = await post(sitePort, '/api/performance-enquiry/submit', body(orgAnswers({ A02: 'rl' + i + '@example.com' })), { 'X-Forwarded-For': ip });
    }
    assert.strictEqual(last.status, 429);
  });
});

test('E2E: in-memory limiter blocks floods from one connection', async () => {
  await withEnv(envFor(), async () => {
    const ip = freshIp();
    let last;
    for (let i = 0; i < 9; i++) last = await post(sitePort, '/api/performance-enquiry/submit', { bad: true }, { 'X-Forwarded-For': ip });
    assert.strictEqual(last.status, 429);
  });
});

test('E2E: foreign origin and GET are refused', async () => {
  await withEnv(envFor(), async () => {
    const r = await post(sitePort, '/api/performance-enquiry/submit', body(orgAnswers()), { Origin: 'https://evil.example', 'X-Forwarded-For': freshIp() });
    assert.strictEqual(r.status, 403);
    const g = await get(sitePort, '/api/performance-enquiry/submit');
    assert.strictEqual(g.status, 405);
  });
});

test('E2E: NEXUS webhook is signed and sent only when configured', async () => {
  await withEnv(envFor({ NEXUS_ENQUIRY_WEBHOOK_URL: 'http://127.0.0.1:' + fakePort + '/nexus', NEXUS_ENQUIRY_WEBHOOK_SECRET: 'whsec' }), async () => {
    const res = await post(sitePort, '/api/performance-enquiry/submit', body(orgAnswers({ A02: 'nexus@example.com' })), { 'X-Forwarded-For': freshIp() });
    assert.strictEqual(res.status, 200);
    const hook = fake.state.webhooks[fake.state.webhooks.length - 1];
    assert(hook, 'webhook sent');
    const expected = 'sha256=' + crypto.createHmac('sha256', 'whsec').update(hook.headers['x-nordr-timestamp'] + '.' + hook.raw).digest('hex');
    assert.strictEqual(hook.headers['x-nordr-signature'], expected);
    assert.strictEqual(hook.body.routing.agent_id, 'VECTOR');
    const row = fake.state.rows.find((r) => r.reference === res.body.reference);
    assert.strictEqual(row.nexus_sync_status, 'sent');
  });
});

test('E2E: NEXUS export endpoint is disabled until a token is set, then authenticated', async () => {
  await withEnv(envFor({ NEXUS_ENQUIRY_EXPORT_TOKEN: null }), async () => {
    const r = await get(sitePort, '/api/performance-enquiry/nexus-export');
    assert.strictEqual(r.status, 404);
  });
  await withEnv(envFor({ NEXUS_ENQUIRY_EXPORT_TOKEN: 'export-token' }), async () => {
    assert.strictEqual((await get(sitePort, '/api/performance-enquiry/nexus-export', { Authorization: 'Bearer nope' })).status, 401);
    const r = await get(sitePort, '/api/performance-enquiry/nexus-export?limit=2', { Authorization: 'Bearer export-token' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.schema, 'nordr.performance_enquiry');
    assert(r.body.items.length >= 1);
  });
});

// ------------------------------------------------------- Enquiry analysis

const analysis = require('../lib/enquiry-analysis');
const NOW = new Date('2026-12-18T12:00:00Z');
function rowFrom(answers, extra) {
  const v = enquiry.validateSubmission(body(answers));
  assert(v.ok, v.error);
  return Object.assign(enquiry.buildRecord(v.value, { reference: 'NE-C-261218-TEST1', submittedAt: NOW.toISOString(), ipHash: null }), extra || {});
}

test('analysis (rules): shift worker with a longer-range event fits PRECISION within budget', () => {
  const an = analysis.ruleBasedAnalysis(rowFrom(individualAnswers()), NOW);
  assert.strictEqual(an.source, 'rules');
  assert(/^PRECISION \(£159\/month\)/.test(an.fit.recommendation), an.fit.recommendation);
  assert(/matches their own choice/.test(an.fit.recommendation));
  assert(/covers PRECISION/.test(an.fit.budget_alignment));
  assert(an.goals.some((g) => /P Company/.test(g)));
  assert(an.constraints.some((c) => /Shift work/i.test(c)));
  assert(an.next_steps[0].startsWith('Contact Alex by email'));
  assert(/weekday evenings/i.test(an.next_steps[0]));
  assert.strictEqual(an.priority, 'Medium');
  assert(an.suggested_message.includes('NE-C-261218-TEST1'));
});

test('analysis (rules): event soon suggests EDGE and flags a tight budget', () => {
  const an = analysis.ruleBasedAnalysis(rowFrom(individualAnswers({ B07b: { mode: 'exact', value: '2027-01-15' }, B22: 'under_100', B21: 'edge', B23: 'immediately' })), NOW);
  assert(/^EDGE/.test(an.fit.recommendation), an.fit.recommendation);
  assert(an.flags.some((f) => /Event is only about 4 weeks away/.test(f)), an.flags.join('|'));
  assert(an.flags.some((f) => /Budget is below the suggested tier/.test(f)));
  assert(/within 24 hours/.test(an.next_steps[0]));
});

test('analysis (rules): regular hours, no event suggests BASE; health mention is flagged', () => {
  const an = analysis.ruleBasedAnalysis(rowFrom(individualAnswers({
    B04: 'regular_working_hours', B07: 'no', B15: ['lack_of_training_structure'], B09: 'recreationally_active', B21: 'unsure',
    B25: 'I had knee surgery last year.'
  })), NOW);
  assert(/^BASE/.test(an.fit.recommendation), an.fit.recommendation);
  assert(/guidance on the tier/.test(an.fit.recommendation));
  assert(an.flags.some((f) => /injury or health/.test(f)));
});

test('analysis (rules): organisational briefing covers engagement, decision maker and sensitive data', () => {
  const row = rowFrom(orgAnswers({ C14: ['injury_and_absence_information'], C27: 'yes' }), { reference: 'NE-O-261218-TEST2' });
  const an = analysis.ruleBasedAnalysis(row, NOW);
  assert(/Defined consultancy project/.test(an.fit.recommendation));
  assert(an.flags.some((f) => /not the budget holder/.test(f)));
  assert(an.flags.some((f) => /anonymised or aggregated/.test(f)));
  assert(an.flags.some((f) => /other providers/.test(f)));
  assert(an.headline.startsWith('Example Fire and Rescue'));
  assert(/telephone/.test(an.next_steps[0]));
});

test('analysis: data sent to the model leaves out email, phone and full name', () => {
  const row = rowFrom(orgAnswers());
  const text = analysis.enquiryForModel(row);
  assert(!text.includes('jordan.lee@service.example'));
  assert(!text.includes('7700 900123'));
  assert(!text.includes('Jordan Lee'));
  assert(text.includes('First name: Jordan'));
  assert(text.includes('C09.'));
});

test('analysis email: internal-only notice, escaping, both formats', () => {
  const row = rowFrom(individualAnswers({ B08: '<script>alert(1)</script>' }));
  const an = analysis.ruleBasedAnalysis(row, NOW);
  const m = analysis.renderAnalysisEmail(row, an);
  assert.strictEqual(m.subject, 'NORDR | Enquiry analysis: Alex Morgan (NE-C-261218-TEST1)');
  assert(m.html.includes('not sent to the respondent'));
  assert(!m.html.includes('<script>alert(1)'));
  assert(m.text.includes('NEXT STEPS'));
  assert(m.text.includes('Rule-based analysis'));
});

test('E2E analysis (no API key): rule-based analysis email follows the alert, to the NORDR inbox only', async () => {
  await withEnv(envFor({ ENQUIRY_ANALYSIS: null }), async () => {
    fake.state.emails = [];
    const res = await post(sitePort, '/api/performance-enquiry/submit', body(individualAnswers({ A02: 'an1@example.com' })), { 'X-Forwarded-For': freshIp() });
    assert.strictEqual(res.status, 200);
    await waitFor(() => analysisEmails(res.body.reference).length === 1);
    const subjects = fake.state.emails.map((e) => e.body.subject);
    assert.strictEqual(subjects[0], 'NORDR | New Individual Coaching Enquiry');
    assert(/Enquiry analysis/.test(subjects[2]));
    const a = analysisEmails(res.body.reference)[0];
    assert.deepStrictEqual(a.body.to, ['contact@nordrperformance.com']);
    assert(!a.body.reply_to, 'no reply-to the respondent on the internal analysis');
    assert(a.headers['idempotency-key'].endsWith('-analysis'));
    const row = fake.state.rows.find((r) => r.reference === res.body.reference);
    await waitFor(() => row.analysis_status === 'sent');
    assert.strictEqual(row.analysis_source, 'rules');
    assert.strictEqual(row.analysis_attempts, 1);
    assert(row.analysis.headline);
    assert.strictEqual(fake.state.aiRequests.length, 0);
  });
});

test('E2E analysis (Claude): request uses Opus 5.5, structured output, fallbacks; no contact details sent', async () => {
  await withEnv(envFor({ ENQUIRY_ANALYSIS: null, ANTHROPIC_API_KEY: 'sk-ant-test' }), async () => {
    fake.state.aiRequests = [];
    fake.state.aiMode = 'ok';
    const res = await post(sitePort, '/api/performance-enquiry/submit', body(individualAnswers({ A02: 'an2@example.com', D02: 'telephone', D02a: '+44 7700 900999' })), { 'X-Forwarded-For': freshIp() });
    assert.strictEqual(res.status, 200);
    const row = fake.state.rows.find((r) => r.reference === res.body.reference);
    await waitFor(() => row.analysis_status === 'sent');
    assert.strictEqual(row.analysis_source, 'claude');
    const req = fake.state.aiRequests[0];
    assert.strictEqual(req.body.model, 'claude-opus-5-5');
    assert.strictEqual(req.body.fallbacks, 'default');
    assert(/server-side-fallback-2026-07-01/.test(req.headers['anthropic-beta']));
    assert.strictEqual(req.body.output_config.effort, 'medium');
    assert.strictEqual(req.body.output_config.format.type, 'json_schema');
    assert(!('thinking' in req.body) || req.body.thinking.type !== 'disabled');
    const sent = JSON.stringify(req.body);
    assert(!sent.includes('an2@example.com') && !sent.includes('900999') && !sent.includes('Alex Morgan'));
    const a = analysisEmails(res.body.reference)[0];
    assert(a.body.html.includes('AI headline'));
    assert(a.body.text.includes('Written by Claude (claude-opus-5-5)'));
  });
});

test('E2E analysis (Claude down or declines): falls back to the rule-based analysis', async () => {
  for (const mode of ['error', 'refusal']) {
    await withEnv(envFor({ ENQUIRY_ANALYSIS: null, ANTHROPIC_API_KEY: 'sk-ant-test' }), async () => {
      fake.state.aiMode = mode;
      const res = await post(sitePort, '/api/performance-enquiry/submit', body(orgAnswers({ A02: 'an-' + mode + '@example.com' })), { 'X-Forwarded-For': freshIp() });
      assert.strictEqual(res.status, 200);
      const row = fake.state.rows.find((r) => r.reference === res.body.reference);
      await waitFor(() => row.analysis_status === 'sent', 10000);
      assert.strictEqual(row.analysis_source, 'rules', mode);
      assert(/Claude was unavailable/.test(analysisEmails(res.body.reference)[0].body.text), mode);
    });
  }
  fake.state.aiMode = 'ok';
});

test('E2E analysis: failed send is retried by the daily job without asking the AI again', async () => {
  await withEnv(envFor({ ENQUIRY_ANALYSIS: null, ANTHROPIC_API_KEY: 'sk-ant-test' }), async () => {
    fake.state.aiDelayMs = 150;
    const res = await post(sitePort, '/api/performance-enquiry/submit', body(individualAnswers({ A02: 'an3@example.com' })), { 'X-Forwarded-For': freshIp() });
    const row = fake.state.rows.find((r) => r.reference === res.body.reference);
    // Fail only the analysis email (the alert and acknowledgement were sent before the reply).
    fake.state.failEmails = true;
    await waitFor(() => row.analysis_status === 'failed');
    fake.state.failEmails = false;
    fake.state.aiDelayMs = 0;
    const aiCalls = () => fake.state.aiRequests.filter((q) => JSON.stringify(q.body).includes(res.body.reference)).length;
    assert.strictEqual(aiCalls(), 1);
    row.created_at = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const r = await get(sitePort, '/api/performance-enquiry/retry', { Authorization: 'Bearer cron-secret' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(row.analysis_status, 'sent');
    assert.strictEqual(row.analysis_attempts, 2);
    assert.strictEqual(aiCalls(), 1, 'stored analysis reused');
  });
});

test('E2E analysis: works before migration 008 is run (sent once, never resent by retry)', async () => {
  await withEnv(envFor({ ENQUIRY_ANALYSIS: null }), async () => {
    fake.state.analysisColumns = false;
    try {
      fake.state.failEmails = false;
      const res = await post(sitePort, '/api/performance-enquiry/submit', body(individualAnswers({ A02: 'an4@example.com' })), { 'X-Forwarded-For': freshIp() });
      assert.strictEqual(res.status, 200);
      await waitFor(() => analysisEmails(res.body.reference).length === 1);
      const row = fake.state.rows.find((r) => r.reference === res.body.reference);
      assert.strictEqual(row.notification_status, 'sent');
      assert(!('analysis_status' in row));
      row.notification_status = 'failed';
      row.created_at = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      const r = await get(sitePort, '/api/performance-enquiry/retry', { Authorization: 'Bearer cron-secret' });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(row.notification_status, 'sent');
      assert.strictEqual(analysisEmails(res.body.reference).length, 1);
    } finally {
      fake.state.analysisColumns = true;
    }
  });
});

test('E2E analysis: off switch and duplicates send no analysis', async () => {
  await withEnv(envFor({ ENQUIRY_ANALYSIS: 'off' }), async () => {
    const res = await post(sitePort, '/api/performance-enquiry/submit', body(individualAnswers({ A02: 'an5@example.com' })), { 'X-Forwarded-For': freshIp() });
    await new Promise((r) => setTimeout(r, 200));
    assert.strictEqual(analysisEmails(res.body.reference).length, 0);
  });
  await withEnv(envFor({ ENQUIRY_ANALYSIS: null }), async () => {
    const b = body(individualAnswers({ A02: 'an6@example.com' }));
    const ip = freshIp();
    const first = await post(sitePort, '/api/performance-enquiry/submit', b, { 'X-Forwarded-For': ip });
    await waitFor(() => analysisEmails(first.body.reference).length === 1);
    await post(sitePort, '/api/performance-enquiry/submit', b, { 'X-Forwarded-For': ip });
    await new Promise((r) => setTimeout(r, 200));
    assert.strictEqual(analysisEmails(first.body.reference).length, 1);
  });
});

test('E2E analysis: database outage still sends the analysis after the alert', async () => {
  await withEnv(envFor({ ENQUIRY_ANALYSIS: null }), async () => {
    fake.state.failDb = true;
    try {
      const before = analysisEmails().length;
      const res = await post(sitePort, '/api/performance-enquiry/submit', body(orgAnswers({ A02: 'an7@example.com' })), { 'X-Forwarded-For': freshIp() });
      assert.strictEqual(res.status, 200);
      await waitFor(() => analysisEmails().length === before + 1);
    } finally {
      fake.state.failDb = false;
    }
  });
});

// ------------------------------------------------------------- Site checks

test('site: no secrets in browser files; settings loaded before questions', () => {
  const root = path.join(__dirname, '..');
  ['assets/performance-enquiry.js', 'assets/performance-enquiry-questions.js', 'assets/performance-enquiry-settings.js', 'performance-enquiry/index.html']
    .forEach((f) => {
      const s = fs.readFileSync(path.join(root, f), 'utf8');
      assert(!/RESEND_API_KEY|SERVICE_ROLE|re_[A-Za-z0-9]{10,}|eyJ[A-Za-z0-9]{20,}/.test(s), f + ' has no secrets');
    });
  const html = fs.readFileSync(path.join(root, 'performance-enquiry/index.html'), 'utf8');
  assert(html.indexOf('performance-enquiry-settings.js') < html.indexOf('performance-enquiry-questions.js'));
});

test('site: every public page links to the enquiry', () => {
  const root = path.join(__dirname, '..');
  ['index.html', 'coaching/index.html', 'consultancy/index.html', 'approach/index.html', 'system-check/index.html', 'contact/index.html', 'privacy/index.html', '404.html']
    .forEach((f) => assert(fs.readFileSync(path.join(root, f), 'utf8').includes('/performance-enquiry/'), f));
});

test('site: every public page links to Coaching and Consultancy in nav and footer', () => {
  const root = path.join(__dirname, '..');
  ['index.html', 'coaching/index.html', 'consultancy/index.html', 'approach/index.html', 'system-check/index.html', 'contact/index.html',
    'privacy/index.html', '404.html', 'performance-enquiry/index.html', 'publications/index.html', 'publications/understand-the-human/index.html']
    .forEach((f) => {
      const html = fs.readFileSync(path.join(root, f), 'utf8');
      assert((html.match(/href="\/coaching\/"/g) || []).length >= 3, `${f} links to Coaching`);
      assert((html.match(/href="\/consultancy\/"/g) || []).length >= 3, `${f} links to Consultancy`);
    });
});

test('site: coaching page tiers match the enquiry settings and deep-link into the enquiry', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'coaching/index.html'), 'utf8');
  Q.SETTINGS.coachingServices.filter((s) => s.price).forEach((s) => {
    assert(html.includes(`>${s.name}</p>`), `${s.name} tier shown`);
    assert(html.includes(`£${s.price}</span>`), `${s.name} price £${s.price} shown`);
    assert(html.includes(`/performance-enquiry/?for=coaching&amp;tier=${s.value}`), `${s.name} links to enquiry with tier`);
  });
  const js = fs.readFileSync(path.join(__dirname, '..', 'assets/performance-enquiry.js'), 'utf8');
  assert(/entryPrefill\(\);/.test(js) && js.includes("coaching: 'individual_coaching'") && js.includes("consultancy: 'organisational_consultancy'"), 'enquiry reads ?for= and ?tier=');
});

// ------------------------------------------------------- Client pipeline

const pipeline = require('../assets/enquiry-pipeline.js');
const followups = require('../lib/enquiry-followups');
const SETTINGS = require('../assets/performance-enquiry-settings.js');

function pRow(extra) {
  return Object.assign({ id: crypto.randomUUID(), reference: 'NE-C-TEST', enquiry_type: 'individual', status: 'new',
    full_name: 'Alex Morgan', first_name: 'Alex', email: 'alex@example.com', created_at: '2026-12-14T09:00:00Z' }, extra || {});
}

test('pipeline: follow-up rules pick no-reply, due follow-ups and stale offers only', () => {
  const now = new Date('2026-12-18T07:00:00Z'); // Friday
  const rows = [
    pRow({ reference: 'A', created_at: '2026-12-16T10:00:00Z' }),                                        // new, 2 days old -> no_reply
    pRow({ reference: 'B', created_at: '2026-12-17T12:00:00Z' }),                                        // new, under 1 working day -> not due
    pRow({ reference: 'C', status: 'contacted', follow_up_date: '2026-12-18', next_action: 'Call' }),     // follow-up today
    pRow({ reference: 'D', status: 'contacted', follow_up_date: '2026-12-22' }),                         // future -> not due
    pRow({ reference: 'E', status: 'proposal_sent', status_changed_at: '2026-12-14T10:00:00Z' }),        // offer 4 days -> chase
    pRow({ reference: 'F', status: 'proposal_sent', status_changed_at: '2026-12-17T10:00:00Z' }),        // offer 1 day -> not due
    pRow({ reference: 'G', status: 'converted' }), pRow({ reference: 'H', status: 'nurture' })
  ];
  const due = pipeline.dueFollowUps(rows, now);
  assert.deepStrictEqual(due.map((d) => d.row.reference + ':' + d.kind), ['A:no_reply', 'C:follow_up', 'E:chase_offer']);
  // Friday evening enquiry is not "late" on Monday 07:00 (weekend skipped).
  const fri = pRow({ created_at: '2026-12-18T18:00:00Z' });
  assert.strictEqual(pipeline.dueFollowUps([fri], new Date('2026-12-21T07:00:00Z')).length, 0);
  assert.strictEqual(pipeline.dueFollowUps([fri], new Date('2026-12-21T19:00:00Z')).length, 1);
});

test('pipeline: target progress counts wins this month (coaching) and quarter (consultancy)', () => {
  const now = new Date('2026-12-19T12:00:00Z');
  const rows = [
    pRow({ status: 'converted', converted_at: '2026-12-03T10:00:00Z', monthly_value: 159 }),
    pRow({ status: 'converted', converted_at: '2026-11-28T10:00:00Z', monthly_value: 129 }),
    pRow({ enquiry_type: 'organisational', status: 'converted', converted_at: '2026-10-05T10:00:00Z' }),
    pRow({ enquiry_type: 'organisational', status: 'converted', converted_at: '2026-09-30T10:00:00Z' }),
    pRow({ created_at: '2026-12-10T10:00:00Z' }), pRow({ status: 'spam', created_at: '2026-12-10T10:00:00Z' })
  ];
  const t = pipeline.targetProgress(rows, now);
  assert.strictEqual(t.coaching.won, 1);
  assert.strictEqual(t.coaching.newMonthly, 159);
  assert.strictEqual(t.consultancy.won, 1);
  assert.deepStrictEqual([t.coaching.min, t.coaching.max, t.consultancy.min, t.consultancy.max], [4, 10, 1, 2]);
  assert.strictEqual(t.enquiriesThisMonth.individual, 3, 'spam excluded');
});

test('pipeline: offer email uses the tier price and its FITR link when set', () => {
  const row = pRow();
  const noLink = pipeline.offerEmail(row, 'base');
  assert(noLink.text.includes('BASE at £129 per month'));
  assert(noLink.text.includes('reply to this email and I will send your payment link'));
  assert.strictEqual(noLink.hasPaymentLink, false);
  const savedLink = SETTINGS.funnel.paymentLinks.precision;
  SETTINGS.funnel.paymentLinks.precision = 'https://app.fitr.training/p/123';
  try {
    const withLink = pipeline.offerEmail(row, 'precision');
    assert(withLink.text.includes('https://app.fitr.training/p/123'));
    assert.strictEqual(withLink.hasPaymentLink, true);
  } finally { SETTINGS.funnel.paymentLinks.precision = savedLink; }
  assert.strictEqual(pipeline.offerEmail(row, 'unsure'), null);
});

test('acknowledgement email promises a reply within one working day; booking button only when configured', () => {
  const r = { enquiry_type: 'individual', reference: 'NE-C-1', first_name: 'Alex', preferred_contact_method: 'email', marketing_consent: false };
  const m = enquiry.renderAcknowledgementEmail(r);
  assert(m.text.includes('will be in touch within one working day to arrange a short call'));
  assert(!m.html.includes('Book your call'));
  SETTINGS.funnel.bookingUrl = 'https://cal.com/nordr/call';
  try {
    const b = enquiry.renderAcknowledgementEmail(r);
    assert(b.html.includes('href="https://cal.com/nordr/call"') && b.text.includes('https://cal.com/nordr/call'));
  } finally { SETTINGS.funnel.bookingUrl = ''; }
});

test('follow-up reminder email lists each lead under its reason and links to the pipeline', () => {
  const now = new Date('2026-12-18T07:00:00Z');
  const due = pipeline.dueFollowUps([pRow({ reference: 'NE-C-AAA', full_name: 'Alex <b>Morgan</b>' })], now);
  const m = followups.renderReminderEmail(due, now);
  assert.strictEqual(m.subject, 'NORDR follow-ups: 1 lead needs you today');
  assert(m.html.includes('Waiting for your first reply') && m.html.includes('NE-C-AAA'));
  assert(m.html.includes('Alex &lt;b&gt;Morgan&lt;/b&gt;'), 'names are escaped');
  assert(m.text.includes('/admin/enquiries'));
});

test('E2E: follow-up job needs the cron secret, emails contact@ once when something is due, and stays quiet otherwise', async () => {
  await withEnv(envFor(), async () => {
    const saved = fake.state.rows;
    try {
      fake.state.emails = [];
      fake.state.rows = [pRow({ reference: 'NE-C-OLD', created_at: '2026-01-05T09:00:00Z' }), pRow({ reference: 'NE-C-WON', status: 'converted', created_at: '2026-01-05T09:00:00Z' })];
      assert.strictEqual((await get(sitePort, '/api/performance-enquiry/follow-ups')).status, 401);
      const dry = await get(sitePort, '/api/performance-enquiry/follow-ups?dry=1', { Authorization: 'Bearer cron-secret' });
      assert.strictEqual(dry.status, 200);
      assert.strictEqual(dry.body.due, 1);
      assert.strictEqual(fake.state.emails.length, 0, 'dry run sends nothing');
      const r = await get(sitePort, '/api/performance-enquiry/follow-ups', { Authorization: 'Bearer cron-secret' });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.sent, true);
      assert.strictEqual(fake.state.emails.length, 1);
      assert.deepStrictEqual(fake.state.emails[0].body.to, ['contact@nordrperformance.com']);
      assert(fake.state.emails[0].body.text.includes('NE-C-OLD') && !fake.state.emails[0].body.text.includes('NE-C-WON'));
      fake.state.rows = [pRow({ status: 'converted' })];
      const quiet = await get(sitePort, '/api/performance-enquiry/follow-ups', { Authorization: 'Bearer cron-secret' });
      assert.strictEqual(quiet.body.sent, false);
      assert.strictEqual(fake.state.emails.length, 1, 'nothing due, nothing sent');
    } finally { fake.state.rows = saved; }
  });
});

test('site: pipeline admin page, cron and migration are wired', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'admin/enquiries/index.html'), 'utf8');
  assert(html.indexOf('performance-enquiry-settings.js') < html.indexOf('enquiry-pipeline.js') && html.includes('admin-enquiries.js'));
  ['admin/index.html', 'admin/leads/index.html', 'admin/lead/index.html'].forEach((f) =>
    assert(fs.readFileSync(path.join(root, f), 'utf8').includes('href="/admin/enquiries"'), f + ' links to Enquiries'));
  const vercel = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  assert(vercel.crons.some((c) => c.path === '/api/performance-enquiry/follow-ups'));
  const sql = fs.readFileSync(path.join(root, 'supabase/migrations/009_enquiry_pipeline.sql'), 'utf8');
  assert(/grant update \(status, next_action, follow_up_date, internal_notes, won_service, monthly_value, project_value, lost_reason\)/.test(sql), 'admins can update pipeline fields only');
  const done = fs.readFileSync(path.join(root, 'assets/performance-enquiry.js'), 'utf8');
  assert(!done.includes('will be in contact to discuss the next steps'));
});

// ------------------------------------------------------------------ Runner

(async () => {
  fake = createFakeServices();
  fakePort = await listen(fake.server);
  site = require('../scripts/dev-server');
  sitePort = await listen(site);

  for (const t of tests) {
    try {
      await t.fn();
      passed++;
      console.log('ok:', t.name);
    } catch (e) {
      failed++;
      console.error('FAIL:', t.name, '\n   ', e && e.message ? e.message : e);
    }
  }
  fake.server.close();
  site.close();
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
