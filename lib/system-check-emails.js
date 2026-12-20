'use strict';

/**
 * Emails sent after an Org System Check is submitted:
 *   - an alert to the NORDR inbox with the respondent, organisation and snapshot
 *   - a copy of the System Snapshot to the respondent
 *
 * Uses the same Resend setup and email shell as the Performance Enquiry.
 */

const engine = require('./system-check-engine');
const services = require('./enquiry-services');
const { emailHelpers } = require('./performance-enquiry');
const { esc, emailShell, heading, trow, TABLE, formatLondon } = emailHelpers;

const SITE = 'https://nordrperformance.com';
const NAME = 'Org System Check';

function fullName(c) {
  return [c.first_name, c.last_name].filter(Boolean).join(' ');
}

function dimRows(snapshot) {
  return engine.DIMENSIONS.map((id) => {
    const d = snapshot.dimensions[id];
    return [d.label, d.status + ' (confidence: ' + d.confidence + ')'];
  });
}

/** Internal alert to the NORDR inbox. Reply goes straight to the respondent. */
function renderAlertEmail(contact, snapshot, meta) {
  meta = meta || {};
  const who = fullName(contact) + (contact.organisation ? ', ' + contact.organisation : '');
  const subject = 'New ' + NAME + ': ' + (contact.organisation || fullName(contact));
  const details = [
    ['Submitted', formatLondon(meta.submittedAt || snapshot.createdAt)],
    ['Submission ID', meta.submissionId || 'not returned'],
    ['Name', fullName(contact)],
    ['Work email', contact.work_email],
    ['Organisation', contact.organisation],
    ['Role', contact.role],
    ['Sector', contact.sector],
    ['Marketing', contact.marketing_consent ? 'Opted in' : 'Not opted in. Do not add to marketing lists.']
  ];
  const dims = dimRows(snapshot);
  const priorities = (snapshot.priorities || []).map((p, i) => (i + 1) + '. ' + p.question);
  const patterns = (snapshot.patterns || []).map((p) => p.name);

  const html = emailShell(subject,
    '<p style="font-size:12px;letter-spacing:0.16em;text-transform:uppercase;color:#4a5a46;margin:0 0 8px;">New ' + esc(NAME) + '</p>' +
    '<h1 style="font-size:22px;margin:0 0 6px;">' + esc(who) + '</h1>' +
    '<p style="color:#687470;margin:0 0 4px;font-size:14px;">An organisational lead. Reply to this email to respond directly. They have also been emailed a copy of their snapshot.</p>' +
    heading('Respondent') + TABLE + details.map((x) => trow(x[0], x[1])).join('') + '</table>' +
    heading('System Snapshot') + TABLE + dims.map((x) => trow(x[0], x[1])).join('') + '</table>' +
    heading('Three priority questions') + TABLE + trow('Questions', priorities.join('\n')) + '</table>' +
    (patterns.length ? heading('Patterns detected') + TABLE + trow('Patterns', patterns.join('\n')) + '</table>' : '') +
    heading('Context note') + TABLE + trow('In their words', snapshot.context || '') + '</table>' +
    '<p style="font-size:13px;color:#687470;margin:22px 0 0;">Full responses are stored in Supabase (system_check_submissions). Suggested next step: offer a short discovery conversation about the priority questions.</p>'
  );

  const text = [subject, '',
    'RESPONDENT', ...details.map((x) => x[0] + ': ' + (x[1] || '-')), '',
    'SYSTEM SNAPSHOT', ...dims.map((x) => x[0] + ': ' + x[1]), '',
    'THREE PRIORITY QUESTIONS', ...priorities, '',
    ...(patterns.length ? ['PATTERNS DETECTED', ...patterns, ''] : []),
    'CONTEXT NOTE', snapshot.context || '-', ''
  ].join('\n');
  return { subject: subject, html: html, text: text };
}

