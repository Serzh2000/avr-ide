// web_generated.h — сгенерировано «Веб-конструктором» (генератор v1). Не редактируйте вручную:
// файл перезаписывается при экспорте. Заголовок страницы: Панель реле
// Нужны библиотеки: ESPAsyncWebServer + AsyncTCP (см. data/webdesign/API_NOTES.md).
#pragma once
#include <Arduino.h>
#if defined(ESP32)
  #include <WiFi.h>
  #include <AsyncTCP.h>
#else
  #include <ESP8266WiFi.h>
  #include <ESPAsyncTCP.h>
#endif
#include <ESPAsyncWebServer.h>
#include <atomic>
#include <errno.h>
#include <limits.h>

#define WD_PORT 80
#define WD_WS_PATH "/ws"
#define WD_UPDATE_MS 200UL
#define WD_ANALOG_DEADBAND 2
#define WD_COMMAND_BYTES 512
#define WD_HOLD_TIMEOUT_MS 900UL
static const char WD_SSID[] = "net";
static const char WD_PASS[] = "password123";
static const char WD_AP_SSID[] = "ESP-Web";
static const char WD_AP_PASS[] = "test-panel-5678";
static const char WD_HOSTNAME[] = "esp-web";

// Страница целиком (HTML+CSS+JS) лежит во флеше.
static const char WD_PAGE[] PROGMEM = R"WDPAGE(<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Панель реле</title>
<style>
:root{--wd-bg:#f5f6f8;--wd-surface:#ffffff;--wd-text:#1d2330;--wd-muted:#5f6776;--wd-primary:#4f46e5;--wd-accent:#0f766e;--wd-success:#15803d;--wd-warning:#b45309;--wd-danger:#b91c1c;--wd-border:#dfe2e8;--wd-shadow-sm:0 1px 2px rgba(16,24,40,.06),0 1px 3px rgba(16,24,40,.10);--wd-shadow-md:0 4px 8px -2px rgba(16,24,40,.10),0 2px 4px -2px rgba(16,24,40,.06);--wd-shadow-lg:0 16px 32px -8px rgba(16,24,40,.18),0 6px 12px -6px rgba(16,24,40,.10);color-scheme:light;--wd-font:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;--wd-base:16px;--wd-radius:10px;--wd-max:1100px}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--wd-bg:#12141a;--wd-surface:#1a1d25;--wd-text:#e6e8ee;--wd-muted:#98a0b0;--wd-primary:#8b93ff;--wd-accent:#5eead4;--wd-success:#4ade80;--wd-warning:#fbbf24;--wd-danger:#f87171;--wd-border:#2a2f3b;--wd-shadow-sm:0 1px 2px rgba(0,0,0,.4);--wd-shadow-md:0 4px 10px -2px rgba(0,0,0,.5);--wd-shadow-lg:0 18px 36px -8px rgba(0,0,0,.65);color-scheme:dark}}
:root[data-theme="dark"]{--wd-bg:#12141a;--wd-surface:#1a1d25;--wd-text:#e6e8ee;--wd-muted:#98a0b0;--wd-primary:#8b93ff;--wd-accent:#5eead4;--wd-success:#4ade80;--wd-warning:#fbbf24;--wd-danger:#f87171;--wd-border:#2a2f3b;--wd-shadow-sm:0 1px 2px rgba(0,0,0,.4);--wd-shadow-md:0 4px 10px -2px rgba(0,0,0,.5);--wd-shadow-lg:0 18px 36px -8px rgba(0,0,0,.65);color-scheme:dark}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
[hidden]{display:none!important}
body{margin:0;min-height:100vh;background:var(--wd-bg);color:var(--wd-text);font-family:var(--wd-font);font-size:var(--wd-base);line-height:1.55;-webkit-font-smoothing:antialiased}
h1,h2,h3,h4,p{margin:0}
h1{font-size:2.2em;line-height:1.15;letter-spacing:-.02em}
h2{font-size:1.65em;line-height:1.2;letter-spacing:-.01em}
h3{font-size:1.25em;line-height:1.3}
h4{font-size:1.05em;line-height:1.35}
.wd-section{width:100%;padding:32px 20px}
.wd-inner{max-width:var(--wd-max);margin:0 auto;display:flex;flex-direction:column;gap:16px}
.wd-grid{display:grid;gap:16px;grid-template-columns:repeat(3,minmax(0,1fr))}
.wd-flex{display:flex;gap:12px}
.wd-card{display:flex;flex-direction:column;gap:12px;min-width:0}
.wd-card-title{display:flex;align-items:center;gap:8px;font-weight:600;font-size:1.05em}
.wd-muted{color:var(--wd-muted)}
.wd-label{color:var(--wd-muted);font-size:.9em}
.wd-btn{appearance:none;border:0;cursor:pointer;font:inherit;font-weight:600;padding:.7em 1.3em;border-radius:var(--wd-radius);background:var(--wd-primary);color:#fff;transition:transform .15s,box-shadow .15s,filter .15s;touch-action:manipulation;-webkit-tap-highlight-color:transparent;user-select:none}
.wd-btn:hover{filter:brightness(1.08)}
.wd-btn:active,.wd-btn[data-down="1"]{transform:translateY(1px) scale(.98);filter:brightness(.95)}
.wd-btn:focus-visible,.wd-input:focus-visible{outline:2px solid var(--wd-accent);outline-offset:2px}
.wd-switch{display:flex;align-items:center;gap:12px;cursor:pointer;user-select:none;position:relative}
.wd-switch input{position:absolute;opacity:0;width:1px;height:1px;margin:0}
.wd-track{width:50px;height:30px;border-radius:15px;background:var(--wd-border);position:relative;flex:none;transition:background .2s}
.wd-track::after{content:"";position:absolute;top:3px;left:3px;width:24px;height:24px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.35);transition:transform .22s cubic-bezier(.4,.2,.2,1)}
.wd-switch input:checked+.wd-track{background:var(--wd-primary)}
.wd-switch input:checked+.wd-track::after{transform:translateX(20px)}
.wd-switch input:focus-visible+.wd-track{outline:2px solid var(--wd-accent);outline-offset:2px}
.wd-sensor{display:flex;align-items:center;gap:14px}
.wd-sensor .wd-icon{flex:none;color:var(--wd-primary)}
.wd-sensor-val{font-size:2.1em;font-weight:700;line-height:1.1;font-variant-numeric:tabular-nums;letter-spacing:-.02em}
.wd-unit{font-size:.45em;font-weight:500;color:var(--wd-muted);margin-left:.3em;letter-spacing:0}
.wd-icon{display:inline-block;vertical-align:middle;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.wd-tools{position:fixed;top:12px;right:12px;display:flex;gap:8px;align-items:center;z-index:50}
.wd-tbtn{appearance:none;cursor:pointer;width:38px;height:38px;border-radius:50%;border:1px solid var(--wd-border);background:var(--wd-surface);color:var(--wd-text);display:grid;place-items:center;box-shadow:var(--wd-shadow-sm)}
.wd-tbtn:hover{border-color:var(--wd-primary)}
.wd-tbtn:focus-visible{outline:2px solid var(--wd-accent);outline-offset:2px}
.wd-status{display:flex;align-items:center;gap:8px;padding:0 12px;height:38px;border-radius:19px;border:1px solid var(--wd-border);background:var(--wd-surface);font-size:.8em;color:var(--wd-muted);box-shadow:var(--wd-shadow-sm)}
.wd-status i{width:9px;height:9px;border-radius:50%;background:var(--wd-danger)}
.wd-status[data-state="online"] i{background:var(--wd-success)}
.wd-status[data-state="connecting"] i{background:var(--wd-warning)}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
.b-hero>.wd-inner{gap:4px}
.b-hero{background:var(--wd-surface);color:var(--wd-text);padding:28px;border-radius:12px;border:1px solid var(--wd-border);text-align:left}
.b-hero_t{color:var(--wd-muted)}
.b-relays{padding:32px}
.b-relay_grid{gap:16px;grid-template-columns:repeat(2,minmax(0,1fr))}
.b-relay1{background:var(--wd-surface);padding:20px;border-radius:12px;border:1px solid var(--wd-border);box-shadow:var(--wd-shadow-none);transition:background-color 200ms,color 200ms,transform 200ms,box-shadow 200ms,opacity 200ms,filter 200ms;gap:12px}
.b-relay1:hover{box-shadow:var(--wd-shadow-sm)}
.b-relay1_row{gap:12px;flex-direction:row;flex-wrap:wrap;justify-content:space-between;align-items:center}
.b-relay1_ic{color:var(--wd-primary)}
.b-relay2{background:var(--wd-surface);padding:20px;border-radius:12px;border:1px solid var(--wd-border);box-shadow:var(--wd-shadow-none);transition:background-color 200ms,color 200ms,transform 200ms,box-shadow 200ms,opacity 200ms,filter 200ms;gap:12px}
.b-relay2:hover{box-shadow:var(--wd-shadow-sm)}
.b-relay2_row{gap:12px;flex-direction:row;flex-wrap:wrap;justify-content:space-between;align-items:center}
.b-relay2_ic{color:var(--wd-primary)}
.b-relay3{background:var(--wd-surface);padding:20px;border-radius:12px;border:1px solid var(--wd-border);box-shadow:var(--wd-shadow-none);transition:background-color 200ms,color 200ms,transform 200ms,box-shadow 200ms,opacity 200ms,filter 200ms;gap:12px}
.b-relay3:hover{box-shadow:var(--wd-shadow-sm)}
.b-relay3_row{gap:12px;flex-direction:row;flex-wrap:wrap;justify-content:space-between;align-items:center}
.b-relay3_ic{color:var(--wd-primary)}
.b-relay4{background:var(--wd-surface);padding:20px;border-radius:12px;border:1px solid var(--wd-border);box-shadow:var(--wd-shadow-none);transition:background-color 200ms,color 200ms,transform 200ms,box-shadow 200ms,opacity 200ms,filter 200ms;gap:12px}
.b-relay4:hover{box-shadow:var(--wd-shadow-sm)}
.b-relay4_row{gap:12px;flex-direction:row;flex-wrap:wrap;justify-content:space-between;align-items:center}
.b-relay4_ic{color:var(--wd-primary)}
.b-info{padding:24px}
.b-info_grid{gap:16px;grid-template-columns:repeat(2,minmax(0,1fr))}
.b-c_up{background:var(--wd-surface);padding:20px;border-radius:12px;border:1px solid var(--wd-border);box-shadow:var(--wd-shadow-none);gap:12px}
.b-c_rssi{background:var(--wd-surface);padding:20px;border-radius:12px;border:1px solid var(--wd-border);box-shadow:var(--wd-shadow-none);gap:12px}
@media (max-width:900px){.wd-section{padding:26px 16px}h1{font-size:1.9em}}
@media (max-width:600px){.wd-section{padding:20px 14px}h1{font-size:1.6em}h2{font-size:1.4em}.wd-status span{display:none}.wd-status{padding:0 12px}.wd-has-tools .wd-nav-in{padding-right:100px}}
@media (max-width:900px){.wd-has-tools main>.wd-section:first-child{padding-top:64px}}
@media (max-width:900px){.b-relay_grid{grid-template-columns:repeat(2,minmax(0,1fr))}.b-info_grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:600px){.b-hero{padding:20px}.b-relay_grid{grid-template-columns:minmax(0,1fr)}.b-info_grid{grid-template-columns:minmax(0,1fr)}}
</style>
</head>
<body class="wd-has-tools">
<div class="wd-tools"><div class="wd-status" data-state="connecting" id="wd-status" role="status"><i></i><span>Подключение…</span></div><button type="button" class="wd-tbtn" id="wd-theme-toggle" aria-label="Сменить тему"><svg class="wd-icon" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10z"/></svg></button></div>
<main>
<section class="wd-section b-hero" id="b_hero"><div class="wd-inner"><h1 class="wd-heading b-hero_h" id="b_hero_h"><span data-r="v">Панель реле</span></h1><p class="wd-text b-hero_t" id="b_hero_t"><span data-r="v">Управляйте нагрузкой с любого устройства в вашей сети</span></p></div></section>
<section class="wd-section b-relays" id="b_relays"><div class="wd-inner"><div class="wd-grid b-relay_grid" id="b_relay_grid"><div class="wd-card b-relay1" id="b_relay1"><div class="wd-flex b-relay1_row" id="b_relay1_row"><svg id="b_relay1_ic" class="wd-icon b-relay1_ic" width="34" height="34" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.8.8 1 1.5 1 2.5h6c0-1 .2-1.7 1-2.5A6 6 0 0 0 12 3z"/></svg><label class="wd-switch b-relay1_sw" id="b_relay1_sw"><input type="checkbox" role="switch" data-r="i"><span class="wd-track"></span><span>Свет в комнате</span></label></div></div><div class="wd-card b-relay2" id="b_relay2"><div class="wd-flex b-relay2_row" id="b_relay2_row"><svg id="b_relay2_ic" class="wd-icon b-relay2_ic" width="34" height="34" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2zM12 11C10 6 11 3 14 3c3 0 2 5-2 8zM13 12c5-2 8-1 8 2 0 3-5 2-8-2zM12 13c2 5 1 8-2 8-3 0-2-5 2-8zM11 12C6 14 3 13 3 10c0-3 5-2 8 2z"/></svg><label class="wd-switch b-relay2_sw" id="b_relay2_sw"><input type="checkbox" role="switch" data-r="i"><span class="wd-track"></span><span>Вентилятор</span></label></div></div><div class="wd-card b-relay3" id="b_relay3"><div class="wd-flex b-relay3_row" id="b_relay3_row"><svg id="b_relay3_ic" class="wd-icon b-relay3_ic" width="34" height="34" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v9M6.4 6.6a8 8 0 1 0 11.2 0"/></svg><label class="wd-switch b-relay3_sw" id="b_relay3_sw"><input type="checkbox" role="switch" data-r="i"><span class="wd-track"></span><span>Розетка</span></label></div></div><div class="wd-card b-relay4" id="b_relay4"><div class="wd-flex b-relay4_row" id="b_relay4_row"><svg id="b_relay4_ic" class="wd-icon b-relay4_ic" width="34" height="34" viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2L4 14h7l-1 8 9-12h-7z"/></svg><label class="wd-switch b-relay4_sw" id="b_relay4_sw"><input type="checkbox" role="switch" data-r="i"><span class="wd-track"></span><span>Насос</span></label></div></div></div></div></section>
<section class="wd-section b-info" id="b_info"><div class="wd-inner"><div class="wd-grid b-info_grid" id="b_info_grid"><div class="wd-card b-c_up" id="b_c_up"><div class="wd-sensor b-up" id="b_up"><svg class="wd-icon" width="36" height="36" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 14l4-4M3.5 18a9.5 9.5 0 1 1 17 0"/></svg><div><div class="wd-label">Аптайм</div><div class="wd-sensor-val"><span data-r="v">--</span><span class="wd-unit">с</span></div></div></div></div><div class="wd-card b-c_rssi" id="b_c_rssi"><div class="wd-sensor b-rssi_s" id="b_rssi_s"><svg class="wd-icon" width="36" height="36" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0M12 19.5h.01"/></svg><div><div class="wd-label">Сигнал WiFi</div><div class="wd-sensor-val"><span data-r="v">--</span><span class="wd-unit">дБм</span></div></div></div></div></div></div></section>
</main>
<script>
(function () {
  'use strict';
  var CFG = {"ws":"/ws","commandBytes":512,"rc":5000,"tx":{"online":"Онлайн","offline":"Нет связи","connecting":"Подключение…","on":"Вкл","off":"Выкл","needSsid":"Введите имя сети","sent":"Отправлено на устройство","noconn":"Нет связи с устройством","otaNoFile":"Выберите файл","otaOk":"Загружено, устройство перезапускается","otaErr":"Ошибка загрузки","tooLong":"Слишком длинный текст. Сократите его.","applied":"Устройство приняло значение","rejected":"Устройство отклонило команду","busy":"Устройство занято. Повторите ввод.","noReply":"Устройство не подтвердило изменение"},"pg":["main"],"b":[{"i":"b_relay1_sw","t":"switch","k":"gpio16","in":1,"out":1},{"i":"b_relay2_sw","t":"switch","k":"gpio17","in":1,"out":1},{"i":"b_relay3_sw","t":"switch","k":"gpio18","in":1,"out":1},{"i":"b_relay4_sw","t":"switch","k":"gpio19","in":1,"out":1},{"i":"b_up","t":"sensor","k":"uptime","in":0,"out":1,"u":"с","d":0},{"i":"b_rssi_s","t":"sensor","k":"rssi","in":0,"out":1,"u":"дБм","d":0}]};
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
  INIT.switch = INIT.checkbox = function (c, el, r) {
    var i = r('i');
    i.addEventListener('change', function () { if (c.in) send(c.k, i.checked); });
    if (c.out) on(c.k, function (x) { i.checked = truthy(x); });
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
</script>
</body>
</html>
)WDPAGE";
static const size_t WD_PAGE_LEN = sizeof(WD_PAGE) - 1;

#define WD_UNUSED __attribute__((unused))

static AsyncWebSocket wd_ws(WD_WS_PATH);
static bool wd_authenticated(AsyncWebServerRequest* request) {
  if (WD_AP_PASS[0] && request->authType() == AsyncAuthType::AUTH_BASIC && request->authenticate("avride", WD_AP_PASS, "AVR IDE")) return true;
  request->requestAuthentication("AVR IDE", false);
  return false;
}
static void wd_socketAccess(AsyncWebServerRequest* request, ArMiddlewareNext next) {
  const auto* origin = request->getHeader("Origin");
  const auto* host = request->getHeader("Host");
  if (!origin || !host || origin->value() != String("http://") + host->value()) {
    request->send(403);
    return;
  }
  if (wd_authenticated(request)) next();
}
static AsyncWebServer wd_server(WD_PORT);
static uint32_t wd_lastPoll = 0;

// ---- JSON-кодирование значений ----
WD_UNUSED static String wd_json(bool v) { return String(v ? "true" : "false"); }
WD_UNUSED static String wd_json(int v) { return String(v); }
WD_UNUSED static String wd_json(long v) { return String(v); }
WD_UNUSED static String wd_json(unsigned int v) { return String(v); }
WD_UNUSED static String wd_json(unsigned long v) { return String(v); }
WD_UNUSED static String wd_json(unsigned long long v) {
  char digits[21];
  char* p = digits + sizeof(digits);
  *--p = '\0';
  do { *--p = (char)('0' + v % 10); v /= 10; } while (v);
  return String(p);
}
WD_UNUSED static String wd_json(long long v) {
  if (v >= 0) return wd_json((unsigned long long)v);
  return String("-") + wd_json(0ULL - (unsigned long long)v);
}
WD_UNUSED static String wd_json(double v) { return isfinite(v) ? String(v, 6) : String("null"); }
WD_UNUSED static String wd_json(float v) {
  if (isnan(v) || isinf(v)) return String("null");
  return String(v, 3);
}
WD_UNUSED static String wd_json(const String& s) {
  String o;
  o.reserve(s.length() + 2);
  o += '"';
  for (size_t i = 0; i < s.length(); i++) {
    char c = s[i];
    if (c == '"' || c == '\\') { o += '\\'; o += c; }
    else if (c == '\n') o += "\\n";
    else if (c == '\r') o += "\\r";
    else if (c == '\t') o += "\\t";
    else if ((uint8_t)c < 0x20) { char b[8]; snprintf(b, sizeof b, "\\u%04x", (unsigned)(uint8_t)c); o += b; }
    else o += c;
  }
  o += '"';
  return o;
}

// Отправить всем клиентам {"t":"set","k":key,"v":value}
template <typename T>
WD_UNUSED static void wd_send(const char* key, const T& v) {
  String m = F("{\"t\":\"set\",\"k\":\"");
  m += key;
  m += F("\",\"v\":");
  m += wd_json(v);
  m += '}';
  wd_ws.textAll(m);
}

// ---- разбор входящего {"t":"set","k":"имя","v":значение} (формат фиксирован страницей) ----
WD_UNUSED static bool wd_parse(const String& m, String& key, String& val) {
  int a = m.indexOf("\"k\":\"");
  if (a < 0) return false;
  a += 5;
  int b = m.indexOf('"', a);
  if (b < 0) return false;
  key = m.substring(a, b);
  int v = m.indexOf("\"v\":", b);
  if (v < 0) return false;
  v += 4;
  val = "";
  int n = (int)m.length();
  if (v < n && m[v] == '"') {
    v++;
    while (v < n && m[v] != '"') {
      char c = m[v];
      if (c == '\\' && v + 1 < n) {
        char e = m[++v];
        if (e == 'n') val += '\n';
        else if (e == 'r') val += '\r';
        else if (e == 't') val += '\t';
        else if (e == 'u' && v + 4 < n) {
          unsigned cp = (unsigned)strtoul(m.substring(v + 1, v + 5).c_str(), NULL, 16);
          v += 4;
          if (cp < 0x80) val += (char)cp;
          else if (cp < 0x800) { val += (char)(0xC0 | (cp >> 6)); val += (char)(0x80 | (cp & 0x3F)); }
          else { val += (char)(0xE0 | (cp >> 12)); val += (char)(0x80 | ((cp >> 6) & 0x3F)); val += (char)(0x80 | (cp & 0x3F)); }
        } else val += e;
      } else val += c;
      v++;
    }
  } else {
    while (v < n && m[v] != ',' && m[v] != '}') val += m[v++];
    val.trim();
  }
  return true;
}

WD_UNUSED static bool wd_truthy(const String& s) { return s == "true" || s.toFloat() != 0.0f; }

// ---- переменные страницы (меняйте их в своём коде) ----
int uptime = 0;
int rssi = -60;

// ---- пины ----
static int wd_out_16 = -1;  // последнее значение, присланное страницей
WD_UNUSED static void wd_wr_16(const String& v) { bool l = wd_truthy(v); wd_out_16 = l ? 1 : 0; digitalWrite(16, (!l) ? HIGH : LOW); }
static int wd_out_17 = -1;  // последнее значение, присланное страницей
WD_UNUSED static void wd_wr_17(const String& v) { bool l = wd_truthy(v); wd_out_17 = l ? 1 : 0; digitalWrite(17, (!l) ? HIGH : LOW); }
static int wd_out_18 = -1;  // последнее значение, присланное страницей
WD_UNUSED static void wd_wr_18(const String& v) { bool l = wd_truthy(v); wd_out_18 = l ? 1 : 0; digitalWrite(18, (!l) ? HIGH : LOW); }
static int wd_out_19 = -1;  // последнее значение, присланное страницей
WD_UNUSED static void wd_wr_19(const String& v) { bool l = wd_truthy(v); wd_out_19 = l ? 1 : 0; digitalWrite(19, (!l) ? HIGH : LOW); }

// ---- состояние для страницы при подключении ----
static String wd_state() {
  String s = F("{\"t\":\"state\",\"v\":{\"_\":0");
  s += F(",\"uptime\":"); s += wd_json(::uptime);
  s += F(",\"rssi\":"); s += wd_json(::rssi);
  if (wd_out_16 >= 0) { s += F(",\"gpio16\":"); s += wd_json(wd_out_16 != 0); }
  if (wd_out_17 >= 0) { s += F(",\"gpio17\":"); s += wd_json(wd_out_17 != 0); }
  if (wd_out_18 >= 0) { s += F(",\"gpio18\":"); s += wd_json(wd_out_18 != 0); }
  if (wd_out_19 >= 0) { s += F(",\"gpio19\":"); s += wd_json(wd_out_19 != 0); }
  s += F("}}");
  return s;
}

static void wd_release(uint32_t wd_now, uint32_t wd_client) {
  (void)wd_now; (void)wd_client;
}

static bool wd_apply(const String& wd_key, const String& wd_val, uint32_t wd_client, uint32_t wd_at, bool wd_hold, bool wd_pad) {
  (void)wd_key; (void)wd_val; (void)wd_client; (void)wd_at; (void)wd_hold; (void)wd_pad;
  if (wd_hold && !wd_pad && wd_val != "true" && wd_val != "false") return false;
  if (wd_key == "gpio16") {
    if (wd_hold) return false;
    wd_wr_16(wd_val); wd_send("gpio16", wd_out_16 != 0);
    return true;
  }
  if (wd_key == "gpio17") {
    if (wd_hold) return false;
    wd_wr_17(wd_val); wd_send("gpio17", wd_out_17 != 0);
    return true;
  }
  if (wd_key == "gpio18") {
    if (wd_hold) return false;
    wd_wr_18(wd_val); wd_send("gpio18", wd_out_18 != 0);
    return true;
  }
  if (wd_key == "gpio19") {
    if (wd_hold) return false;
    wd_wr_19(wd_val); wd_send("gpio19", wd_out_19 != 0);
    return true;
  }
  return false;
}
enum wd_Event : uint8_t { WD_CONNECT, WD_DISCONNECT, WD_COMMAND };
struct wd_Frame {
  wd_Event type;
  uint32_t client;
  uint32_t at;
  char body[WD_COMMAND_BYTES + 1];
};

// Сетевые события записывают кадры, а wdLoop() читает только опубликованные кадры.
static const uint8_t WD_QUEUE_SIZE = 8;
static wd_Frame wd_queue[WD_QUEUE_SIZE];
static std::atomic<uint8_t> wd_head(0), wd_tail(0);
#if defined(ESP32)
static std::atomic_flag wd_writer = ATOMIC_FLAG_INIT;
#endif

static bool wd_enqueue(wd_Event wd_type, uint32_t wd_client, const uint8_t* wd_data = nullptr, size_t wd_len = 0) {
#if defined(ESP32)
  // Отключение может прийти во время очистки клиентов из основного цикла.
  if (wd_writer.test_and_set(std::memory_order_acquire)) return false;
#endif
  uint8_t wd_headAt = wd_head.load(std::memory_order_relaxed);
  uint8_t wd_next = (wd_headAt + 1) % WD_QUEUE_SIZE;
  bool wd_space = wd_next != wd_tail.load(std::memory_order_acquire);
  if (wd_space) {
    wd_Frame& wd_frame = wd_queue[wd_headAt];
    wd_frame.type = wd_type;
    wd_frame.client = wd_client;
    wd_frame.at = millis();
    if (wd_len) memcpy(wd_frame.body, wd_data, wd_len);
    wd_frame.body[wd_len] = '\0';
    wd_head.store(wd_next, std::memory_order_release);
  }
#if defined(ESP32)
  wd_writer.clear(std::memory_order_release);
#endif
  return wd_space;
}

static unsigned long wd_sequence(const char* data, size_t len) {
  const char* end = data + len;
  const char* n = data;
  while (end - n > 4 && memcmp(n, "\"n\":", 4) != 0 && *n != '}') ++n;
  if (end - n <= 4 || *n == '}') return 0;
  n += 4;
  unsigned long seq = 0;
  while (n != end && *n >= '0' && *n <= '9') {
    if (seq > 429496729UL || (seq == 429496729UL && *n > '5')) return 0;
    seq = 10 * seq + (*n++ - '0');
  }
  return n != end && *n == ',' ? seq : 0;
}

static void wd_socketCapacity(AsyncWebServerRequest* request, ArMiddlewareNext next) {
  if (wd_ws.count() >= DEFAULT_MAX_WS_CLIENTS) { request->send(503); return; }
  next();
}

struct wd_Part { uint32_t client; size_t size; size_t total; uint8_t data[WD_COMMAND_BYTES]; };
static wd_Part wd_parts[DEFAULT_MAX_WS_CLIENTS];
#if defined(ESP32)
static portMUX_TYPE wd_partsLock = portMUX_INITIALIZER_UNLOCKED;
#endif
static size_t wd_assemble(uint32_t client, const AwsFrameInfo* info, const uint8_t* data, size_t len, uint8_t* result) {
  wd_Part* part = nullptr;
  wd_Part* freeSlot = nullptr;
  for (auto& slot : wd_parts) {
    if (slot.client == client) { part = &slot; break; }
    if (!slot.client && !freeSlot) freeSlot = &slot;
  }
  const size_t invalid = WD_COMMAND_BYTES + 1;
  if (!info || !info->final || info->opcode != WS_TEXT || !info->len || info->len > WD_COMMAND_BYTES ||
      !len || info->index > info->len || len > info->len - info->index || memchr(data, 0, len)) {
    if (part) part->client = 0;
    return invalid;
  }
  if (!info->index && info->len == len) {
    if (part) part->client = 0;
    memcpy(result, data, len);
    return len;
  }
  if (!info->index) {
    if (!part) part = freeSlot;
    if (!part) return invalid;
    part->client = client;
    part->size = 0;
    part->total = info->len;
  }
  if (!part || part->size != info->index || part->total != info->len) {
    if (part) part->client = 0;
    return invalid;
  }
  memcpy(part->data + part->size, data, len);
  part->size += len;
  if (part->size < part->total) return 0;
  memcpy(result, part->data, part->size);
  part->client = 0;
  return part->size;
}

static void wd_onEvent(AsyncWebSocket*, AsyncWebSocketClient* wd_client, AwsEventType wd_type, void* wd_arg, uint8_t* wd_data, size_t wd_len) {
  const uint32_t id = wd_client->id();
  if (wd_type == WS_EVT_CONNECT) {
    if (wd_ws.count() > DEFAULT_MAX_WS_CLIENTS || !wd_enqueue(WD_CONNECT, id)) { wd_client->close(); return; }
    wd_client->setCloseClientOnQueueFull(true);
  } else if (wd_type == WS_EVT_DISCONNECT) {
#if defined(ESP32)
    portENTER_CRITICAL(&wd_partsLock);
#endif
    for (auto& slot : wd_parts) if (slot.client == id) slot.client = 0;
#if defined(ESP32)
    portEXIT_CRITICAL(&wd_partsLock);
#endif
    wd_enqueue(WD_DISCONNECT, id);
  } else if (wd_type == WS_EVT_DATA) {
    uint8_t command[WD_COMMAND_BYTES];
#if defined(ESP32)
    portENTER_CRITICAL(&wd_partsLock);
#endif
    const size_t size = wd_assemble(id, (const AwsFrameInfo*)wd_arg, wd_data, wd_len, command);
#if defined(ESP32)
    portEXIT_CRITICAL(&wd_partsLock);
#endif
    if (size == 0) return;
    if (size > WD_COMMAND_BYTES) {
      wd_client->text("{\"t\":\"ack\",\"n\":0,\"ok\":false,\"e\":\"invalid\"}");
    } else if (!wd_enqueue(WD_COMMAND, id, command, size)) {
      char reply[80];
      snprintf(reply, sizeof(reply), "{\"t\":\"ack\",\"n\":%lu,\"ok\":false,\"e\":\"busy\"}",
        wd_sequence((const char*)command, size));
      wd_client->text(reply);
    }
  }
}

static void wd_ack(uint32_t wd_client, unsigned long wd_seq, bool wd_ok) {
  if (!wd_seq && wd_ok) return;
  String wd_reply = F("{\"t\":\"ack\",\"n\":");
  wd_reply += String(wd_seq);
  wd_reply += wd_ok ? F(",\"ok\":true}") : F(",\"ok\":false,\"e\":\"rejected\"}");
  wd_ws.text(wd_client, wd_reply);
}
static void wd_dispatch() {
  // Ограничиваем объём работы за один проход, даже если клиенты шлют команды без пауз.
  for (uint8_t wd_i = 0; wd_i < WD_QUEUE_SIZE; wd_i++) {
    uint8_t wd_index = wd_tail.load(std::memory_order_relaxed);
    if (wd_index == wd_head.load(std::memory_order_acquire)) break;
    const wd_Frame wd_frame = wd_queue[wd_index];
    wd_tail.store((wd_index + 1) % WD_QUEUE_SIZE, std::memory_order_release);
    uint32_t wd_now = millis();
    if (wd_frame.type == WD_DISCONNECT) {
      wd_release(wd_now, wd_frame.client);
    } else if (wd_frame.type == WD_CONNECT) {
      if (wd_ws.hasClient(wd_frame.client)) wd_ws.text(wd_frame.client, wd_state());
    } else if (wd_ws.hasClient(wd_frame.client)) {
      String wd_message(wd_frame.body), wd_key, wd_value;
      bool wd_hold = wd_message.startsWith("{\"t\":\"hold\",");
      bool wd_pad = wd_message.startsWith("{\"t\":\"pad\",");
      bool wd_set = wd_message.startsWith("{\"t\":\"set\",");
      unsigned long wd_seq = wd_sequence(wd_message.c_str(), wd_message.length());
      bool wd_ok = wd_message.startsWith("{\"t\":\"wifi\",") ? false :
        (wd_set || ((wd_hold || wd_pad) && wd_now - wd_frame.at < WD_HOLD_TIMEOUT_MS)) &&
        wd_parse(wd_message, wd_key, wd_value) && wd_apply(wd_key, wd_value, wd_frame.client, wd_frame.at, wd_hold || wd_pad, wd_pad);
      wd_ack(wd_frame.client, wd_seq, wd_ok);
    }
  }
  wd_release(millis(), 0);
}

// ---- предыдущие значения для отправки только изменений ----
static int wd_prev_uptime = 0;
static int wd_prev_rssi = -60;

static bool wd_serverStarted = false;
static void wd_startServer() {
  if (wd_serverStarted) return;
  wd_serverStarted = true;
  Serial.print(F("[web] http://"));
  Serial.print(WiFi.getMode() == WIFI_AP ? WiFi.softAPIP() : WiFi.localIP());
  if (WD_PORT != 80) { Serial.print(':'); Serial.print(WD_PORT); }
  Serial.println();
  wd_ws.onEvent(wd_onEvent);
  wd_ws.addMiddleware(wd_socketAccess);
  wd_ws.addMiddleware(wd_socketCapacity);
  wd_server.addHandler(&wd_ws);
  wd_server.on("/", HTTP_GET, [](AsyncWebServerRequest* request) {
    if (!wd_authenticated(request)) return;
    request->send(200, "text/html", (const uint8_t*)WD_PAGE, WD_PAGE_LEN);
  });
  wd_server.on("/favicon.ico", HTTP_GET, [](AsyncWebServerRequest* request) { request->send(204); });
  wd_server.onNotFound([](AsyncWebServerRequest* request) { request->send(404, "text/plain", "Not found"); });
  wd_server.begin();
}

void wdBegin() {
  digitalWrite(16, HIGH);
  pinMode(16, OUTPUT);
  wd_wr_16(String("false"));
  digitalWrite(17, HIGH);
  pinMode(17, OUTPUT);
  wd_wr_17(String("false"));
  digitalWrite(18, HIGH);
  pinMode(18, OUTPUT);
  wd_wr_18(String("false"));
  digitalWrite(19, HIGH);
  pinMode(19, OUTPUT);
  wd_wr_19(String("false"));
  // WiFi
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(WD_HOSTNAME);
  if (WD_SSID[0]) WiFi.begin(WD_SSID, WD_PASS);
  uint32_t wd_wifiStart = millis();
  while (WD_SSID[0] && WiFi.status() != WL_CONNECTED && millis() - wd_wifiStart < 15000UL) delay(250);
  if (WiFi.status() != WL_CONNECTED) {
    return;
  }
  if (WiFi.localIP() != IPAddress(0, 0, 0, 0)) wd_startServer();
}

void wdLoop() {
  if (!wd_serverStarted && WiFi.status() == WL_CONNECTED && WiFi.localIP() != IPAddress(0, 0, 0, 0)) wd_startServer();
  if (!wd_serverStarted) return;
  wd_dispatch();
  uint32_t now = millis();
  if (now - wd_lastPoll < WD_UPDATE_MS) return;
  wd_lastPoll = now;
  if (wd_ws.count() == 0) return;
  if (::uptime != wd_prev_uptime) { wd_prev_uptime = ::uptime; wd_send("uptime", ::uptime); }
  if (::rssi != wd_prev_rssi) { wd_prev_rssi = ::rssi; wd_send("rssi", ::rssi); }
}
