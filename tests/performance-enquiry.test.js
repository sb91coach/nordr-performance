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

test('System Check data only travels with explicit consent', () => {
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
    NEXUS_ENQUIRY_WEBHOOK_SECRET: null
  }, extra || {});
}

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
  ['index.html', 'approach/index.html', 'system-check/index.html', 'contact/index.html', 'privacy/index.html', '404.html']
    .forEach((f) => assert(fs.readFileSync(path.join(root, f), 'utf8').includes('/performance-enquiry/'), f));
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
