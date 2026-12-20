'use strict';

/**
 * NORDR Performance Enquiry: server-side validation, record building,
 * email rendering and NORDR NEXUS payload.
 *
 * Pure functions only (no network). Used by api/performance-enquiry/*.
 */

const crypto = require('crypto');
const Q = require('../assets/performance-enquiry-questions.js');

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[A-Za-z]{2,}$/;
const PHONE_RE = /^[+()0-9 .-]{7,30}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MIN_FILL_MS = 8000;
const MAX_FILL_MS = 1000 * 60 * 60 * 24 * 14;

function clean(str, max) {
  if (str == null) return '';
  // Strip control characters except newlines and tabs; normalise whitespace ends.
  let s = String(str).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (max && s.length > max) s = s.slice(0, max);
  return s;
}

function fail(error, field) {
  return { ok: false, error: error, field: field || null };
}

/**
 * Validate and normalise a browser submission.
 * Only questions visible under the respondent's own answers are kept, so the
 * server applies the same branching as the browser and irrelevant answers
 * from an abandoned pathway are discarded.
 */
function validateSubmission(body, now) {
  now = now || Date.now();
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('Malformed payload.');

  // Spam: honeypot must be empty.
  if (clean(body.website)) return { ok: false, spam: true, error: 'Submission rejected.' };

  // Spam: the form cannot be completed faster than a person could read it.
  const startedAt = Number(body.startedAt);
  if (!Number.isFinite(startedAt) || now - startedAt < MIN_FILL_MS || now - startedAt > MAX_FILL_MS) {
    return { ok: false, spam: true, error: 'Please take a moment to review your answers, then submit again.' };
  }

  const idempotencyKey = clean(body.idempotencyKey, 64);
  if (!UUID_RE.test(idempotencyKey)) return fail('Malformed payload.');

  const rawAnswers = body.answers && typeof body.answers === 'object' && !Array.isArray(body.answers) ? body.answers : {};
  const rawOthers = body.others && typeof body.others === 'object' && !Array.isArray(body.others) ? body.others : {};

  const pathway = Q.pathwayFor(typeof rawAnswers.A04 === 'string' ? rawAnswers.A04 : null);
  if (!pathway || !Q.SUPPORT_TYPES.some((s) => s.value === rawAnswers.A04)) {
    return fail('Please tell us what type of support you are interested in.', 'A04');
  }
  if (rawAnswers.B01 === 'under_18' && pathway === 'individual') {
    return fail('Enquiries for under-18s need to come from a parent or guardian.', 'B01');
  }

  const answers = {};
  const others = {};
  let consent = null;

  for (const q of Q.QUESTIONS) {
    if (q.path !== 'all' && q.path !== pathway) continue;
    if (!Q.evaluate(q.showIf, answers)) continue;
    const raw = rawAnswers[q.id];
    const ask = q.label;

    if (q.type === 'single' || q.type === 'services') {
      const v = typeof raw === 'string' ? raw : '';
      const options = Q.optionsFor(q, answers, others);
      if (!options.some((o) => o.value === v)) {
        if (v || q.required) return fail(v ? 'Please review your answer: ' + ask : 'Please answer: ' + ask, q.id);
        continue;
      }
      answers[q.id] = v;
      if (q.other && v === q.other) {
        const o = clean(rawOthers[q.id], 200);
        if (!o) return fail('Please tell us a little more: ' + ask, q.id);
        others[q.id] = o;
      }
    } else if (q.type === 'multi') {
      const arr = Array.isArray(raw) ? raw : (raw == null ? [] : null);
      if (!arr || arr.some((x) => typeof x !== 'string')) return fail('Please review your answer: ' + ask, q.id);
      const allowed = new Set(q.options.map((o) => o.value));
      const uniq = Array.from(new Set(arr));
      if (uniq.some((x) => !allowed.has(x))) return fail('Please review your answer: ' + ask, q.id);
      if (!uniq.length) {
        if (q.required) return fail('Please answer: ' + ask, q.id);
        continue;
      }
      const exclusive = q.options.filter((o) => o.exclusive && uniq.indexOf(o.value) !== -1);
      if (exclusive.length && uniq.length > 1) return fail('Please review your answer: ' + ask, q.id);
      // Keep the canonical option order.
      answers[q.id] = q.options.map((o) => o.value).filter((v) => uniq.indexOf(v) !== -1);
      if (q.other && uniq.indexOf(q.other) !== -1) {
        const o = clean(rawOthers[q.id], 200);
        if (!o) return fail('Please tell us a little more: ' + ask, q.id);
        others[q.id] = o;
      }
    } else if (q.type === 'scale') {
      if (raw == null || raw === '') {
        if (q.required) return fail('Please answer: ' + ask, q.id);
        continue;
      }
      const n = Number(raw);
      if (!Number.isInteger(n) || n < q.scale.min || n > q.scale.max) return fail('Please review your answer: ' + ask, q.id);
      answers[q.id] = n;
    } else if (q.type === 'date') {
      const d = raw && typeof raw === 'object' ? raw : null;
      if (!d || !d.mode) {
        if (q.required) return fail('Please answer: ' + ask, q.id);
        continue;
      }
      if (d.mode === 'unknown') answers[q.id] = { mode: 'unknown', value: null };
      else if (d.mode === 'exact' && /^\d{4}-\d{2}-\d{2}$/.test(String(d.value)) && !isNaN(Date.parse(d.value))) answers[q.id] = { mode: 'exact', value: d.value };
      else if (d.mode === 'approx' && /^\d{4}-(0[1-9]|1[0-2])$/.test(String(d.value))) answers[q.id] = { mode: 'approx', value: d.value };
      else return fail('Please enter a date, an approximate month, or choose not known yet.', q.id);
    } else if (q.type === 'consent') {
      const c = raw && typeof raw === 'object' ? raw : {};
      if (c.privacy !== true) return fail('Please confirm you have read the privacy notice.', q.id);
      consent = { privacy: true, marketing: c.marketing === true };
    } else {
      // text, longtext, email, url, tel
      if (raw != null && typeof raw !== 'string') return fail('Please review your answer: ' + ask, q.id);
      const max = q.maxLength || 2000;
      if (typeof raw === 'string' && raw.trim().length > max) return fail('Please shorten your answer: ' + ask, q.id);
      let v = clean(raw, max);
      if (!v) {
        if (q.required) return fail('Please answer: ' + ask, q.id);
        continue;
      }
      if (q.type === 'email') {
        v = v.toLowerCase();
        if (!EMAIL_RE.test(v)) return fail('Please enter a valid email address.', q.id);
      }
      if (q.type === 'tel' && !PHONE_RE.test(v)) return fail('Please enter a valid phone number.', q.id);
      if (q.type === 'url') {
        const withScheme = /^https?:\/\//i.test(v) ? v : 'https://' + v;
        try {
          const u = new URL(withScheme);
          if (!/^https?:$/.test(u.protocol) || u.hostname.indexOf('.') === -1) throw new Error('bad');
          v = withScheme;
        } catch (e) {
          return fail('Please enter a valid website address, or leave it blank.', q.id);
        }
      }
      answers[q.id] = v;
    }
  }

  if (!consent) return fail('Please confirm you have read the privacy notice.', 'D04');

  const sc = body.systemCheck && typeof body.systemCheck === 'object' ? body.systemCheck : null;
  let systemCheck = null;
  if (sc && sc.consent === true && UUID_RE.test(String(sc.submissionId || ''))) {
    systemCheck = {
      submission_id: String(sc.submissionId).toLowerCase(),
      consent: true,
      consent_at: new Date(now).toISOString(),
      summary: sanitiseSnapshotSummary(sc.summary)
    };
  }

  const fullName = answers.A01;
  const parts = fullName.split(/\s+/);

  return {
    ok: true,
    value: {
      idempotencyKey: idempotencyKey.toLowerCase(),
      type: pathway,
      supportType: answers.A04,
      answers: answers,
      others: others,
      contact: {
        full_name: fullName,
        first_name: parts[0],
        email: answers.A02,
        location: answers.A03,
        phone: answers.D02a || null,
        organisation: answers.C01 || null,
        job_title: answers.C02 || null,
        website: answers.C03 || null
      },
      consent: consent,
      systemCheck: systemCheck,
      startedAt: startedAt
    }
  };
}

