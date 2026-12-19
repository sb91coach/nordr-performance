/**
 * NORDR Admin: website analytics dashboard (/admin/analytics).
 * Reads aggregates through admin_site_analytics_summary() (migration 011), which checks
 * is_nordr_admin() in the database. Same figures as the Monday email (lib/analytics-report.js).
 */
import { requireAdmin, logoutAdmin, escapeHtml, showError } from './admin-core.js';

const LONDON = 'Europe/London';

function n(v) { const x = Number(v); return Number.isFinite(x) ? x : 0; }

/** 75000 -> "1m 15s", 3720000 -> "1h 02m". Matches the email. */
export function duration(ms) {
  const sec = Math.round(n(ms) / 1000);
  if (sec < 60) return sec + 's';
  const min = Math.floor(sec / 60);
  if (min < 60) return min + 'm ' + String(sec % 60).padStart(2, '0') + 's';
  return Math.floor(min / 60) + 'h ' + String(min % 60).padStart(2, '0') + 'm';
}

function pageName(path) { return !path || path === '/' ? 'Homepage' : path; }
function sectionLabel(name) { const s = String(name || 'other').replace(/-/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); }

function change(now, before) {
  now = n(now); before = n(before);
  if (!before && !now) return { text: '', dir: '' };
  if (!before) return { text: 'new', dir: 'up' };
  const pct = Math.round(((now - before) / before) * 100);
  return { text: (pct > 0 ? '+' : '') + pct + '%', dir: pct > 0 ? 'up' : pct < 0 ? 'down' : '' };
}

// ---- London calendar periods -------------------------------------------------------
function londonParts(date) {
  const p = {};
  new Intl.DateTimeFormat('en-GB', { timeZone: LONDON, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(date).forEach((x) => { p[x.type] = x.value; });
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour, minute: +p.minute, weekday: p.weekday };
}

/** UTC moment of 00:00 London on the given calendar day (month may overflow). */
function londonMidnight(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  const guess = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const p = londonParts(new Date(guess));
  const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return new Date(guess - (shown - guess));
}

export function periodRange(key, now) {
  const p = londonParts(now);
  const dow = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday);
  const tomorrow = londonMidnight(p.year, p.month, p.day + 1);
  const monday = londonMidnight(p.year, p.month, p.day - dow);
  let from; let to; let prevFrom; let prevTo; let label;
  switch (key) {
    case 'this-week':
      from = monday; to = now; prevFrom = londonMidnight(p.year, p.month, p.day - dow - 7); prevTo = new Date(prevFrom.getTime() + (now - from));
      label = 'This week so far, compared with the same point last week'; break;
    case '7d':
      from = londonMidnight(p.year, p.month, p.day - 6); to = tomorrow; prevFrom = londonMidnight(p.year, p.month, p.day - 13); prevTo = from;
      label = 'Last 7 days including today, compared with the 7 days before'; break;
    case '30d':
      from = londonMidnight(p.year, p.month, p.day - 29); to = tomorrow; prevFrom = londonMidnight(p.year, p.month, p.day - 59); prevTo = from;
      label = 'Last 30 days including today, compared with the 30 days before'; break;
    case 'this-month':
      from = londonMidnight(p.year, p.month, 1); to = now; prevFrom = londonMidnight(p.year, p.month - 1, 1); prevTo = new Date(prevFrom.getTime() + (now - from));
      label = 'This month so far, compared with the same point last month'; break;
    case 'last-month':
      from = londonMidnight(p.year, p.month - 1, 1); to = londonMidnight(p.year, p.month, 1); prevFrom = londonMidnight(p.year, p.month - 2, 1); prevTo = from;
      label = 'Last calendar month, compared with the month before'; break;
    default:
      from = londonMidnight(p.year, p.month, p.day - dow - 7); to = monday; prevFrom = londonMidnight(p.year, p.month, p.day - dow - 14); prevTo = from;
      label = 'Last full week, Monday to Sunday, compared with the week before (the Monday email covers this)';
  }
  if (prevTo > from) prevTo = from;
  return { from, to, prevFrom, prevTo, label };
}

function fmtDay(d) {
  return new Date(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: LONDON });
}

