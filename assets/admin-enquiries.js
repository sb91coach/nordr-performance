import { requireAdmin, logoutAdmin, formatDate, formatDateInput, escapeHtml, showError } from './admin-core.js';
import { initFollowUp, openFollowUp } from './admin-enquiry-followup.js';

const P = window.NORDREnquiryPipeline;
const S = window.NORDREnquirySettings || {};

const FIELDS_FULL = 'id,reference,enquiry_type,support_type_label,status,full_name,first_name,email,phone,organisation,job_title,' +
  'preferred_contact_method,preferred_contact_times,budget_range,objectives,anticipated_start,referral_source,responses,analysis,created_at,updated_at,' +
  'next_action,follow_up_date,internal_notes,won_service,monthly_value,project_value,lost_reason,status_changed_at,converted_at,system_check_submission_id';
// Added by migration 012. The page still works without them.
const FIELDS_FOLLOWUP = ',first_contacted_at,last_contacted_at,call_request_sent_at,report_status,report_sent_at';

let rows = [];
let current = null;

function typeLabel(r) { return r.source === 'system_check' ? 'Org System Check' : r.enquiry_type === 'organisational' ? 'Consultancy' : 'Coaching'; }
function who(r) { return r.enquiry_type !== 'individual' && r.organisation ? r.organisation : (r.full_name || '—'); }
function money(n) { return '£' + Math.round(Number(n) || 0).toLocaleString('en-GB'); }

function response(r, id) {
  const list = Array.isArray(r.responses) ? r.responses : [];
  return list.find((a) => a && a.id === id) || null;
}
function answer(r, id) { const a = response(r, id); return a ? String(a.answer || '') : ''; }

async function load(ctx) {
  const query = (fields) => ctx.supabase
    .from('performance_enquiries')
    .select(fields)
    .neq('status', 'spam')
    .order('created_at', { ascending: false });
  let { data, error } = await query(FIELDS_FULL + FIELDS_FOLLOWUP);
  if (error) ({ data, error } = await query(FIELDS_FULL));
  if (error) throw error;
  return data || [];
}

// Org System Check leads keep their own status (set on /admin/leads/:id). This maps
// it onto the pipeline stages so the tracker can filter and flag them.
const SC_STAGE = {
  'New': 'new',
  'Reviewed': 'in_review',
  'Discovery Booked': 'discovery_booked',
  'Diagnostic Proposed': 'proposal_sent',
  'Active': 'converted',
  'Closed': 'closed'
};

async function loadSystemChecks(ctx, enquiries) {
  const { data, error } = await ctx.supabase
    .from('system_check_submissions')
    .select('id,created_at,contacts(first_name,last_name,work_email,organisation,role,sector),consultancy_cases(engagement_status,next_action,follow_up_date,updated_at)')
    .order('created_at', { ascending: false });
  if (error) return [];
  // A System Check shared inside a Performance Enquiry is already on the tracker as that enquiry.
  const linked = new Set(enquiries.map((e) => e.system_check_submission_id).filter(Boolean));
  return (data || []).filter((sc) => !linked.has(sc.id)).map((sc) => {
    const c = sc.contacts || {};
    const k = (Array.isArray(sc.consultancy_cases) ? sc.consultancy_cases[0] : sc.consultancy_cases) || {};
    const engagement = k.engagement_status || 'New';
    const status = SC_STAGE[engagement] || 'new';
    return {
      source: 'system_check',
      id: 'sc-' + sc.id,
      submission_id: sc.id,
      enquiry_type: 'system_check',
      reference: [((c.first_name || '') + ' ' + (c.last_name || '')).trim(), c.sector].filter(Boolean).join(' · '),
      full_name: ((c.first_name || '') + ' ' + (c.last_name || '')).trim(),
      email: c.work_email || '',
      organisation: c.organisation || '',
      sector: c.sector || '',
      status: status,
      engagement_status: engagement,
      created_at: sc.created_at,
      status_changed_at: engagement === 'New' ? sc.created_at : (k.updated_at || sc.created_at),
      next_action: k.next_action || '',
      follow_up_date: k.follow_up_date || null
    };
  });
}

function stageText(r) { return r.source === 'system_check' ? r.engagement_status : P.stageLabel(r.status); }

const CONTACTED_STAGES = ['contacted', 'discovery_booked', 'proposal_sent', 'converted'];

