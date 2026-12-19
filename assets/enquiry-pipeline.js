/*
 * NORDR enquiry pipeline: shared rules for the admin pipeline page
 * (/admin/enquiries) and the daily follow-up reminder email.
 *
 * Pure functions only, so the browser and the server use the same logic.
 */
(function (root, factory) {
  var settings = (typeof module === 'object' && module.exports)
    ? require('./performance-enquiry-settings.js')
    : root.NORDREnquirySettings;
  var def = factory(settings || {});
  if (typeof module === 'object' && module.exports) module.exports = def;
  else root.NORDREnquiryPipeline = def;
})(typeof self !== 'undefined' ? self : this, function (settings) {
  'use strict';

  var DAY = 24 * 60 * 60 * 1000;
  var funnel = settings.funnel || {};

  // Order matters: this is the order of the funnel.
  var STAGES = [
    { value: 'new', label: 'New' },
    { value: 'in_review', label: 'Reviewing' },
    { value: 'contacted', label: 'Contacted' },
    { value: 'discovery_booked', label: 'Call booked' },
    { value: 'proposal_sent', label: 'Offer sent' },
    { value: 'converted', label: 'Won' },
    { value: 'nurture', label: 'Nurture' },
    { value: 'closed', label: 'Lost / closed' },
    { value: 'spam', label: 'Spam' }
  ];
  var OPEN = ['new', 'in_review', 'contacted', 'discovery_booked', 'proposal_sent'];

  function stageLabel(value) {
    for (var i = 0; i < STAGES.length; i++) if (STAGES[i].value === value) return STAGES[i].label;
    return value || 'New';
  }

  function isOpen(row) { return OPEN.indexOf(row.status || 'new') !== -1; }

  /** Adds working days (Mon-Fri) to a date. */
  function addWorkingDays(date, days) {
    var d = new Date(date.getTime());
    var left = days;
    while (left > 0) {
      d = new Date(d.getTime() + DAY);
      var wd = d.getUTCDay();
      if (wd !== 0 && wd !== 6) left--;
    }
    return d;
  }

  function isoDay(date) { return date.toISOString().slice(0, 10); }

  /**
   * Which open enquiries need Sam today, and why.
   * Returns [{ row, reason, kind }] ordered most urgent first.
   */
  function dueFollowUps(rows, now) {
    now = now || new Date();
    var rules = funnel.followUp || {};
    var replyDays = rules.replyWithinDays || 1;
    var chaseDays = rules.offerChaseAfterDays || 3;
    var today = isoDay(now);
    var out = [];
    (rows || []).forEach(function (row) {
      if (!isOpen(row)) return;
      var status = row.status || 'new';
      var created = new Date(row.created_at);
      var changed = new Date(row.status_changed_at || row.created_at);
      if (row.follow_up_date && String(row.follow_up_date).slice(0, 10) <= today) {
        out.push({ row: row, kind: 'follow_up', rank: 1, reason: 'Follow-up date ' + String(row.follow_up_date).slice(0, 10) + (row.next_action ? ': ' + row.next_action : '') });
        return;
      }
      if ((status === 'new' || status === 'in_review') && addWorkingDays(created, replyDays) <= now) {
        out.push({ row: row, kind: 'no_reply', rank: 0, reason: 'No reply yet, enquired ' + isoDay(created) });
        return;
      }
      if (status === 'proposal_sent' && !row.follow_up_date && changed.getTime() + chaseDays * DAY <= now.getTime()) {
        out.push({ row: row, kind: 'chase_offer', rank: 2, reason: 'Offer sent ' + isoDay(changed) + ', no answer yet' });
      }
    });
    out.sort(function (a, b) { return a.rank - b.rank || new Date(a.row.created_at) - new Date(b.row.created_at); });
    return out;
  }

  function quarterStart(now) {
    return new Date(Date.UTC(now.getUTCFullYear(), Math.floor(now.getUTCMonth() / 3) * 3, 1));
  }

  /** Progress against Sam's targets: coaching wins this month, consultancy wins this quarter. */
  function targetProgress(rows, now) {
    now = now || new Date();
    var t = funnel.targets || {};
    var monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    var qStart = quarterStart(now);
    var coaching = 0, consultancy = 0, mrr = 0;
    var enqMonth = { individual: 0, organisational: 0 };
    (rows || []).forEach(function (r) {
      if (r.status !== 'spam' && new Date(r.created_at) >= monthStart) enqMonth[r.enquiry_type] = (enqMonth[r.enquiry_type] || 0) + 1;
      if (r.status !== 'converted') return;
      var when = new Date(r.converted_at || r.status_changed_at || r.updated_at || r.created_at);
      if (r.enquiry_type === 'individual' && when >= monthStart) { coaching++; mrr += Number(r.monthly_value) || 0; }
      if (r.enquiry_type === 'organisational' && when >= qStart) consultancy++;
    });
    return {
      coaching: { won: coaching, min: (t.coachingPerMonth || {}).min || 0, max: (t.coachingPerMonth || {}).max || 0, newMonthly: mrr },
      consultancy: { won: consultancy, min: (t.consultancyPerQuarter || {}).min || 0, max: (t.consultancyPerQuarter || {}).max || 0 },
      enquiriesThisMonth: enqMonth
    };
  }

  function countByStage(rows) {
    var c = {};
    STAGES.forEach(function (s) { c[s.value] = 0; });
    (rows || []).forEach(function (r) { var s = r.status || 'new'; c[s] = (c[s] || 0) + 1; });
    return c;
  }

  function firstName(row) {
    return row.first_name || String(row.full_name || '').split(/\s+/)[0] || 'there';
  }

  function tierFor(value) {
    var list = settings.coachingServices || [];
    for (var i = 0; i < list.length; i++) if (list[i].value === value) return list[i];
    return null;
  }

  /** A ready-to-send coaching offer (plain text), with the tier's FITR sign-up link when set. */
  function offerEmail(row, tierValue) {
    var tier = tierFor(tierValue);
    if (!tier || tier.price == null) return null;
    var link = ((funnel.paymentLinks || {})[tier.value]) || '';
    var lines = [
      'Subject: Your NORDR coaching: ' + tier.name + ' (' + (row.reference || '') + ')',
      '',
      'Hi ' + firstName(row) + ',',
      '',
      'Thanks for your time on our call. Based on what you told me, I recommend ' + tier.name + ' at £' + tier.price + ' ' + (tier.period || 'per month') + '.',
      '',
      tier.summary,
      '',
      link
        ? 'To get started, sign up here. You will set up your monthly payment and get access to the Fitr app, where your programme and check-ins live: ' + link
        : 'To get started, reply to this email and I will send your payment link.',
      '',
      'Once you are signed up I will send your onboarding questions and book your first review.',
      '',
      'Any questions, just reply.',
      '',
      'Sam',
      'NORDR Performance',
      'Understand. Develop. Perform.'
    ];
    return { text: lines.join('\n'), hasPaymentLink: Boolean(link) };
  }

  return {
    STAGES: STAGES,
    OPEN_STAGES: OPEN,
    stageLabel: stageLabel,
    isOpen: isOpen,
    addWorkingDays: addWorkingDays,
    dueFollowUps: dueFollowUps,
    targetProgress: targetProgress,
    countByStage: countByStage,
    offerEmail: offerEmail,
    funnel: funnel
  };
});
