/*
 * NORDR Publications: interactions and first-party, cookieless event tracking.
 *
 * Events are always pushed to window.nordrEvents and dispatched as a
 * `nordr:analytics` DOM event, so any future analytics tool can listen without
 * changing this file. They are only sent to the server when <body data-analytics="on">
 * (set from data/publications.json -> site.analytics.enabled) and the visitor has not
 * asked not to be tracked (Do Not Track / Global Privacy Control).
 *
 * No cookies, no localStorage, no visitor identifiers. Referrers are reduced to a
 * hostname. A purchase click is recorded as purchase intent only, never as a sale;
 * confirmed sales can only come from verified Payhip transaction data.
 */
(function () {
  'use strict';

  var body = document.body;
  var analyticsOn = body.getAttribute('data-analytics') === 'on';
  var endpoint = body.getAttribute('data-analytics-endpoint') || '';
  var publicationId = body.getAttribute('data-publication-id') || null;
  var publicationSlug = body.getAttribute('data-publication-slug') || null;
  var optedOut = navigator.doNotTrack === '1' || window.doNotTrack === '1' || navigator.globalPrivacyControl === true;
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var EVENTS = [
    'publication_view',
    'publication_card_click',
    'publication_feature_click',
    'explore_click',
    'chapter_expand',
    'quote_navigate',
    'figure_view',
    'figure_zoom',
    'preview_open',
    'preview_page',
    'preview_end',
    'purchase_click',
    'outbound_payhip',
    'coaching_enquiry_click',
    'consultancy_enquiry_click',
    'linkedin_click'
  ];

  function referrerHost() {
    if (!document.referrer) return null;
    try {
      var host = new URL(document.referrer).hostname;
      return host === location.hostname ? 'internal' : host;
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

  var context = {
    publication_id: publicationId,
    publication_slug: publicationSlug,
    path: location.pathname,
    referrer_host: referrerHost(),
    campaign: campaign()
  };

  window.nordrEvents = window.nordrEvents || [];

  function track(name, props) {
    if (EVENTS.indexOf(name) === -1) return;
    var event = {
      event: name,
      at: new Date().toISOString(),
      publication_id: context.publication_id,
      publication_slug: context.publication_slug,
      path: context.path,
      referrer_host: context.referrer_host,
      campaign: context.campaign,
      props: props || {}
    };
    window.nordrEvents.push(event);
    try {
      document.dispatchEvent(new CustomEvent('nordr:analytics', { detail: event }));
    } catch (e) { /* old browsers */ }

    if (!analyticsOn || optedOut || !endpoint) return;
    var payload = JSON.stringify(event);
    if (navigator.sendBeacon) {
      navigator.sendBeacon(endpoint, new Blob([payload], { type: 'application/json' }));
    } else if (window.fetch) {
      fetch(endpoint, { method: 'POST', body: payload, headers: { 'Content-Type': 'application/json' }, keepalive: true }).catch(function () {});
    }
  }

  window.NordrAnalytics = { track: track, events: EVENTS.slice() };

  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  if (publicationSlug) track('publication_view');

  // Click tracking via data-track attributes
  document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-track]') : null;
    if (!el) return;
    var props = { label: (el.textContent || '').trim().slice(0, 80) };
    if (el.href) props.href = el.href;
    if (el.getAttribute('data-placement')) props.placement = el.getAttribute('data-placement');
    track(el.getAttribute('data-track'), props);
    if (el.getAttribute('data-outbound') === 'payhip') {
      track('outbound_payhip', { href: el.href || null, placement: props.placement || null, embedded: el.classList.contains('payhip-buy-button') });
    }
  });

  // Chapter accordion
  var accordion = document.querySelector('[data-accordion]');
  function setChapter(btn, open) {
    var panel = document.getElementById(btn.getAttribute('aria-controls'));
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (panel) panel.hidden = !open;
    var li = btn.closest('.pub-chapter');
    if (li) li.classList.toggle('is-open', open);
  }
  if (accordion) {
    var toggles = $all('.pub-chapter-toggle', accordion);
    toggles.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var open = btn.getAttribute('aria-expanded') !== 'true';
        setChapter(btn, open);
        if (open) track('chapter_expand', { chapter: btn.getAttribute('data-chapter') });
      });
    });
    var all = document.querySelector('[data-accordion-all]');
    if (all) {
      all.addEventListener('click', function () {
        var anyClosed = toggles.some(function (b) { return b.getAttribute('aria-expanded') !== 'true'; });
        toggles.forEach(function (b) { setChapter(b, anyClosed); });
        all.textContent = anyClosed ? 'Collapse all' : 'Expand all';
      });
    }
  }

  // Quote carousel
  var carousel = document.querySelector('[data-carousel]');
  var goToQuote = null;
  if (carousel) {
    var slides = $all('[data-slide]', carousel);
    var dots = $all('[data-carousel-dot]', carousel);
    var indexEl = carousel.querySelector('[data-carousel-index]');
    var current = 0;
    goToQuote = function (i, source) {
      current = (i + slides.length) % slides.length;
      slides.forEach(function (s, n) {
        var on = n === current;
        s.hidden = !on;
        s.classList.toggle('is-active', on);
      });
      dots.forEach(function (d, n) { if (n === current) d.setAttribute('aria-current', 'true'); else d.removeAttribute('aria-current'); });
      if (indexEl) indexEl.textContent = String(current + 1);
      if (source) track('quote_navigate', { index: current + 1, chapter: slides[current].getAttribute('data-chapter'), via: source });
    };
    carousel.querySelector('[data-carousel-prev]').addEventListener('click', function () { goToQuote(current - 1, 'button'); });
    carousel.querySelector('[data-carousel-next]').addEventListener('click', function () { goToQuote(current + 1, 'button'); });
    dots.forEach(function (d) { d.addEventListener('click', function () { goToQuote(Number(d.getAttribute('data-carousel-dot')), 'dot'); }); });
    carousel.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight') { goToQuote(current + 1, 'key'); }
      if (e.key === 'ArrowLeft') { goToQuote(current - 1, 'key'); }
    });
    swipe(carousel.querySelector('.pub-carousel-viewport'), function (dir) { goToQuote(current + dir, 'swipe'); });
  }

  // Jump from a chapter to its excerpts
  $all('[data-quote-chapter]').forEach(function (a) {
    a.addEventListener('click', function () {
      if (!goToQuote) return;
      var slides = $all('[data-slide]');
      var target = slides.findIndex(function (s) { return s.getAttribute('data-chapter') === a.getAttribute('data-quote-chapter'); });
      if (target >= 0) goToQuote(target, 'chapter');
    });
  });

  // Figure tabs
  var tabsRoot = document.querySelector('[data-tabs]');
  function selectTab(tab, focus) {
    if (!tabsRoot) return;
    var tabs = $all('[role="tab"]', tabsRoot);
    tabs.forEach(function (t) {
      var on = t === tab;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      var panel = document.getElementById(t.getAttribute('aria-controls'));
      if (panel) panel.hidden = !on;
    });
    if (focus) tab.focus();
    tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    track('figure_view', { figure: tab.getAttribute('aria-controls') });
  }
  if (tabsRoot) {
    var tabs = $all('[role="tab"]', tabsRoot);
    tabs.forEach(function (t, i) {
      t.addEventListener('click', function () { selectTab(t, false); });
      t.addEventListener('keydown', function (e) {
        var next = null;
        if (e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
        if (e.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length];
        if (e.key === 'Home') next = tabs[0];
        if (e.key === 'End') next = tabs[tabs.length - 1];
        if (next) { e.preventDefault(); selectTab(next, true); }
      });
    });
  }
  $all('[data-figure-link]').forEach(function (a) {
    a.addEventListener('click', function (e) {
      var tab = document.getElementById(a.getAttribute('data-figure-link') + '-tab');
      if (!tab) return;
      e.preventDefault();
      selectTab(tab, false);
      document.getElementById('frameworks').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth' });
    });
  });

  // Lightbox for diagrams
  var lightbox = document.querySelector('[data-lightbox]');
  if (lightbox && typeof lightbox.showModal === 'function') {
    var lbImg = lightbox.querySelector('[data-lightbox-img]');
    $all('[data-zoom]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        lbImg.src = btn.getAttribute('data-zoom');
        lbImg.alt = btn.getAttribute('data-zoom-alt') || '';
        lightbox.showModal();
        track('figure_zoom', { figure: btn.closest('[role="tabpanel"]') ? btn.closest('[role="tabpanel"]').id : null });
      });
    });
    lightbox.addEventListener('click', function (e) { if (e.target === lightbox) lightbox.close(); });
  } else {
    $all('[data-zoom]').forEach(function (btn) {
      btn.addEventListener('click', function () { window.open(btn.getAttribute('data-zoom'), '_blank', 'noopener'); });
    });
  }

  // Preview reader
  var reader = document.querySelector('[data-reader]');
  if (reader) {
    var pages = $all('[data-page]', reader);
    var endCard = reader.querySelector('[data-reader-end]');
    var status = reader.querySelector('[data-reader-status]');
    var prev = reader.querySelector('[data-reader-prev]');
    var next = reader.querySelector('[data-reader-next]');
    var thumbs = $all('[data-preview-goto]');
    var page = 0;
    var opened = false;
    var labels = thumbs.map(function (t) { return t.textContent.trim(); });
    var showPage = function (i, via) {
      page = Math.max(0, Math.min(i, pages.length));
      var atEnd = page === pages.length;
      pages.forEach(function (p, n) { var on = n === page; p.hidden = !on; p.classList.toggle('is-active', on); });
      endCard.hidden = !atEnd;
      prev.disabled = page === 0;
      next.disabled = atEnd;
      thumbs.forEach(function (t, n) { if (n === page) t.setAttribute('aria-current', 'true'); else t.removeAttribute('aria-current'); });
      status.textContent = atEnd ? 'End of preview' : (labels[page] || 'Page') + ' (' + (page + 1) + ' of ' + pages.length + ')';
      if (via) {
        if (!opened) { opened = true; track('preview_open', { via: via }); }
        track(atEnd ? 'preview_end' : 'preview_page', { page: page + 1 });
      }
    };
    prev.addEventListener('click', function () { showPage(page - 1, 'button'); });
    next.addEventListener('click', function () { showPage(page + 1, 'button'); });
    thumbs.forEach(function (t) { t.addEventListener('click', function () { showPage(Number(t.getAttribute('data-preview-goto')), 'contents'); }); });
    reader.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight') showPage(page + 1, 'key');
      if (e.key === 'ArrowLeft') showPage(page - 1, 'key');
    });
    swipe(reader.querySelector('.pub-reader-stage'), function (dir) { showPage(page + dir, 'swipe'); });
    showPage(0);
  }

  // Sticky purchase bar: shown once the hero is out of view, hidden near the closing CTA
  var sticky = document.querySelector('[data-sticky-cta]');
  var hero = document.querySelector('[data-hero]');
  var closing = document.getElementById('purchase');
  if (sticky && hero && 'IntersectionObserver' in window) {
    body.classList.add('has-sticky');
    var heroVisible = true;
    var closingVisible = false;
    var update = function () { sticky.classList.toggle('is-visible', !heroVisible && !closingVisible); };
    new IntersectionObserver(function (entries) { heroVisible = entries[0].isIntersecting; update(); }, { threshold: 0 }).observe(hero);
    if (closing) new IntersectionObserver(function (entries) { closingVisible = entries[0].isIntersecting; update(); }, { threshold: 0 }).observe(closing);
  }

  // Cover tilt follows the pointer (fine pointers only)
  var tilt = document.querySelector('[data-tilt]');
  if (tilt && !reduceMotion && window.matchMedia('(pointer: fine)').matches) {
    var frame = tilt.querySelector('.pub-cover-frame');
    tilt.addEventListener('pointermove', function (e) {
      var r = tilt.getBoundingClientRect();
      var x = (e.clientX - r.left) / r.width - 0.5;
      var y = (e.clientY - r.top) / r.height - 0.5;
      frame.style.setProperty('--tilt-y', (x * 14).toFixed(2) + 'deg');
      frame.style.setProperty('--tilt-x', (-y * 10).toFixed(2) + 'deg');
    });
    tilt.addEventListener('pointerleave', function () {
      frame.style.removeProperty('--tilt-y');
      frame.style.removeProperty('--tilt-x');
    });
  }

  // Simple horizontal swipe helper
  function swipe(el, cb) {
    if (!el) return;
    var startX = null;
    el.addEventListener('touchstart', function (e) { startX = e.touches[0].clientX; }, { passive: true });
    el.addEventListener('touchend', function (e) {
      if (startX === null) return;
      var dx = e.changedTouches[0].clientX - startX;
      if (Math.abs(dx) > 40) cb(dx < 0 ? 1 : -1);
      startX = null;
    });
  }

  // Scroll reveal (content stays visible without JS)
  var items = document.querySelectorAll('.reveal-on-scroll');
  if (!reduceMotion && items.length && 'IntersectionObserver' in window) {
    document.documentElement.classList.add('js-reveal');
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          io.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -8% 0px' });
    items.forEach(function (el) { io.observe(el); });
  }
})();