// ---- Rendering ----------------------------------------------------------------------
function ev(s, name) { return n(s && s.events && s.events[name]); }

function rowsHtml(rows, cols, empty) {
  if (!rows.length) return '<tr><td colspan="' + cols + '" class="muted">' + escapeHtml(empty || 'No data for this period yet.') + '</td></tr>';
  return rows.map((r) => '<tr>' + r.map((c, i) => {
    if (c && typeof c === 'object' && c.html != null) return '<td' + (i ? ' class="num"' : '') + '>' + c.html + '</td>';
    return '<td' + (i ? ' class="num"' : '') + '>' + escapeHtml(c) + '</td>';
  }).join('') + '</tr>').join('');
}

function bar(value, max, label) {
  const pct = max ? Math.max(2, Math.round((n(value) / max) * 100)) : 0;
  return { html: '<div class="an-bar"><div class="track"><div class="fill" style="width:' + (n(value) ? pct : 0) + '%"></div></div><span class="lbl">' + escapeHtml(label) + '</span></div>' };
}

export function render(cur, prev) {
  cur = cur || {}; prev = prev || {};
  const visits = n(cur.visits); const views = n(cur.page_views); const ms = n(cur.engaged_ms);
  const pv = n(prev.visits); const pviews = n(prev.page_views); const pms = n(prev.engaged_ms);
  const enq = n(cur.enquiries && cur.enquiries.total); const penq = n(prev.enquiries && prev.enquiries.total);
  const metrics = [
    ['Visits', visits, pv, String(visits)],
    ['Page views', views, pviews, String(views)],
    ['Avg time on site per visit', visits ? ms / visits : 0, pv ? pms / pv : 0, duration(visits ? ms / visits : 0)],
    ['Total time on site', ms, pms, duration(ms)],
    ['Pages per visit', visits ? views / visits : 0, pv ? pviews / pv : 0, visits ? (Math.round((views / visits) * 10) / 10).toString() : '0'],
    ['Enquiries submitted', enq, penq, String(enq)]
  ];
  document.getElementById('metrics').innerHTML = metrics.map(([label, v, before, shown]) => {
    const c = change(v, before);
    return '<div class="metric"><div class="label">' + escapeHtml(label) + '</div><div class="value">' + escapeHtml(shown) + '</div>' +
      '<div class="delta ' + c.dir + '">' + escapeHtml(c.text ? c.text + ' vs before' : 'No change') + '</div></div>';
  }).join('');

  const pages = cur.top_pages || [];
  const sections = cur.top_sections || [];
  const share = (x) => (ms ? Math.round((n(x) / ms) * 100) : 0);

  const highlights = [];
  if (visits) highlights.push(`${visits} ${visits === 1 ? 'visit' : 'visits'}, averaging ${duration(ms / visits)} and ${Math.round((views / visits) * 10) / 10} pages each.`);
  const byTime = pages.slice().sort((a, b) => n(b.engaged_ms) - n(a.engaged_ms))[0];
  if (byTime && n(byTime.engaged_ms)) highlights.push(`Most time was spent on ${pageName(byTime.path)} (${duration(byTime.engaged_ms)}, ${share(byTime.engaged_ms)}% of all time on site).`);
  if (sections.length) highlights.push(`The most-read area was ${pageName(sections[0].path)} › ${sectionLabel(sections[0].section)} (${duration(sections[0].engaged_ms)}).`);
  if ((cur.sources || []).length) highlights.push(`Top source: ${cur.sources[0].source} (${n(cur.sources[0].views)} page views).`);
  document.getElementById('highlights').innerHTML = highlights.map((h) => '<li>' + escapeHtml(h) + '</li>').join('');

  const days = cur.by_day || [];
  const maxDayMs = Math.max(0, ...days.map((d) => n(d.engaged_ms)));
  document.getElementById('t-days').innerHTML = rowsHtml(days.map((d) => [new Date(d.day + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: LONDON }), n(d.visits), n(d.views), bar(d.engaged_ms, maxDayMs, duration(d.engaged_ms))]), 4);

  document.getElementById('t-pages').innerHTML = rowsHtml(pages.map((p) => [
    pageName(p.path), n(p.views), duration(p.engaged_ms), duration(n(p.views) ? n(p.engaged_ms) / n(p.views) : 0), p.scroll_pct == null ? '—' : n(p.scroll_pct) + '%'
  ]), 5);

  const maxSec = Math.max(0, ...sections.map((x) => n(x.engaged_ms)));
  document.getElementById('t-sections').innerHTML = rowsHtml(sections.map((x) => [
    pageName(x.path) + ' › ' + sectionLabel(x.section), duration(x.engaged_ms), bar(x.engaged_ms, maxSec, share(x.engaged_ms) + '%')
  ]), 3);

  document.getElementById('t-entries').innerHTML = rowsHtml((cur.entry_pages || []).map((e) => [pageName(e.path), n(e.visits)]), 2);
  document.getElementById('t-sources').innerHTML = rowsHtml((cur.sources || []).map((s) => [s.source, n(s.views)]), 2);

  const actions = [
    ['Book page views', (s) => (s.top_pages || []).filter((p) => p.path === '/publications/understand-the-human').reduce((a, p) => a + n(p.views), 0)],
    ['Book purchase clicks (intent)', (s) => ev(s, 'purchase_click')],
    ['Visits to Payhip', (s) => ev(s, 'outbound_payhip')],
    ['Book preview opened', (s) => ev(s, 'preview_open')],
    ['Enquiry started', (s) => ev(s, 'enquiry_start')],
    ['Enquiries submitted', (s) => n(s.enquiries && s.enquiries.total)],
    ['of which coaching', (s) => n(s.enquiries && s.enquiries.individual)],
    ['of which consultancy', (s) => n(s.enquiries && s.enquiries.organisational)],
    ['Org System Check started', (s) => ev(s, 'system_check_start')],
    ['Org System Checks completed', (s) => n(s.system_checks)]
  ];
  document.getElementById('t-actions').innerHTML = rowsHtml(actions.map(([label, f]) => {
    const a = f(cur); const b = f(prev); return [label, a, b, change(a, b).text];
  }), 4);

  const devices = Object.entries(cur.devices || {}).map(([k, v]) => [k.charAt(0).toUpperCase() + k.slice(1), n(v)]);
  const campaigns = (cur.campaigns || []).map((c) => ['Campaign: ' + c.campaign, n(c.views)]);
  document.getElementById('t-devices').innerHTML = rowsHtml(devices.concat(campaigns), 2);
}