/** Keep only the small, non-sensitive Org System Check summary fields we expect. */
function sanitiseSnapshotSummary(summary) {
  if (!summary || typeof summary !== 'object') return null;
  const dims = {};
  const src = summary.dimensions && typeof summary.dimensions === 'object' ? summary.dimensions : {};
  ['objective', 'system', 'human', 'evidence', 'decision', 'outcome'].forEach((d) => {
    const v = src[d];
    if (v && typeof v === 'object') {
      dims[d] = { status: clean(v.status, 40), confidence: clean(v.confidence, 20) };
    }
  });
  const priorities = Array.isArray(summary.priorities)
    ? summary.priorities.slice(0, 3).map((p) => clean(p, 400)).filter(Boolean)
    : [];
  return { dimensions: dims, priorities: priorities };
}

/** Human-readable reference, e.g. NE-C-261218-7KQ4M (C = coaching, O = organisational). */
function generateReference(type, date) {
  const d = date || new Date();
  const yy = String(d.getUTCFullYear()).slice(2);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(5);
  let suffix = '';
  for (let i = 0; i < 5; i++) suffix += alphabet[bytes[i] % alphabet.length];
  return 'NE-' + (type === 'individual' ? 'C' : 'O') + '-' + yy + mm + dd + '-' + suffix;
}


