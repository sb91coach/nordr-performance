/*
 * Follow-up tools inside the enquiry editor on /admin/enquiries:
 *   - Quick review + "request a follow-up call" email (edit, preview, send)
 *   - Build report: Performance Map (individual) or Initial Performance Review
 *     (organisation); edit, save, preview, send
 *   - Emails sent so far
 *
 * Every send needs two clicks (Send, then confirm), and goes through
 * /api/admin/enquiry-actions, which checks the admin session server-side.
 */
import { escapeHtml, formatDate } from './admin-core.js';

let ctx = null;
let row = null;
let onChange = function () {};
let report = null;

const $ = (id) => document.getElementById(id);

async function call(action, extra) {
  const { data } = await ctx.supabase.auth.getSession();
  const token = data && data.session ? data.session.access_token : '';
  const res = await fetch('/api/admin/enquiry-actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(Object.assign({ action: action, id: row.id }, extra || {}))
  });
  const out = await res.json().catch(() => null);
  if (!res.ok || !out || !out.ok) throw new Error((out && out.error) || 'Something went wrong (HTTP ' + res.status + ').');
  return out;
}

function note(id, text, ok) {
  const el = $(id);
  el.textContent = text || '';
  el.className = 'fu-note' + (ok ? ' ok' : '');
}

function dateTime(v) {
  if (!v) return '';
  const d = new Date(v);
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) + ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

// ------------------------------------------------------------ Quick review

function renderReview(rv) {
  if (!rv) { $('fu-review').innerHTML = ''; return; }
  const list = (items) => items && items.length ? '<ul>' + items.map((x) => '<li>' + escapeHtml(x) + '</li>').join('') + '</ul>' : '<p class="muted">None noted.</p>';
  $('fu-review').innerHTML =
    '<p class="fu-headline">' + (rv.priority ? '<span class="status-pill">' + escapeHtml(rv.priority) + ' priority</span> ' : '') + escapeHtml(rv.headline) + '</p>' +
    (rv.priority_reason ? '<p class="muted">' + escapeHtml(rv.priority_reason) + '</p>' : '') +
    (rv.fit ? '<p><strong>Fit:</strong> ' + escapeHtml(rv.fit) + '</p>' : '') +
    '<div class="grid-2"><div><h3>Watch-outs</h3>' + list(rv.flags) + '</div><div><h3>Ask on the call</h3>' + list(rv.call_questions) + '</div></div>' +
    '<p class="muted fu-small">' + (rv.source === 'claude' ? 'From the Claude analysis written when the enquiry arrived.' : 'Rule-based read of the answers.') + ' Internal only.</p>';
}

// ------------------------------------------------------------ Report editor

function sectionHtml(s, i) {
  return '<div class="fu-section" data-i="' + i + '">' +
    '<div class="fu-section-head"><input class="fu-sec-heading" type="text" maxlength="140" value="' + escapeHtml(s.heading) + '" aria-label="Section heading">' +
    '<button type="button" class="btn btn-outline fu-sec-remove" data-i="' + i + '">Remove</button></div>' +
    '<textarea class="fu-sec-body" rows="6" aria-label="Section text">' + escapeHtml(s.body) + '</textarea></div>';
}

function renderReport() {
  const has = Boolean(report && report.sections);
  $('rp-editor').hidden = !has;
  if (!has) return;
  $('rp-title').value = report.title || '';
  $('rp-intro').value = report.intro || '';
  $('rp-closing').value = report.closing || '';
  $('rp-sections').innerHTML = report.sections.map(sectionHtml).join('');
  $('rp-sections').querySelectorAll('.fu-sec-remove').forEach((b) => b.addEventListener('click', () => {
    report = readReport();
    report.sections.splice(Number(b.getAttribute('data-i')), 1);
    renderReport();
  }));
  $('rp-source').textContent = report.source === 'claude'
    ? 'Drafted by Claude (' + (report.model || '') + ') from their answers and your notes. Check every line before sending.'
    : report.source === 'rules'
      ? 'Drafted from their answers by rules' + (report.ai_error ? ' (Claude was unavailable)' : '') + '. Edit it into your own words before sending.'
      : '';
}

