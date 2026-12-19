'use strict';

/** Org System Check emails: alert to the NORDR inbox and a snapshot copy to the respondent. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const engine = require('../lib/system-check-engine');
const scEmails = require('../lib/system-check-emails');
const { createFakeServices } = require('./fake-services');

const contact = {
  first_name: 'Jo', last_name: 'Test', work_email: 'jo@example.com', organisation: 'Example Fire <Service>',
  role: 'Head of Performance', sector: 'Emergency Services', marketing_consent: false
};
const answers = {};
engine.QUESTION_IDS.forEach((id, i) => { answers[id] = ['A', 'B', 'C', 'D'][i % 4]; });
const snapshot = engine.buildSnapshot(answers, 'We want to know if our fitness provision helps.');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('ok:', name); } catch (e) { failed++; console.error('FAIL:', name, '\n', e); }
}

(async () => {
  await test('alert email names the Org System Check, the organisation and every dimension, escaped', () => {
    const m = scEmails.renderAlertEmail(contact, snapshot, { submissionId: 'sub-1' });
    assert.match(m.subject, /^New Org System Check: Example Fire <Service>$/);
    assert.ok(m.html.includes('Example Fire &lt;Service&gt;'));
    assert.ok(!m.html.includes('<Service>'));
    engine.DIMENSIONS.forEach((id) => assert.ok(m.text.includes(snapshot.dimensions[id].label + ': ')));
    assert.ok(m.text.includes('sub-1'));
    assert.ok(m.text.includes('Do not add to marketing lists'));
  });

  await test('confirmation email gives the respondent their snapshot, three questions and the enquiry link', () => {
    const m = scEmails.renderConfirmationEmail(contact, snapshot);
    assert.strictEqual(m.subject, 'Your NORDR Org System Check snapshot');
    snapshot.priorities.forEach((p) => assert.ok(m.text.includes(p.question)));
    assert.ok(m.html.includes('/performance-enquiry/?for=consultancy&amp;from=system-check'));
    assert.ok(m.text.includes('You have not been added to any marketing list'));
  });

  await test('both emails go through Resend: alert to contact@ (reply-to respondent), copy to respondent', async () => {
    const fake = createFakeServices();
    await new Promise((r) => fake.server.listen(0, r));
    const base = 'http://127.0.0.1:' + fake.server.address().port;
    process.env.RESEND_API_URL = base + '/emails';
    try {
      const mail = { key: 'test', from: 'NORDR <enquiries@nordrperformance.com>', notifyTo: ['contact@nordrperformance.com'], ackReplyTo: 'contact@nordrperformance.com' };
      const r = await scEmails.sendSystemCheckEmails(contact, snapshot, { submissionId: 'sub-2' }, { mail: mail });
      assert.deepStrictEqual(r, { alert: 'sent', confirmation: 'sent' });
      assert.strictEqual(fake.state.emails.length, 2);
      const alert = fake.state.emails.find((e) => e.body.to[0] === 'contact@nordrperformance.com');
      const copy = fake.state.emails.find((e) => e.body.to[0] === 'jo@example.com');
      assert.strictEqual(alert.body.reply_to, 'jo@example.com');
      assert.strictEqual(copy.body.reply_to, 'contact@nordrperformance.com');
      assert.strictEqual(alert.headers['idempotency-key'], 'sc-sub-2-alert');
      fake.state.failEmails = true;
      const r2 = await scEmails.sendSystemCheckEmails(contact, snapshot, { submissionId: 'sub-3' }, { mail: mail });
      assert.deepStrictEqual(r2, { alert: 'failed', confirmation: 'failed' });
      const r3 = await scEmails.sendSystemCheckEmails(contact, snapshot, {}, { mail: null });
      assert.deepStrictEqual(r3, { alert: 'not_configured', confirmation: 'not_configured' });
    } finally {
      delete process.env.RESEND_API_URL;
      fake.server.close();
    }
  });

  await test('submit endpoint sends the emails only after the submission is stored', () => {
    const src = fs.readFileSync(path.join(__dirname, '../api/system-check/submit.js'), 'utf8');
    assert.ok(src.indexOf('sendSystemCheckEmails') > src.indexOf("result = await callRpc('create_system_check_submission')"));
    assert.ok(src.indexOf('sendSystemCheckEmails') > src.indexOf('if (!result.ok)'));
  });

  await test('site: navigation runs Approach, Coaching, Consultancy, Org System Check on every public page', () => {
    const pages = ['index.html', 'approach/index.html', 'coaching/index.html', 'consultancy/index.html', 'contact/index.html',
      'system-check/index.html', 'performance-enquiry/index.html', 'privacy/index.html', 'publications/index.html', '404.html'];
    pages.forEach((p) => {
      const html = fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
      const nav = html.match(/<div class="nav-links">([\s\S]*?)<\/div>/)[1];
      const labels = [...nav.matchAll(/>([^<]+)<\/a>/g)].map((m) => m[1]);
      assert.deepStrictEqual(labels.slice(0, 4), ['Approach', 'Coaching', 'Consultancy', 'Org System Check'], p);
      assert.ok(!/(?<!Org )System Check/.test(html.replace(/<script[\s\S]*?<\/script>/g, '')), p + ' still says "System Check" without "Org"');
    });
  });

  await test('site: homepage sections run Approach, then Coaching, then Consultancy', () => {
    const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
    const a = html.indexOf('id="approach"'), c = html.indexOf('id="coaching"'), o = html.indexOf('id="consultancy"');
    assert.ok(a > 0 && a < c && c < o);
  });

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  if (failed) process.exitCode = 1;
})();