/** Ordered list of { id, section, question, value, answer } for emails and records. */
function responseList(v) {
  const out = [];
  Q.QUESTIONS.forEach((q) => {
    if (q.type === 'consent') return;
    if (!(q.id in v.answers)) return;
    out.push({
      id: q.id,
      section: q.section,
      question: q.label,
      value: v.answers[q.id],
      other: v.others[q.id] || null,
      answer: Q.displayAnswer(q, v.answers[q.id], v.answers, v.others)
    });
  });
  return out;
}

function fieldSummary(list, field, withLabels) {
  return list
    .filter((r) => Q.BY_ID[r.id].field === field)
    .map((r) => (withLabels && Q.BY_ID[r.id].fieldLabel ? Q.BY_ID[r.id].fieldLabel + ': ' : '') + r.answer)
    .join('\n') || null;
}

function supportTypeLabel(value, others) {
  const s = Q.SUPPORT_TYPES.find((t) => t.value === value);
  if (!s) return value;
  return value === 'other' && others && others.A04 ? 'Other: ' + others.A04 : s.label;
}

/** The row stored in public.performance_enquiries (see migration 005). */
function buildRecord(v, meta) {
  const type = Q.ENQUIRY_TYPES[v.type];
  const list = responseList(v);
  return {
    reference: meta.reference,
    idempotency_key: v.idempotencyKey,
    enquiry_type: v.type,
    support_type: v.supportType,
    support_type_label: supportTypeLabel(v.supportType, v.others),
    status: 'new',
    questionnaire_version: Q.VERSION,
    full_name: v.contact.full_name,
    first_name: v.contact.first_name,
    email: v.contact.email,
    phone: v.contact.phone,
    location: v.contact.location,
    organisation: v.contact.organisation,
    job_title: v.contact.job_title,
    organisation_website: v.contact.website,
    preferred_contact_method: v.answers.D02 || null,
    preferred_contact_times: fieldSummary(list, 'contactTimes'),
    responses: list.map((r) => ({ id: r.id, section: r.section, question: r.question, value: r.value, other: r.other, answer: r.answer })),
    objectives: fieldSummary(list, 'objectives', true),
    service_requirements: fieldSummary(list, 'services', true),
    budget_range: fieldSummary(list, 'budget'),
    anticipated_start: fieldSummary(list, 'timeframe', true),
    referral_source: fieldSummary(list, 'referral'),
    privacy_acknowledged: true,
    privacy_notice_version: Q.PRIVACY_NOTICE_VERSION,
    privacy_acknowledged_at: meta.submittedAt,
    marketing_consent: v.consent.marketing,
    marketing_consent_at: v.consent.marketing ? meta.submittedAt : null,
    system_check_submission_id: v.systemCheck ? v.systemCheck.submission_id : null,
    system_check_share_consent: Boolean(v.systemCheck),
    system_check_share_consent_at: v.systemCheck ? v.systemCheck.consent_at : null,
    system_check_summary: v.systemCheck ? v.systemCheck.summary : null,
    routed_to_agent: type.routeTo.agent_id,
    routed_to_role: type.routeTo.role,
    ip_hash: meta.ipHash || null,
    submitted_at: meta.submittedAt
  };
}