/** Copy of the snapshot for the respondent. */
function renderConfirmationEmail(contact, snapshot) {
  const subject = 'Your NORDR ' + NAME + ' snapshot';
  const dims = engine.DIMENSIONS.map((id) => snapshot.dimensions[id]);
  const priorities = (snapshot.priorities || []).map((p) => p.question);
  const enquiryUrl = SITE + '/performance-enquiry/?for=consultancy&from=system-check';

  const dimHtml = dims.map((d) =>
    '<tr><td style="padding:10px 0;border-bottom:1px solid #ececE8;font-size:14px;font-weight:700;width:34%;vertical-align:top;">' + esc(d.label) + '</td>' +
    '<td style="padding:10px 0 10px 12px;border-bottom:1px solid #ececE8;font-size:14px;vertical-align:top;">' + esc(d.status) +
    '<div style="color:#687470;font-size:12px;margin-top:2px;">Confidence: ' + esc(d.confidence) + '</div></td></tr>').join('');

  const html = emailShell(subject,
    '<h1 style="font-size:22px;margin:0 0 16px;">Thank you, ' + esc(contact.first_name) + '.</h1>' +
    '<p style="font-size:15px;line-height:1.6;margin:0 0 14px;">Here is a copy of the System Snapshot from your NORDR ' + esc(NAME) + (contact.organisation ? ' for ' + esc(contact.organisation) : '') + '.</p>' +
    heading('Your snapshot') + TABLE + dimHtml + '</table>' +
    heading('Three questions worth investigating') +
    '<ol style="font-size:14px;line-height:1.6;padding-left:20px;margin:8px 0 0;">' + priorities.map((q) => '<li style="margin-bottom:6px;">' + esc(q) + '</li>').join('') + '</ol>' +
    '<p style="font-size:13px;line-height:1.6;color:#4a4a48;margin:20px 0 0;">The ' + esc(NAME) + ' identifies questions. It does not establish that any area, service or process is ineffective.</p>' +
    '<p style="font-size:15px;line-height:1.6;margin:22px 0 14px;"><strong>Next step:</strong> if you would like to talk through what the snapshot raises, reply to this email or start a short performance enquiry.</p>' +
    '<p style="margin:0 0 18px;"><a href="' + esc(enquiryUrl) + '" style="display:inline-block;background:#1f2a24;color:#ffffff;text-decoration:none;padding:12px 20px;font-size:14px;letter-spacing:0.06em;">Start a performance enquiry</a></p>' +
    '<p style="font-size:12px;line-height:1.6;color:#687470;margin:18px 0 0;">You are receiving this one-off email because you completed the ' + esc(NAME) + ' at nordrperformance.com. ' +
    (contact.marketing_consent
      ? 'You also chose to receive occasional NORDR insights; you can withdraw that at any time by replying to this email.'
      : 'You have not been added to any marketing list.') +
    ' Read how we handle your information at <a href="' + SITE + '/privacy/" style="color:#4a5a46;">nordrperformance.com/privacy</a>.</p>'
  );

  const text = [
    'Thank you, ' + contact.first_name + '.', '',
    'Here is a copy of the System Snapshot from your NORDR ' + NAME + (contact.organisation ? ' for ' + contact.organisation : '') + '.', '',
    'YOUR SNAPSHOT', ...dims.map((d) => d.label + ': ' + d.status + ' (confidence: ' + d.confidence + ')'), '',
    'THREE QUESTIONS WORTH INVESTIGATING', ...priorities.map((q, i) => (i + 1) + '. ' + q), '',
    'The ' + NAME + ' identifies questions. It does not establish that any area, service or process is ineffective.', '',
    'Next step: reply to this email or start a short performance enquiry: ' + enquiryUrl, '',
    'NORDR Performance', '',
    contact.marketing_consent
      ? 'You chose to receive occasional NORDR insights; reply to this email at any time to withdraw.'
      : 'You have not been added to any marketing list.',
    'Privacy notice: ' + SITE + '/privacy/'
  ].join('\n');
  return { subject: subject, html: html, text: text };
}

/**
 * Send both emails. Never throws: the submission is already stored, so an
 * email failure is logged and reported back to the caller only.
 */
async function sendSystemCheckEmails(contact, snapshot, meta, opts) {
  opts = opts || {};
  const mail = opts.mail === undefined ? services.emailConfig() : opts.mail;
  if (!mail) return { alert: 'not_configured', confirmation: 'not_configured' };
  const key = 'sc-' + (meta && meta.submissionId ? meta.submissionId : contact.work_email + '-' + snapshot.createdAt);
  const a = renderAlertEmail(contact, snapshot, meta);
  const c = renderConfirmationEmail(contact, snapshot);
  const results = await Promise.all([
    services.sendEmail(mail, { to: mail.notifyTo, replyTo: contact.work_email, subject: a.subject, html: a.html, text: a.text, idempotencyKey: key + '-alert' }),
    services.sendEmail(mail, { to: [contact.work_email], replyTo: mail.ackReplyTo, subject: c.subject, html: c.html, text: c.text, idempotencyKey: key + '-copy' })
  ]);
  if (!results[0].ok) console.error('system_check alert email failed', results[0].error);
  if (!results[1].ok) console.error('system_check confirmation email failed', results[1].error);
  return { alert: results[0].ok ? 'sent' : 'failed', confirmation: results[1].ok ? 'sent' : 'failed' };
}

module.exports = { renderAlertEmail, renderConfirmationEmail, sendSystemCheckEmails, NAME };