/** Has Sam been in touch yet? { done, label } */
function followedUp(r) {
  if (r.source === 'system_check') return r.engagement_status === 'New' ? { done: false, label: 'Not yet' } : { done: true, label: 'Yes (' + r.engagement_status + ')' };
  if (r.last_contacted_at) return { done: true, label: 'Emailed ' + formatDate(r.last_contacted_at) };
  if (r.first_contacted_at) return { done: true, label: 'Yes, ' + formatDate(r.first_contacted_at) };
  if (CONTACTED_STAGES.includes(r.status)) return { done: true, label: 'Yes' };
  if (r.status === 'nurture' || r.status === 'closed') return { done: true, label: '—' };
  return { done: false, label: 'Not yet' };
}

function reportLabel(r) {
  if (r.source === 'system_check') return 'Results emailed';
  if (r.report_sent_at) return 'Sent ' + formatDate(r.report_sent_at) + (r.report_status === 'draft' ? ' (new draft)' : '');
  if (r.report_status === 'draft') return 'Draft';
  return '—';
}

function renderMetrics() {
  const now = new Date();
  const enquiries = rows.filter((r) => r.source !== 'system_check');
  const checks = rows.filter((r) => r.source === 'system_check');
  const t = P.targetProgress(enquiries, now);
  const due = P.dueFollowUps(rows, now);
  document.getElementById('m-coaching').textContent = t.coaching.won + ' / ' + t.coaching.min + '-' + t.coaching.max;
  document.getElementById('m-coaching-sub').textContent = t.coaching.newMonthly ? '+' + money(t.coaching.newMonthly) + ' a month' : 'Target ' + t.coaching.min + ' to ' + t.coaching.max + ' a month';
  document.getElementById('m-consultancy').textContent = t.consultancy.won + ' / ' + t.consultancy.min + '-' + t.consultancy.max;
  document.getElementById('m-consultancy-sub').textContent = 'Target ' + t.consultancy.min + ' to ' + t.consultancy.max + ' a quarter';
  const e = t.enquiriesThisMonth;
  document.getElementById('m-enquiries').textContent = String((e.individual || 0) + (e.organisational || 0));
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const scMonth = checks.filter((r) => new Date(r.created_at) >= monthStart).length;
  document.getElementById('m-enquiries-sub').textContent = (e.individual || 0) + ' coaching · ' + (e.organisational || 0) + ' consultancy' +
    (scMonth ? ' · +' + scMonth + ' Org System Check' + (scMonth === 1 ? '' : 's') : '');
  document.getElementById('m-due').textContent = String(due.length);
  const c = P.countByStage(enquiries);
  document.getElementById('stage-counts').textContent = P.STAGES
    .filter((s) => s.value !== 'spam')
    .map((s) => s.label + ' ' + (c[s.value] || 0)).join('  ·  ');
}

function filtered() {
  const q = document.getElementById('f-q').value.trim().toLowerCase();
  const type = document.getElementById('f-type').value;
  const stage = document.getElementById('f-stage').value;
  const dueIds = new Set(P.dueFollowUps(rows, new Date()).map((d) => d.row.id));
  return rows.filter((r) => {
    if (type && r.enquiry_type !== type && !(type === 'org_all' && r.enquiry_type !== 'individual')) return false;
    if (stage === 'open' && !P.isOpen(r)) return false;
    if (stage === 'due' && !dueIds.has(r.id)) return false;
    if (stage === 'not_followed' && followedUp(r).done) return false;
    if (stage === 'no_report' && (r.report_sent_at || r.status === 'closed' || r.source === 'system_check')) return false;
    if (!q) return true;
    return [r.full_name, r.email, r.organisation, r.reference].some((v) => String(v || '').toLowerCase().includes(q));
  });
}