/**
 * Consistent enquiry structure for NORDR NEXUS (documented in
 * docs/NEXUS_ENQUIRY_INTEGRATION.md). Built from a stored row so retries and
 * exports always produce the same shape.
 */
function nexusPayload(row) {
  const type = Q.ENQUIRY_TYPES[row.enquiry_type] || Q.ENQUIRY_TYPES.individual;
  return {
    schema: 'nordr.performance_enquiry',
    schema_version: '1.0',
    enquiry_id: row.id || null,
    reference: row.reference,
    submitted_at: row.submitted_at,
    enquiry_type: row.enquiry_type,
    enquiry_type_label: type.label,
    support_type: row.support_type,
    support_type_label: row.support_type_label,
    enquiry_status: row.status || 'new',
    routing: {
      agent_id: row.routed_to_agent || type.routeTo.agent_id,
      role: row.routed_to_role || type.routeTo.role,
      division: type.routeTo.division
    },
    contact: {
      full_name: row.full_name,
      email: row.email,
      phone: row.phone || null,
      location: row.location || null,
      organisation: row.organisation || null,
      job_title: row.job_title || null,
      organisation_website: row.organisation_website || null,
      preferred_contact_method: row.preferred_contact_method || null,
      preferred_contact_times: row.preferred_contact_times || null
    },
    responses: row.responses || [],
    objectives: row.objectives || null,
    service_requirements: row.service_requirements || null,
    budget_range: row.budget_range || null,
    anticipated_start: row.anticipated_start || null,
    referral_source: row.referral_source || null,
    consent: {
      privacy_acknowledged: Boolean(row.privacy_acknowledged),
      privacy_notice_version: row.privacy_notice_version,
      privacy_acknowledged_at: row.privacy_acknowledged_at,
      marketing_consent: Boolean(row.marketing_consent),
      marketing_consent_at: row.marketing_consent_at || null,
      system_check_share_consent: Boolean(row.system_check_share_consent),
      system_check_share_consent_at: row.system_check_share_consent_at || null
    },
    system_check: row.system_check_submission_id
      ? { submission_id: row.system_check_submission_id, summary: row.system_check_summary || null }
      : null,
    email_delivery: {
      notification_status: row.notification_status || 'pending',
      notification_sent_at: row.notification_sent_at || null,
      acknowledgement_status: row.acknowledgement_status || 'pending',
      acknowledgement_sent_at: row.acknowledgement_sent_at || null
    }
  };
}

// ---------------------------------------------------------------- Emails

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function nl2br(s) { return esc(s).replace(/\r?\n/g, '<br>'); }

function formatLondon(iso) {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/London', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: false
    }).format(new Date(iso)) + ' (UK time)';
  } catch (e) {
    return iso;
  }
}

