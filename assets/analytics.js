/*
 * NORDR website analytics: first-party and cookieless.
 *
 * Records page views and a few key actions (enquiry and System Check starts, book and
 * Payhip clicks) and sends them to /api/analytics/event. No cookies, no localStorage,
 * no visitor identifiers. Referrers are reduced to a hostname. Visitors who send
 * Do Not Track or Global Privacy Control are not recorded.
 *
 * Other scripts can call window.NordrAnalytics.track(name, props). Every event is also
 * pushed to window.nordrEvents and dispatched as a `nordr:analytics` DOM event.
 */
(function () {
  'use strict';
  if (window.NordrAnalytics) return;

  var script = document.currentScript;
  var endpoint = (script && script.getAttribute('data-endpoint')) || '/api/analytics/event';
  var optedOut = navigator.doNotTrack === '1' || window.doNotTrack === '1' || navigator.globalPrivacyControl === true;
  var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);

  function referrerHost() {
    if (!document.referrer) return null;
    try {
      var host = new URL(document.referrer).hostname.replace(/^www\./, '');
      return host === location.hostname.replace(/^www\./, '') ? 'internal' : host;
    } catch (e) {
      return null;
    }
  }

  function campaign() {
    var out = {};
    try {
      var params = new URLSearchParams(location.search);
      ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'ref'].forEach(function (k) {
        var v = params.get(k);
        if (v) out[k] = v.slice(0, 100);
      });
    } catch (e) { /* ignore */ }
    return out;
  }

  function device() {
    var w = window.innerWidth || document.documentElement.clientWidth || 0;
    return w < 700 ? 'mobile' : w < 1100 ? 'tablet' : 'desktop';
  }

  var context = {
    path: location.pathname.replace(/\/+$/, '') || '/',
    publication_id: document.body ? document.body.getAttribute('data-publication-id') : null,
    referrer_host: referrerHost(),
    campaign: campaign(),
    device: device()
  };

  window.nordrEvents = window.nordrEvents || [];

  function track(name, props) {
    var event = {
      event: name,
      at: new Date().toISOString(),
      path: context.path,
      publication_id: context.publication_id,
      referrer_host: context.referrer_host,
      campaign: context.campaign,
      device: context.device,
      props: props || {}
    };
    window.nordrEvents.push(event);
    try { document.dispatchEvent(new CustomEvent('nordr:analytics', { detail: event })); } catch (e) { /* old browsers */ }

    if (optedOut || local || !endpoint) return;
    var payload = JSON.stringify(event);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(endpoint, new Blob([payload], { type: 'application/json' }))) return;
    } catch (e) { /* fall through */ }
    if (window.fetch) {
      fetch(endpoint, { method: 'POST', body: payload, headers: { 'Content-Type': 'application/json' }, keepalive: true }).catch(function () {});
    }
  }

  window.NordrAnalytics = { track: track };

  track('page_view');

  var started = {};
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;

    // Explicitly tagged elements
    var tagged = t.closest('[data-track]');
    if (tagged) {
      var props = { label: (tagged.textContent || '').trim().slice(0, 80) };
      if (tagged.href) props.href = tagged.href;
      if (tagged.getAttribute('data-placement')) props.placement = tagged.getAttribute('data-placement');
      track(tagged.getAttribute('data-track'), props);
    }

    // Any link to Payhip counts as an outbound visit (intent, not a sale)
    var link = t.closest('a[href]');
    if (link && /^https:\/\/(www\.)?payhip\.com\//.test(link.href)) {
      track('outbound_payhip', { href: link.href, placement: link.getAttribute('data-placement') || null });
    } else if (link && !tagged && /\/performance-enquiry\/?$/.test(link.pathname) && context.path.indexOf('/performance-enquiry') !== 0) {
      track('enquiry_link_click', { label: (link.textContent || '').trim().slice(0, 80) });
    }

    // Starting the Performance Enquiry or the System Check (once per page load)
    if (t.closest('#pe-begin') && !started.enquiry) { started.enquiry = true; track('enquiry_start'); }
    if (t.closest('#sc-begin') && !started.check) { started.check = true; track('system_check_start'); }
  }, true);
})();
