/* Kazakh color naming survey: one color per screen, own random order for every participant.
   Answers go to a Google Sheet through a Google Apps Script web app (see apps_script/Code.gs). */
(function () {
  'use strict';

  var CFG = window.SURVEY_CONFIG || {};
  var ENDPOINT = String(CFG.endpoint || '').trim();
  var TEST = !ENDPOINT;
  var P = 'kzcolor_v1_';                      // localStorage prefix
  var ISI_MS = 300;                           // grey blank between colors
  var GREY_DARK = [0, 3, 6, 9, 12, 15];       // CIELAB L* of the screen-check squares
  var GREY_LIGHT = [85, 88, 91, 94, 97, 100];

  // ---------- small helpers ----------
  function $(id) { return document.getElementById(id); }
  function load(k) { try { return JSON.parse(localStorage.getItem(P + k)); } catch (e) { return null; } }
  function save(k, v) { try { localStorage.setItem(P + k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  function drop(k) { try { localStorage.removeItem(P + k); } catch (e) { /* ignore */ } }
  function now() { return new Date().toISOString(); }
  function randInt(n) {
    var a = new Uint32Array(1);
    (window.crypto || window.msCrypto).getRandomValues(a);
    return a[0] % n;
  }
  function shuffle(arr) {
    for (var i = arr.length - 1; i > 0; i--) { var j = randInt(i + 1); var t = arr[i]; arr[i] = arr[j]; arr[j] = t; }
    return arr;
  }
  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var s = ''; for (var i = 0; i < 32; i++) s += randInt(16).toString(16); return s;
  }
  function lstarHex(L) {
    var Y = L > 8 ? Math.pow((L + 16) / 116, 3) : L / 903.3;
    var c = Y <= 0.0031308 ? 12.92 * Y : 1.055 * Math.pow(Y, 1 / 2.4) - 0.055;
    var v = Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16);
    if (v.length < 2) v = '0' + v;
    return '#' + v + v + v;
  }
  function show(id) {
    var screens = document.querySelectorAll('.screen');
    for (var i = 0; i < screens.length; i++) screens[i].hidden = screens[i].id !== id;
    document.body.className = (id === 's-trial') ? 'grey' : 'light';
    window.scrollTo(0, 0);
  }

  // ---------- which link (set) ----------
  var params = new URLSearchParams(location.search);
  if (params.has('reset')) {
    Object.keys(localStorage).forEach(function (k) { if (k.indexOf(P) === 0) localStorage.removeItem(k); });
  }
  var SET = parseInt(params.get('s') || params.get('set'), 10);
  if (SET !== 1 && SET !== 2) {               // no or wrong parameter: random set, kept on reload
    SET = load('autoset');
    if (SET !== 1 && SET !== 2) { SET = 1 + randInt(2); save('autoset', SET); }
  }
  var ALL = window.STIMULI || [];
  var RGB = {};                               // id -> "(R, G, B)" as in fuzzy_colors.csv
  ALL.forEach(function (s) { RGB[s.id] = s.crisp_rgb; });
  var MY_IDS = ALL.filter(function (s) { return s.set === SET; }).map(function (s) { return s.id; });
  var K_STATE = 'state_' + SET, K_DONE = 'done_' + SET;

  var state = null;                           // participant progress, kept in localStorage
  var closedSeen = false;

  // ---------- sending queue ----------
  function enqueue(msg) {
    state.seq = (state.seq || 0) + 1;
    msg.msg_id = state.session + '-' + state.seq;
    msg.session = state.session;
    msg.set = SET;
    msg.client_time = now();
    var q = load('queue') || [];
    q.push(msg);
    save('queue', q);
    save(K_STATE, state);
  }

  var flushing = null;
  function post(msgs) {
    if (TEST) {                               // test mode: keep a local log instead of sending
      var log = load('local') || [];
      save('local', log.concat(msgs));
      return Promise.resolve({ ok: true });
    }
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 20000);
    return fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // simple request: no CORS preflight
      body: JSON.stringify({ msgs: msgs }),
      signal: ctrl ? ctrl.signal : undefined,
    }).then(function (r) {
      clearTimeout(timer);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }, function (e) { clearTimeout(timer); throw e; });
  }

  // Sends everything in the queue; resolves true when the queue is empty.
  function flush() {
    if (flushing) return flushing;
    flushing = (function loop() {
      var q = load('queue') || [];
      if (!q.length) return Promise.resolve(true);
      var batch = q.slice(0, 50);
      return post(batch).then(function (res) {
        if (!res || !res.ok) throw new Error((res && res.error) || 'bad response');
        var sent = {};
        batch.forEach(function (m) { sent[m.msg_id] = true; });
        save('queue', (load('queue') || []).filter(function (m) { return !sent[m.msg_id]; }));
        if (res.rejected_start) closedSeen = true;
        return loop();
      });
    })().then(function (ok) { flushing = null; return ok; },
               function () { flushing = null; return false; });
    return flushing;
  }
  // A flush already in flight may end just before a new message is queued: repeat until empty.
  function flushAll() {
    return flush().then(function (ok) {
      if (!ok) return false;
      return (load('queue') || []).length ? flushAll() : true;
    });
  }
  var retryTimer = null;
  function flushSoon() {
    flush().then(function (ok) {
      if (closedSeen) return closeNow();
      if (!ok && !retryTimer) retryTimer = setTimeout(function () { retryTimer = null; flushSoon(); }, 5000);
    });
  }
  function closeNow() {
    drop(K_STATE);
    show('s-closed');
  }

  function checkOpen() {
    if (TEST) return Promise.resolve(true);
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 10000);
    return fetch(ENDPOINT + '?action=status&set=' + SET, { signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) { return r.json(); })
      .then(function (j) { clearTimeout(timer); return j.open !== false; },
            function () { clearTimeout(timer); return true; });   // unknown: let them start, data is queued
  }

  function deviceInfo() {
    function mm(q) { try { return window.matchMedia(q).matches; } catch (e) { return null; } }
    var tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { /* ignore */ }
    return {
      screen_w: screen.width, screen_h: screen.height, dpr: window.devicePixelRatio || 1,
      viewport_w: window.innerWidth, viewport_h: window.innerHeight,
      color_gamut: mm('(color-gamut: rec2020)') ? 'rec2020' : mm('(color-gamut: p3)') ? 'p3' : mm('(color-gamut: srgb)') ? 'srgb' : 'unknown',
      dark_mode: mm('(prefers-color-scheme: dark)') ? 1 : 0,
      forced_colors: mm('(forced-colors: active)') ? 1 : 0,
      touch_points: navigator.maxTouchPoints || 0,
      user_agent: navigator.userAgent, language: navigator.language || '', timezone: tz,
    };
  }

  // ---------- screens before the colors ----------
  // order: consent -> screen preparation -> about you -> device and light -> Ishihara plates -> instructions
  var about = {}, greyDark = '', greyLight = '';

  $('n-colors').textContent = CFG.colorsPerLink || MY_IDS.length;
  if (CFG.contact) { $('contact').textContent = CFG.contact; $('contact-line').hidden = false; }
  if (TEST) $('testbar').hidden = false;

  $('consent').addEventListener('change', function () { $('btn-welcome').disabled = !this.checked; });
  $('btn-welcome').addEventListener('click', function () { preloadPlates(); show('s-prep'); });

  function checked(f, n) {                    // answer of a radio group or a drop-down list, null if none
    var sel = f.querySelector('select[name="' + n + '"]');
    if (sel) return sel.value || null;
    var el = f.querySelector('input[name="' + n + '"]:checked');
    return el ? el.value : null;
  }
  function firstMissing(f, names) { for (var i = 0; i < names.length; i++) if (checked(f, names[i]) === null) return names[i]; return null; }
  function scrollToField(el) { el.closest('fieldset').scrollIntoView({ behavior: 'smooth', block: 'center' }); }

  function drawSteps(el, levels) {
    levels.forEach(function (L) { var d = document.createElement('div'); d.style.background = lstarHex(L); el.appendChild(d); });
  }
  drawSteps($('steps-dark'), GREY_DARK);
  drawSteps($('steps-light'), GREY_LIGHT);

  $('prep-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    greyDark = $('grey-dark').value; greyLight = $('grey-light').value;
    var miss = firstMissing(f, ['display_filters']);
    if (miss || !greyDark || !greyLight) {
      $('prep-error').hidden = false;
      scrollToField(miss ? f.querySelector('input[name="' + miss + '"]') : (!greyDark ? $('grey-dark') : $('grey-light')));
      return;
    }
    $('prep-error').hidden = true;
    about.display_filters = checked(f, 'display_filters');
    show('s-about');
  });

  var REQUIRED = ['gender', 'native_lang', 'kazakh_level', 'russian_level', 'english_level',
    'education', 'region', 'design_related', 'color_vision'];
  var REQUIRED_SCREEN = ['device_reported', 'light_level', 'light_source', 'time_of_day'];
  $('about-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target, err = $('about-error');
    var age = parseInt(f.age.value, 10);
    if (!(age >= 18 && age <= 99)) {
      err.textContent = age > 0 && age < 18 ? 'Зерттеуге 18 жастан бастап қатысуға болады.' : 'Жасыңызды жазыңыз.';
      err.hidden = false; f.age.focus(); return;
    }
    var miss = firstMissing(f, REQUIRED);
    if (miss) {
      err.textContent = 'Барлық сұраққа жауап беріңіз.';
      err.hidden = false;
      scrollToField(f.querySelector('[name="' + miss + '"]'));
      return;
    }
    err.hidden = true;
    about.age = age;
    about.other_langs = f.other_langs.value.trim();
    REQUIRED.forEach(function (n) { about[n] = checked(f, n); });
    show('s-screen');
  });

  $('screen-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    var miss = firstMissing(f, REQUIRED_SCREEN);
    if (miss) {
      $('screen-error').hidden = false;
      scrollToField(f.querySelector('input[name="' + miss + '"]'));
      return;
    }
    $('screen-error').hidden = true;
    REQUIRED_SCREEN.forEach(function (n) { about[n] = checked(f, n); });
    plateIdx = 0;
    show('s-ishihara');
    showPlate();
  });

  // ---------- Ishihara plates: fixed order, one per screen, no feedback ----------
  var PLATES = [
    { file: 'ishihara/ishihara-1.png', normal: '12' },   // demonstration plate: everyone reads 12
    { file: 'ishihara/ishihara-2.png', normal: '8' },    // red-green deficiency reads 3
    { file: 'ishihara/ishihara-3.png', normal: '74' },   // red-green deficiency reads 21
    { file: 'ishihara/ishihara-4.png', normal: '45' },   // red-green deficiency sees no number
    { file: 'ishihara/ishihara-5.png', normal: '42' },   // protan reads 2, deutan reads 4
  ];
  var plateIdx = 0, platesLoaded = false;
  var plateImg = $('ish-img'), plateInput = $('ish-answer');
  function preloadPlates() {
    if (platesLoaded) return;
    platesLoaded = true;
    PLATES.forEach(function (p) { new Image().src = p.file; });
  }
  plateImg.addEventListener('load', function () { plateImg.style.visibility = 'visible'; });
  function showPlate() {
    plateImg.style.visibility = 'hidden';          // never show the previous plate under the new number
    plateImg.src = PLATES[plateIdx].file;
    if (plateImg.complete && plateImg.naturalWidth) plateImg.style.visibility = 'visible';
    $('ish-intro').hidden = plateIdx > 0;            // instructions only with the first plate
    $('ish-count').textContent = (plateIdx + 1) + ' / ' + PLATES.length;
    plateInput.value = '';
    $('ish-hint').innerHTML = '&nbsp;';
    if (!('ontouchstart' in window)) plateInput.focus();
  }
  function answerPlate(none) {
    var digits = plateInput.value.replace(/\D/g, '');
    if (!none && !digits) {
      $('ish-hint').textContent = 'Санды жазыңыз немесе «Сан көрінбейді» батырмасын басыңыз.';
      return;
    }
    about['ishihara_' + (plateIdx + 1)] = none ? 'none' : String(parseInt(digits, 10));
    plateIdx++;
    if (plateIdx < PLATES.length) { showPlate(); return; }
    var errors = 0;                                  // plates 2-5; plate 1 is the demonstration plate
    for (var i = 1; i < PLATES.length; i++) if (about['ishihara_' + (i + 1)] !== PLATES[i].normal) errors++;
    about.ishihara_errors = errors;
    show('s-instr');
  }
  plateInput.addEventListener('input', function () {
    var clean = plateInput.value.replace(/\D/g, '');
    if (clean !== plateInput.value) plateInput.value = clean;
    if (clean) $('ish-hint').innerHTML = '&nbsp;';
  });
  plateInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); answerPlate(false); }
  });
  ['ish-next', 'ish-none'].forEach(function (id) {
    $(id).addEventListener('mousedown', function (e) { e.preventDefault(); });   // keep the phone keyboard open
  });
  $('ish-next').addEventListener('click', function () { answerPlate(false); });
  $('ish-none').addEventListener('click', function () { answerPlate(true); });

  function localTime() {
    var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  $('btn-start').addEventListener('click', function () {
    var order = shuffle(MY_IDS.slice());
    var catchAt = 10 + randInt(Math.max(1, order.length - 19));   // never among the first or last 10
    order.splice(catchAt, 0, 'catch');
    state = { session: uid(), set: SET, order: order, idx: 0, seq: 0, started_ms: Date.now() };
    var start = { type: 'start', order: order.join(' '), grey_dark: greyDark, grey_light: greyLight,
                  local_time: localTime(), tz_offset_min: -new Date().getTimezoneOffset() };
    Object.keys(about).forEach(function (k) { start[k] = about[k]; });
    var dev = deviceInfo();
    Object.keys(dev).forEach(function (k) { start[k] = dev[k]; });
    enqueue(start);
    flushSoon();
    beginTrials();
  });

  $('btn-resume').addEventListener('click', function () { beginTrials(); });

  // ---------- color trials ----------
  var input = $('answer'), patch = $('patch'), catchbox = $('catchbox'), hint = $('trial-hint');
  var t0 = 0, tFirst = null, busy = false;

  // keep focus (and the phone keyboard) in the answer field when the button is pressed
  $('btn-next').addEventListener('mousedown', function (e) { e.preventDefault(); });

  function onInput() {
    if (tFirst === null && input.value.length) tFirst = performance.now() - t0;
    if (input.value.trim()) hint.innerHTML = '&nbsp;';
  }
  input.addEventListener('input', onInput);
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); }
  });
  $('btn-next').addEventListener('click', submit);

  function beginTrials() {
    show('s-trial');
    showItem();
  }

  function showItem() {
    if (state.idx >= state.order.length) return finish();
    var item = state.order[state.idx];
    $('progbar').style.width = (100 * state.idx / state.order.length) + '%';
    input.value = '';
    hint.innerHTML = '&nbsp;';
    if (item === 'catch') {
      patch.hidden = true; catchbox.hidden = false;
    } else {
      catchbox.hidden = true; patch.hidden = false;
      patch.style.background = 'rgb' + RGB[item];
      patch.style.visibility = 'visible';
    }
    tFirst = null;
    var released = false;
    function release() {               // start the clock once the color is on screen
      if (released) return;
      released = true; t0 = performance.now(); busy = false;
    }
    requestAnimationFrame(function () { requestAnimationFrame(release); });
    setTimeout(release, 150);          // fallback if animation frames are throttled
    if (!('ontouchstart' in window)) input.focus();   // on phones focus only after a tap
  }

  // every color needs an answer: at least two letters of any alphabet, not only dots, dashes or digits
  function isAnswer(s) { return s.replace(/[\s\d.,!?…\-–—_=+*()\/\\"'«»:;]/g, '').length >= 2; }

  function submit() {
    if (busy) return;
    var ans = input.value.trim();
    if (!isAnswer(ans)) {
      hint.textContent = 'Түстің атауын жазыңыз.';
      return;
    }
    busy = true;
    var item = state.order[state.idx];
    enqueue({
      type: 'trial', trial: state.idx + 1, stim_id: item, crisp_rgb: item === 'catch' ? '' : RGB[item],
      answer: ans, dont_know: 0,                // the "don't know" button was removed; the column stays in the sheet
      rt_first_key_ms: tFirst === null ? '' : Math.round(tFirst),
      rt_submit_ms: Math.round(performance.now() - t0),
    });
    state.idx++;
    save(K_STATE, state);
    flushSoon();
    // grey blank between colors
    patch.style.visibility = 'hidden'; catchbox.hidden = true; patch.hidden = false;
    input.value = '';
    setTimeout(showItem, ISI_MS);
  }

  // ---------- end ----------
  function finish() {
    if (!state.finish_queued) {
      enqueue({ type: 'finish', duration_s: Math.round((Date.now() - state.started_ms) / 1000),
                n_trials: state.order.length });
      state.finish_queued = true;
      save(K_STATE, state);
    }
    input.blur();
    show('s-sending');
    $('sending-title').textContent = 'Жауаптар жіберілуде…';
    $('sending-error').hidden = true; $('btn-retry').hidden = true;
    flushAll().then(function (ok) {
      if (closedSeen) return closeNow();
      if (ok) {
        save(K_DONE, true);
        drop(K_STATE);
        show('s-thanks');
        if (TEST) $('test-download').hidden = false;
      } else {
        $('sending-title').textContent = 'Жауаптар жіберілмеді';
        $('sending-error').hidden = false; $('btn-retry').hidden = false;
      }
    });
  }
  $('btn-retry').addEventListener('click', finish);

  // ---------- test mode: CSV of what would go to the sheet ----------
  function download(name, rows) {
    if (!rows.length) return;
    var cols = [];
    rows.forEach(function (r) { Object.keys(r).forEach(function (k) { if (cols.indexOf(k) < 0) cols.push(k); }); });
    var esc = function (v) { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var csv = '\ufeff' + [cols.join(',')].concat(rows.map(function (r) { return cols.map(function (c) { return esc(r[c]); }).join(','); })).join('\n');
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = name; document.body.appendChild(a); a.click(); a.remove();
  }
  $('dl-participants').addEventListener('click', function () {
    download('participants.csv', (load('local') || []).filter(function (m) { return m.type === 'start'; }));
  });
  $('dl-trials').addEventListener('click', function () {
    download('trials.csv', (load('local') || []).filter(function (m) { return m.type === 'trial'; }));
  });

  // ---------- start ----------
  window.addEventListener('online', flushSoon);
  if (load(K_DONE)) { show('s-done-before'); flushSoon(); return; }
  var saved = load(K_STATE);
  if (saved && saved.order && saved.session) {
    state = saved;
    flushSoon();
    if (state.idx >= state.order.length) finish(); else show('s-resume');
    return;
  }
  checkOpen().then(function (open) { show(open ? 's-welcome' : 's-closed'); });
})();