function methodLabel(row_) {
  return Q.optionLabel(Q.BY_ID.D02, row_.preferred_contact_method) || '';
}

function emailShell(title, inner) {
  return '<!DOCTYPE html><html lang="en-GB"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + esc(title) + '</title></head>' +
    '<body style="margin:0;padding:0;background:#f2f2ef;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Helvetica,Arial,sans-serif;color:#1a1a1a;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f2ef;padding:24px 0;"><tr><td align="center">' +
    '<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:#ffffff;border:1px solid #deded8;">' +
    '<tr><td style="background:#1a1a1a;padding:22px 28px;">' +
    '<div style="color:#e6e6e1;font-size:12px;font-weight:700;letter-spacing:0.2em;text-transform:uppercase;">NORDR Performance</div>' +
    '<div style="color:#c9c1b4;font-size:11px;letter-spacing:0.14em;text-transform:uppercase;margin-top:6px;">Understand. Develop. Perform.</div>' +
    '</td></tr>' +
    '<tr><td style="padding:28px;">' + inner + '</td></tr>' +
    '<tr><td style="padding:18px 28px;border-top:1px solid #deded8;color:#687470;font-size:12px;">NORDR Performance · nordrperformance.com</td></tr>' +
    '</table></td></tr></table></body></html>';
}

function trow(label, value) {
  return '<tr><td style="padding:8px 0;border-bottom:1px solid #ececE8;color:#687470;font-size:13px;width:38%;vertical-align:top;">' + esc(label) +
    '</td><td style="padding:8px 0 8px 12px;border-bottom:1px solid #ececE8;font-size:14px;vertical-align:top;">' + nl2br(value || '-') + '</td></tr>';
}

function heading(text) {
  return '<h2 style="font-size:12px;letter-spacing:0.16em;text-transform:uppercase;color:#4a5a46;margin:28px 0 8px;">' + esc(text) + '</h2>';
}

const TABLE = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0">';

