/* Homepage hero: "The Walk" plays frame by frame as the visitor scrolls.
   Frames load progressively (a coarse pass first, then the gaps fill in), so the
   sequence works almost at once and sharpens as the rest arrive.
   Visitors who ask for reduced motion, or have no JavaScript, keep the still hero. */
(function () {
  var section = document.getElementById('the-walk');
  if (!section) return;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
  if (reduce && reduce.matches) return;
  var canvas = section.querySelector('.cine-canvas');
  var backdrop = section.querySelector('.cine-backdrop');
  if (!canvas || !canvas.getContext) return;

  var FRAMES = 356;
  var BASE = '/assets/cinematic/the-walk-v1/';
  // Frame at which each scroll unit starts: expedition, motorsport, emergency services,
  // defence, aviation, performance facility, then the end on the giant N.
  var KEYS = [0, 76, 130, 201, 237, 298, 355];
  var END_HOLD = 1.1;           // scroll units held on the final frame with the buttons
  var UNITS = (KEYS.length - 1) + END_HOLD;

  var conn = navigator.connection || {};
  var saveData = !!conn.saveData;
  var size = window.innerWidth >= 900 && !saveData ? 'lg' : 'sm';
  var stride = saveData ? 4 : 1;  // Save-Data visitors get every fourth frame only

  var ctx = canvas.getContext('2d');
  var bctx = backdrop.getContext('2d');
  var stops = Array.prototype.slice.call(section.querySelectorAll('.cine-stop'));
  var railItems = Array.prototype.slice.call(section.querySelectorAll('.cine-rail li'));
  var hint = section.querySelector('.cine-hint');
  var poster = section.querySelector('.cine-still:not(.cine-still-end)');
  var frames = new Array(FRAMES);
  var loaded = new Uint8Array(FRAMES);
  var loadedCount = 0, wanted = 0;
  var bar = document.createElement('div');
  bar.className = 'cine-loading';
  section.querySelector('.cine-stage').appendChild(bar);

  section.style.setProperty('--cine-units', String(UNITS + 1));
  section.classList.add('cine-on');
  if (poster) poster.classList.add('is-poster');

  var vw = 0, vh = 0, dpr = 1, desktop = false;
  var target = 0, current = 0, shown = -1, running = false;

  var topbar = document.querySelector('.topbar');
  function resize() {
    if (topbar) section.style.setProperty('--topbar-h', topbar.offsetHeight + 'px');
    vw = canvas.clientWidth; vh = canvas.clientHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(vw * dpr); canvas.height = Math.round(vh * dpr);
    desktop = vw >= 900 && vw / vh > 0.9;
    shown = -1;
    measure();
    draw(true);
  }

  // Scroll position inside the section, in units of one viewport height.
  function measure() {
    var rect = section.getBoundingClientRect();
    var total = section.offsetHeight - window.innerHeight;
    var p = total > 0 ? Math.min(Math.max(-rect.top / total, 0), 1) : 0;
    target = p * UNITS;
  }

  function frameAt(u) {
    var i = Math.min(Math.floor(u), KEYS.length - 2);
    if (u >= KEYS.length - 1) return KEYS[KEYS.length - 1];
    var t = u - i;
    return KEYS[i] + (KEYS[i + 1] - KEYS[i]) * t;
  }

  function nearestLoaded(i) {
    if (loaded[i]) return i;
    for (var d = 1; d < FRAMES; d++) {
      if (i - d >= 0 && loaded[i - d]) return i - d;
      if (i + d < FRAMES && loaded[i + d]) return i + d;
    }
    return -1;
  }

  function paint(img) {
    var iw = img.naturalWidth, ih = img.naturalHeight;
    var cw = canvas.width, ch = canvas.height;
    var s, w, h, x, y;
    if (desktop) {
      // Portrait film as a full-height panel, right of centre, over a blurred extension of itself.
      s = ch / ih; w = iw * s; h = ch;
      x = Math.min(cw - w, Math.max(cw * 0.66 - w / 2, cw * 0.5 - w / 2)); y = 0;
    } else {
      s = Math.max(cw / iw, ch / ih); w = iw * s; h = ih * s;
      x = (cw - w) / 2; y = (ch - h) * 0.4;
    }
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(img, x, y, w, h);
    if (desktop) {
      var g = ctx.createLinearGradient(x, 0, x + w * 0.28, 0);
      g.addColorStop(0, 'rgba(26,26,26,0.85)'); g.addColorStop(1, 'rgba(26,26,26,0)');
      ctx.fillStyle = g; ctx.fillRect(x - 1, 0, w * 0.28 + 1, ch);
      var g2 = ctx.createLinearGradient(x + w, 0, x + w * 0.72, 0);
      g2.addColorStop(0, 'rgba(26,26,26,0.85)'); g2.addColorStop(1, 'rgba(26,26,26,0)');
      ctx.fillStyle = g2; ctx.fillRect(x + w * 0.72, 0, w * 0.28 + 1, ch);
    }
    bctx.drawImage(img, 0, 0, backdrop.width, backdrop.height);
  }

  function updateCopy(u) {
    var last = KEYS.length - 1;
    for (var k = 0; k < stops.length; k++) {
      var o;
      if (k < last) {
        // Each environment's words sit in its own scroll unit, fading at the edges.
        var a = u - k;
        o = k === 0 ? (a < 0.78 ? 1 : 1 - (a - 0.78) / 0.14)
                    : (a < 0.1 ? 0 : a < 0.26 ? (a - 0.1) / 0.16 : a < 0.78 ? 1 : 1 - (a - 0.78) / 0.14);
      } else {
        o = (u - (last - 0.08)) / 0.3;
      }
      o = Math.max(0, Math.min(1, o));
      var el = stops[k];
      el.style.opacity = o.toFixed(3);
      el.style.setProperty('--shift', ((1 - o) * 18).toFixed(1) + 'px');
      var live = o > 0.02;
      if (live !== el.classList.contains('is-live')) el.classList.toggle('is-live', live);
    }
    var on = Math.min(Math.floor(u + 0.0001), railItems.length - 1);
    if (u >= last) on = -1;
    for (var r = 0; r < railItems.length; r++) railItems[r].classList.toggle('is-on', r === on);
    if (hint) hint.classList.toggle('is-gone', u > 0.12);
  }

  function draw(force) {
    var f = Math.round(frameAt(current));
    var n = nearestLoaded(f);
    if (n >= 0 && (force || n !== shown)) { paint(frames[n]); shown = n; }
    updateCopy(current);
  }

  function tick() {
    var diff = target - current;
    current = Math.abs(diff) < 0.0015 ? target : current + diff * 0.16;
    draw(false);
    if (current !== target) requestAnimationFrame(tick); else running = false;
  }

  function onScroll() {
    measure();
    if (!running) { running = true; requestAnimationFrame(tick); }
  }

  // Coarse-to-fine load order: every 32nd frame, then 16th, 8th, 4th, 2nd, then the rest.
  var queue = [];
  (function () {
    var seen = new Uint8Array(FRAMES);
    var steps = [32, 16, 8, 4, 2, 1];
    for (var s = 0; s < steps.length; s++) {
      if (steps[s] < stride) break;
      for (var i = 0; i < FRAMES; i += steps[s]) if (!seen[i]) { seen[i] = 1; queue.push(i); }
    }
    if (!seen[FRAMES - 1]) queue.push(FRAMES - 1);
    wanted = queue.length;
  })();

  function pad(i) { return (i < 10 ? '00' : i < 100 ? '0' : '') + i; }
  var inflight = 0, MAX = 6;
  function pump() {
    while (inflight < MAX && queue.length) load(queue.shift());
  }
  function load(i) {
    inflight++;
    var img = new Image();
    img.decoding = 'async';
    img.onload = function () {
      frames[i] = img; loaded[i] = 1; loadedCount++; inflight--;
      bar.style.width = (loadedCount / wanted * 100).toFixed(1) + '%';
      if (loadedCount === wanted) bar.classList.add('is-done');
      if (i === 0 && poster) { poster.classList.remove('is-poster'); }
      // Repaint if this frame is closer to where the visitor is than the one on screen.
      var f = Math.round(frameAt(current));
      if (shown < 0 || Math.abs(i - f) < Math.abs(shown - f)) draw(true);
      pump();
    };
    img.onerror = function () { inflight--; pump(); };
    img.src = BASE + size + '/' + pad(i) + '.webp';
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', resize);
  if (reduce && reduce.addEventListener) {
    reduce.addEventListener('change', function (e) { if (e.matches) location.reload(); });
  }
  resize();
  current = target;
  draw(true);
  pump();
})();
