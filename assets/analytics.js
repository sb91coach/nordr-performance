/*
 * NORDR website analytics: first-party and cookieless.
 *
 * Records page views, a few key actions (enquiry and Org System Check starts, book and
 * Payhip clicks) and engaged time (how long the page was actually being read, and which
 * section was on screen), and sends them to /api/analytics/event. No cookies, no
 * localStorage, no visitor identifiers. Referrers are reduced to a hostname. Visitors who send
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

  // A page view starts a new visit when the visitor arrived from outside the site and the
  // load is not a reload or back/forward step. Counted per page load, never per person.
  function isEntry() {
    if (context.referrer_host === 'internal') return false;
    try {
      var nav = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
      if (nav && (nav.type === 'reload' || nav.type === 'back_forward')) return false;
    } catch (e) { /* ignore */ }
    return true;
  }

  track('page_view', { entry: isEntry() });

  // ---- Engaged time -------------------------------------------------------------
  // Time counts only while the tab is visible and the visitor has scrolled, clicked,
  // typed or moved within the last 30 seconds. Each second is credited to the section
  // in the middle of the screen. Sent as a page_engagement event whenever the page is
  // hidden or closed (only the time since the last send, so totals simply add up).
  var IDLE_MS = 30 * 1000;
  var TICK_MS = 1000;
  var MAX_PAGE_MS = 30 * 60 * 1000;
  var lastActive = Date.now();
  var pending = { ms: 0, sections: {} };
  var totalMs = 0;
  var maxScroll = 0;
  var sentScroll = 0;

  function slug(text) {
    return String(text || '').toLowerCase().replace(/&[a-z]+;/g, ' ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  }

  function sectionName(el) {
    if (el.getAttribute('data-section')) return slug(el.getAttribute('data-section'));
    if (el.id) return slug(el.id);
    var labelled = el.getAttribute('aria-labelledby');
    var heading = labelled && document.getElementById(labelled.split(' ')[0]);
    if (!heading) heading = el.querySelector('h1, h2, h3');
    if (heading && heading.textContent.trim()) return slug(heading.textContent);
    if (el.className && /hero/.test(String(el.className))) return 'hero';
    return null;
  }

  function currentSection() {
    var y = (window.innerHeight || 0) / 2;
    var nodes = document.querySelectorAll('[data-section], main section, body > section, header.page-hero, footer');
    for (var i = 0; i < nodes.length; i++) {
      var r = nodes[i].getBoundingClientRect();
      if (r.top <= y && r.bottom > y && r.height > 0) {
        if (nodes[i].tagName === 'FOOTER') return 'footer';
        var name = sectionName(nodes[i]);
        if (name) return name;
      }
    }
    return 'other';
  }

  function markActive() { lastActive = Date.now(); }
  ['scroll', 'mousemove', 'mousedown', 'keydown', 'touchstart', 'wheel'].forEach(function (type) {
    window.addEventListener(type, markActive, { passive: true, capture: true });
  });

  function updateScroll() {
    var doc = document.documentElement;
    var height = Math.max(doc.scrollHeight - window.innerHeight, 1);
    var pct = Math.min(100, Math.round(((window.scrollY || doc.scrollTop || 0) / height) * 100));
    if (doc.scrollHeight <= window.innerHeight) pct = 100;
    if (pct > maxScroll) maxScroll = pct;
  }

  setInterval(function () {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - lastActive > IDLE_MS) return;
    if (totalMs >= MAX_PAGE_MS) return;
    totalMs += TICK_MS;
    pending.ms += TICK_MS;
    var name = currentSection();
    pending.sections[name] = (pending.sections[name] || 0) + TICK_MS;
    updateScroll();
  }, TICK_MS);

  function flush() {
    if (pending.ms < 1000 && maxScroll === sentScroll) return;
    var sections = {};
    var names = Object.keys(pending.sections).sort(function (a, b) { return pending.sections[b] - pending.sections[a]; }).slice(0, 20);
    names.forEach(function (k) { sections[k] = pending.sections[k]; });
    track('page_engagement', { engaged_ms: pending.ms, sections: sections, scroll_pct: maxScroll });
    pending = { ms: 0, sections: {} };
    sentScroll = maxScroll;
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flush();
  });
  window.addEventListener('pagehide', flush);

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

    // Starting the Performance Enquiry or the Org System Check (once per page load)
    if (t.closest('#pe-begin') && !started.enquiry) { started.enquiry = true; track('enquiry_start'); }
    if (t.closest('#sc-begin') && !started.check) { started.check = true; track('system_check_start'); }
  }, true);
})();
