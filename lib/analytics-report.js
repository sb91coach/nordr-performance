'use strict';

/**
 * Builds the weekly website traffic email from two site_analytics_summary() results
 * (this period and the one before). Pure function: no network access, easy to test.
 */

const SITE = 'https://nordrperformance.com';

function esc(v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function n(v) {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
}

function change(now, before) {
  now = n(now); before = n(before);
  if (!before && !now) return '';
  if (!before) return 'new';
  const pct = Math.round(((now - before) / before) * 100);
  return (pct > 0 ? '+' : '') + pct + '%';
}

/** 75000 -> "1m 15s", 3700000 -> "1h 1m". */
function duration(ms) {
  const sec = Math.round(n(ms) / 1000);
  if (sec < 60) return sec + 's';
  const min = Math.floor(sec / 60);
  if (min < 60) return min + 'm ' + String(sec % 60).padStart(2, '0') + 's';
  return Math.floor(min / 60) + 'h ' + String(min % 60).padStart(2, '0') + 'm';
}

function avg(total, count) {
  return n(count) ? n(total) / n(count) : 0;
}

function pageName(path) {
  return !path || path === '/' ? 'Homepage' : path;
}

function sectionLabel(name) {
  const s = String(name || 'other').replace(/-/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---- London week windows ----------------------------------------------------------
const LONDON = 'Europe/London';

/** Wall-clock parts of a moment in London. */
function londonParts(date) {
  const parts = {};
  new Intl.DateTimeFormat('en-GB', {
    timeZone: LONDON, hourCycle: 'h23', weekday: 'short',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  }).formatToParts(date).forEach((p) => { parts[p.type] = p.value; });
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour), minute: Number(parts.minute), weekday: parts.weekday
  };
}

/** The UTC moment of a London wall-clock time (handles GMT and BST). */
function londonTime(year, month, day, hour) {
  const guess = Date.UTC(year, month - 1, day, hour);
  const p = londonParts(new Date(guess));
  const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return new Date(guess - (shown - guess));
}

/**
 * The last complete Monday-to-Sunday week in London time before `now`, plus the week before it.
 * Returns { from, to, prevFrom } as Dates (to is exclusive: Monday 00:00 London).
 */
function lastFullWeek(now) {
  const p = londonParts(now);
  const dow = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday);
  const mondayUtcDay = new Date(Date.UTC(p.year, p.month - 1, p.day - dow));
  const to = londonTime(mondayUtcDay.getUTCFullYear(), mondayUtcDay.getUTCMonth() + 1, mondayUtcDay.getUTCDate(), 0);
  const prev = (date, days) => {
    const d = new Date(Date.UTC(date.y, date.m - 1, date.d - days));
    return londonTime(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 0);
  };
  const base = { y: mondayUtcDay.getUTCFullYear(), m: mondayUtcDay.getUTCMonth() + 1, d: mondayUtcDay.getUTCDate() };
  return { from: prev(base, 7), to, prevFrom: prev(base, 14) };
}

/** True on Mondays between 06:00 and 06:59 London time, whatever the UTC offset. */
function isMondaySixLondon(now) {
  const p = londonParts(now);
  return p.weekday === 'Mon' && p.hour === 6;
}

function fmtDate(d) {
  return new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' });
}

function ev(summary, name) {
  return n(summary && summary.events && summary.events[name]);
}