function renderList() {
  const list = filtered();
  const tbody = document.getElementById('rows');
  const cards = document.getElementById('cards');
  document.getElementById('count').textContent = list.length + (list.length === 1 ? ' enquiry' : ' enquiries');
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="muted">Nothing here.</td></tr>';
    cards.innerHTML = '<p class="empty">Nothing here.</p>';
    return;
  }
  tbody.innerHTML = list.map((r) =>
    '<tr data-id="' + escapeHtml(r.id) + '" tabindex="0">' +
      '<td>' + escapeHtml(who(r)) + '<div class="muted">' + escapeHtml(r.email) + '</div></td>' +
      '<td>' + escapeHtml(typeLabel(r)) + '</td>' +
      '<td>' + escapeHtml(formatDate(r.created_at)) + '<div class="muted">' + escapeHtml(r.reference) + '</div></td>' +
      '<td><span class="status-pill">' + escapeHtml(stageText(r)) + '</span></td>' +
      '<td' + (followedUp(r).done ? '' : ' class="fu-flag"') + '>' + escapeHtml(followedUp(r).label) + '</td>' +
      '<td>' + escapeHtml(reportLabel(r)) + '</td>' +
      '<td class="muted">' + escapeHtml(r.next_action || '—') + '</td>' +
      '<td>' + escapeHtml(r.follow_up_date ? formatDate(r.follow_up_date) : '—') + '</td>' +
    '</tr>').join('');
  cards.innerHTML = list.map((r) =>
    '<a class="stack-card" href="#" data-id="' + escapeHtml(r.id) + '">' +
      '<div class="org">' + escapeHtml(who(r)) + '</div>' +
      '<div class="meta">' + escapeHtml(typeLabel(r)) + ' · ' + escapeHtml(formatDate(r.created_at)) + '</div>' +
      '<div class="meta"><span class="status-pill">' + escapeHtml(stageText(r)) + '</span></div>' +
      '<div class="meta">Followed up: ' + escapeHtml(followedUp(r).label) + ' · Report: ' + escapeHtml(reportLabel(r)) + '</div>' +
      '<div class="meta">Next: ' + escapeHtml(r.next_action || '—') + '</div>' +
    '</a>').join('');
  document.querySelectorAll('[data-id]').forEach((el) => {
    const open = (e) => { e.preventDefault(); openEditor(el.getAttribute('data-id')); };
    el.addEventListener('click', open);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(e); });
  });
}

function summaryHtml(r) {
  const a = r.analysis || {};
  const items = [
    ['Contact', [r.email, r.phone].filter(Boolean).join(' · ')],
    ['Prefers', [r.preferred_contact_method, r.preferred_contact_times].filter(Boolean).join(', ')],
    ['Asked for', r.support_type_label || ''],
    ['Tier chosen', answer(r, 'B21')],
    ['Budget', r.budget_range || ''],
    ['Start', r.anticipated_start || ''],
    ['Objectives', r.objectives || ''],
    ['Heard via', r.referral_source || ''],
    ['AI read', [a.headline, a.fit && a.fit.recommendation].filter(Boolean).join(' · Fit: ')]
  ].filter((x) => x[1]);
  return '<dl style="display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;margin:0 0 18px">' +
    items.map((x) => '<dt class="muted">' + escapeHtml(x[0]) + '</dt><dd style="margin:0">' + escapeHtml(x[1]) + '</dd>').join('') + '</dl>';
}

