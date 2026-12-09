/*
 * Wallbox example module: charging power as a gauge, start / stop and the charging current – all through
 * window.HomeApp (client/public/module-sdk.js). The page runs sandboxed in an iframe of the app and is used both
 * as a full page and as a dashboard widget (see module.json); everything it knows arrives via onInit/onChange.
 */
(function () {
  'use strict';
  var $ = function (id) {
    return document.getElementById(id);
  };
  var ARC = 157; // length of the gauge's half circle (radius 50: π · 50); must match .arc in style.css
  var DEFAULT_MAX_POWER = 11000; // W, same default as the "maxPower" setting in module.json
  var maxPower = DEFAULT_MAX_POWER;
  // While the user drags the current slider, incoming values must not yank the thumb back.
  var draggingCurrent = false;

  var el = {
    title: $('title'),
    power: $('power'),
    arc: $('arc'),
    toggle: $('toggle'),
    currentRow: $('currentRow'),
    current: $('current'),
    currentOut: $('currentOut'),
    status: $('status'),
  };

  /** Show a failed write (rejected HomeApp.set promise) in the status line. */
  function showError(err) {
    el.status.textContent = (err && err.message) || String(err);
  }

  /** Is the datapoint slot `key` mapped to an ioBroker state in the module settings? */
  function isMapped(info, key) {
    var dp = info.datapoints && info.datapoints[key];
    return Boolean(dp && dp.mapped);
  }

  /** Redraw everything that depends on datapoint values. */
  function render() {
    var raw = HomeApp.get('power');
    var power = Number(raw);
    var known = raw !== null && raw !== undefined && isFinite(power);
    var charging = HomeApp.get('charging') === true;
    el.power.textContent = known ? (power / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 }) : '–';
    var share = known ? Math.max(0, Math.min(1, power / maxPower)) : 0;
    el.arc.style.strokeDasharray = share * ARC + ' ' + ARC;
    el.toggle.textContent = charging ? 'Laden stoppen' : 'Laden starten';
    el.toggle.classList.toggle('on', charging);
    var current = HomeApp.get('current');
    if (typeof current === 'number' && !draggingCurrent) {
      el.current.value = String(current);
      el.currentOut.textContent = current + ' A';
    }
  }

  HomeApp.onInit(function (info) {
    var settings = info.settings || {};
    document.body.dataset.view = info.view; // "page" or "widget" (style.css hides .page-only in widgets)
    el.title.textContent = settings.title || info.module.name;
    maxPower = Number(settings.maxPower) > 0 ? Number(settings.maxPower) : DEFAULT_MAX_POWER;
    el.currentRow.hidden = !isMapped(info, 'current');
    el.status.textContent = isMapped(info, 'power') ? '' : 'Ladeleistung ist noch keinem Datenpunkt zugeordnet.';
  });

  HomeApp.onChange(render);

  el.toggle.addEventListener('click', function () {
    el.status.textContent = '';
    el.toggle.disabled = true; // a second click before the answer would toggle back
    HomeApp.set('charging', HomeApp.get('charging') !== true)
      .catch(showError)
      .then(function () {
        el.toggle.disabled = false;
      });
  });

  el.current.addEventListener('input', function () {
    draggingCurrent = true;
    el.currentOut.textContent = el.current.value + ' A';
  });
  // "change" fires once the thumb is released: only then write the value
  el.current.addEventListener('change', function () {
    draggingCurrent = false;
    HomeApp.set('current', Number(el.current.value)).catch(function (err) {
      showError(err);
      render(); // show the actual current again instead of the rejected value
    });
  });
})();