/** Email to the NORDR business inbox, with every applicable answer. */
function renderBusinessEmail(r) {
  const type = Q.ENQUIRY_TYPES[r.enquiry_type];
  const method = methodLabel(r);
  const isOrg = r.enquiry_type === 'organisational';
  const category = type.label + (isOrg && r.support_type !== 'organisational_consultancy' ? ' (' + r.support_type_label + ')' : '');

  const summary = [
    ['Reference', r.reference],
    ['Submitted', formatLondon(r.submitted_at)],
    ['Enquiry category', category],
    ['Route to', (r.routed_to_role || type.routeTo.role) + ' (' + (r.routed_to_agent || type.routeTo.agent_id) + ')']
  ];
  const contact = [
    ['Name', r.full_name],
    ['Email', r.email],
    ['Phone', r.phone],
    ['Based in', r.location]
  ].concat(isOrg ? [['Organisation', r.organisation], ['Position', r.job_title], ['Website', r.organisation_website]] : [])
    .concat([['Preferred contact method', method], ['Convenient times', r.preferred_contact_times]]);
  const key = [
    ['Performance objectives', r.objectives],
    ['Service requirements', r.service_requirements],
    ['Budget', r.budget_range],
    ['Timeframe', r.anticipated_start],
    ['Preferred contact method', method],
    ['Referral source', r.referral_source]
  ];

  // Group all responses by section.
  let responsesHtml = '';
  let current = null;
  (r.responses || []).forEach((x) => {
    if (x.section !== current) {
      if (current !== null) responsesHtml += '</table>';
      responsesHtml += heading(x.section) + TABLE;
      current = x.section;
    }
    responsesHtml += trow(x.id + '. ' + x.question, x.answer);
  });
  if (current !== null) responsesHtml += '</table>';

  let sc = '';
  const scLines = [];
  if (r.system_check_submission_id) {
    const s = r.system_check_summary || {};
    const dims = s.dimensions || {};
    const rows = [['Submission ID', r.system_check_submission_id]];
    Object.keys(dims).forEach((d) => rows.push([d.charAt(0).toUpperCase() + d.slice(1), dims[d].status + (dims[d].confidence ? ' (confidence: ' + dims[d].confidence + ')' : '')]));
    if ((s.priorities || []).length) rows.push(['Priority questions', s.priorities.map((p, i) => (i + 1) + '. ' + p).join('\n')]);
    sc = heading('Org System Check (shared with permission)') + TABLE + rows.map((x) => trow(x[0], x[1])).join('') + '</table>';
    rows.forEach((x) => scLines.push(x[0] + ': ' + x[1]));
  }

  const consents = [
    ['Privacy notice', 'Acknowledged (version ' + r.privacy_notice_version + ')'],
    ['Marketing', r.marketing_consent ? 'Opted in' : 'Not opted in. Do not add to marketing lists.'],
    ['Org System Check sharing', r.system_check_share_consent ? 'Permission given' : 'Not shared']
  ];

  const html = emailShell(type.subject,
    '<p style="font-size:12px;letter-spacing:0.16em;text-transform:uppercase;color:#4a5a46;margin:0 0 8px;">New enquiry · ' + esc(r.reference) + '</p>' +
    '<h1 style="font-size:22px;margin:0 0 6px;">' + esc(category) + '</h1>' +
    '<p style="color:#687470;margin:0 0 4px;font-size:14px;">From ' + esc(r.full_name) + (isOrg && r.organisation ? ', ' + esc(r.organisation) : '') + '. Reply to this email to respond directly.</p>' +
    heading('Summary') + TABLE + summary.map((x) => trow(x[0], x[1])).join('') + '</table>' +
    heading('Contact information') + TABLE + contact.map((x) => trow(x[0], x[1])).join('') + '</table>' +
    heading('Key details') + TABLE + key.map((x) => trow(x[0], x[1])).join('') + '</table>' +
    '<p style="font-size:12px;letter-spacing:0.16em;text-transform:uppercase;color:#1a1a1a;margin:36px 0 0;border-top:2px solid #1a1a1a;padding-top:14px;">All questionnaire responses</p>' +
    responsesHtml + sc +
    heading('Consent records') + TABLE + consents.map((x) => trow(x[0], x[1])).join('') + '</table>'
  );

  const lines = [type.subject, ''];
  const block = (title, rows) => {
    lines.push(title.toUpperCase());
    rows.forEach((x) => lines.push(x[0] + ': ' + (x[1] || '-')));
    lines.push('');
  };
  block('Summary', summary);
  block('Contact information', contact);
  block('Key details', key);
  lines.push('ALL QUESTIONNAIRE RESPONSES');
  (r.responses || []).forEach((x) => { lines.push(x.id + '. ' + x.question, '   ' + x.answer); });
  lines.push('');
  if (scLines.length) { lines.push('SYSTEM CHECK (shared with permission)'); scLines.forEach((l) => lines.push(l)); lines.push(''); }
  block('Consent records', consents);

  return { subject: type.subject, html: html, text: lines.join('\n') };
}