function openEditor(id) {
  const found = rows.find((r) => r.id === id);
  if (found && found.source === 'system_check') {
    // System Check leads have their own page: results, discovery brief, status and notes.
    window.location.href = '/admin/leads/' + encodeURIComponent(found.submission_id);
    return;
  }
  current = found;
  if (!current) return;
  const r = current;
  const ind = r.enquiry_type === 'individual';
  document.getElementById('ed-title').textContent = who(r);
  document.getElementById('ed-sub').textContent = typeLabel(r) + ' · ' + r.reference + ' · received ' + formatDate(r.created_at);
  document.getElementById('ed-summary').innerHTML = summaryHtml(r);
  document.getElementById('ed-status').value = r.status || 'new';
  document.getElementById('ed-followup').value = formatDateInput(r.follow_up_date);
  document.getElementById('ed-next').value = r.next_action || '';
  document.getElementById('ed-won').value = r.won_service || '';
  document.getElementById('ed-mrr').value = r.monthly_value == null ? '' : r.monthly_value;
  document.getElementById('ed-project').value = r.project_value == null ? '' : r.project_value;
  document.getElementById('ed-lost').value = r.lost_reason || '';
  document.getElementById('ed-notes').value = r.internal_notes || '';
  show('ed-won-wrap', ind);
  show('ed-mrr-wrap', ind);
  show('ed-project-wrap', !ind);
  show('offer-wrap', ind);
  document.getElementById('ed-flash').hidden = true;
  document.getElementById('offer-text').value = '';
  document.getElementById('offer-note').textContent = '';
  const chosen = response(r, 'B21');
  const offerSel = document.getElementById('offer-tier');
  if (r.won_service) offerSel.value = r.won_service;
  else if (chosen && [...offerSel.options].some((o) => o.value === chosen.value)) offerSel.value = chosen.value;
  const editor = document.getElementById('editor');
  editor.hidden = false;
  document.getElementById('followup').hidden = false;
  openFollowUp(r);
  editor.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function show(id, on) { document.getElementById(id).style.display = on ? '' : 'none'; }

function numOrNull(id) {
  const v = document.getElementById(id).value;
  return v === '' ? null : Number(v);
}

function wireEditor(ctx) {
  const statusSel = document.getElementById('ed-status');
  P.STAGES.forEach((s) => { const o = document.createElement('option'); o.value = s.value; o.textContent = s.label; statusSel.appendChild(o); });
  const tiers = (S.coachingServices || []).filter((t) => t.price != null);
  const wonSel = document.getElementById('ed-won');
  const offerSel = document.getElementById('offer-tier');
  tiers.forEach((t) => {
    [wonSel, offerSel].forEach((sel) => { const o = document.createElement('option'); o.value = t.value; o.textContent = t.name + ' (£' + t.price + ')'; sel.appendChild(o); });
  });
  wonSel.addEventListener('change', () => {
    const t = tiers.find((x) => x.value === wonSel.value);
    if (t && document.getElementById('ed-mrr').value === '') document.getElementById('ed-mrr').value = t.price;
  });

  document.getElementById('ed-close').addEventListener('click', () => {
    document.getElementById('editor').hidden = true;
    document.getElementById('followup').hidden = true;
    current = null;
  });
  initFollowUp(ctx, (r) => {
    if (current === r) document.getElementById('ed-status').value = r.status || 'new';
    renderMetrics();
    renderList();
  });

  document.getElementById('ed-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!current) return;
    const flash = document.getElementById('ed-flash');
    const btn = document.getElementById('ed-save');
    flash.hidden = true;
    btn.disabled = true;
    const ind = current.enquiry_type === 'individual';
    const patch = {
      status: statusSel.value,
      follow_up_date: document.getElementById('ed-followup').value || null,
      next_action: document.getElementById('ed-next').value.trim() || null,
      internal_notes: document.getElementById('ed-notes').value.trim() || null,
      lost_reason: document.getElementById('ed-lost').value.trim() || null,
      won_service: ind ? (wonSel.value || null) : null,
      monthly_value: ind ? numOrNull('ed-mrr') : null,
      project_value: ind ? null : numOrNull('ed-project')
    };
    try {
      const { data, error } = await ctx.supabase.from('performance_enquiries').update(patch).eq('id', current.id)
        .select('status,status_changed_at,converted_at').maybeSingle();
      if (error) throw error;
      Object.assign(current, patch, data || {});
      flash.className = 'flash ok';
      flash.textContent = 'Saved.';
      renderMetrics();
      renderList();
    } catch (err) {
      flash.className = 'flash';
      flash.textContent = 'Unable to save. If this keeps happening, check migration 009 has been run.';
    } finally {
      flash.hidden = false;
      btn.disabled = false;
    }
  });

  document.getElementById('offer-copy').addEventListener('click', async () => {
    if (!current) return;
    const offer = P.offerEmail(current, offerSel.value);
    const note = document.getElementById('offer-note');
    if (!offer) { note.textContent = 'Pick a tier first.'; return; }
    document.getElementById('offer-text').value = offer.text;
    try {
      await navigator.clipboard.writeText(offer.text);
      note.textContent = 'Copied.' + (offer.hasPaymentLink ? '' : ' No FITR link is set for this tier yet, so the email asks them to reply for one.');
    } catch (e) {
      note.textContent = 'Select the text below and copy it.';
    }
  });
}

document.getElementById('logout-btn').addEventListener('click', () => logoutAdmin());

requireAdmin().then(async (ctx) => {
  if (!ctx) return;
  try {
    rows = await load(ctx);
    const checks = await loadSystemChecks(ctx, rows);
    rows = rows.concat(checks).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  } catch (e) {
    showError(document.getElementById('admin-error'), 'Unable to load enquiries. Check that migrations 004 and 009 have been run in Supabase.');
    return;
  }
  document.getElementById('admin-error').hidden = true;
  document.getElementById('admin-content').hidden = false;
  wireEditor(ctx);
  renderMetrics();
  renderList();
  ['f-q', 'f-type', 'f-stage'].forEach((id) => document.getElementById(id).addEventListener(id === 'f-q' ? 'input' : 'change', renderList));
}).catch(() => {
  showError(document.getElementById('admin-error'), 'Unable to load enquiries. Please try again.');
});
