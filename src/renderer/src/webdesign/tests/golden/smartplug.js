(function () {
  'use strict';
  var CFG = {"ws":"/ws","commandBytes":512,"rc":5000,"tx":{"online":"Онлайн","offline":"Нет связи","connecting":"Подключение…","on":"Вкл","off":"Выкл","needSsid":"Введите имя сети","sent":"Отправлено на устройство","noconn":"Нет связи с устройством","otaNoFile":"Выберите файл","otaOk":"Загружено, устройство перезапускается","otaErr":"Ошибка загрузки","tooLong":"Слишком длинный текст. Сократите его.","applied":"Устройство приняло значение","rejected":"Устройство отклонило команду","busy":"Устройство занято. Повторите ввод.","noReply":"Устройство не подтвердило изменение"},"pg":["main"],"b":[{"i":"b_sock1_sw","t":"switch","k":"gpio16","in":1,"out":1},{"i":"b_sock1_g","t":"gauge","k":"pw1","in":0,"out":1,"u":"Вт","d":0,"min":0,"max":2300},{"i":"b_sock1_tm","t":"select","k":"timer1","in":1,"out":1},{"i":"b_sock2_sw","t":"switch","k":"gpio17","in":1,"out":1},{"i":"b_sock2_g","t":"gauge","k":"pw2","in":0,"out":1,"u":"Вт","d":0,"min":0,"max":2300},{"i":"b_sock2_tm","t":"select","k":"timer2","in":1,"out":1},{"i":"b_cb_prot","t":"checkbox","k":"protect","in":1,"out":1},{"i":"b_in_alarm","t":"indicator","k":"overload","in":0,"out":1,"on":"ТРЕВОГА","off":"норма"},{"i":"b_s_kwh","t":"sensor","k":"kwh","in":0,"out":1,"u":"кВт·ч","d":2},{"i":"b_tb_en","t":"table","cells":[["1-1","{pw1} Вт",["pw1"]],["2-1","{pw2} Вт",["pw2"]]]}]};
  var tx = CFG.tx;
  var root = document.documentElement;
  var q = function (s, r) { return (r || document).querySelector(s); };

  /* ---------- тема ---------- */
  var charts = [];
  function redraw() { for (var i = 0; i < charts.length; i++) charts[i](); }
  function sysDark() { try { return window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { return false; } }
  function curTheme() { return root.getAttribute('data-theme') || (sysDark() ? 'dark' : 'light'); }
  function setTheme(m) {
    root.setAttribute('data-theme', m);
    try { localStorage.setItem('wd-theme', m); } catch (e) {}
    redraw();
  }
  try { var sv = localStorage.getItem('wd-theme'); if (sv === 'light' || sv === 'dark') root.setAttribute('data-theme', sv); } catch (e) {}
  var tb = document.getElementById('wd-theme-toggle');
  if (tb) tb.addEventListener('click', function () { setTheme(curTheme() === 'dark' ? 'light' : 'dark'); });
  document.addEventListener('wd-redraw', redraw);
  try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', redraw); } catch (e) {}

  /* ---------- утилиты ---------- */
  function fmtv(v, d) {
    if (typeof v === 'number' && isFinite(v)) return d != null ? v.toFixed(d) : String(v);
    if (typeof v === 'boolean') return v ? tx.on : tx.off;
    return v == null ? '--' : String(v);
  }
  function truthy(v) { return v === true || v === 'true' || v === '1' || (typeof v === 'number' && v !== 0); }
  function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function cv(c, v) { return c.num ? Number(v) : v; }
  function throttle(fn, ms) {
    var last = 0, tm = 0, pend;
    function sendThrottled(v) {
      var now = Date.now();
      clearTimeout(tm);
      if (now - last >= ms) { last = now; fn(v); }
      else { pend = v; tm = setTimeout(function () { last = Date.now(); fn(pend); }, ms - (now - last)); }
    }
    sendThrottled.cancel = function () { clearTimeout(tm); pend = undefined; last = 0; };
    return sendThrottled;
  }

  /* ---------- WebSocket ---------- */
  var H = Object.create(null);
  function on(k, fn) { if (!k) return; (H[k] = H[k] || []).push(fn); }
  function emit(k, v, st) { var l = H[k]; if (l) for (var i = 0; i < l.length; i++) l[i](v, st); }
  var ws = null, isOpen = false, delay = 500, serial = 0, acks = Object.create(null);
  function setStatus(s) {
    var el = document.getElementById('wd-status');
    if (!el) return;
    el.setAttribute('data-state', s);
    var sp = q('span', el);
    if (sp) sp.textContent = tx[s];
  }
  function send(k, v, hold, done) {
    return transmit(hold ? 'hold' : 'set', k, v, done);
  }
  function transmit(t, k, v, done) {
    var n = done ? ++serial : 0;
    var body = JSON.stringify({ t: t, n: n, k: k, v: v });
    if (new TextEncoder().encode(body).length > CFG.commandBytes) { if (done) done(tx.tooLong); return false; }
    if (!k || !ws || !isOpen) { if (done) done(tx.noconn); return false; }
    try { ws.send(body); } catch (e) { if (done) done(tx.noconn); return false; }
    if (done) acks[n] = { done: done, timer: setTimeout(function () { finish(n, tx.noReply); }, 3000) };
    return true;
  }
  function finish(n, message) {
    var pending = acks[n];
    if (!pending) return;
    clearTimeout(pending.timer);
    delete acks[n];
    pending.done(message);
  }
  function retry() { setTimeout(connect, delay); delay = Math.min(delay * 2, CFG.rc); }
  function connect() {
    setStatus('connecting');
    try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + CFG.ws); }
    catch (e) { setStatus('offline'); retry(); return; }
    ws.onopen = function () { isOpen = true; delay = 500; setStatus('online'); };
    ws.onclose = function () {
      isOpen = false; setStatus('offline');
      for (var n in acks) finish(n, tx.noconn);
      document.dispatchEvent(new Event('wd-disconnect'));
      retry();
    };
    ws.onerror = function () { try { ws.close(); } catch (e) {} };
    ws.onmessage = function (ev) {
      var m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (!m || typeof m !== 'object') return;
      if (m.t === 'state' && m.v && typeof m.v === 'object') {
        for (var k in m.v) if (Object.prototype.hasOwnProperty.call(m.v, k)) emit(k, m.v[k], true);
      } else if (m.t === 'set' && typeof m.k === 'string') emit(m.k, m.v, false);
      else if (m.t === 'ack') {
        var message = m.ok ? tx.applied : m.e === 'busy' ? tx.busy : tx.rejected;
        if (m.n) finish(m.n, message);
        else if (!m.ok) {
          var status = document.getElementById('wd-status');
          var detail = status && q('span', status);
          if (detail) detail.textContent = message;
        }
      }
    };
  }

  /* ---------- блоки ---------- */
  var INIT = {};

  INIT.heading = INIT.text = INIT.badge = INIT.sensor = function (c, el, r) {
    var v = r('v');
    if (c.out && v) on(c.k, function (x) { v.textContent = (c.p || '') + fmtv(x, c.d) + (c.s || ''); });
  };
  INIT.indicator = function (c, el, r) {
    var t = r('t');
    if (c.out) on(c.k, function (x) {
      var s = truthy(x);
      el.setAttribute('data-on', s ? '1' : '0');
      if (t) t.textContent = s ? c.on : c.off;
    });
  };
  INIT.gauge = function (c, el, r) {
    var fg = r('fg'), v = r('v');
    if (c.out) on(c.k, function (x) {
      var n = Number(x);
      if (!isFinite(n)) return;
      fg.style.strokeDashoffset = String(100 - clamp01((n - c.min) / ((c.max - c.min) || 1)) * 100);
      v.textContent = fmtv(n, c.d) + (c.u ? ' ' + c.u : '');
    });
  };
  INIT.switch = INIT.checkbox = function (c, el, r) {
    var i = r('i');
    i.addEventListener('change', function () { if (c.in) send(c.k, i.checked); });
    if (c.out) on(c.k, function (x) { i.checked = truthy(x); });
  };
  INIT.select = function (c, el, r) {
    var i = r('i');
    i.addEventListener('change', function () { if (c.in) send(c.k, cv(c, i.value)); });
    if (c.out) on(c.k, function (x) { i.value = String(x); });
  };
  INIT.table = INIT.list = function (c, el) {
    var vals = Object.create(null);
    (c.cells || []).forEach(function (cell) {
      var td = el.querySelector('[data-c="' + cell[0] + '"]');
      if (!td) return;
      function upd() {
        td.textContent = cell[1].replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, function (m, n) { return vals[n] === undefined ? '--' : fmtv(vals[n]); });
      }
      cell[2].forEach(function (k) { on(k, function (x) { vals[k] = x; upd(); }); });
    });
  };
  for (var bi = 0; bi < CFG.b.length; bi++) {
    var c = CFG.b[bi];
    var el = document.getElementById(c.i);
    if (!el || !INIT[c.t]) continue;
    try { INIT[c.t](c, el, (function (root2) { return function (n) { return q('[data-r="' + n + '"]', root2); }; })(el)); }
    catch (err) { if (window.console) console.error('wd init ' + c.i, err); }
  }
  connect();
})();
