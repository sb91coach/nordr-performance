(function () {
  'use strict';

  var Q = window.NORDREnquiryQuestions;
  var S = window.NORDREnquirySettings;
  var STORAGE_KEY = 'nordrPerformanceEnquiryV1';
  var HANDOFF_KEY = 'nordrEnquiryHandoff';
  var SUBMIT_URL = '/api/performance-enquiry/submit';
  var LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  var CONTACT_EMAIL = 'contact@nordrperformance.com';
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  var root = document.getElementById('performance-enquiry-app');
  if (!root || !Q) return;

  // ------------------------------------------------------------------ State

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  function fresh() {
    return {
      screen: 'welcome',
      qid: null,
      answers: {},
      others: {},
      startedAt: null,
      idempotencyKey: uuid(),
      editing: false,
      error: null,
      errorField: null,
      result: null
    };
  }

  var state = load();
  var handoff = readHandoff();
  var direction = 'forward';
  var submitting = false;

  function load() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return fresh();
      var s = Object.assign(fresh(), JSON.parse(raw));
      if (s.screen === 'submitting') s.screen = 'review';
      return s;
    } catch (e) { return fresh(); }
  }

  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* storage unavailable */ }
  }

  function readHandoff() {
    try {
      var raw = sessionStorage.getItem(HANDOFF_KEY);
      if (!raw) return null;
      var h = JSON.parse(raw);
      return h && h.consent === true && h.submissionId ? h : null;
    } catch (e) { return null; }
  }

  function dropHandoff() {
    handoff = null;
    try { sessionStorage.removeItem(HANDOFF_KEY); } catch (e) { /* ignore */ }
  }

  function fromSystemCheck() {
    return /(?:^|[?&])from=system-check(?:&|$)/.test(location.search);
  }

  // Links from /coaching and /consultancy carry ?for=coaching|consultancy and,
  // for a coaching tier, &tier=base|precision|edge. They only pre-answer
  // questions the respondent has not answered yet, and every answer can be changed.
  function entryPrefill() {
    var params;
    try { params = new URLSearchParams(location.search); } catch (e) { return; }
    var support = { coaching: 'individual_coaching', consultancy: 'organisational_consultancy' }[params.get('for')];
    if (support && !state.answers.A04) state.answers.A04 = support;
    var tier = params.get('tier');
    var tiers = (S && S.coachingServices) || [];
    var tierOk = tiers.some(function (s) { return s.value === tier && s.price; });
    if (tierOk && state.answers.A04 === 'individual_coaching' && !state.answers.B21) state.answers.B21 = tier;
  }

  // ------------------------------------------------------------ Navigation

  function visible() { return Q.visibleQuestions(state.answers); }

  function indexOf(qid, list) {
    for (var i = 0; i < list.length; i++) if (list[i].id === qid) return i;
    return -1;
  }

  function isAnswered(q) {
    var v = state.answers[q.id];
    if (q.type === 'multi') return Array.isArray(v) && v.length > 0;
    if (q.type === 'consent') return !!(v && v.privacy);
    if (q.type === 'date') return !!(v && v.mode);
    return v !== undefined && v !== null && v !== '';
  }

  function go(screen, qid, dir) {
    direction = dir || 'forward';
    state.screen = screen;
    state.qid = qid || null;
    state.error = null;
    save();
    render();
  }

  function begin() {
    if (!state.startedAt) state.startedAt = Date.now();
    if (handoff) {
      var c = handoff.contact || {};
      var name = [c.first_name, c.last_name].filter(Boolean).join(' ');
      if (name && !state.answers.A01) state.answers.A01 = name;
      if (c.work_email && !state.answers.A02) state.answers.A02 = c.work_email;
      if (c.organisation && !state.answers.C01) state.answers.C01 = c.organisation;
      if (c.role && !state.answers.C02) state.answers.C02 = c.role;
    }
    if (fromSystemCheck() && !state.answers.D01) state.answers.D01 = 'nordr_system_check';
    entryPrefill();
    var list = visible();
    var target = state.qid && indexOf(state.qid, list) !== -1 ? state.qid : list[0].id;
    go('question', target);
  }

  function next() {
    var list = visible();
    var i = indexOf(state.qid, list);
    var q = list[i];

    if (q.id === 'B01' && state.answers.B01 === 'under_18') { go('guardian'); return; }

    if (state.editing) {
      // Ask any newly revealed required question before returning to review.
      for (var j = i + 1; j < list.length; j++) {
        if (list[j].required && !isAnswered(list[j])) { go('question', list[j].id); return; }
      }
      state.editing = false;
      go('review');
      return;
    }
    if (i + 1 < list.length) go('question', list[i + 1].id);
    else go('review');
  }

  function back() {
    var list = visible();
    var i = indexOf(state.qid, list);
    if (i <= 0) go('welcome', null, 'back');
    else go('question', list[i - 1].id, 'back');
  }

  /** Spec: clear irrelevant answers when a respondent changes pathway. */
  function prune() {
    var pathway = Q.pathwayFor(state.answers.A04);
    Q.QUESTIONS.forEach(function (q) {
      if (q.path !== 'all' && q.path !== pathway && !(handoffField(q.id))) {
        delete state.answers[q.id];
        delete state.others[q.id];
      }
      if (q.optionsFrom && state.answers[q.id]) {
        var opts = Q.optionsFor(q, state.answers, state.others);
        var ok = opts.some(function (o) { return o.value === state.answers[q.id]; });
        if (!ok) delete state.answers[q.id];
      }
    });
    Object.keys(state.others).forEach(function (id) {
      var q = Q.BY_ID[id];
      var v = state.answers[id];
      if (!q || !q.other || (Array.isArray(v) ? v.indexOf(q.other) === -1 : v !== q.other)) delete state.others[id];
    });
  }

  function handoffField(id) {
    // Keep prefilled organisation details if someone switches back and forth.
    return handoff && (id === 'C01' || id === 'C02');
  }

  // ------------------------------------------------------------ Validation

  var EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[A-Za-z]{2,}$/;
  var PHONE_RE = /^[+()0-9 .-]{7,30}$/;

  function validate(q) {
    var v = state.answers[q.id];
    if (q.type === 'consent') {
      return v && v.privacy ? null : 'Please confirm you have read the privacy notice to continue.';
    }
    if (q.required && !isAnswered(q)) {
      if (q.type === 'multi') return 'Please select at least one option.';
      if (q.type === 'single' || q.type === 'services' || q.type === 'scale') return 'Please choose an option.';
      if (q.type === 'date') return 'Please choose one of the options.';
      return 'Please answer this question to continue.';
    }
    if (!isAnswered(q)) return null;
    if (q.type === 'email' && !EMAIL_RE.test(String(v).trim())) return 'Please enter a valid email address, for example name@example.com.';
    if (q.type === 'tel' && !PHONE_RE.test(String(v).trim())) return 'Please enter a valid phone number.';
    if (q.type === 'url') {
      var u = String(v).trim();
      if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
      try { var p = new URL(u); if (p.hostname.indexOf('.') === -1) throw new Error(); } catch (e) { return 'Please enter a valid website address, or leave it blank.'; }
    }
    if (q.type === 'date') {
      if (v.mode === 'exact' && !/^\d{4}-\d{2}-\d{2}$/.test(v.value || '')) return 'Please enter the date, or choose another option.';
      if (v.mode === 'approx' && !/^\d{4}-\d{2}$/.test(v.value || '')) return 'Please choose the month and year.';
    }
    if ((q.type === 'text' || q.type === 'longtext') && q.maxLength && String(v).length > q.maxLength) return 'Please keep this under ' + q.maxLength + ' characters.';
    if (q.other) {
      var picked = Array.isArray(v) ? v.indexOf(q.other) !== -1 : v === q.other;
      if (picked && !String(state.others[q.id] || '').trim()) return 'Please tell us a little more in the text box.';
    }
    return null;
  }

  // -------------------------------------------------------------- Helpers

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function announce(msg) {
    var live = document.getElementById('pe-live');
    if (live) { live.textContent = ''; setTimeout(function () { live.textContent = msg; }, 30); }
  }

  function shell(inner, extraClass) {
    return '<section class="section no-border pe-section"><div class="wrap sc-shell">' +
      '<div class="pe-stage pe-' + direction + (extraClass ? ' ' + extraClass : '') + '">' + inner + '</div></div></section>';
  }

  function focusHeading() {
    var h = root.querySelector('[data-focus]');
    if (h) { try { h.focus({ preventScroll: true }); } catch (e) { h.focus(); } }
    var top = root.getBoundingClientRect().top + window.scrollY - 80;
    if (window.scrollY > top) window.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
  }

  function progressHtml(q, list) {
    var i = indexOf(q.id, list);
    var pct = Math.round(((i) / list.length) * 100);
    return '<div class="sc-progress-wrap pe-progress">' +
      '<div class="sc-progress-meta"><span>' + esc(q.section) + '</span><span>Question ' + (i + 1) + ' of ' + list.length + '</span></div>' +
      '<div class="sc-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '" aria-label="Enquiry progress, ' + pct + ' percent">' +
      '<div class="sc-progress-fill" style="width:' + pct + '%;"></div></div></div>';
  }

  // --------------------------------------------------------------- Render

  function render() {
    if (state.screen === 'question') {
      var list = visible();
      if (indexOf(state.qid, list) === -1) { state.screen = 'welcome'; }
    }
    switch (state.screen) {
      case 'question': renderQuestion(); break;
      case 'review': renderReview(); break;
      case 'guardian': renderGuardian(); break;
      case 'done': renderDone(); break;
      default: renderWelcome();
    }
    document.body.setAttribute('data-pe-screen', state.screen);
  }

  function renderWelcome() {
    var inProgress = Object.keys(state.answers).length > 0;
    var handoffBlock = '';
    if (handoff) {
      handoffBlock = '<div class="pe-note" role="note">' +
        '<p class="pe-note-title">Continuing from your Org System Check</p>' +
        '<p>With your permission, your name, work email, organisation and System Snapshot summary will be added to this enquiry. You can change any of these details as you go.</p>' +
        '<button type="button" class="btn btn-ghost" id="pe-drop-handoff">Don\'t share my Org System Check</button>' +
      '</div>';
    }
    root.innerHTML = shell(
      '<p class="eyebrow">Performance Enquiry</p>' +
      '<h1 class="pe-title" tabindex="-1" data-focus>Performance starts with understanding.</h1>' +
      '<hr class="rule">' +
      '<p class="lede">Every individual, team and organisation operates within a unique set of demands, constraints and objectives.</p>' +
      '<p>NORDR Performance delivers evidence-informed coaching and consultancy designed around those demands.</p>' +
      '<p>This initial enquiry helps us understand your requirements, identify opportunities and determine how we can best support you.</p>' +
      '<p class="small pe-meta">Estimated completion time: ' + esc(S.estimatedTime) + '.</p>' +
      handoffBlock +
      '<div class="btn-row" style="margin-top:32px;">' +
        '<button type="button" class="btn btn-primary" id="pe-begin"><span>' + (inProgress ? 'Continue enquiry' : 'Begin enquiry') + '</span></button>' +
        (inProgress ? '<button type="button" class="btn btn-ghost" id="pe-restart">Start again</button>' : '') +
      '</div>' +
      '<p class="small pe-kbd-hint" aria-hidden="true">Tip: press <kbd>Enter</kbd> to continue, or the letter beside an option to choose it.</p>',
      'pe-welcome'
    );
    document.getElementById('pe-begin').addEventListener('click', begin);
    var r = document.getElementById('pe-restart');
    if (r) r.addEventListener('click', restart);
    var d = document.getElementById('pe-drop-handoff');
    if (d) d.addEventListener('click', function () {
      dropHandoff();
      announce('Your Org System Check will not be shared.');
      render();
    });
    focusHeading();
  }

  function restart() {
    if (!window.confirm('Start again and clear your answers?')) return;
    state = fresh();
    save();
    direction = 'back';
    render();
  }

  function renderQuestion() {
    var list = visible();
    var q = Q.BY_ID[state.qid];
    var i = indexOf(q.id, list);
    var isLast = i === list.length - 1;
    var hid = 'pe-q-' + q.id;
    var helpId = q.help ? 'pe-help-' + q.id : '';
    var errId = 'pe-err-' + q.id;
    var described = [helpId, state.error ? errId : ''].filter(Boolean).join(' ');

    var body = '';
    if (q.type === 'single' || q.type === 'multi') body = choiceHtml(q, described);
    else if (q.type === 'services') body = servicesHtml(q, described);
    else if (q.type === 'scale') body = scaleHtml(q, described);
    else if (q.type === 'date') body = dateHtml(q, described);
    else if (q.type === 'consent') body = consentHtml(q);
    else body = textHtml(q, described);

    var continueLabel = state.editing ? 'Save and return to review' : (isLast ? 'Review your enquiry' : 'Continue');

    root.innerHTML = shell(
      progressHtml(q, list) +
      '<form class="sc-card pe-card" id="pe-form" novalidate>' +
        '<div class="sc-q-id">' + esc(q.id) + (q.required ? '' : ' · Optional') + '</div>' +
        '<h1 class="sc-q-text pe-q" id="' + hid + '" tabindex="-1" data-focus>' + esc(q.label) + (q.required && q.type !== 'consent' ? '<span class="sr-only"> (required)</span>' : '') + '</h1>' +
        (q.help ? '<p class="pe-help" id="' + helpId + '">' + esc(q.help) + '</p>' : '') +
        body +
        '<p class="form-error pe-error" id="' + errId + '" role="alert"' + (state.error ? '' : ' hidden') + '>' + esc(state.error || '') + '</p>' +
        '<div class="sc-nav">' +
          '<button type="button" class="btn btn-ghost" id="pe-back">' + (i === 0 ? 'Back to introduction' : 'Back') + '</button>' +
          '<div class="btn-row">' +
            (!q.required && !isAnswered(q) && !state.editing ? '<button type="button" class="btn btn-ghost" id="pe-skip">Skip</button>' : '') +
            '<button type="submit" class="btn btn-primary" id="pe-next"><span>' + continueLabel + '</span></button>' +
          '</div>' +
        '</div>' +
        '<p class="small pe-kbd-hint" aria-hidden="true">' + (q.type === 'longtext' ? 'Press <kbd>Ctrl</kbd> + <kbd>Enter</kbd> to continue' : 'Press <kbd>Enter</kbd> to continue') + '</p>' +
      '</form>'
    );

    bindQuestion(q);
    focusHeading();
  }

  // ----- Question bodies

  function choiceHtml(q, described) {
    var multi = q.type === 'multi';
    var opts = Q.optionsFor(q, state.answers, state.others);
    var v = state.answers[q.id];
    var picked = multi ? (Array.isArray(v) ? v : []) : [v];
    var group = null;
    var html = '<div class="pe-options' + (opts.length > 8 ? ' pe-options-grid' : '') + '" role="' + (multi ? 'group' : 'radiogroup') + '" aria-labelledby="pe-q-' + q.id + '"' + (described ? ' aria-describedby="' + described + '"' : '') + '>';
    opts.forEach(function (o, idx) {
      if (o.group && o.group !== group) {
        group = o.group;
        html += '<p class="pe-group" aria-hidden="true">' + esc(group) + '</p>';
      }
      var checked = picked.indexOf(o.value) !== -1;
      html += '<label class="sc-option pe-option' + (checked ? ' is-selected' : '') + '">' +
        '<input class="pe-input" type="' + (multi ? 'checkbox' : 'radio') + '" name="pe-' + q.id + '" value="' + esc(o.value) + '"' + (checked ? ' checked' : '') + '>' +
        '<span class="letter" aria-hidden="true">' + (idx < 26 ? LETTERS[idx] : '') + '</span>' +
        '<span class="text">' + (o.group ? '<span class="sr-only">' + esc(o.group) + ': </span>' : '') + esc(o.label) + '</span>' +
        (multi ? '<span class="pe-tick" aria-hidden="true"></span>' : '') +
      '</label>';
    });
    html += '</div>';
    if (q.other) {
      var showOther = picked.indexOf(q.other) !== -1;
      html += '<div class="form-field pe-other"' + (showOther ? '' : ' hidden') + '>' +
        '<label for="pe-other-' + q.id + '">Please specify</label>' +
        '<input type="text" id="pe-other-' + q.id + '" maxlength="200" value="' + esc(state.others[q.id] || '') + '">' +
      '</div>';
    }
    return html;
  }

  function servicesHtml(q, described) {
    var v = state.answers[q.id];
    var html = '<div class="pe-services" role="radiogroup" aria-labelledby="pe-q-' + q.id + '"' + (described ? ' aria-describedby="' + described + '"' : '') + '>';
    S.coachingServices.forEach(function (s, idx) {
      var checked = v === s.value;
      html += '<label class="pe-service' + (checked ? ' is-selected' : '') + (s.price == null ? ' is-unsure' : '') + '">' +
        '<input class="pe-input" type="radio" name="pe-' + q.id + '" value="' + esc(s.value) + '"' + (checked ? ' checked' : '') + '>' +
        '<span class="pe-service-head"><span class="letter" aria-hidden="true">' + LETTERS[idx] + '</span><span class="pe-service-name">' + esc(s.name) + '</span></span>' +
        (s.price != null ? '<span class="pe-service-price">£' + esc(s.price) + (s.period ? ' <small>' + esc(s.period) + '</small>' : '') + '</span>' : '') +
        '<span class="pe-service-summary">' + esc(s.summary) + '</span>' +
        (s.description ? '<span class="pe-service-desc">' + esc(s.description) + '</span>' : '') +
      '</label>';
    });
    return html + '</div>';
  }

  function scaleHtml(q, described) {
    var v = state.answers[q.id];
    var html = '<div class="pe-scale" role="radiogroup" aria-labelledby="pe-q-' + q.id + '"' + (described ? ' aria-describedby="' + described + '"' : '') + '><div class="pe-scale-row">';
    for (var n = q.scale.min; n <= q.scale.max; n++) {
      var checked = v === n;
      var label = n === q.scale.min ? n + ', ' + q.scale.minLabel : (n === q.scale.max ? n + ', ' + q.scale.maxLabel : String(n));
      html += '<label class="pe-scale-item' + (checked ? ' is-selected' : '') + '">' +
        '<input class="pe-input" type="radio" name="pe-' + q.id + '" value="' + n + '"' + (checked ? ' checked' : '') + ' aria-label="' + esc(label) + '">' +
        '<span aria-hidden="true">' + n + '</span></label>';
    }
    html += '</div><div class="pe-scale-labels" aria-hidden="true"><span>1 = ' + esc(q.scale.minLabel) + '</span><span>' + q.scale.max + ' = ' + esc(q.scale.maxLabel) + '</span></div></div>';
    return html;
  }

  function dateHtml(q, described) {
    var v = state.answers[q.id] || {};
    var mode = v.mode || '';
    var yearNow = new Date().getFullYear();
    var ap = mode === 'approx' && v.value ? v.value.split('-') : ['', ''];
    var years = '';
    for (var y = yearNow; y <= yearNow + 4; y++) years += '<option value="' + y + '"' + (ap[0] === String(y) ? ' selected' : '') + '>' + y + '</option>';
    var months = MONTHS.map(function (m, i2) {
      var mv = ('0' + (i2 + 1)).slice(-2);
      return '<option value="' + mv + '"' + (ap[1] === mv ? ' selected' : '') + '>' + m + '</option>';
    }).join('');
    function radio(val, text) {
      return '<label class="sc-option pe-option' + (mode === val ? ' is-selected' : '') + '">' +
        '<input class="pe-input" type="radio" name="pe-date-mode" value="' + val + '"' + (mode === val ? ' checked' : '') + '>' +
        '<span class="letter" aria-hidden="true">' + { exact: 'A', approx: 'B', unknown: 'C' }[val] + '</span><span class="text">' + text + '</span></label>';
    }
    return '<div class="pe-options" role="radiogroup" aria-labelledby="pe-q-' + q.id + '"' + (described ? ' aria-describedby="' + described + '"' : '') + '>' +
      radio('exact', 'I know the date') +
      '<div class="form-field pe-sub"' + (mode === 'exact' ? '' : ' hidden') + '><label for="pe-date-exact">Date</label>' +
        '<input type="date" id="pe-date-exact" value="' + esc(mode === 'exact' ? v.value || '' : '') + '" min="' + yearNow + '-01-01"></div>' +
      radio('approx', 'Approximate month') +
      '<div class="pe-sub pe-date-approx"' + (mode === 'approx' ? '' : ' hidden') + '>' +
        '<div class="form-field"><label for="pe-date-month">Month</label><select id="pe-date-month"><option value="">Month</option>' + months + '</select></div>' +
        '<div class="form-field"><label for="pe-date-year">Year</label><select id="pe-date-year"><option value="">Year</option>' + years + '</select></div>' +
      '</div>' +
      radio('unknown', 'Not known yet') +
    '</div>';
  }

  function textHtml(q, described) {
    var v = state.answers[q.id] || '';
    var attrs = ' id="pe-text" aria-labelledby="pe-q-' + q.id + '"' + (described ? ' aria-describedby="' + described + '"' : '') +
      (q.maxLength ? ' maxlength="' + q.maxLength + '"' : '') + (q.required ? ' aria-required="true"' : '') +
      (q.placeholder ? ' placeholder="' + esc(q.placeholder) + '"' : '') + (q.autocomplete ? ' autocomplete="' + q.autocomplete + '"' : '');
    if (q.type === 'longtext') {
      return '<div class="sc-context pe-text"><textarea' + attrs + ' rows="6">' + esc(v) + '</textarea>' +
        '<p class="pe-count" aria-hidden="true"><span id="pe-count">' + String(v).length + '</span> / ' + q.maxLength + '</p></div>';
    }
    var type = { email: 'email', url: 'url', tel: 'tel' }[q.type] || 'text';
    var mode = { email: 'email', url: 'url', tel: 'tel' }[q.type] || 'text';
    return '<div class="form-field pe-text"><input type="' + type + '" inputmode="' + mode + '"' + attrs + ' value="' + esc(v) + '"' +
      (q.type === 'email' || q.type === 'url' ? ' autocapitalize="off" spellcheck="false"' : '') + '></div>';
  }

  function consentHtml() {
    var v = state.answers.D04 || {};
    return '<div class="pe-consent">' +
      '<label class="check-row pe-check"><input type="checkbox" id="pe-privacy"' + (v.privacy ? ' checked' : '') + ' aria-required="true">' +
        '<span>' + esc(Q.CONSENT_TEXT.privacy) + ' <span class="req">(Required)</span><br><a href="/privacy/" target="_blank" rel="noopener">Read the privacy notice<span class="sr-only"> (opens in a new tab)</span></a></span></label>' +
      '<label class="check-row pe-check"><input type="checkbox" id="pe-marketing"' + (v.marketing ? ' checked' : '') + '>' +
        '<span>' + esc(Q.CONSENT_TEXT.marketing) + ' <em>(Optional)</em></span></label>' +
      '<p class="small pe-help">Your enquiry does not depend on the optional box. You can change your mind at any time.</p>' +
    '</div>';
  }

  // ----- Binding

  function setError(msg) {
    state.error = msg;
    var e = root.querySelector('.pe-error');
    if (!e) return;
    e.hidden = !msg;
    e.textContent = msg || '';
    var card = root.querySelector('.pe-card');
    if (msg && card) { card.classList.remove('pe-shake'); void card.offsetWidth; card.classList.add('pe-shake'); }
  }

  function commitAndNext() {
    var q = Q.BY_ID[state.qid];
    readInputs(q);
    var err = validate(q);
    if (err) {
      setError(err);
      var first = root.querySelector('.pe-input:checked, .pe-input, #pe-text, #pe-privacy');
      var other = root.querySelector('.pe-other:not([hidden]) input');
      if (other && /tell us a little more/.test(err)) other.focus();
      else if (first) first.focus();
      return;
    }
    if (q.id === 'A04') prune();
    if (q.optionsFrom || q.id === 'B05' || q.id === 'C07') prune();
    save();
    next();
  }

  function readInputs(q) {
    if (q.type === 'text' || q.type === 'longtext' || q.type === 'email' || q.type === 'url' || q.type === 'tel') {
      var t = document.getElementById('pe-text');
      var val = t ? t.value.trim() : '';
      if (val) state.answers[q.id] = val; else delete state.answers[q.id];
    }
    if (q.other) {
      var o = document.getElementById('pe-other-' + q.id);
      if (o && !o.closest('.pe-other').hidden) state.others[q.id] = o.value.trim().slice(0, 200);
    }
    if (q.type === 'date') {
      var m = (root.querySelector('input[name="pe-date-mode"]:checked') || {}).value;
      if (m === 'exact') state.answers[q.id] = { mode: 'exact', value: document.getElementById('pe-date-exact').value };
      else if (m === 'approx') {
        var mo = document.getElementById('pe-date-month').value;
        var yr = document.getElementById('pe-date-year').value;
        state.answers[q.id] = { mode: 'approx', value: mo && yr ? yr + '-' + mo : '' };
      } else if (m === 'unknown') state.answers[q.id] = { mode: 'unknown', value: null };
    }
    if (q.type === 'consent') {
      state.answers.D04 = { privacy: document.getElementById('pe-privacy').checked, marketing: document.getElementById('pe-marketing').checked };
    }
    save();
  }

  function bindQuestion(q) {
    var form = document.getElementById('pe-form');
    form.addEventListener('submit', function (e) { e.preventDefault(); commitAndNext(); });
    document.getElementById('pe-back').addEventListener('click', function () { readInputs(q); state.editing = false; back(); });
    var skip = document.getElementById('pe-skip');
    if (skip) skip.addEventListener('click', function () { delete state.answers[q.id]; delete state.others[q.id]; save(); next(); });

    var inputs = root.querySelectorAll('.pe-input');
    Array.prototype.forEach.call(inputs, function (inp) {
      inp.addEventListener('change', function () { onChoice(q, inp); });
      // Auto-advance for a pointer tap on a single choice (keyboard users press Enter).
      inp.closest('label').addEventListener('click', function (ev) {
        if (ev.detail === 0) return;
        if ((q.type === 'single' || q.type === 'services' || q.type === 'scale') && !(q.other && inp.value === q.other)) {
          setTimeout(function () { if (state.screen === 'question' && state.qid === q.id && inp.checked) commitAndNext(); }, 320);
        }
      });
    });

    var other = document.getElementById('pe-other-' + q.id);
    if (other) other.addEventListener('input', function () { state.others[q.id] = other.value.slice(0, 200); save(); });

    var text = document.getElementById('pe-text');
    if (text) {
      text.addEventListener('input', function () {
        state.answers[q.id] = text.value;
        if (state.error) setError(null);
        var c = document.getElementById('pe-count');
        if (c) c.textContent = text.value.length;
        save();
      });
      if (q.type === 'longtext') {
        text.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commitAndNext(); }
        });
      }
    }

    if (q.type === 'date') {
      ['pe-date-exact', 'pe-date-month', 'pe-date-year'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.addEventListener('change', function () { readInputs(q); if (state.error) setError(null); });
      });
    }
    if (q.type === 'consent') {
      ['pe-privacy', 'pe-marketing'].forEach(function (id) {
        document.getElementById(id).addEventListener('change', function () { readInputs(q); if (state.error) setError(null); });
      });
    }
  }

  function onChoice(q, inp) {
    if (state.error) setError(null);
    if (q.type === 'multi') {
      var opt = (q.options || []).filter(function (o) { return o.value === inp.value; })[0] || {};
      var boxes = root.querySelectorAll('input[name="pe-' + q.id + '"]');
      if (inp.checked) {
        Array.prototype.forEach.call(boxes, function (b) {
          if (b === inp) return;
          var bo = (q.options || []).filter(function (o) { return o.value === b.value; })[0] || {};
          if (opt.exclusive || bo.exclusive) b.checked = false;
        });
      }
      var vals = [];
      Array.prototype.forEach.call(boxes, function (b) {
        b.closest('label').classList.toggle('is-selected', b.checked);
        if (b.checked) vals.push(b.value);
      });
      state.answers[q.id] = vals;
      if (!vals.length) delete state.answers[q.id];
    } else if (q.type === 'date') {
      root.querySelectorAll('input[name="pe-date-mode"]').forEach(function (r) { r.closest('label').classList.toggle('is-selected', r.checked); });
      root.querySelectorAll('.pe-sub').forEach(function (el) { el.hidden = true; });
      if (inp.value === 'exact') document.getElementById('pe-date-exact').closest('.pe-sub').hidden = false;
      if (inp.value === 'approx') root.querySelector('.pe-date-approx').hidden = false;
      readInputs(q);
      return;
    } else {
      var all = root.querySelectorAll('input[name="pe-' + q.id + '"]');
      Array.prototype.forEach.call(all, function (b) { b.closest('label').classList.toggle('is-selected', b.checked); });
      state.answers[q.id] = q.type === 'scale' ? Number(inp.value) : inp.value;
    }
    if (q.other) {
      var v = state.answers[q.id];
      var show = Array.isArray(v) ? v.indexOf(q.other) !== -1 : v === q.other;
      var wrap = root.querySelector('.pe-other');
      if (wrap) {
        var wasHidden = wrap.hidden;
        wrap.hidden = !show;
        if (show && wasHidden) wrap.querySelector('input').focus();
      }
    }
    save();
  }

  // Enter continues from anywhere on a question (Ctrl/Cmd + Enter inside long answers).
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || state.screen !== 'question' || e.defaultPrevented) return;
    var tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'button' || tag === 'a' || tag === 'select') return;
    if (tag === 'input' && !/radio|checkbox/.test(e.target.type)) return; // native form submit handles it
    if (e.isComposing) return;
    e.preventDefault();
    commitAndNext();
  });

  // Letter shortcuts, like a premium form: A, B, C... toggles the option.
  document.addEventListener('keydown', function (e) {
    if (state.screen !== 'question' || e.ctrlKey || e.metaKey || e.altKey) return;
    var tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'select' || (tag === 'input' && !/radio|checkbox/.test(e.target.type))) return;
    var inputs, idx;
    if (/^[0-9]$/.test(e.key) && root.querySelector('.pe-scale')) {
      inputs = root.querySelectorAll('.pe-scale .pe-input');
      idx = e.key === '0' ? 9 : Number(e.key) - 1;
    } else if (/^[a-z]$/i.test(e.key)) {
      inputs = root.querySelectorAll('.pe-options > label .pe-input, .pe-services .pe-input');
      idx = LETTERS.indexOf(e.key.toUpperCase());
    } else {
      return;
    }
    var inp = inputs[idx];
    if (!inp) return;
    e.preventDefault();
    if (inp.type === 'checkbox') inp.checked = !inp.checked; else inp.checked = true;
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    inp.focus();
  });

  // ---------------------------------------------------------------- Review

  function renderReview() {
    var list = visible();
    var missing = list.filter(function (q) { return validate(q); });
    var html = '';
    var section = null;
    list.forEach(function (q) {
      if (q.type === 'consent') return;
      if (q.section !== section) {
        if (section !== null) html += '</dl>';
        section = q.section;
        html += '<h2 class="pe-review-section">' + esc(section) + '</h2><dl class="pe-review-list">';
      }
      var ans = isAnswered(q) ? Q.displayAnswer(q, state.answers[q.id], state.answers, state.others) : '';
      html += '<div class="pe-review-item"><dt>' + esc(q.label) + '</dt>' +
        '<dd>' + (ans ? esc(ans).replace(/\n/g, '<br>') : '<span class="pe-muted">' + (q.required ? 'Not answered' : 'Skipped') + '</span>') + '</dd>' +
        '<dd class="pe-review-edit"><button type="button" class="btn btn-ghost" data-edit="' + q.id + '">Edit<span class="sr-only"> answer to: ' + esc(q.label) + '</span></button></dd></div>';
    });
    if (section !== null) html += '</dl>';

    var c = state.answers.D04 || {};
    html += '<h2 class="pe-review-section">Privacy</h2><dl class="pe-review-list">' +
      '<div class="pe-review-item"><dt>Privacy notice</dt><dd>' + (c.privacy ? 'Confirmed' : '<span class="pe-muted">Not confirmed</span>') + '</dd><dd class="pe-review-edit"><button type="button" class="btn btn-ghost" data-edit="D04">Edit<span class="sr-only"> privacy choices</span></button></dd></div>' +
      '<div class="pe-review-item"><dt>Occasional updates from NORDR</dt><dd>' + (c.marketing ? 'Yes please' : 'No') + '</dd><dd class="pe-review-edit"></dd></div>' +
      (handoff ? '<div class="pe-review-item"><dt>Share my Org System Check</dt><dd>Yes, include my System Snapshot summary</dd><dd class="pe-review-edit"><button type="button" class="btn btn-ghost" id="pe-review-drop">Don\'t share</button></dd></div>' : '') +
      '</dl>';

    var err = state.error
      ? '<div class="form-error pe-submit-error" role="alert"><p>' + esc(state.error) + '</p>' +
        (state.errorField && Q.BY_ID[state.errorField] ? '<button type="button" class="btn btn-outline compact" data-edit="' + state.errorField + '"><span>Go to that question</span></button>' : '') +
        '</div>'
      : '';

    root.innerHTML = shell(
      '<div class="sc-progress-wrap pe-progress"><div class="sc-progress-meta"><span>Review</span><span>Final step</span></div>' +
      '<div class="sc-progress-track"><div class="sc-progress-fill" style="width:100%;"></div></div></div>' +
      '<div class="sc-card pe-card pe-review">' +
        '<p class="eyebrow">Review your enquiry</p>' +
        '<h1 class="sc-q-text" tabindex="-1" data-focus>Check your answers before you submit.</h1>' +
        '<p class="pe-help">Select Edit to change any answer. Nothing is sent until you submit.</p>' +
        html + err +
        '<form id="pe-submit-form" novalidate>' +
          '<div class="hp-field" aria-hidden="true"><label for="pe-website">Website</label><input type="text" id="pe-website" name="website" tabindex="-1" autocomplete="off"></div>' +
          '<div class="sc-nav">' +
            '<button type="button" class="btn btn-ghost" id="pe-back">Back</button>' +
            '<button type="submit" class="btn btn-primary" id="pe-submit"' + (missing.length ? ' aria-describedby="pe-missing"' : '') + '><span>' + (submitting ? 'Submitting…' : 'Submit performance enquiry') + '</span></button>' +
          '</div>' +
          (missing.length ? '<p class="small pe-muted" id="pe-missing">' + missing.length + ' required answer' + (missing.length > 1 ? 's need' : ' needs') + ' attention before you can submit.</p>' : '') +
        '</form>' +
      '</div>'
    );

    Array.prototype.forEach.call(root.querySelectorAll('[data-edit]'), function (b) {
      b.addEventListener('click', function () { state.editing = true; go('question', b.getAttribute('data-edit'), 'back'); });
    });
    var drop = document.getElementById('pe-review-drop');
    if (drop) drop.addEventListener('click', function () { dropHandoff(); announce('Your Org System Check will not be shared.'); renderReview(); });
    document.getElementById('pe-back').addEventListener('click', function () {
      state.editing = false;
      go('question', list[list.length - 1].id, 'back');
    });
    document.getElementById('pe-submit-form').addEventListener('submit', function (e) {
      e.preventDefault();
      if (missing.length) { state.editing = true; go('question', missing[0].id); return; }
      submit();
    });
    focusHeading();
  }

  // ---------------------------------------------------------------- Submit

  function payload() {
    var list = visible();
    var answers = {};
    var others = {};
    list.forEach(function (q) {
      if (state.answers[q.id] !== undefined) answers[q.id] = state.answers[q.id];
      if (state.others[q.id]) others[q.id] = state.others[q.id];
    });
    var body = {
      idempotencyKey: state.idempotencyKey,
      startedAt: state.startedAt || Date.now(),
      answers: answers,
      others: others,
      website: (document.getElementById('pe-website') || {}).value || ''
    };
    if (handoff) {
      body.systemCheck = { consent: true, submissionId: handoff.submissionId, summary: handoff.summary || null };
    }
    return body;
  }

  function submit() {
    if (submitting) return;
    submitting = true;
    var btn = document.getElementById('pe-submit');
    if (btn) { btn.disabled = true; btn.innerHTML = '<span>Submitting…</span>'; btn.setAttribute('aria-busy', 'true'); }
    announce('Submitting your enquiry.');

    var controller = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (controller) controller.abort(); }, 25000);

    fetch(SUBMIT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload()),
      signal: controller ? controller.signal : undefined
    }).then(function (res) {
      return res.json().catch(function () { return { ok: false }; }).then(function (data) { return { status: res.status, data: data }; });
    }).then(function (r) {
      clearTimeout(timer);
      submitting = false;
      if (r.data && r.data.ok && r.data.reference) {
        var type = r.data.type || Q.pathwayFor(state.answers.A04);
        dropHandoff();
        state = fresh();
        state.screen = 'done';
        state.result = { reference: r.data.reference, type: type };
        save();
        direction = 'forward';
        render();
        return;
      }
      state.error = (r.data && r.data.error) || "We couldn't submit your enquiry just now. Your answers are still saved in this browser, so please try again.";
      state.errorField = r.data && r.data.field ? r.data.field : null;
      save();
      renderReview();
      announce(state.error);
    }).catch(function () {
      clearTimeout(timer);
      submitting = false;
      state.error = "We couldn't reach the server. Check your connection and try again. Your answers are still saved in this browser. If it keeps happening, email " + CONTACT_EMAIL + '.';
      state.errorField = null;
      save();
      renderReview();
      announce(state.error);
    });
  }

  // --------------------------------------------------------- End screens

  function renderDone() {
    var r = state.result || {};
    var ind = r.type === 'individual';
    var funnel = (S && S.funnel) || {};
    var replyPromise = funnel.replyPromise || 'within one working day';
    var bookingUrl = /^https:\/\//.test(funnel.bookingUrl || '') ? funnel.bookingUrl : '';
    var ref = r.reference ? '<div class="pe-reference"><span>Your reference</span><strong>' + esc(r.reference) + '</strong></div>' : '';
    var copy = ind
      ? '<p class="eyebrow">Enquiry received</p>' +
        '<h1 class="pe-title" tabindex="-1" data-focus>Your next step starts here.</h1><hr class="rule">' +
        '<p class="lede">Thank you for your enquiry.</p>' +
        '<p>Your responses will be reviewed to establish your current performance requirements, objectives and the most appropriate level of coaching support.</p>' +
        '<p><strong>What happens next:</strong> NORDR Performance will be in touch ' + esc(replyPromise) + ' to arrange a short call about your goals and the right level of coaching.</p>'
      : '<p class="eyebrow">Enquiry received</p>' +
        '<h1 class="pe-title" tabindex="-1" data-focus>Understand the system. Improve the outcome.</h1><hr class="rule">' +
        '<p class="lede">Thank you for your interest in NORDR Performance.</p>' +
        '<p>Your enquiry will be reviewed to establish the scope, context and potential requirements of your organisation.</p>' +
        '<p><strong>What happens next:</strong> NORDR Performance will be in touch ' + esc(replyPromise) + ' to arrange an initial discovery conversation about how NORDR Performance can support your objectives.</p>';
    root.innerHTML = shell(
      '<div class="sc-panel pe-done">' + copy + ref +
        '<p class="small pe-muted">A confirmation has been sent to your email address. If it does not arrive within a few minutes, check your junk folder.</p>' +
        '<p class="pe-signoff">Understand. Develop. Perform.</p>' +
        '<div class="btn-row" style="margin-top:28px;">' +
          (bookingUrl ? '<a class="btn btn-primary" href="' + esc(bookingUrl) + '" target="_blank" rel="noopener" id="pe-book"><span>Book your call now</span></a>' : '') +
          '<a class="btn ' + (bookingUrl ? 'btn-outline' : 'btn-primary') + '" href="/" id="pe-home"><span>Return to website</span></a>' +
          (ind ? '<a class="btn btn-outline" href="/system-check/"><span>Explore NORDR Org System Check</span></a>' : '') +
        '</div>' +
      '</div>', 'pe-complete'
    );
    // The enquiry is safely received; leave the next visit with a clean form.
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
    announce('Enquiry received.' + (r.reference ? ' Your reference is ' + r.reference + '.' : ''));
    focusHeading();
  }

  function renderGuardian() {
    root.innerHTML = shell(
      '<div class="sc-card pe-card">' +
        '<p class="eyebrow">Under 18</p>' +
        '<h1 class="sc-q-text" tabindex="-1" data-focus>Coaching for under-18s starts with a parent or guardian.</h1>' +
        '<p>Thank you for your interest. For anyone under 18, we ask a parent or guardian to make the enquiry so they are involved from the start.</p>' +
        '<p>Please ask your parent or guardian to email <a href="mailto:' + CONTACT_EMAIL + '?subject=' + encodeURIComponent('Coaching enquiry for an under-18 athlete') + '">' + CONTACT_EMAIL + '</a>. They can tell us about you and what you would like to achieve, and we will take it from there.</p>' +
        '<p class="small pe-muted">Nothing you have entered so far has been sent to NORDR. It is only stored in this browser, and you can clear it below.</p>' +
        '<div class="sc-nav">' +
          '<button type="button" class="btn btn-ghost" id="pe-guardian-back">I chose the wrong age group</button>' +
          '<div class="btn-row">' +
            '<button type="button" class="btn btn-outline" id="pe-guardian-clear"><span>Clear my answers</span></button>' +
            '<a class="btn btn-primary" href="/"><span>Return to website</span></a>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
    document.getElementById('pe-guardian-back').addEventListener('click', function () {
      delete state.answers.B01;
      go('question', 'B01', 'back');
    });
    document.getElementById('pe-guardian-clear').addEventListener('click', function () {
      state = fresh();
      try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
      announce('Your answers have been cleared.');
      direction = 'back';
      render();
    });
    focusHeading();
  }

  render();
})();
