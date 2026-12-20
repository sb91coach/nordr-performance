'use strict';

/**
 * "Follow-ups" section for the Monday weekly report: what in the client
 * pipeline needs Sam this week, next to the website numbers.
 *
 * Built from Performance Enquiries plus Org System Check leads (same rows the
 * /admin/enquiries tracker shows), using the same rules as the daily reminder.
 */

const pipeline = require('../assets/enquiry-pipeline.js');
const followups = require('./enquiry-followups');

const SITE = 'https://nordrperformance.com';
const DAY = 24 * 60 * 60 * 1000;

function esc(v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function who(r) {
  const name = r.full_name || r.first_name || 'Unknown';
  return r.enquiry_type !== 'individual' && r.organisation ? name + ' (' + r.organisation + ')' : name;
}

function typeLabel(r) {
  return r.source === 'system_check' ? 'Org System Check' : r.enquiry_type === 'organisational' ? 'Consultancy' : 'Coaching';
}

function day(v) {
  return new Date(v).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/London' });
}

function contacted(r) {
  if (r.source === 'system_check') return r.status !== 'new';
  return Boolean(r.last_contacted_at || r.first_contacted_at) || !['new', 'in_review'].includes(r.status || 'new');
}

/**
 * rows: enquiries and System Check rows (see enquiry-followups.systemCheckRows).
 * Returns { counts, groups: [{ title, items: [{ who, type, detail }] }], targets }.
 */
function buildDigest(rows, now) {
  now = now || new Date();
  const open = rows.filter(pipeline.isOpen);
  const enquiries = rows.filter((r) => r.source !== 'system_check');
  const today = now.toISOString().slice(0, 10);
  const weekAhead = new Date(now.getTime() + 7 * DAY).toISOString().slice(0, 10);
  const item = (r, detail) => ({ who: who(r), type: typeLabel(r) + (r.reference && r.source !== 'system_check' ? ', ' + r.reference : ''), detail: detail });

  const due = pipeline.dueFollowUps(rows, now).map((d) => item(d.row, d.reason));
  const dueIds = new Set(pipeline.dueFollowUps(rows, now).map((d) => d.row.id));

  const notContacted = open.filter((r) => !contacted(r) && !dueIds.has(r.id))
    .map((r) => item(r, 'Arrived ' + day(r.created_at) + ', no contact yet'));

  const upcoming = open.filter((r) => r.follow_up_date && String(r.follow_up_date).slice(0, 10) > today && String(r.follow_up_date).slice(0, 10) <= weekAhead)
    .sort((a, b) => String(a.follow_up_date).localeCompare(String(b.follow_up_date)))
    .map((r) => item(r, 'Follow-up ' + day(String(r.follow_up_date).slice(0, 10) + 'T12:00:00Z') + (r.next_action ? ': ' + r.next_action : '')));

  // Open enquiries where a call has happened or been booked but no report has gone out.
  const reportsToSend = open.filter((r) => r.source !== 'system_check' && ['contacted', 'discovery_booked', 'proposal_sent'].includes(r.status) && !r.report_sent_at)
    .map((r) => item(r, (r.report_status === 'draft' ? 'Report drafted, not sent' : 'No report sent yet') + ' (' + pipeline.stageLabel(r.status) + ')'));

  const t = pipeline.targetProgress(enquiries, now);
  const counts = {
    open: open.length,
    due: due.length,
    notContacted: notContacted.length,
    upcoming: upcoming.length,
    reportsToSend: reportsToSend.length
  };
  return {
    counts: counts,
    targets: t,
    groups: [
      { title: 'Needs you now', items: due },
      { title: 'Not contacted yet', items: notContacted },
      { title: 'Report still to send', items: reportsToSend },
      { title: 'Follow-ups due this week', items: upcoming }
    ]
  };
}

function renderDigest(d) {
  const t = d.targets;
  const summary = [
    d.counts.open + ' open lead' + (d.counts.open === 1 ? '' : 's'),
    d.counts.due + ' need' + (d.counts.due === 1 ? 's' : '') + ' you now',
    'coaching won this month ' + t.coaching.won + ' of ' + t.coaching.min + '-' + t.coaching.max,
    'consultancy won this quarter ' + t.consultancy.won + ' of ' + t.consultancy.min + '-' + t.consultancy.max
  ].join(' · ');
  const groups = d.groups.filter((g) => g.items.length);

  let html = '<h3 style="font-family:Arial,Helvetica,sans-serif;font-size:17px;margin:0 0 6px;">Follow-ups this week</h3>' +
    '<p style="color:#555;font-size:13px;margin:0 0 12px;">' + esc(summary) + '</p>';
  if (!groups.length) {
    html += '<p style="font-size:14px;margin:0 0 8px;">Nothing outstanding. Every lead has been contacted and no follow-ups are due this week.</p>';
  }
  groups.forEach((g) => {
    html += '<p style="font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#4a5a46;margin:16px 0 6px;font-weight:700;">' + esc(g.title) + ' (' + g.items.length + ')</p>' +
      g.items.map((i) => '<div style="border:1px solid #deded8;padding:10px 12px;margin:0 0 6px;font-size:14px;"><strong>' + esc(i.who) + '</strong> ' +
        '<span style="color:#687470;font-size:12px;">' + esc(i.type) + '</span><div style="margin-top:3px;">' + esc(i.detail) + '</div></div>').join('');
  });
  html += '<p style="margin:14px 0 0;"><a href="' + SITE + '/admin/enquiries" style="display:inline-block;background:#1a1a1a;color:#ffffff;text-decoration:none;padding:10px 16px;font-size:13px;">Open the tracker</a></p>' +
    '<hr style="border:none;border-top:1px solid #ddd;margin:28px 0;">';

  const text = ['FOLLOW-UPS THIS WEEK', summary];
  if (!groups.length) text.push('Nothing outstanding.');
  groups.forEach((g) => {
    text.push('', g.title.toUpperCase() + ' (' + g.items.length + ')');
    g.items.forEach((i) => text.push('- ' + i.who + ' [' + i.type + ']: ' + i.detail));
  });
  text.push('', 'Open the tracker: ' + SITE + '/admin/enquiries', '', '----------------------------------------', '');

  const subjectPart = d.counts.due ? d.counts.due + ' follow-up' + (d.counts.due === 1 ? '' : 's') + ' due' : '';
  return { html: html, text: text.join('\n'), subjectPart: subjectPart };
}

/** Reads the pipeline with the service role. Returns rows, or null if the enquiry table can't be read. */
async function loadPipeline(services, db) {
  const base = 'id,reference,enquiry_type,status,full_name,first_name,email,organisation,created_at,next_action,follow_up_date,status_changed_at,converted_at,monthly_value,system_check_submission_id';
  const q = (fields) => services.supabaseFetch(db, '/rest/v1/performance_enquiries?status=neq.spam&order=created_at.asc&limit=500&select=' + fields, { timeout: 10000 });
  let r = await q(base + ',first_contacted_at,last_contacted_at,report_status,report_sent_at');
  if (!r.ok && r.status === 400) r = await q(base);
  if (!r.ok || !Array.isArray(r.data)) return null;
  const sc = await services.supabaseFetch(db, '/rest/v1/system_check_submissions?order=created_at.asc&limit=500' +
    '&select=id,created_at,contacts(first_name,last_name,work_email,organisation),consultancy_cases(engagement_status,next_action,follow_up_date,updated_at)', { timeout: 10000 });
  return r.data.concat(sc.ok && Array.isArray(sc.data) ? followups.systemCheckRows(sc.data, r.data) : []);
}

module.exports = { buildDigest, renderDigest, loadPipeline };