async function summary(sb, from, to) {
  const { data, error } = await sb.rpc('admin_site_analytics_summary', { p_from: from.toISOString(), p_to: to.toISOString() });
  if (error) throw error;
  return data || {};
}

async function load(ctx) {
  const key = document.getElementById('f-period').value;
  const r = periodRange(key, new Date());
  const last = new Date(r.to.getTime() - 1);
  document.getElementById('period-label').textContent = fmtDay(r.from) + ' to ' + fmtDay(last > new Date() ? new Date() : last) + '. ' + r.label + '.';
  const [cur, prev] = await Promise.all([summary(ctx.supabase, r.from, r.to), summary(ctx.supabase, r.prevFrom, r.prevTo)]);
  render(cur, prev);
}

if (typeof document !== 'undefined' && document.getElementById('f-period')) {
  document.getElementById('logout-btn').addEventListener('click', () => logoutAdmin());
  requireAdmin().then(async (ctx) => {
    if (!ctx) return;
    const fail = (e) => {
      const missing = e && /admin_site_analytics_summary|function/i.test(String(e.message || ''));
      showError(document.getElementById('admin-error'), missing
        ? 'Website analytics needs migration 011 in Supabase.'
        : 'Unable to load website analytics. Please try again.');
      document.getElementById('admin-error').hidden = false;
      document.getElementById('admin-content').hidden = true;
    };
    try { await load(ctx); } catch (e) { fail(e); return; }
    document.getElementById('admin-error').hidden = true;
    document.getElementById('admin-content').hidden = false;
    const reload = () => load(ctx).catch(fail);
    document.getElementById('f-period').addEventListener('change', reload);
    document.getElementById('refresh').addEventListener('click', reload);
  }).catch(() => showError(document.getElementById('admin-error'), 'Unable to load website analytics. Please try again.'));
}
