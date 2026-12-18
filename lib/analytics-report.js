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
  return [
    ['Page views', n(s && s.page_views)],
    ['Book page views', bookViews],
    ['Book purchase clicks (intent, not sales)', ev(s, 'purchase_click')],
    ['Visits to Payhip', ev(s, 'outbound_payhip')],
    ['Book preview opened', ev(s, 'preview_open')],
    ['Confirmed book sales (Payhip data)', n(s && s.confirmed_book_sales)],
    ['Performance Enquiry started', ev(s, 'enquiry_start')],
    ['Performance Enquiries submitted', n(enq.total)],
    ['  of which individual coaching', n(enq.individual)],
    ['  of which organisational', n(enq.organisational)],
    ['System Check started', ev(s, 'system_check_start')],
    ['System Checks completed', n(s && s.system_checks)]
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

function buildReport(current, previous, range) {
  const from = fmtDate(range.from);
  const to = fmtDate(new Date(new Date(range.to).getTime() - 1));
  const cur = metrics(current);
  const prev = metrics(previous);
  const keyRows = cur.map(([label, value], i) => [label, value, prev[i][1], change(value, prev[i][1])]);
  const sources = listRows(current && current.sources, 'source', 'views');
  const pages = listRows(current && current.top_pages, 'path', 'views');
  const campaigns = listRows(current && current.campaigns, 'campaign', 'views');
  const days = listRows(current && current.by_day, 'day', 'views');
  const devices = Object.entries((current && current.devices) || {}).map(([k, v]) => [k, n(v)]);
  const views = n(current && current.page_views);

  const enquiries = n(current && current.enquiries && current.enquiries.total);
  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  const subject = `NORDR website: ${plural(views, 'page view', 'page views')}, ${plural(enquiries, 'enquiry', 'enquiries')} (${from} to ${to})`;

  const section = (title, rows, headers) => rows.length
    ? `<h3 style="font-family:Arial,Helvetica,sans-serif;font-size:15px;margin:28px 0 8px;">${esc(title)}</h3>${table(rows, headers)}`
    : '';

  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;max-width:640px;">
<p style="font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#7a6a45;margin:0 0 6px;">NORDR Performance</p>
<h2 style="font-size:20px;margin:0 0 4px;">Weekly website report</h2>
<p style="color:#555;margin:0 0 20px;">${esc(from)} to ${esc(to)}, compared with the week before.</p>
${table(keyRows, ['', 'This week', 'Last week', 'Change'])}
${section('Where visitors came from', sources, ['Source', 'Page views'])}
${section('Most viewed pages', pages, ['Page', 'Views'])}
${section('Campaign links', campaigns, ['Source / medium / campaign', 'Page views'])}
${section('Page views by day', days, ['Day', 'Views'])}
${section('Devices', devices, ['Device', 'Page views'])}
<p style="color:#555;font-size:12px;margin-top:28px;line-height:1.6;">Cookieless, first-party analytics: views are counted per page load, not per person, and visitors who ask browsers not to track them are left out. Purchase clicks are not sales; confirmed sales appear only once Payhip transaction data is connected.<br><a href="${SITE}" style="color:#7a6a45;">${SITE.replace('https://', '')}</a></p>
</div>`;

  const line = (r) => `${r[0]}: ${r.slice(1).join(' | ')}`;
  const text = [
    `NORDR website report, ${from} to ${to} (this week | last week | change)`,
    '',
    ...keyRows.map(line),
    sources.length ? '\nWhere visitors came from' : '', ...sources.map(line),
    pages.length ? '\nMost viewed pages' : '', ...pages.map(line),
    campaigns.length ? '\nCampaign links' : '', ...campaigns.map(line),
    '',
    'Views are counted per page load, not per person. Purchase clicks are not sales.'
  ].filter((l) => l !== '').join('\n');

  return { subject, html, text };
}

module.exports = { buildReport, metrics, change };