function metrics(s) {
  const enq = (s && s.enquiries) || {};
  const bookPath = '/publications/understand-the-human';
  const bookViews = ((s && s.top_pages) || []).filter((p) => p.path === bookPath).reduce((a, p) => a + n(p.views), 0);
  const views = n(s && s.page_views);
  const visits = n(s && s.visits);
  const engaged = n(s && s.engaged_ms);
  return [
    ['Visits', visits],
    ['Page views', views],
    ['Pages per visit', visits ? Math.round((views / visits) * 10) / 10 : 0],
    ['Average time on site per visit', avg(engaged, visits), duration],
    ['Total time spent on site', engaged, duration],
    ['Average time per page view', avg(engaged, views), duration],
    ['Book page views', bookViews],
    ['Book purchase clicks (intent, not sales)', ev(s, 'purchase_click')],
    ['Visits to Payhip', ev(s, 'outbound_payhip')],
    ['Book preview opened', ev(s, 'preview_open')],
    ['Confirmed book sales (Payhip data)', n(s && s.confirmed_book_sales)],
    ['Performance Enquiry started', ev(s, 'enquiry_start')],
    ['Performance Enquiries submitted', n(enq.total)],
    ['  of which individual coaching', n(enq.individual)],
    ['  of which organisational', n(enq.organisational)],
    ['Org System Check started', ev(s, 'system_check_start')],
    ['Org System Checks completed', n(s && s.system_checks)]
  ];
}

function table(rows, headers) {
  const th = headers.map((h, i) => `<th style="text-align:${i ? 'right' : 'left'};padding:6px 10px;border-bottom:1px solid #ccc;font-size:12px;color:#555;">${esc(h)}</th>`).join('');
  const tr = rows.map((r) => '<tr>' + r.map((c, i) => `<td style="text-align:${i ? 'right' : 'left'};padding:6px 10px;border-bottom:1px solid #eee;">${esc(c)}</td>`).join('') + '</tr>').join('');
  return `<table style="border-collapse:collapse;width:100%;max-width:620px;font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1a1a1a;"><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`;
}

function listRows(items, key, valueKey) {
  return (items || []).map((i) => [i[key], n(i[valueKey])]);
}

