'use strict';

/**
 * Daily follow-up reminder: one internal email to the NORDR inbox listing the
 * enquiries that need action today (no reply yet, follow-up date reached, or
 * an offer with no answer). Sends nothing when there is nothing due.
 */

const pipeline = require('../assets/enquiry-pipeline.js');
const { emailHelpers } = require('./performance-enquiry');
const { esc, emailShell } = emailHelpers;

const SITE = 'https://nordrperformance.com';

const GROUPS = [
  { kind: 'no_reply', title: 'Waiting for your first reply' },
  { kind: 'follow_up', title: 'Follow-up due' },
  { kind: 'chase_offer', title: 'Offer sent, no answer yet' }
];

function who(row) {
  const name = row.full_name || row.first_name || 'Unknown';
  return row.enquiry_type === 'organisational' && row.organisation ? name + ' (' + row.organisation + ')' : name;
}

function typeLabel(row) {
  return row.source === 'system_check' ? 'Org System Check' : row.enquiry_type === 'organisational' ? 'Consultancy' : 'Coaching';
}

// Org System Check statuses (consultancy_cases) mapped onto the pipeline stages.
const SC_STAGE = { 'New': 'new', 'Reviewed': 'in_review', 'Discovery Booked': 'discovery_booked', 'Diagnostic Proposed': 'proposal_sent', 'Active': 'converted', 'Closed': 'closed' };

/** Org System Check submissions (with contact and case) as pipeline rows, skipping ones already inside an enquiry. */
function systemCheckRows(submissions, enquiries) {
  const linked = new Set((enquiries || []).map((e) => e.system_check_submission_id).filter(Boolean));
  return (submissions || []).filter((sc) => !linked.has(sc.id)).map((sc) => {
    const c = sc.contacts || {};
    const k = (Array.isArray(sc.consultancy_cases) ? sc.consultancy_cases[0] : sc.consultancy_cases) || {};
    const engagement = k.engagement_status || 'New';
    return {
      source: 'system_check',
      id: sc.id,
      reference: 'Org System Check',
      enquiry_type: 'organisational',
      full_name: ((c.first_name || '') + ' ' + (c.last_name || '')).trim(),
      email: c.work_email || '',
      organisation: c.organisation || '',
      status: SC_STAGE[engagement] || 'new',
      created_at: sc.created_at,
      status_changed_at: engagement === 'New' ? sc.created_at : (k.updated_at || sc.created_at),
      next_action: k.next_action || '',
      follow_up_date: k.follow_up_date || null
    };
  });
}

function renderReminderEmail(items, now) {
  const day = new Date(now || Date.now()).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/London' });
  const subject = 'NORDR follow-ups: ' + items.length + (items.length === 1 ? ' lead needs' : ' leads need') + ' you today';
  let html = '<h1 style="font-size:20px;margin:0 0 6px;">' + esc(items.length + (items.length === 1 ? ' lead needs' : ' leads need') + ' you today') + '</h1>' +
    '<p style="font-size:13px;color:#687470;margin:0 0 18px;">' + esc(day) + '. Reply fast: enquiries answered the same day convert far better.</p>';
  const text = [subject, ''];
  GROUPS.forEach((g) => {
    const list = items.filter((i) => i.kind === g.kind);
    if (!list.length) return;
    html += '<h2 style="font-size:13px;letter-spacing:0.14em;text-transform:uppercase;color:#4a5a46;margin:22px 0 8px;">' + esc(g.title) + ' (' + list.length + ')</h2>';
    text.push(g.title.toUpperCase());
    list.forEach((i) => {
      const r = i.row;
      const contact = [r.email, r.phone].filter(Boolean).join(' · ');
      html += '<div style="border:1px solid #deded8;padding:12px 14px;margin:0 0 8px;">' +
        '<div style="font-size:15px;font-weight:700;">' + esc(who(r)) + ' <span style="font-weight:400;color:#687470;font-size:12px;">' + esc(typeLabel(r) + ' · ' + (r.reference || '')) + '</span></div>' +
        '<div style="font-size:13px;margin-top:4px;">' + esc(i.reason) + '</div>' +
        (contact ? '<div style="font-size:12px;color:#687470;margin-top:4px;">' + esc(contact) + (r.preferred_contact_method ? ' · prefers ' + esc(r.preferred_contact_method) : '') + '</div>' : '') +
        '</div>';
      text.push('- ' + who(r) + ' [' + typeLabel(r) + ', ' + (r.reference || '') + ']: ' + i.reason + (contact ? ' (' + contact + ')' : ''));
    });
    text.push('');
  });
  html += '<p style="margin:22px 0 0;"><a href="' + SITE + '/admin/enquiries" style="display:inline-block;background:#1a1a1a;color:#ffffff;text-decoration:none;padding:11px 18px;font-size:13px;letter-spacing:0.06em;">Open the pipeline</a></p>' +
    '<p style="font-size:12px;color:#687470;margin:14px 0 0;">Update each lead\'s status in the pipeline and it drops off this list.</p>';
  text.push('Open the pipeline: ' + SITE + '/admin/enquiries');
  return { subject: subject, html: emailShell(subject, html), text: text.join('\n') };
}

module.exports = { renderReminderEmail, systemCheckRows, dueFollowUps: pipeline.dueFollowUps };