function readReport() {
  const sections = [...$('rp-sections').querySelectorAll('.fu-section')].map((el) => ({
    heading: el.querySelector('.fu-sec-heading').value.trim(),
    body: el.querySelector('.fu-sec-body').value.trim()
  }));
  return Object.assign({}, report || {}, {
    title: $('rp-title').value.trim(),
    intro: $('rp-intro').value.trim(),
    closing: $('rp-closing').value.trim(),
    sections: sections
  });
}

function renderReportStatus(status, sentAt) {
  const s = status === 'sent' ? 'Sent ' + dateTime(sentAt) : status === 'draft' ? 'Draft saved' + (sentAt ? ' (an earlier version was sent ' + dateTime(sentAt) + ')' : '') : 'No report yet';
  $('rp-status').textContent = s;
}

// ------------------------------------------------------------ History + preview

function renderHistory(items) {
  $('fu-history').innerHTML = items && items.length
    ? '<ul class="fu-history">' + items.map((h) => '<li><span class="status-pill">' + (h.kind === 'report' ? 'Report' : 'Call request') + '</span> ' +
        escapeHtml(dateTime(h.sent_at)) + ' to ' + escapeHtml(h.to_email) + '<div class="muted">' + escapeHtml(h.subject) + '</div></li>').join('') + '</ul>'
    : '<p class="muted">Nothing sent from here yet.</p>';
}

