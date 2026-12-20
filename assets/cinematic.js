/* Homepage hero: "The Walk" plays as a short muted film, once, with the words for
   each environment appearing in time with it. It ends on the giant N with the two
   ways to start. Scrolling is never held: the page below is one scroll away.
   Visitors who ask for reduced motion or less data, or have no JavaScript, keep the still hero. */
(function () {
  var section = document.getElementById('the-walk');
  if (!section) return;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
  if (reduce && reduce.matches) return;
  var conn = navigator.connection || {};
  if (conn.saveData) return;
  var video = section.querySelector('.cine-video');
  var backdrop = section.querySelector('.cine-backdrop');
  if (!video || !video.canPlayType) return;
  // H.264 where the browser has it (Safari, Chrome, Edge), otherwise VP9.
  var ext = video.canPlayType('video/mp4; codecs="avc1.640028"') ? 'mp4'
    : video.canPlayType('video/webm; codecs="vp9"') ? 'webm' : '';
  if (!ext) return;

  // Seconds at which each environment starts: expedition, motorsport, emergency services,
  // defence, aviation, performance facility, then the end on the giant N.
  var KEYS = [0, 6.33, 10.83, 16.75, 19.75, 24.83, 28.8];

  var stops = Array.prototype.slice.call(section.querySelectorAll('.cine-stop'));
  var railItems = Array.prototype.slice.call(section.querySelectorAll('.cine-rail li'));
  var replay = section.querySelector('.cine-replay');
  var bctx = backdrop && backdrop.getContext ? backdrop.getContext('2d') : null;
  var topbar = document.querySelector('.topbar');
  var active = -1, ended = false, raf = 0, lastPaint = 0;

  function size() { return window.innerWidth >= 900 ? 'lg' : 'sm'; }
  var current = size();
  video.src = '/assets/cinematic/the-walk-v2/the-walk-' + current + '.' + ext;
  video.poster = '/assets/cinematic/the-walk-v2/start-' + current + '.webp';
  video.muted = true;

  section.classList.add('cine-on');

  function layout() {
    if (topbar) section.style.setProperty('--topbar-h', topbar.offsetHeight + 'px');
  }

  function stopAt(t) {
    if (ended) return KEYS.length - 1;
    for (var i = KEYS.length - 1; i >= 0; i--) if (t >= KEYS[i]) return i;
    return 0;
  }

  function show(i) {
    if (i === active) return;
    active = i;
    for (var k = 0; k < stops.length; k++) stops[k].classList.toggle('is-live', k === i);
    var last = KEYS.length - 1;
    for (var r = 0; r < railItems.length; r++) railItems[r].classList.toggle('is-on', r === i && i < last);
    section.classList.toggle('cine-done', i === last);
  }

  function paintBackdrop() {
    if (!bctx || video.readyState < 2) return;
    try { bctx.drawImage(video, 0, 0, backdrop.width, backdrop.height); } catch (e) { bctx = null; }
  }

  function loop(now) {
    show(stopAt(video.currentTime));
    if (now - lastPaint > 120) { paintBackdrop(); lastPaint = now; }
    raf = video.paused || video.ended ? 0 : requestAnimationFrame(loop);
  }
  function start() { if (!raf) raf = requestAnimationFrame(loop); }

  video.addEventListener('playing', function () { section.classList.add('cine-playing'); start(); });
  video.addEventListener('loadeddata', paintBackdrop);
  video.addEventListener('ended', function () {
    ended = true; show(KEYS.length - 1); paintBackdrop();
    if (replay) replay.hidden = false;
  });

  if (replay) {
    replay.addEventListener('click', function () {
      ended = false; replay.hidden = true;
      video.currentTime = 0;
      play();
    });
  }

  function play() {
    var p = video.play();
    // Autoplay refused (for example Low Power Mode): skip straight to the end card.
    if (p && p.catch) p.catch(function () {
      ended = true; show(KEYS.length - 1);
      if (replay) { replay.hidden = false; replay.textContent = 'Play film'; }
    });
  }

  // Pause while the hero is off screen, carry on when it comes back.
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      var e = entries[0];
      if (e.isIntersecting) { if (!ended && video.paused) play(); }
      else if (!video.paused) video.pause();
    }, { threshold: 0.25 }).observe(section);
  } else {
    play();
  }

  window.addEventListener('resize', function () {
    layout();
    var s = size();
    if (s !== current && !ended) {
      var t = video.currentTime;
      current = s;
      video.src = '/assets/cinematic/the-walk-v2/the-walk-' + s + '.' + ext;
      video.addEventListener('loadedmetadata', function once() {
        video.removeEventListener('loadedmetadata', once);
        video.currentTime = t; play();
      });
    }
  });
  if (reduce && reduce.addEventListener) {
    reduce.addEventListener('change', function (e) { if (e.matches) location.reload(); });
  }
  layout();
  show(0);
})();