function buildReport(current, previous, range, followUps) {
  const from = fmtDate(range.from);
  const to = fmtDate(new Date(new Date(range.to).getTime() - 1));
  const cur = metrics(current);
  const prev = metrics(previous);
  const show = (fmt, v) => (fmt ? fmt(v) : v);
  const keyRows = cur.map(([label, value, fmt], i) => [label, show(fmt, value), show(fmt, prev[i][1]), change(value, prev[i][1])]);

  const totalMs = n(current && current.engaged_ms);
  const share = (ms) => (totalMs ? Math.round((n(ms) / totalMs) * 100) + '%' : '');
  const pages = ((current && current.top_pages) || []).map((p) => [
    pageName(p.path), n(p.views), duration(n(p.engaged_ms)), duration(avg(p.engaged_ms, p.views)), p.scroll_pct == null ? '' : n(p.scroll_pct) + '%'
  ]);
  const sections = ((current && current.top_sections) || []).map((x) => [
    `${pageName(x.path)} › ${sectionLabel(x.section)}`, duration(n(x.engaged_ms)), share(x.engaged_ms)
  ]);
  const entries = ((current && current.entry_pages) || []).map((e) => [pageName(e.path), n(e.visits)]);
  const sources = listRows(current && current.sources, 'source', 'views');
  const campaigns = listRows(current && current.campaigns, 'campaign', 'views');
  const days = ((current && current.by_day) || []).map((d) => [d.day, n(d.visits), n(d.views), duration(n(d.engaged_ms))]);
  const devices = Object.entries((current && current.devices) || {}).map(([k, v]) => [k, n(v)]);
  const views = n(current && current.page_views);
  const visits = n(current && current.visits);

  const enquiries = n(current && current.enquiries && current.enquiries.total);
  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  const subject = `NORDR weekly report: ${plural(visits, 'visit', 'visits')}, ${plural(views, 'page view', 'page views')}, ${duration(totalMs)} on site, ${plural(enquiries, 'enquiry', 'enquiries')} (${from} to ${to})` +
    (followUps && followUps.subjectPart ? ` · ${followUps.subjectPart}` : '');

  const highlights = [];
  if (visits) highlights.push(`${plural(visits, 'visit', 'visits')}, averaging ${duration(avg(totalMs, visits))} and ${Math.round((views / visits) * 10) / 10} pages each.`);
  if (pages.length) {
    const byTime = ((current && current.top_pages) || []).slice().sort((a, b) => n(b.engaged_ms) - n(a.engaged_ms))[0];
    if (byTime && n(byTime.engaged_ms)) highlights.push(`Most time was spent on ${pageName(byTime.path)} (${duration(n(byTime.engaged_ms))}, ${share(byTime.engaged_ms)} of all time on site).`);
  }
  if (sections.length) highlights.push(`The most-read area was ${sections[0][0]} (${sections[0][1]}).`);
  if (sources.length) highlights.push(`Top source: ${sources[0][0]} (${plural(sources[0][1], 'page view', 'page views')}).`);

  const section = (title, rows, headers, note) => rows.length
    ? `<h3 style="font-family:Arial,Helvetica,sans-serif;font-size:15px;margin:28px 0 8px;">${esc(title)}</h3>${note ? `<p style="color:#555;font-size:12px;margin:0 0 8px;">${esc(note)}</p>` : ''}${table(rows, headers)}`
    : '';

  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;max-width:640px;">
<p style="font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#7a6a45;margin:0 0 6px;">NORDR Performance</p>
<h2 style="font-size:20px;margin:0 0 4px;">Weekly website report</h2>
<p style="color:#555;margin:0 0 20px;">Monday ${esc(from)} to Sunday ${esc(to)}, compared with the week before.</p>
${followUps ? followUps.html : ''}
<h3 style="font-family:Arial,Helvetica,sans-serif;font-size:17px;margin:0 0 10px;">Website</h3>
${highlights.length ? `<ul style="margin:0 0 20px;padding-left:18px;line-height:1.6;">${highlights.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>` : ''}
${table(keyRows, ['', 'This week', 'Last week', 'Change'])}
${section('Time spent by page', pages, ['Page', 'Views', 'Total time', 'Avg per view', 'Avg scroll'])}
${section('Most-read areas', sections, ['Page › section', 'Time', 'Share of all time'], 'Time each section was in the middle of the screen while the visitor was active.')}
${section('Where visits started', entries, ['Landing page', 'Visits'])}
${section('Where visitors came from', sources, ['Source', 'Page views'])}
${section('Campaign links', campaigns, ['Source / medium / campaign', 'Page views'])}
${section('By day', days, ['Day', 'Visits', 'Page views', 'Time on site'])}
${section('Devices', devices, ['Device', 'Page views'])}
<p style="color:#555;font-size:12px;margin-top:28px;line-height:1.6;">Cookieless, first-party analytics. A visit is a page view that arrived from outside the site; the same person visiting twice counts twice, because nothing identifies people. Time only counts while a page is open on screen and being used (idle tabs stop after 30 seconds). Visitors who ask browsers not to track them are left out. Purchase clicks are not sales; confirmed sales appear only once Payhip transaction data is connected.<br><a href="${SITE}" style="color:#7a6a45;">${SITE.replace('https://', '')}</a></p>
</div>`;

  const line = (r) => `${r[0]}: ${r.slice(1).filter((c) => c !== '').join(' | ')}`;
  const block = (title, rows) => (rows.length ? ['', title, ...rows.map(line)] : []);
  const text = [
    `NORDR weekly website report, Monday ${from} to Sunday ${to}`,
    ...(followUps ? ['', followUps.text, 'WEBSITE'] : []),
    ...(highlights.length ? ['', ...highlights.map((h) => '- ' + h)] : []),
    '',
    '(this week | last week | change)',
    ...keyRows.map(line),
    ...block('Time spent by page (views | total | avg per view | avg scroll)', pages),
    ...block('Most-read areas (time | share)', sections),
    ...block('Where visits started', entries),
    ...block('Where visitors came from', sources),
    ...block('Campaign links', campaigns),
    ...block('By day (visits | views | time)', days),
    '',
    'A visit is a page view arriving from outside the site, not a unique person. Time counts only while a page is on screen and in use. Purchase clicks are not sales.'
  ].join('\n');

  return { subject, html, text };
}

module.exports = { buildReport, metrics, change, duration, lastFullWeek, isMondaySixLondon, londonParts };