/** Acknowledgement to the respondent. Deliberately does not repeat their answers. */
function renderAcknowledgementEmail(r) {
  const isInd = r.enquiry_type === 'individual';
  const subject = 'NORDR Performance | We have received your enquiry (' + r.reference + ')';
  const method = (methodLabel(r) || 'email').toLowerCase();
  const funnel = Q.SETTINGS.funnel || {};
  const promise = funnel.replyPromise || 'within one working day';
  const bookingUrl = /^https:\/\//.test(funnel.bookingUrl || '') ? funnel.bookingUrl : '';
  const body = isInd
    ? 'Your responses will be reviewed to establish your current performance requirements, objectives and the most appropriate level of coaching support.'
    : 'Your enquiry will be reviewed to establish the scope, context and potential requirements of your organisation.';
  const next = isInd
    ? 'What happens next: NORDR Performance will be in touch ' + promise + ' to arrange a short call about your goals and the right level of coaching.'
    : 'What happens next: NORDR Performance will be in touch ' + promise + ' to arrange an initial discovery conversation about how NORDR Performance can support your objectives.';
  const bookLine = bookingUrl ? 'Prefer to pick a time now? Book your call: ' + bookingUrl : '';
  const firstName = r.first_name || (r.full_name || '').split(/\s+/)[0];
  const html = emailShell(subject,
    '<h1 style="font-size:22px;margin:0 0 16px;">Thank you, ' + esc(firstName) + '.</h1>' +
    '<p style="font-size:15px;line-height:1.6;margin:0 0 14px;">We have received your ' + (isInd ? 'individual coaching' : 'performance') + ' enquiry.</p>' +
    '<p style="font-size:15px;line-height:1.6;margin:0 0 14px;">' + esc(body) + '</p>' +
    '<p style="font-size:15px;line-height:1.6;margin:0 0 14px;"><strong>' + esc(next) + '</strong></p>' +
    (bookingUrl ? '<p style="margin:0 0 18px;"><a href="' + esc(bookingUrl) + '" style="display:inline-block;background:#1f2a24;color:#ffffff;text-decoration:none;padding:12px 20px;font-size:14px;letter-spacing:0.06em;">Book your call</a></p>' : '') +
    '<p style="font-size:15px;line-height:1.6;margin:0 0 14px;">You told us you would prefer to be contacted by <strong>' + esc(method) + '</strong>.</p>' +
    '<table role="presentation" cellpadding="0" cellspacing="0" style="margin:18px 0;border:1px solid #deded8;"><tr><td style="padding:14px 18px;">' +
    '<div style="font-size:11px;letter-spacing:0.16em;text-transform:uppercase;color:#687470;">Your reference</div>' +
    '<div style="font-size:18px;font-weight:700;letter-spacing:0.06em;margin-top:4px;">' + esc(r.reference) + '</div></td></tr></table>' +
    '<p style="font-size:14px;line-height:1.6;color:#4a4a48;margin:0 0 14px;">If you would like to add anything, reply to this email and quote your reference.</p>' +
    '<p style="font-size:12px;line-height:1.6;color:#687470;margin:18px 0 0;">You are receiving this one-off email because you submitted an enquiry at nordrperformance.com. ' +
    (r.marketing_consent
      ? 'You also chose to receive occasional NORDR updates; you can withdraw that at any time by replying to this email.'
      : 'You have not been added to any marketing list.') +
    ' Read how we handle your information at <a href="https://nordrperformance.com/privacy/" style="color:#4a5a46;">nordrperformance.com/privacy</a>.</p>'
  );
  const text = [
    'Thank you, ' + firstName + '.', '',
    'We have received your ' + (isInd ? 'individual coaching' : 'performance') + ' enquiry.', '',
    body, '',
    next, '',
    ...(bookLine ? [bookLine, ''] : []),
    'You told us you would prefer to be contacted by ' + method + '.', '',
    'Your reference: ' + r.reference, '',
    'If you would like to add anything, reply to this email and quote your reference.', '',
    'NORDR Performance',
    'Understand. Develop. Perform.', '',
    'Privacy notice: https://nordrperformance.com/privacy/'
  ].join('\n');
  return { subject: subject, html: html, text: text };
}

function hashIp(ip, salt) {
  if (!ip) return null;
  return crypto.createHash('sha256').update(String(salt || '') + '|' + String(ip)).digest('hex').slice(0, 32);
}

module.exports = {
  Q,
  MIN_FILL_MS,
  validateSubmission,
  generateReference,
  responseList,
  buildRecord,
  nexusPayload,
  renderBusinessEmail,
  renderAcknowledgementEmail,
  hashIp,
  emailHelpers: { esc, nl2br, emailShell, heading, trow, TABLE, formatLondon },
  EMAIL_RE,
  UUID_RE
};