function showPreview(out) {
  $('fu-preview-wrap').hidden = false;
  $('fu-preview-meta').textContent = 'To: ' + out.to + ' (copy to the NORDR inbox) · Subject: ' + out.subject;
  $('fu-preview').srcdoc = out.html;
  $('fu-preview-wrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ------------------------------------------------------------ Two-step send

function armSend(btnId, confirmId, label) {
  $(btnId).hidden = true;
  $(confirmId).hidden = false;
  $(confirmId).querySelector('.fu-confirm-text').textContent = label;
}

function disarm(btnId, confirmId) {
  $(btnId).hidden = false;
  $(confirmId).hidden = true;
}

function applyPatch(patch) {
  if (!patch) return;
  Object.assign(row, patch);
  onChange(row);
}

// ------------------------------------------------------------ Public API

export function initFollowUp(context, changed) {
  ctx = context;
  onChange = changed || onChange;

  // Call request
  $('cr-preview').addEventListener('click', async () => {
    note('cr-note', 'Building preview…');
    try { showPreview(await call('preview', { kind: 'call_request', subject: $('cr-subject').value, body: $('cr-body').value })); note('cr-note', ''); }
    catch (e) { note('cr-note', e.message); }
  });
  $('cr-send').addEventListener('click', () => armSend('cr-send', 'cr-confirm', 'Send this to ' + row.email + ' now?'));
  $('cr-cancel').addEventListener('click', () => disarm('cr-send', 'cr-confirm'));
  $('cr-yes').addEventListener('click', async () => {
    const btn = $('cr-yes');
    btn.disabled = true;
    note('cr-note', 'Sending…');
    try {
      const out = await call('send_call_request', { subject: $('cr-subject').value, body: $('cr-body').value });
      note('cr-note', 'Sent to ' + out.to + '. A copy went to the NORDR inbox.', true);
      applyPatch(out.patch);
      renderHistory((await call('prepare')).history);
    } catch (e) { note('cr-note', e.message); }
    finally { btn.disabled = false; disarm('cr-send', 'cr-confirm'); }
  });

  // Report
  $('rp-build').addEventListener('click', async () => {
    const btn = $('rp-build');
    btn.disabled = true;
    note('rp-note', 'Building the report. This can take up to a minute…');
    try {
      const out = await call('build_report', { focus: $('rp-focus').value });
      report = out.report;
      renderReport();
      applyPatch({ report_status: 'draft' });
      renderReportStatus('draft', row.report_sent_at);
      note('rp-note', out.warning || 'Draft ready and saved. Edit it, preview it, then send.', !out.warning);
    } catch (e) { note('rp-note', e.message); }
    finally { btn.disabled = false; }
  });
  $('rp-add').addEventListener('click', () => {
    report = readReport();
    report.sections.push({ heading: 'New section', body: '' });
    renderReport();
  });
  $('rp-save').addEventListener('click', async () => {
    note('rp-note', 'Saving…');
    try {
      const out = await call('save_report', { report: readReport() });
      report = out.report;
      applyPatch({ report_status: 'draft' });
      renderReportStatus('draft', row.report_sent_at);
      note('rp-note', 'Draft saved.', true);
    } catch (e) { note('rp-note', e.message); }
  });
  $('rp-preview').addEventListener('click', async () => {
    note('rp-note', 'Building preview…');
    try { showPreview(await call('preview', { kind: 'report', report: readReport() })); note('rp-note', ''); }
    catch (e) { note('rp-note', e.message); }
  });
  $('rp-send').addEventListener('click', () => armSend('rp-send', 'rp-confirm', 'Email this report to ' + row.email + ' now?'));
  $('rp-cancel').addEventListener('click', () => disarm('rp-send', 'rp-confirm'));
  $('rp-yes').addEventListener('click', async () => {
    const btn = $('rp-yes');
    btn.disabled = true;
    note('rp-note', 'Sending…');
    try {
      const out = await call('send_report', { report: readReport() });
      note('rp-note', 'Report sent to ' + out.to + '. A copy went to the NORDR inbox.', true);
      applyPatch(out.patch);
      renderReportStatus('sent', out.sent_at);
      renderHistory((await call('prepare')).history);
    } catch (e) { note('rp-note', e.message); }
    finally { btn.disabled = false; disarm('rp-send', 'rp-confirm'); }
  });
}

export async function openFollowUp(r) {
  row = r;
  report = null;
  const isOrg = r.enquiry_type === 'organisational';
  $('rp-heading').textContent = isOrg ? 'Initial Performance Review' : 'Performance Map';
  $('rp-lede').textContent = isOrg
    ? 'A first review for the organisation: their context, what they told you, early observations, opportunities and a proposed first step.'
    : 'Their Performance Map and what you would set out to do: where they are, where they want to get to, what is in the way, a phased plan and the recommended tier.';
  $('rp-build').textContent = 'Build ' + (isOrg ? 'performance review' : 'performance map');
  $('rp-focus').value = '';
  ['cr-note', 'rp-note'].forEach((id) => note(id, ''));
  disarm('cr-send', 'cr-confirm');
  disarm('rp-send', 'rp-confirm');
  $('fu-preview-wrap').hidden = true;
  $('rp-editor').hidden = true;
  $('fu-review').innerHTML = '<p class="muted">Loading…</p>';
  $('cr-subject').value = '';
  $('cr-body').value = '';
  $('fu-history').innerHTML = '';
  $('cr-to').textContent = r.email;
  renderReportStatus(r.report_status, r.report_sent_at);
  try {
    const out = await call('prepare');
    if (row !== r) return;
    renderReview(out.review);
    $('cr-subject').value = out.call_request.subject;
    $('cr-body').value = out.call_request.body;
    report = out.report;
    renderReport();
    renderReportStatus(out.report_status, out.report_sent_at);
    renderHistory(out.history);
    if (r.call_request_sent_at) note('cr-note', 'A call request was already sent ' + formatDate(r.call_request_sent_at) + '.');
  } catch (e) {
    $('fu-review').innerHTML = '<p class="muted">' + escapeHtml(e.message) + ' If this mentions a missing column, run migration 012 in Supabase.</p>';
  }
}
