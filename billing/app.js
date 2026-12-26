/* NE Prints Billing – phone app. Talks to the billing sheet's Apps Script web app (config.js).
 * Screens: Home, Time, Miles (mileage log), Customers (+ report), Invoices & quotes (+ detail, editor), More (reports, checks). */
(function () {
  'use strict';
  var API = window.BILLING_API, CID = window.BILLING_GOOGLE_CLIENT_ID;
  var S = { session: localStorage.getItem('billing.session') || '', email: localStorage.getItem('billing.email') || '' };
  var $view = document.getElementById('view');
  var cache = {};

  // ---------------------------------------------------------------- helpers
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function money(n) { n = Math.round((Number(n) || 0) * 100) / 100; return (n < 0 ? '-$' : '$') + Math.abs(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function money0(n) { n = Math.round(Number(n) || 0); return '$' + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function r2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function today() { var d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); }
  function mdy(iso) { if (!iso) return ''; var p = iso.split('-'); return p.length === 3 ? p[1] + '/' + p[2] + '/' + p[0] : iso; }
  function q(sel, root) { return (root || document).querySelector(sel); }
  function qa(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function toast(msg) { var t = document.getElementById('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { t.hidden = true; }, 3000); }
  function setTitle(t, back) { document.getElementById('title').textContent = t; document.getElementById('back').hidden = !back; }
  function loading() { $view.innerHTML = '<div class="center muted">Loading…</div>'; }
  function fail(e) {
    if (e && e.message === 'SIGNED_OUT') return signedOut();
    $view.insertAdjacentHTML('afterbegin', '<div class="err">' + esc(e && e.message || e) + '</div>');
    window.scrollTo(0, 0);
  }
  function statusPill(i) {
    if (i.status === 'Open' && i.overdue) return '<span class="pill overdue">Overdue · ' + i.days + 'd</span>';
    if (i.status === 'Open') return '<span class="pill Open">Open' + (i.days !== '' ? ' · ' + i.days + 'd' : '') + '</span>';
    if (i.status === 'On Hold') return '<span class="pill onhold">On hold</span>';
    return '<span class="pill ' + esc(i.status) + '">' + esc(i.status) + '</span>';
  }

  // ---------------------------------------------------------------- API (same retry rules as the Hub)
  var READS = /^(diag|autosave|home|timeData|clients|client|projectHours|statement|invoices|doc|editorData|hours|preview|quotes|taxSummary|quoteVsActual|checks|ping)$/;
  var BUSY = /too many|simultaneous|rate limit|try again later|timed out|timeout|service unavailable|internal error|server error|temporarily/i;
  function call(action, body) {
    body = body || {}; body.action = action; body.session = S.session;
    var read = READS.test(action);
    // Saves carry a request id, so a repeat is recognized by the server and never saved twice.
    if (!read) body.rid = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    var payload = JSON.stringify(body);
    // Google usually answers in 1 to 4 seconds, but about 1 request in 40 is never answered at all.
    // So if there is no answer after a few seconds, send the same request again alongside the first
    // and use whichever answers first. Up to 4 copies, then give up at 45 seconds.
    var START = read ? [0, 8000, 16000, 26000] : [0, 12000, 24000], DEADLINE = 45000;
    return new Promise(function (resolve, reject) {
      var done = false, live = 0, next = 0, timers = [], ctls = [], lastErr = null, hardErr = null;
      function finish(err, result) {
        if (done) return; done = true;
        timers.forEach(clearTimeout); ctls.forEach(function (c) { try { c.abort(); } catch (e) {} });
        if (err) reject(err); else resolve(result);
      }
      function failed(err) {
        live--; lastErr = err;
        if (done) return;
        if (next < START.length) { clearTimeout(timers[next]); timers[next] = setTimeout(launch, 1000); return; }   // try again in a second
        if (!live) finish(hardErr || lastErr);
      }
      function launch() {
        if (done || next >= START.length) return;
        next++; live++;
        var ctl = window.AbortController ? new AbortController() : null;
        if (ctl) ctls.push(ctl);
        fetch(API, { method: 'POST', body: payload, signal: ctl ? ctl.signal : undefined }).then(function (r) {
          return r.text().then(function (t) {
            var j; try { j = JSON.parse(t); } catch (e) { j = null; }
            if (!j) return failed(new Error(read ? 'Google sent back an error page. Tap ↻ to try again.' : 'Something went wrong. Check before trying again, so nothing is saved twice.'));
            if (!j.ok) {
              if (BUSY.test(j.error || '')) return failed(new Error(j.error));
              hardErr = new Error(j.error || 'Something went wrong.'); return finish(hardErr);
            }
            finish(null, j.result);
          });
        }).catch(function () {
          failed(new Error(read ? 'Could not reach the billing sheet on Google. Check your connection, then tap ↻ to try again.'
            : 'The connection dropped. Check before trying again, so nothing is saved twice.'));
        });
      }
      START.forEach(function (ms, k) { if (k) timers[k] = setTimeout(launch, ms); });
      timers.push(setTimeout(function () {
        finish(new Error('The billing sheet on Google did not answer.' + (read ? ' Tap ↻ to try again.' : ' Check before trying again, so nothing is saved twice.')));
      }, DEADLINE));
      launch();
    });
  }

  // ---------------------------------------------------------------- sign-in
  function signedOut() {
    S.session = ''; localStorage.removeItem('billing.session');
    document.getElementById('tabs').hidden = true;
    setTitle('NE Prints Billing');
    if (!API || !CID) {
      $view.innerHTML = '<div class="card"><h2>Almost ready</h2><p>This app needs the billing web app address and Google client ID in <b>config.js</b>.</p></div>';
      return;
    }
    $view.innerHTML = '<div class="signin"><img src="icon-192.png" alt=""><h2>NE Prints Billing</h2><p class="muted">Sign in with your NE Prints Google account.</p><div id="gbtn"></div><div id="sierr"></div></div>';
    function draw() {
      google.accounts.id.initialize({ client_id: CID, auto_select: true, use_fedcm_for_prompt: true, callback: function (r) {
        q('#sierr').innerHTML = '<p class="muted">Signing in…</p>';
        call('signIn', { credential: r.credential }).then(function (s) {
          S.session = s.session; S.email = s.email;
          localStorage.setItem('billing.session', s.session); localStorage.setItem('billing.email', s.email);
          start();
        }).catch(function (e) { q('#sierr').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
      } });
      google.accounts.id.renderButton(q('#gbtn'), { theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with' });
      try { google.accounts.id.prompt(); } catch (e) {}
    }
    if (window.google && google.accounts && google.accounts.id) return draw();
    var sc = document.createElement('script'); sc.src = 'https://accounts.google.com/gsi/client'; sc.async = true; sc.onload = draw; document.head.appendChild(sc);
  }

  // ---------------------------------------------------------------- router
  var routes = {};
  function route() {
    var h = (location.hash || '#home').slice(1).split('/');
    var name = h[0] || 'home', arg = decodeURIComponent(h.slice(1).join('/'));
    qa('#tabs a').forEach(function (a) { a.classList.toggle('on', a.getAttribute('data-tab') === ({ client: 'customers', project: 'customers', statement: 'customers', statements: 'more', invoice: 'invoices', quote: 'invoices', edit: 'invoices', tax: 'more', checks: 'more', qva: 'more', import: 'miles' }[name] || name)); });
    var pv = document.getElementById('pvbg'); if (pv) pv.remove();
    window.scrollTo(0, 0);
    (routes[name] || routes.home)(arg);
  }
  window.addEventListener('hashchange', route);
  // Clicking into a number box selects what's there, so typing replaces it (21, not 121).
  document.addEventListener('focusin', function (e) {
    var el = e.target;
    if (el && el.tagName === 'INPUT' && el.type === 'number' && !el.readOnly) {
      setTimeout(function () { try { el.select(); } catch (x) {} }, 0);
    }
  });
  window.addEventListener('popstate', function () { var pv = document.getElementById('pvbg'); if (pv && !(history.state && history.state.pv)) pv.remove(); });
  document.getElementById('back').onclick = function () { history.length > 1 ? history.back() : (location.hash = '#home'); };
  document.getElementById('refresh').onclick = function () { cache = {}; route(); };

  function start() {
    document.getElementById('tabs').hidden = false;
    var go = new URLSearchParams(location.search).get('go');
    if (go) { history.replaceState(null, '', location.pathname + '#' + (go === 'new-invoice' ? 'edit/invoice' : go)); }
    route();
  }

  // ---------------------------------------------------------------- Home
  routes.home = function () {
    setTitle('NE Prints Billing'); loading();
    call('home').then(function (h) {
      var t = h.totals;
      var html = '<div class="tiles">' +
        tile('Outstanding', money0(t.outstanding), '#invoices') + tile('Overdue', money0(t.overdue), '#invoices', t.overdue > 0) +
        tile('Unbilled', money0(t.unbilled) + ' <span class="muted" style="font-size:13px">' + t.unbilledHours + ' h</span>', '#customers') +
        tile('Hours, last 7 days', t.weekHours, '#time') + tile('Billed this year', money0(t.billedYear), '#more/tax') + tile('Paid this year', money0(t.paidYear), '#invoices/paid') + '</div>';
      if (h.checks) html += '<a class="banner" href="#checks">⚠ ' + h.checks + ' thing' + (h.checks === 1 ? '' : 's') + ' to check</a>';
      html += '<div class="btns" style="margin:0 0 12px"><a class="btn primary" href="#time">+ Log time</a><a class="btn" href="#edit/invoice">+ Invoice</a><a class="btn" href="#edit/quote">+ Quote</a></div>';
      html += '<div class="card"><h2>Open invoices</h2>' + (h.open.length ? h.open.map(invRow).join('') : '<div class="muted">None open.</div>') + '</div>';
      html += '<div class="card"><h2>Unbilled hours</h2>' + (h.unbilled.length ? h.unbilled.map(function (u) {
        return '<a class="row" href="#client/' + encodeURIComponent(u.key) + '"><div class="main"><div>' + esc(u.key) + '</div></div><div class="amt">' + money(u.amount) + '<div class="sub">' + u.hours + ' h</div></div></a>';
      }).join('') : '<div class="muted">Nothing unbilled.</div>') + '</div>';
      html += '<div class="card"><h2>Today</h2>' + (h.today.length ? h.today.map(function (e) {
        return '<div class="row"><div class="main"><div>' + esc(e.client) + ' · ' + esc(e.project) + '</div><div class="sub">' + esc(e.task) + '</div></div><div class="amt">' + e.hours + ' h<div class="sub">' + money(e.amount) + '</div></div></div>';
      }).join('') : '<div class="muted">Nothing logged today.</div>') + '</div>';
      html += '<div class="muted center" style="padding:4px">As of ' + esc(h.asOf) + '</div>';
      $view.innerHTML = html;
    }).catch(fail);
  };
  function tile(label, value, href, warn) { return '<a class="tile' + (warn ? ' warn' : '') + '" href="' + href + '" style="text-decoration:none;color:inherit"><b>' + value + '</b><small>' + label + '</small></a>'; }
  function invRow(i) {
    return '<a class="row" href="#invoice/' + encodeURIComponent(i.number) + '"><div class="main"><div>' + esc(i.number) + ' · ' + esc(i.client) + '</div><div class="sub">' + esc(i.date) + (i.job ? ' · ' + esc(i.job) : '') + '</div></div><div class="amt">' + money(i.total) + '<div>' + statusPill(i) + '</div></div></a>';
  }

  // ---------------------------------------------------------------- Time
  routes.time = function () {
    setTitle('Log time'); loading();
    call('timeData').then(function (d) {
      cache.timeData = d;
      var last = JSON.parse(localStorage.getItem('billing.lastTime') || '{}');
      // Today's and this week's totals sit at the top of the Recent entries list: all hours, then each customer.
      var totalsBox = function (label, tt, empty) {
        return '<div style="background:#eef3f8;border-radius:10px;padding:10px 12px;margin-bottom:10px">' +
          '<div style="display:flex;justify-content:space-between;font-weight:700;font-size:17px"><span>' + label + '</span><span>' + tt.hours + ' h · ' + money(tt.amount) + '</span></div>' +
          (tt.clients.length ? tt.clients.map(function (c) {
            return '<div style="display:flex;justify-content:space-between;margin-top:4px"><span>' + esc(c.client) + '</span><span>' + c.hours + ' h · ' + money(c.amount) + '</span></div>';
          }).join('') : '<div class="muted" style="margin-top:4px">' + empty + '</div>') + '</div>';
      };
      var md = function (k) { var p = String(k || '').split('-'); return p.length === 3 ? Number(p[1]) + '/' + Number(p[2]) : ''; };
      var todayBox = (d.todayTotals ? totalsBox('Today', d.todayTotals, 'Nothing logged yet today.') : '') +
        (d.weekTotals ? totalsBox('This week <span class="muted" style="font-weight:400;font-size:14px">(' + md(d.weekTotals.from) + ' – ' + md(d.weekTotals.to) + ')</span>', d.weekTotals, 'Nothing logged yet this week.') : '');
      $view.innerHTML = '<div class="card"><div id="tmsg"></div>' + timeForm('t', { date: d.today, client: last.client || '', project: '', task: '', hours: '', rate: '', billable: true }, d) +
        '<button class="btn primary block" id="tadd">Add to Time Log</button></div>' +
        '<div class="card"><h2>Recent entries</h2>' + todayBox + '<div id="recent">' + recentRows(d.recent) + '</div></div>';
      wireTimeForm('t', d);
      if (last.client) q('#t-client').dispatchEvent(new Event('change'));
      q('#tadd').onclick = function () { addTime(false); };
      qa('#recent [data-row]').forEach(function (a) { a.onclick = function () { editTime(d.recent.filter(function (r) { return String(r.row) === a.getAttribute('data-row'); })[0], d); }; });
    }).catch(fail);
  };
  // Project pick list: inactive projects stay out of the list until you start typing.
  function projectOptions(d, client, typed) {
    var off = ((d.inactiveProjects || {})[client] || []).map(function (x) { return x.toLowerCase(); });
    return (d.projects[client] || []).filter(function (x) { return typed || off.indexOf(x.toLowerCase()) < 0; })
      .map(function (x) { return '<option value="' + esc(x) + '">'; }).join('');
  }
  function wireProjectList(input, list, d, client) {
    var fill = function () { var v = input.value.trim(); if (list.getAttribute('data-typed') === String(!!v) && list.getAttribute('data-client') === client()) return;
      list.setAttribute('data-typed', String(!!v)); list.setAttribute('data-client', client()); list.innerHTML = projectOptions(d, client(), v); };
    input.addEventListener('input', fill); input.addEventListener('focus', fill);
    return function () { list.removeAttribute('data-client'); fill(); };
  }
  // Unbilled / Billed / Paid split for a project, as small pills.
  function projStatus(p) {
    var parts = [['unbilled', 'Unbilled', 'Open'], ['billed', 'Billed', 'Sent'], ['paid', 'Paid', 'Paid'], ['noCharge', 'No charge', 'Void']]
      .filter(function (k) { return p[k[0]] && p[k[0]].hours; })
      .map(function (k) { return '<span class="pill ' + k[2] + '" style="margin:4px 6px 0 0;display:inline-block">' + k[1] + ' ' + p[k[0]].hours + ' h' + (k[0] === 'noCharge' ? '' : ' · ' + money(p[k[0]].amount)) + '</span>'; });
    return parts.length ? '<div>' + parts.join('') + '</div>' : '';
  }
  function timeForm(p, e, d) {
    return '<label>Date</label><input id="' + p + '-date" type="date" value="' + esc(e.date) + '">' +
      '<label>Client</label><select id="' + p + '-client"><option value="">Pick a client…</option>' + d.clients.map(function (c) { return '<option' + (c.key === e.client ? ' selected' : '') + '>' + esc(c.key) + '</option>'; }).join('') +
      (e.client && !d.clients.some(function (c) { return c.key === e.client; }) ? '<option selected>' + esc(e.client) + '</option>' : '') + '</select>' +
      '<label>Project</label><input id="' + p + '-project" list="' + p + '-projects" value="' + esc(e.project) + '" placeholder="Pick or type a new project"><datalist id="' + p + '-projects"></datalist>' +
      '<label>Task</label><textarea id="' + p + '-task" placeholder="What did you do?">' + esc(e.task) + '</textarea>' +
      '<div class="two"><div><label>Hours</label><input id="' + p + '-hours" type="number" inputmode="decimal" step="0.25" min="0" value="' + esc(e.hours) + '"></div>' +
      '<div><label>Rate ($/hr)</label><input id="' + p + '-rate" type="number" inputmode="decimal" step="any" min="0" value="' + esc(e.rate) + '"></div></div>' +
      '<div class="quick">' + ['0.25', '0.5', '1', '2'].map(function (h) { return '<button class="btn small" data-add="' + h + '" type="button">+' + h + '</button>'; }).join('') + '<button class="btn small" data-add="0" type="button">Clear</button></div>' +
      '<label style="display:flex;align-items:center;color:#1f2937;font-size:15px;margin-top:12px"><input type="checkbox" id="' + p + '-billable"' + (e.billable ? ' checked' : '') + '>Billable</label>' +
      '<div id="' + p + '-amount" class="muted" style="margin-top:6px"></div>';
  }
  function wireTimeForm(p, d) {
    var amt = function () { var h = Number(q('#' + p + '-hours').value) || 0, r = Number(q('#' + p + '-rate').value) || 0; q('#' + p + '-amount').textContent = h ? h + ' h × ' + money(r) + ' = ' + money(h * r) : ''; };
    q('#' + p + '-client').onchange = function () {
      var c = d.clients.filter(function (x) { return x.key === q('#' + p + '-client').value; })[0];
      if (c) q('#' + p + '-rate').value = c.rate;
      refill();
      amt();
    };
    var refill = wireProjectList(q('#' + p + '-project'), q('#' + p + '-projects'), d, function () { return q('#' + p + '-client').value; });
    refill();
    ['hours', 'rate'].forEach(function (f) { q('#' + p + '-' + f).oninput = amt; });
    qa('[data-add]').forEach(function (b) { b.onclick = function () { var h = q('#' + p + '-hours'); var v = Number(b.getAttribute('data-add')); h.value = v ? r2((Number(h.value) || 0) + v) : ''; amt(); }; });
    amt();
  }
  function readForm(p) {
    return { date: q('#' + p + '-date').value, client: q('#' + p + '-client').value, project: q('#' + p + '-project').value.trim(),
      task: q('#' + p + '-task').value.trim(), hours: Number(q('#' + p + '-hours').value), rate: Number(q('#' + p + '-rate').value) || 0, billable: q('#' + p + '-billable').checked };
  }
  function addTime(confirm) {
    var e = readForm('t'); e.confirm = confirm;
    var b = q('#tadd'); b.disabled = true; b.textContent = 'Saving…';
    call('addTime', { entry: e }).then(function (r) {
      b.disabled = false; b.textContent = 'Add to Time Log';
      if (r.needsConfirm) {
        q('#tmsg').innerHTML = '<div class="warnbox"><b>Check before adding:</b><ul style="margin:6px 0 8px 18px;padding:0">' + r.warnings.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('') + '</ul><button class="btn small" id="anyway">Add it anyway</button></div>';
        q('#anyway').onclick = function () { addTime(true); };
        window.scrollTo(0, 0); return;
      }
      localStorage.setItem('billing.lastTime', JSON.stringify({ client: e.client }));
      toast('Added: ' + r.message);
      routes.time();
    }).catch(function (err) { b.disabled = false; b.textContent = 'Add to Time Log'; q('#tmsg').innerHTML = '<div class="err">' + esc(err.message) + '</div>'; if (err.message === 'SIGNED_OUT') signedOut(); });
  }
  function recentRows(list) {
    return list.length ? list.map(function (r) {
      var tag = r.invoice ? '<span class="pill">' + esc(r.invoice) + '</span>' : (r.billable ? '<span class="pill Open">unbilled</span>' : '<span class="pill Void">non-billable</span>');
      return '<a class="row" data-row="' + r.row + '"' + (r.invoice ? '' : ' href="javascript:void 0"') + '><div class="main"><div>' + esc(mdy(r.date)) + ' · ' + esc(r.client) + ' · ' + esc(r.project) + '</div><div class="sub">' + esc(r.task) + '</div></div><div class="amt">' + r.hours + ' h<div>' + tag + '</div></div></a>';
    }).join('') : '<div class="muted">No entries yet.</div>';
  }
  function editTime(r, d, after) {
    if (!r) return;
    after = after || function () { routes.time(); };
    if (r.invoice) { toast('Billed on ' + r.invoice + '. Edit the invoice instead.'); return; }
    var bg = document.createElement('div'); bg.className = 'sheet-bg';
    bg.innerHTML = '<div class="sheet"><h3>Edit entry</h3><div id="emsg"></div>' + timeForm('e', r, d) +
      '<div class="btns"><button class="btn primary" id="esave">Save</button><button class="btn" id="ecancel">Cancel</button><button class="btn danger" id="edel" style="margin-left:auto">Delete</button></div></div>';
    document.body.appendChild(bg);
    wireTimeForm('e', d);
    var close = function () { bg.remove(); };
    bg.onclick = function (ev) { if (ev.target === bg) close(); };
    q('#ecancel').onclick = close;
    var check = { date: r.date, client: r.client, task: r.task };
    q('#esave').onclick = function () {
      call('updateTime', { row: r.row, check: check, entry: readForm('e') }).then(function () { close(); toast('Saved'); after(); })
        .catch(function (e) { q('#emsg').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
    };
    q('#edel').onclick = function () {
      if (!confirm('Delete this time entry? This can\'t be undone.')) return;
      call('deleteTime', { row: r.row, check: check }).then(function () { close(); toast('Deleted'); after(); })
        .catch(function (e) { q('#emsg').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
    };
  }

  // ---------------------------------------------------------------- Mileage
  // Places you've driven to twice (or ticked "Remember") come back as chips that fill in the last miles.
  function placeFind(d, name) { var k = String(name || '').trim().replace(/\s+/g, ' ').toLowerCase(); return d.places.filter(function (p) { return p.place.toLowerCase() === k; })[0]; }
  function rate3(n) { return '$' + Number(n).toFixed(3).replace(/0$/, ''); }
  function tripForm(p, e, d) {
    return '<label>Where to?</label><input id="' + p + '-place" list="' + p + '-places" value="' + esc(e.place) + '" placeholder="Pick a saved place or type a new one" autocomplete="off">' +
      '<datalist id="' + p + '-places">' + d.places.map(function (x) { return '<option value="' + esc(x.place) + '">'; }).join('') + '</datalist>' +
      (p === 'm' && d.places.length ? '<div class="chips" style="margin:8px 0 0;flex-wrap:wrap">' + d.places.slice(0, 10).map(function (x, i) {
        return '<button type="button" class="chip" data-pl="' + i + '">' + esc(x.place) + '</button>'; }).join('') + '</div>' : '') +
      '<div id="' + p + '-hint" class="muted" style="font-size:13px;margin-top:4px"></div>' +
      '<div class="two"><div><label>Date</label><input id="' + p + '-date" type="date" value="' + esc(e.date) + '"></div>' +
      '<div><label>Miles (one way)</label><input id="' + p + '-miles" type="number" inputmode="decimal" step="0.1" min="0" value="' + esc(e.miles) + '"></div></div>' +
      '<label style="display:flex;align-items:center;color:#1f2937;font-size:15px;margin-top:12px"><input type="checkbox" id="' + p + '-rt"' + (e.roundTrip !== false ? ' checked' : '') + '>Round trip (counts the miles twice)</label>' +
      '<label>Client (optional)</label><select id="' + p + '-client"><option value="">No client</option>' + d.clients.map(function (c) { return '<option' + (c === e.client ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') +
      (e.client && d.clients.indexOf(e.client) < 0 ? '<option selected>' + esc(e.client) + '</option>' : '') + '</select>' +
      '<label>Purpose</label><input id="' + p + '-purpose" value="' + esc(e.purpose) + '" placeholder="Pick up parts, client meeting…">' +
      '<label style="display:flex;align-items:center;color:#1f2937;font-size:15px;margin-top:12px"><input type="checkbox" id="' + p + '-remember">Remember this place</label>' +
      '<div id="' + p + '-total" class="muted" style="margin-top:6px"></div>';
  }
  function wireTripForm(p, d, rate) {
    var el = function (f) { return q('#' + p + '-' + f); };
    var total = function () {
      var m = Number(el('miles').value) || 0, t = Math.round((el('rt').checked ? m * 2 : m) * 100) / 100, r = Number(rate) || d.rate;
      el('total').textContent = m ? t + ' mi × ' + rate3(r) + ' = ' + money(t * r) : '';
    };
    var hint = function () {
      var x = placeFind(d, el('place').value), rem = el('remember');
      if (x) { rem.checked = true; rem.parentNode.style.display = 'none';
        el('hint').textContent = 'Saved place · ' + x.trips + ' trip' + (x.trips === 1 ? '' : 's') + (x.last ? ', last ' + mdy(x.last) : '') + '. This trip updates its miles.'; }
      else { rem.parentNode.style.display = 'flex'; if (!rem.getAttribute('data-touched')) rem.checked = false;
        el('hint').textContent = el('place').value.trim() ? 'New place. Tick Remember to save it now; places you go twice are saved on their own.' : ''; }
    };
    var fill = function (x) {
      el('place').value = x.place; el('miles').value = x.miles || ''; el('rt').checked = x.roundTrip !== false;
      if (x.client) el('client').value = x.client;
      if (x.purpose) el('purpose').value = x.purpose;
      hint(); total();
    };
    el('remember').onchange = function () { el('remember').setAttribute('data-touched', '1'); };
    // Picking a saved place from the list (or typing its exact name) fills in the rest. Only blank fields when editing.
    el('place').addEventListener('change', function () { var x = placeFind(d, el('place').value); if (x && (p === 'm' || !el('miles').value)) fill(x); else hint(); });
    el('place').addEventListener('input', function () { var x = placeFind(d, el('place').value); if (x && p === 'm' && !el('miles').value) fill(x); else hint(); });
    qa('[data-pl]').forEach(function (b) { b.onclick = function () { fill(d.places[Number(b.getAttribute('data-pl'))]); el('miles').focus(); }; });
    el('miles').oninput = total; el('rt').onchange = total;
    hint(); total();
  }
  function readTrip(p) {
    return { date: q('#' + p + '-date').value, place: q('#' + p + '-place').value.trim(), miles: Number(q('#' + p + '-miles').value), roundTrip: q('#' + p + '-rt').checked,
      client: q('#' + p + '-client').value, purpose: q('#' + p + '-purpose').value.trim(), remember: q('#' + p + '-remember').checked };
  }
  function milesBox(label, t) { return '<div class="row"><div class="main"><div>' + label + '</div><div class="sub">' + t.trips + ' trip' + (t.trips === 1 ? '' : 's') + '</div></div><div class="amt">' + t.miles + ' mi<div class="sub">' + money(t.deduction) + '</div></div></div>'; }
  routes.miles = function (who) {
    setTitle('Mileage'); loading();
    who = who || '';
    call('mileage', { client: who }).then(function (d) {
      var cname = function (c) { return c === '-' ? 'No customer' : c; };
      // Customer filter: chips with this year's miles; picking one lists all of that customer's trips.
      var filt = (d.customers || []).length ? '<div class="chips" style="flex-wrap:wrap">' +
        '<a class="chip' + (d.client ? '' : ' on') + '" href="#miles" style="text-decoration:none">All</a>' + d.customers.map(function (c) {
          return '<a class="chip' + (c.client === d.client ? ' on' : '') + '" href="#miles/' + encodeURIComponent(c.client) + '" style="text-decoration:none">' + esc(cname(c.client)) + ' · ' + c.year.miles + ' mi</a>';
        }).join('') + '</div>' : '';
      var ct = d.clientTotals;
      var ctBox = ct ? '<div style="background:#eef3f8;border-radius:10px;padding:4px 12px;margin-bottom:10px">' + milesBox('This year', ct.year) + milesBox('All time', ct.all) + '</div>' : '';
      var mon = function (k) { return new Date(k + '-15T12:00').toLocaleString('en-US', { month: 'long' }); };
      $view.innerHTML = '<div class="card"><div id="mmsg"></div>' + tripForm('m', { date: d.today, place: '', miles: '', roundTrip: true, client: '', purpose: '' }, d) +
        '<button class="btn primary block" id="madd" style="margin-top:12px">Add trip</button></div>' +
        '<div class="card"><h2>Business miles · ' + rate3(d.rate) + '/mi</h2>' + milesBox('This month', d.month) + milesBox('This year', d.year) +
        (d.lastYear.trips ? milesBox('Last year', d.lastYear) : '') +
        (d.months.length > 1 ? '<details style="margin-top:6px"><summary class="muted">By month</summary>' + d.months.map(function (m) { return milesBox(mon(m.month), m); }).join('') + '</details>' : '') + '</div>' +
        '<div class="card" id="mtrips"><h2>' + (d.client ? 'Trips · ' + esc(cname(d.client)) : 'Recent trips') + '</h2>' + filt + ctBox + '<div class="sub muted" style="margin-bottom:6px">Tap a trip to fix or delete it.</div>' + (d.recent.length ? d.recent.map(function (t, i) {
          return '<a class="row" data-trip="' + i + '" href="javascript:void 0"><div class="main"><div>' + esc(mdy(t.date)) + ' · ' + esc(t.place) + '</div><div class="sub">' +
            esc([t.client, t.purpose].filter(Boolean).join(' · ') || (t.roundTrip ? 'Round trip' : 'One way')) + '</div></div><div class="amt">' + t.total + ' mi<div class="sub">' + money(t.deduction) + '</div></div></a>';
        }).join('') : '<div class="muted">No trips yet.</div>') + '</div>' +
        '<div class="card"><h2>Saved places</h2><div class="sub muted" style="margin-bottom:6px">Places you go twice are saved on their own. Forget one to keep it off the list.</div>' +
        (d.places.length ? d.places.map(function (x, i) {
          return '<div class="row"><div class="main"><div>' + esc(x.place) + '</div><div class="sub">' + x.miles + ' mi ' + (x.roundTrip ? 'each way' : 'one way') + ' · ' + x.trips + ' trip' + (x.trips === 1 ? '' : 's') + '</div></div><button class="btn small" data-forget="' + i + '">Forget</button></div>';
        }).join('') : '<div class="muted">None yet.</div>') +
        (d.hidden.length ? '<details style="margin-top:6px"><summary class="muted">Forgotten places (' + d.hidden.length + ')</summary>' + d.hidden.map(function (h, i) {
          return '<div class="row"><div class="main"><div>' + esc(h) + '</div></div><button class="btn small" data-back="' + i + '">Bring back</button></div>'; }).join('') + '</details>' : '') + '</div>';
      wireTripForm('m', d);
      if (who) setTimeout(function () { window.scrollTo(0, q('#mtrips').getBoundingClientRect().top + window.scrollY - q('#top').offsetHeight - 8); }, 0);
      q('#madd').onclick = function () {
        var e = readTrip('m'), b = q('#madd'); b.disabled = true; b.textContent = 'Saving…';
        call('addTrip', { entry: e }).then(function (r) { toast('Added: ' + r.message + (r.saved ? ' · place saved' : '')); route(); })
          .catch(function (err) { b.disabled = false; b.textContent = 'Add trip'; q('#mmsg').innerHTML = '<div class="err">' + esc(err.message) + '</div>'; window.scrollTo(0, 0); if (err.message === 'SIGNED_OUT') signedOut(); });
      };
      qa('[data-trip]').forEach(function (a) { a.onclick = function () { editTrip(d.recent[Number(a.getAttribute('data-trip'))], d); }; });
      var keep = function (place, k, b) { b.disabled = true; call('setPlaceKept', { place: place, keep: k }).then(function () { toast((k ? 'Brought back ' : 'Forgot ') + place); route(); })
        .catch(function (e) { b.disabled = false; toast('Could not change ' + place + ': ' + e.message); }); };
      qa('[data-forget]').forEach(function (b) { b.onclick = function () { keep(d.places[Number(b.getAttribute('data-forget'))].place, false, b); }; });
      qa('[data-back]').forEach(function (b) { b.onclick = function () { keep(d.hidden[Number(b.getAttribute('data-back'))], true, b); }; });
    }).catch(fail);
  };
  // A link like #import/<base64url of [[date, place, client, purpose, miles, roundTrip], …]> shows the trips, then adds them.
  // The trips travel only in the link, so nothing about them is stored in the app's code.
  routes.import = function (arg) {
    setTitle('Import trips', true);
    var list;
    try {
      var b = String(arg || '').replace(/-/g, '+').replace(/_/g, '/'); while (b.length % 4) b += '=';
      list = JSON.parse(decodeURIComponent(escape(atob(b)))).map(function (r) {
        return { date: r[0], place: r[1], client: r[2] || '', purpose: r[3] || '', miles: Number(r[4]), roundTrip: !!r[5] };
      });
    } catch (e) { $view.innerHTML = '<div class="card"><div class="err">This import link is damaged. Ask for a new one.</div></div>'; return; }
    var tot = function (t) { return Math.round((t.roundTrip ? t.miles * 2 : t.miles) * 10) / 10; };
    var sum = list.reduce(function (s, t) { return s + tot(t); }, 0);
    $view.innerHTML = '<div class="card"><h2>' + list.length + ' trips · ' + (Math.round(sum * 10) / 10) + ' mi</h2><div class="sub muted" style="margin-bottom:6px">Check them, then add. Trips already on the log are skipped, so adding twice is safe.</div><div id="imsg"></div>' +
      '<button class="btn primary block" id="iadd">Add ' + list.length + ' trips to the Mileage sheet</button></div>' +
      '<div class="card">' + list.map(function (t) {
        return '<div class="row"><div class="main"><div>' + esc(mdy(t.date)) + ' · ' + esc(t.place) + '</div><div class="sub">' + esc([t.client, t.purpose].filter(Boolean).join(' · ')) + '</div></div><div class="amt">' + tot(t) + ' mi<div class="sub">' + (t.roundTrip ? t.miles + ' each way' : 'one way') + '</div></div></div>';
      }).join('') + '</div>';
    q('#iadd').onclick = function () {
      var b = q('#iadd'); b.disabled = true; b.textContent = 'Adding…';
      call('addTrips', { trips: list }).then(function (r) {
        toast('Added ' + r.added + ' trips' + (r.skipped ? ', skipped ' + r.skipped + ' already there' : ''));
        location.hash = '#miles';
      }).catch(function (err) { b.disabled = false; b.textContent = 'Try again'; q('#imsg').innerHTML = '<div class="err">' + esc(err.message) + '</div>'; if (err.message === 'SIGNED_OUT') signedOut(); });
    };
  };
  function editTrip(t, d) {
    if (!t) return;
    var bg = document.createElement('div'); bg.className = 'sheet-bg';
    bg.innerHTML = '<div class="sheet"><h3>Edit trip</h3><div id="tmsg2"></div>' + tripForm('x', t, d) +
      '<div class="btns"><button class="btn primary" id="xsave">Save</button><button class="btn" id="xcancel">Cancel</button><button class="btn danger" id="xdel" style="margin-left:auto">Delete</button></div></div>';
    document.body.appendChild(bg);
    wireTripForm('x', d, t.rate);
    var close = function () { bg.remove(); };
    bg.onclick = function (ev) { if (ev.target === bg) close(); };
    q('#xcancel').onclick = close;
    var check = { date: t.date, place: t.place };
    q('#xsave').onclick = function () {
      var e = readTrip('x'); e.rate = t.rate;
      call('updateTrip', { row: t.row, check: check, entry: e }).then(function () { close(); toast('Saved'); route(); })
        .catch(function (err) { q('#tmsg2').innerHTML = '<div class="err">' + esc(err.message) + '</div>'; });
    };
    q('#xdel').onclick = function () {
      if (!confirm('Delete this trip? This can\'t be undone.')) return;
      call('deleteTrip', { row: t.row, check: check }).then(function () { close(); toast('Deleted'); route(); })
        .catch(function (err) { q('#tmsg2').innerHTML = '<div class="err">' + esc(err.message) + '</div>'; });
    };
  }

  // ---------------------------------------------------------------- Customers
  routes.customers = function () {
    setTitle('Customers'); loading();
    call('clients').then(function (list) {
      var show = function (all) {
        $view.innerHTML = '<div class="chips"><button class="chip' + (all ? '' : ' on') + '" id="cact">Active</button><button class="chip' + (all ? ' on' : '') + '" id="call">All</button></div><div class="card">' +
          list.filter(function (c) { return all || c.active || c.open || c.unbilled; }).map(function (c) {
            return '<a class="row" href="#client/' + encodeURIComponent(c.key) + '"><div class="main"><div>' + esc(c.key) + '</div><div class="sub">' + esc(c.name !== c.key ? c.name : '') + (c.last ? (c.name !== c.key ? ' · ' : '') + 'last ' + esc(c.last) : '') + '</div></div><div class="amt">' +
              (c.open ? '<div>' + money(c.open) + ' open</div>' : '') + (c.unbilled ? '<div class="sub">' + money(c.unbilled) + ' unbilled</div>' : '') + (!c.open && !c.unbilled ? '<div class="sub">' + money0(c.billedYear) + ' this yr</div>' : '') + (c.overdue ? '<span class="pill overdue">overdue</span>' : '') + '</div></a>';
          }).join('') + '</div>';
        q('#cact').onclick = function () { show(false); }; q('#call').onclick = function () { show(true); };
      };
      show(false);
    }).catch(fail);
  };
  routes.client = function (key) {
    setTitle(key, true); loading();
    call('client', { key: key }).then(function (r) {
      var c = r.client, t = r.totals;
      var html = '<div class="card"><b style="font-size:17px">' + esc(c.name) + '</b><div class="sub muted">' + [c.addr1, c.addr2].filter(Boolean).map(esc).join('<br>') + '</div>' +
        '<div class="btns">' + (c.phone ? '<a class="btn small" href="tel:' + esc(c.phone) + '">Call</a><a class="btn small" href="sms:' + esc(c.phone) + '">Text</a>' : '') + (c.email ? '<a class="btn small" href="mailto:' + esc(c.email) + '">Email</a>' : '') + '</div>' +
        '<div class="sub muted" style="margin-top:8px">' + money(c.rate) + '/hr · tax ' + (c.exempt ? 'exempt' : c.tax != null ? r2(c.tax * 100) + '%' : 'default') + ' · ' + c.terms + '-day terms' + (c.active ? '' : ' · inactive') + (c.email ? '' : ' · <b>no email on file</b>') + '</div></div>';
      html += '<div class="tiles">' + tile('Open', money0(t.open), '#client/' + encodeURIComponent(key), false) + tile('Overdue', money0(t.overdue), '#client/' + encodeURIComponent(key), t.overdue > 0) +
        tile('Billed this year', money0(t.billedYear), '#client/' + encodeURIComponent(key)) + tile('Billed all time', money0(t.billed), '#client/' + encodeURIComponent(key)) + '</div>';
      var ub = r.unbilled.reduce(function (s, g) { return s + g.amount; }, 0);
      html += '<div class="card"><h2>Unbilled · ' + money(ub) + '</h2>' + (r.unbilled.length ? r.unbilled.map(function (g) {
        return '<a class="row" href="' + projHref(c.key, g.project) + '"><div class="main"><div>' + esc(g.project) + '</div><div class="sub">' + g.entries + ' entries · ' + esc(g.firstDate) + (g.lastDate !== g.firstDate ? ' – ' + esc(g.lastDate) : '') + ' · ' + money(g.rate) + '/hr</div></div><div class="amt">' + money(g.amount) + '<div class="sub">' + g.hours + ' h</div></div></a>';
      }).join('') + '<a class="btn primary block" href="#edit/invoice/' + encodeURIComponent('client:' + c.key) + '">Invoice these hours</a>' : '<div class="muted">Nothing unbilled.</div>') + '</div>';
      if (t.open || r.unbilled.length) html += '<a class="btn block" style="margin:0 0 12px" href="#statement/' + encodeURIComponent(c.key) + '">Customer statement</a>';
      html += '<div class="card"><h2>Invoices</h2>' + (r.invoices.length ? r.invoices.map(invRow).join('') : '<div class="muted">No invoices yet.</div>') + '</div>';
      if (r.quotes.length) html += '<div class="card"><h2>Quotes</h2>' + r.quotes.map(quoteRow).join('') + '</div>';
      html += '<div class="card"><h2>Projects</h2><div class="sub muted" style="margin-bottom:6px">Hidden projects stay out of the Project list until you type their name.</div>' + r.projects.map(function (p, i) {
        return '<div class="row"' + (p.active === false ? ' style="opacity:.55"' : '') + '><a class="main" style="color:inherit;text-decoration:none" href="' + projHref(c.key, p.project, true) + '"><div>' + esc(p.project) + (p.active === false ? ' <span class="muted">(hidden)</span>' : '') + '</div><div class="sub">last ' + esc(p.last) + ' · ' + p.hours + ' h · ' + money(p.amount) + '</div>' + projStatus(p) + '</a>' +
          '<div class="amt"><button class="btn small" type="button" data-proj="' + i + '">' + (p.active === false ? 'Show' : 'Hide') + '</button></div></div>';
      }).join('') + '</div>';
      html += '<div class="card"><h2>Recent time</h2>' + recentRows(r.recent) + '</div>';
      $view.innerHTML = html;
      qa('[data-proj]').forEach(function (btn) {
        btn.onclick = function () {
          // Flip it on the spot, without reloading the page, so several can be hidden in a row.
          var p = r.projects[Number(btn.getAttribute('data-proj'))], show = p.active === false;
          var paint = function (active) {
            p.active = active;
            var row = btn.closest('.row'), name = row.querySelector('.main > div');
            row.style.opacity = active ? '' : '.55';
            btn.textContent = active ? 'Hide' : 'Show';
            var tag = name.querySelector('.muted');
            if (!active && !tag) name.insertAdjacentHTML('beforeend', ' <span class="muted">(hidden)</span>');
            if (active && tag) tag.remove();
          };
          paint(show); btn.disabled = true;
          call('setProjectActive', { client: c.key, project: p.project, active: show }).then(function () {
            btn.disabled = false; toast((show ? 'Showing ' : 'Hid ') + p.project);
          }).catch(function (e) { btn.disabled = false; paint(!show); toast('Could not change ' + p.project + ': ' + (e && e.message || e)); });
        };
      });
    }).catch(fail);
  };

  // ---------------------------------------------------------------- Customer statements
  routes.statements = function () {
    setTitle('Customer statements', true); loading();
    call('clients').then(function (list) {
      list = list.filter(function (c) { return c.open || c.unbilled || c.unbilledHours; });
      $view.innerHTML = '<div class="card">' + (list.length ? list.map(function (c) {
        return '<a class="row" href="#statement/' + encodeURIComponent(c.key) + '"><div class="main"><div>' + esc(c.key) + '</div><div class="sub">' + money(c.unbilled) + ' unbilled</div></div><div class="amt">' + money(c.open) + ' open' + (c.overdue ? '<div><span class="pill overdue">overdue ' + money(c.overdue) + '</span></div>' : '') + '</div></a>';
      }).join('') : '<div class="muted">Nobody has open invoices or unbilled work.</div>') + '</div>';
    }).catch(fail);
  };
  routes.statement = function (key) {
    setTitle('Statement', true);
    var n = 0, email = '';
    $view.innerHTML = '<div class="card"><b style="font-size:17px">' + esc(key) + '</b><div class="sub muted" id="stsum">Loading…</div>' +
      '<label style="display:flex;align-items:center;color:#1f2937;font-size:15px;margin-top:12px"><input type="checkbox" id="stunb" checked>Include work not yet invoiced</label>' +
      '<div id="stnotes"></div><div class="btns"><button class="btn primary" id="stdraft" disabled>Gmail draft</button><button class="btn" id="stpdf" disabled>Make PDF</button></div><div id="stmsg"></div></div>' +
      '<div class="card" style="padding:0;overflow:hidden"><div id="stwrap" style="overflow:hidden"><iframe id="stframe" title="Statement preview" sandbox="allow-same-origin" style="border:0;width:760px;height:900px;transform-origin:0 0;background:#fff"></iframe></div></div>';
    var frame = q('#stframe'), wrap = q('#stwrap'), unb = q('#stunb'), bDraft = q('#stdraft'), bPdf = q('#stpdf');
    var err = function (e) { if (e.message === 'SIGNED_OUT') return signedOut(); var m = q('#stmsg'); if (m) m.innerHTML = '<div class="err">' + esc(e.message) + '</div>'; };
    var ready = function (yes) { bPdf.disabled = !yes; bDraft.disabled = !yes || !email; };
    // Show the whole page scaled to the phone's width.
    frame.onload = function () {
      var h = frame.contentDocument ? frame.contentDocument.documentElement.scrollHeight : 900, k = Math.min(1, wrap.clientWidth / 760);
      frame.style.height = h + 'px'; frame.style.transform = 'scale(' + k + ')'; wrap.style.height = Math.ceil(h * k) + 'px';
    };
    function load() {
      var mine = ++n; ready(false); q('#stmsg').innerHTML = '';
      call('statement', { client: key, unbilled: unb.checked }).then(function (r) {
        if (mine !== n || !frame.isConnected) return;   // a newer choice is loading, or the screen changed
        email = r.email;
        q('#stsum').textContent = money(r.total) + ' due' + (r.pastDue ? ' · ' + money(r.pastDue) + ' past due' : '') + (r.unbilled ? ' · ' + money(r.unbilled) + ' not yet invoiced' : '');
        q('#stnotes').innerHTML = r.notes.length ? '<div class="warnbox">' + r.notes.map(esc).join('<br>') + '</div>' : '';
        frame.srcdoc = r.html; ready(!r.empty);
      }).catch(function (e) { if (mine === n && frame.isConnected) err(e); });
    }
    function run(b, action, busy, done) {
      var label = b.textContent; ready(false); unb.disabled = true; b.textContent = busy; q('#stmsg').innerHTML = '';
      call(action, { client: key, unbilled: unb.checked }).then(function (r) { if (frame.isConnected) q('#stmsg').innerHTML = '<div class="ok">' + done(r) + '</div>'; })
        .catch(function (e) { if (frame.isConnected) err(e); }).then(function () { b.textContent = label; unb.disabled = false; ready(true); });
    }
    unb.onchange = load;
    bDraft.onclick = function () { run(bDraft, 'statementDraft', 'Creating…', function (r) { return 'Draft ready for ' + esc(r.to) + '. <a href="https://mail.google.com/mail/u/0/#drafts" target="_blank" rel="noopener">Open Gmail drafts</a>'; }); };
    bPdf.onclick = function () { run(bPdf, 'statementPdf', 'Making…', function (r) { return 'PDF saved to Drive. <a href="' + esc(r.url) + '" target="_blank" rel="noopener">Open PDF</a>'; }); };
    load();
  };

  // ---------------------------------------------------------------- Project hours report
  function projHref(client, project, all) { return '#project/' + encodeURIComponent(JSON.stringify([client, project, all ? 'all' : 'unbilled'])); }
  routes.project = function (arg) {
    var a; try { a = JSON.parse(arg); } catch (e) { a = []; }
    var client = a[0] || '', project = a[1] || '', all = a[2] === 'all';
    setTitle(project || 'Project', true); loading();
    call('projectHours', { client: client, project: project, all: all }).then(function (r) {
      var t = all ? r.allTotals : r.unbilledTotals;
      var chips = '<div class="chips"><a class="chip' + (all ? '' : ' on') + '" href="' + projHref(client, project) + '">Unbilled</a><a class="chip' + (all ? ' on' : '') + '" href="' + projHref(client, project, true) + '">All</a></div>';
      var html = chips + '<div class="card"><b style="font-size:17px">' + esc(r.project) + '</b><div class="sub muted"><a href="#client/' + encodeURIComponent(r.client) + '">' + esc(r.client) + '</a></div>' +
        '<div style="display:flex;justify-content:space-between;font-weight:700;font-size:17px;margin-top:8px"><span>' + (all ? 'All time' : 'Unbilled') + '</span><span>' + t.hours + ' h · ' + money(t.amount) + '</span></div>' +
        '<div class="sub muted">' + t.entries + ' entries' + (all ? ' · ' + r.unbilledTotals.hours + ' h unbilled' : '') + '</div>' +
        (!all && r.unbilledTotals.entries ? '<a class="btn primary block" style="margin-top:10px" href="#edit/invoice/' + encodeURIComponent('client:' + r.client) + '">Invoice ' + esc(r.client) + '\'s unbilled hours</a>' : '') + '</div>';
      html += '<div class="card"><h2>' + (all ? 'All entries' : 'Unbilled entries') + '</h2><div class="sub muted" style="margin-bottom:6px">Tap an unbilled entry to edit it.</div>' + (r.entries.length ? r.entries.map(function (e, i) {
        var tag = e.invoice ? '<span class="pill ' + (e.status === 'Paid' ? 'Paid' : '') + '">' + (e.status === 'Paid' ? 'paid ' : 'billed ') + esc(e.invoice) + '</span>' : (e.billable ? '<span class="pill Open">unbilled</span>' : '<span class="pill Void">non-billable</span>');
        return '<a class="row" data-i="' + i + '"' + (e.invoice ? '' : ' href="javascript:void 0"') + '><div class="main"><div>' + esc(mdy(e.date)) + '</div><div class="sub">' + esc(e.task) + '</div></div><div class="amt">' + e.hours + ' h<div class="sub">' + money(e.billable ? e.amount : 0) + '</div><div>' + tag + '</div></div></a>';
      }).join('') : '<div class="muted">' + (all ? 'No entries.' : 'Nothing unbilled. Tap All to see billed hours.') + '</div>') + '</div>';
      $view.innerHTML = html;
      qa('[data-i]').forEach(function (el) { el.onclick = function () {
        editTime(r.entries[Number(el.getAttribute('data-i'))], r, function () { routes.project(arg); });
      }; });
    }).catch(fail);
  };

  // ---------------------------------------------------------------- Invoices and quotes
  routes.invoices = function (filter) {
    filter = filter || 'open';
    setTitle('Invoices & quotes'); loading();
    var chips = [['open', 'Open'], ['paid', 'Paid'], ['all', 'All'], ['quotes', 'Quotes']];
    var head = '<div class="chips">' + chips.map(function (c) { return '<a class="chip' + (c[0] === filter ? ' on' : '') + '" href="#invoices/' + c[0] + '">' + c[1] + '</a>'; }).join('') + '</div>' +
      '<div class="btns" style="margin:0 0 12px"><a class="btn primary" href="#edit/invoice">+ Invoice</a><a class="btn" href="#edit/quote">+ Quote</a></div>';
    var p = filter === 'quotes' ? call('quotes') : call('invoices', { filter: filter });
    p.then(function (list) {
      $view.innerHTML = head + '<div class="card">' + (list.length ? list.map(filter === 'quotes' ? quoteRow : invRow).join('') : '<div class="muted">Nothing here.</div>') + '</div>';
    }).catch(fail);
  };
  function quoteRow(x) {
    return '<a class="row" href="#quote/' + encodeURIComponent(x.number) + '"><div class="main"><div>' + esc(x.number) + ' · ' + esc(x.client || '') + '</div><div class="sub">' + esc(x.date) + (x.job ? ' · ' + esc(x.job) : '') + (x.invoice ? ' · invoice ' + esc(x.invoice) : '') + '</div></div><div class="amt">' + money(x.total) + '<div><span class="pill ' + esc(x.status) + '">' + esc(x.status) + '</span></div></div></a>';
  }
  routes.invoice = function (num) { docView('invoice', num); };
  routes.quote = function (num) { docView('quote', num); };
  function docView(kind, num) {
    setTitle((kind === 'quote' ? 'Quote ' : 'Invoice ') + num, true); loading();
    call('doc', { kind: kind, number: num }).then(function (d) {
      var html = '<div class="card"><div class="row" style="border:0;padding-top:0"><div class="main"><div style="font-size:17px">' + esc(d.clientName) + '</div><div class="sub">' + esc(d.date) + (d.job ? ' · ' + esc(d.job) : '') + (d.project ? ' · project ' + esc(d.project) : '') + '</div></div><div class="amt" style="font-size:18px">' + money(d.total) + '<div>' + (kind === 'quote' ? '<span class="pill ' + esc(d.status) + '">' + esc(d.status) + '</span>' : statusPill(d)) + '</div></div></div>';
      if (d.linesRebuilt) html += '<div class="warnbox">Made in the old Excel workbook: these lines were rebuilt from the Time Log.</div>';
      html += '<table class="t"><tr><th>Item</th><th class="n">Qty</th><th class="n">Amount</th></tr>' + d.lines.map(function (l) {
        return '<tr><td>' + esc(l.description) + '<div class="sub muted">' + esc(l.type) + ' · ' + money(l.rate) + (l.discount ? ' · -' + money(l.discount) : '') + (l.type === 'PROD' && l.taxable ? ' · taxable' : '') + '</div></td><td class="n">' + l.qty + '</td><td class="n">' + money(l.total) + '</td></tr>';
      }).join('') + '<tr><td colspan="2">Subtotal</td><td class="n">' + money(d.subtotal) + '</td></tr>' + (d.tax ? '<tr><td colspan="2">Sales tax</td><td class="n">' + money(d.tax) + '</td></tr>' : '') + (d.deposit ? '<tr><td colspan="2">Deposit</td><td class="n">-' + money(d.deposit) + '</td></tr>' : '') +
        '<tr class="sum"><td colspan="2">Total</td><td class="n">' + money(d.total) + '</td></tr></table>';
      if (kind === 'invoice' && d.status === 'Paid') html += '<div class="sub muted" style="margin-top:8px">Paid ' + esc(d.datePaid) + (d.method ? ' by ' + esc(d.method) : '') + (d.ref ? ' #' + esc(d.ref) : '') + '</div>';
      if (d.reminded) html += '<div class="sub muted">Last reminder drafted ' + esc(d.reminded) + '</div>';
      html += '<div id="dmsg"></div><div class="btns">' +
        (d.pdf ? '<a class="btn" href="' + esc(d.pdf) + '" target="_blank" rel="noopener">Open PDF</a>' : '') +
        '<button class="btn" id="dpdf">' + (d.pdf ? 'Re-make PDF' : 'Make PDF') + '</button>' +
        '<button class="btn" id="ddraft"' + (d.email ? '' : ' disabled title="No email on file"') + '>Gmail draft</button>';
      if (d.status !== 'Void') html += '<a class="btn" href="#edit/' + kind + '/' + encodeURIComponent(d.number) + '">Edit</a>';
      if (kind === 'invoice' && (d.status === 'Open' || d.status === 'On Hold')) html += '<button class="btn primary" id="dpaid">Mark paid</button>';
      if (kind === 'invoice' && d.status === 'Open') html += '<button class="btn" id="dhold">On hold</button>';
      if (kind === 'invoice' && (d.status === 'On Hold' || d.status === 'Paid')) html += '<button class="btn" id="dopen">Back to open</button>';
      if (kind === 'quote' && d.status !== 'Declined') html += '<a class="btn primary" href="#edit/invoice/' + encodeURIComponent('quote:' + d.number) + '">Make invoice</a>';
      if (kind === 'invoice' && d.status !== 'Void') html += '<button class="btn danger" id="dvoid">Void</button>';
      html += '</div></div>';
      $view.innerHTML = html;
      var msg = function (h) { q('#dmsg').innerHTML = h; };
      var busy = function (b, t) { b.disabled = true; b.dataset.t = b.textContent; b.textContent = t; };
      on('#dpdf', function (b) { busy(b, 'Making…'); call('pdf', { kind: kind, number: d.number }).then(function (r) { toast('PDF ready'); docView(kind, num); window.open(r.url, '_blank'); }).catch(function (e) { msg('<div class="err">' + esc(e.message) + '</div>'); }); });
      on('#ddraft', function (b) { busy(b, 'Creating…'); call('draft', { kind: kind, number: d.number }).then(function (r) { msg('<div class="ok">Draft ready for ' + esc(r.to) + '. <a href="https://mail.google.com/mail/u/0/#drafts" target="_blank" rel="noopener">Open Gmail drafts</a></div>'); b.textContent = 'Gmail draft'; b.disabled = false; }).catch(function (e) { msg('<div class="err">' + esc(e.message) + '</div>'); }); });
      on('#dpaid', function () { markPaid(d, function () { docView(kind, num); }); });
      on('#dhold', function () { call('setStatus', { number: d.number, status: 'On Hold' }).then(function () { docView(kind, num); }).catch(fail); });
      on('#dopen', function () { if (d.status === 'Paid' && !confirm('Mark this invoice unpaid again?')) return; call('setStatus', { number: d.number, status: 'Open' }).then(function () { docView(kind, num); }).catch(fail); });
      on('#dvoid', function () { if (!confirm('Void invoice ' + d.number + '? It stays on the sheet marked Void, and its hours become unbilled again. To fix it instead, use Edit.')) return; call('void', { number: d.number }).then(function (r) { toast('Voided. ' + r.freed + ' time entries are unbilled again.'); docView(kind, num); }).catch(fail); });
    }).catch(fail);
  }
  function on(sel, fn) { var b = q(sel); if (b) b.onclick = function () { fn(b); }; }
  function markPaid(d, done) {
    var bg = document.createElement('div'); bg.className = 'sheet-bg';
    bg.innerHTML = '<div class="sheet"><h3>Mark ' + esc(d.number) + ' paid</h3><div class="muted">' + money(d.total) + ' from ' + esc(d.clientName) + '</div>' +
      '<label>Date paid</label><input type="date" id="pdate" value="' + today() + '"><label>Payment method</label><select id="pmeth">' +
      ['Check', 'ACH', 'Zelle', 'Cash', 'Credit Card', 'Venmo', 'PayPal'].map(function (m) { return '<option>' + m + '</option>'; }).join('') + '</select>' +
      '<label id="preflab">Check #</label><input id="pref" inputmode="numeric" autocomplete="off">' +
      '<div id="pmsg"></div><div class="btns"><button class="btn primary" id="pok">Mark paid</button><button class="btn" id="pcancel">Cancel</button></div></div>';
    document.body.appendChild(bg);
    var close = function () { bg.remove(); };
    bg.onclick = function (ev) { if (ev.target === bg) close(); };
    q('#pcancel').onclick = close;
    q('#pmeth').onchange = function () { var chk = q('#pmeth').value === 'Check'; q('#preflab').textContent = chk ? 'Check #' : 'Reference # (optional)'; q('#pref').inputMode = chk ? 'numeric' : 'text'; };
    q('#pok').onclick = function () {
      call('markPaid', { number: d.number, date: q('#pdate').value, method: q('#pmeth').value, ref: q('#pref').value }).then(function () { close(); toast('Marked paid'); done(); })
        .catch(function (e) { q('#pmsg').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
    };
  }

  // ---------------------------------------------------------------- Invoice / quote editor
  // #edit/invoice, #edit/quote, #edit/invoice/264910, #edit/quote/Q264901, #edit/invoice/quote:Q264901, #edit/invoice/client:ATTC
  routes.edit = function (arg) {
    var parts = arg.split('/'), kind = parts[0] === 'quote' ? 'quote' : 'invoice', x = parts.slice(1).join('/');
    var ctx = { kind: kind }, preClient = '';
    if (/^quote:/.test(x)) ctx.fromQuote = x.slice(6);
    else if (/^client:/.test(x)) preClient = x.slice(7);
    else if (x) ctx.number = x;
    setTitle(ctx.number ? 'Edit ' + ctx.number : ctx.fromQuote ? 'Invoice from ' + ctx.fromQuote : 'New ' + kind, true); loading();
    call('editorData', { ctx: ctx }).then(function (D) {
      var doc = D.doc, lines = doc.lines.map(function (l) { return Object.assign({}, l); }), hours = [];
      if (preClient) doc.client = preClient;
      var isInv = kind === 'invoice', editNumber = doc.isEdit && isInv ? doc.number : '';
      var clientOf = function () { var k = q('#xclient').value; return D.clients.filter(function (c) { return c.key === k; })[0]; };
      $view.innerHTML = '<div id="xrestored"></div>' + (doc.warning ? '<div class="warnbox">' + esc(doc.warning) + '</div>' : '') + '<div class="card">' +
        '<label>Client</label><select id="xclient"><option value="">Pick a client…</option>' + D.clients.slice().sort(function (a, b) { return (b.active - a.active) || a.key.localeCompare(b.key); }).map(function (c) { return '<option value="' + esc(c.key) + '"' + (c.key === doc.client ? ' selected' : '') + '>' + esc(c.key) + (c.active ? '' : ' (inactive)') + '</option>'; }).join('') + '</select>' +
        '<div class="two"><div><label>' + (isInv ? 'Invoice #' : 'Quote #') + '</label><input id="xnum" value="' + esc(doc.number) + '"' + (doc.isEdit ? ' readonly' : '') + '></div><div><label>Date</label><input id="xdate" type="date" value="' + esc(doc.date) + '"></div></div>' +
        '<label>Job / PO</label><input id="xjob" value="' + esc(doc.job) + '">' +
        (isInv ? '' : '<label>Time Log project (for quote vs actual)</label><input id="xproj" list="xprojs" value="' + esc(doc.project) + '"><datalist id="xprojs"></datalist>') +
        '<div class="two"><div><label>Tax % (PROD only)</label><input id="xtax" type="number" inputmode="decimal" step="any"><label style="display:flex;align-items:center;color:#1f2937;font-size:14px;margin-top:6px"><input type="checkbox" id="xexempt">Tax exempt</label></div><div><label>Deposit $</label><input id="xdep" type="number" inputmode="decimal" step="any" value="' + esc(doc.deposit || '') + '"></div></div>' +
        (isInv ? '<label>Bill hours through (blank = all)</label><input id="xthru" type="date">' : '') + '</div>' +
        (isInv ? '<div class="card"><h2>Hours in the Time Log</h2><div id="xhours"><span class="muted">Pick a client.</span></div></div>' : '') +
        '<div class="card"><h2>Lines</h2><div id="xlines"></div><div class="btns"><button class="btn small" data-new="PROD">+ Product</button><button class="btn small" data-new="LABOR">+ Labor</button><button class="btn small" data-new="ENG">+ Engineering</button></div>' +
        '<datalist id="xcat">' + D.products.map(function (p) { return '<option value="' + esc(p.item) + '">'; }).join('') + '</datalist><div class="totals" id="xtot"></div></div>' +
        '<div class="card"><label style="display:flex;align-items:center;color:#1f2937;font-size:15px;margin:0"><input type="checkbox" id="xdraft"><span id="xdraftl">Create a Gmail draft with the PDF</span></label>' +
        '<div id="xmsg"></div><button class="btn block" id="xprev" style="margin-bottom:8px">Preview</button><button class="btn primary block" id="xsave">' + (doc.isEdit ? 'Save changes & make PDF' : 'Save & make PDF') + '</button></div>';
      var projRefill = null;
      function applyClient(taxRate, initial) {
        var c = clientOf();
        var rate = taxRate != null ? taxRate : (c && c.tax != null && !isNaN(c.tax) ? c.tax : D.defaultTaxRate);
        q('#xtax').value = r2(rate * 10000) / 100;
        q('#xexempt').checked = initial && doc.taxExempt != null ? !!doc.taxExempt : !!(c && c.exempt);
        q('#xtax').disabled = q('#xexempt').checked;
        var em = c && c.email;
        q('#xdraft').disabled = !em; q('#xdraft').checked = !!em && D.draftsDefault;
        q('#xdraftl').textContent = em ? 'Create a Gmail draft to ' + em + ' with the PDF' : 'Gmail draft: this client has no email on file';
        if (!isInv) { projRefill = projRefill || wireProjectList(q('#xproj'), q('#xprojs'), D, function () { var k = clientOf(); return k ? k.key : ''; }); projRefill(); }
      }
      function same(h, l) { return h.project.toLowerCase() === String(l.project).toLowerCase() && Number(h.rate) === Number(l.logRate) && !!h.onInvoice === !!l.onInvoice; }
      function loadHours() {
        if (!isInv) return;
        var c = q('#xclient').value;
        if (!c) { hours = []; drawHours(); return; }
        q('#xhours').innerHTML = 'Loading…';
        call('hours', { client: c, thru: q('#xthru').value, number: editNumber }).then(function (g) {
          hours = g;
          lines = lines.filter(function (l) {
            if (l.source !== 'log') return true;
            var m = hours.filter(function (h) { return same(h, l); })[0];
            if (!m) return false; l.qty = m.hours; l.rate = m.rate; return true;
          });
          drawHours(); drawLines();
        }).catch(fail);
      }
      function drawHours() {
        if (!isInv) return;
        q('#xhours').innerHTML = hours.length ? hours.map(function (g, i) {
          var used = lines.some(function (l) { return l.source === 'log' && same(g, l); });
          return '<div class="row"><div class="main"><div>' + esc(g.project) + '</div><div class="sub">' + (g.onInvoice ? 'on this invoice · ' : '') + g.entries + ' entries · ' + esc(g.firstDate) + (g.lastDate !== g.firstDate ? ' – ' + esc(g.lastDate) : '') + '</div></div><div class="amt">' + g.hours + ' h · ' + money(g.amount) + '<div>' +
            (used ? '<span class="pill Paid">added</span>' : '<button class="btn small" data-h="' + i + '">Add</button>') + '</div></div></div>';
        }).join('') + (hours.length > 1 ? '<button class="btn small" id="xall" style="margin-top:8px">Add all</button>' : '') : '<span class="muted">No unbilled hours for this client.</span>';
        qa('[data-h]').forEach(function (b) { b.onclick = function () { addHours(hours[Number(b.getAttribute('data-h'))]); drawHours(); drawLines(); }; });
        on('#xall', function () { hours.forEach(function (g) { if (!lines.some(function (l) { return l.source === 'log' && same(g, l); })) addHours(g); }); drawHours(); drawLines(); });
      }
      function addHours(g) { lines.push({ type: 'ENG', description: g.project, qty: g.hours, rate: g.rate, discount: 0, taxable: false, source: 'log', project: g.project, logRate: g.rate, onInvoice: g.onInvoice }); }
      function drawLines() {
        q('#xlines').innerHTML = lines.length ? lines.map(function (l, i) {
          var log = l.source === 'log';
          return '<div class="line"><div class="top">' + (log ? '<b style="width:96px">ENG</b>' : '<select data-i="' + i + '" data-f="type">' + ['ENG', 'LABOR', 'PROD'].map(function (t) { return '<option' + (t === l.type ? ' selected' : '') + '>' + t + '</option>'; }).join('') + '</select>') +
            '<input data-i="' + i + '" data-f="description" value="' + esc(l.description) + '" placeholder="Description"' + (l.type === 'PROD' ? ' list="xcat"' : '') + '><button class="x" data-del="' + i + '">✕</button></div>' +
            (log ? '<div class="sub muted">From the Time Log: ' + esc(l.project) + '</div>' : '') +
            '<div class="two"><div><label>Qty / hrs</label><input data-i="' + i + '" data-f="qty" type="number" inputmode="decimal" step="any" value="' + esc(l.qty) + '"' + (log ? ' readonly' : '') + '></div><div><label>Rate</label><input data-i="' + i + '" data-f="rate" type="number" inputmode="decimal" step="any" value="' + esc(l.rate) + '"' + (log ? ' readonly' : '') + '></div><div><label>Discount</label><input data-i="' + i + '" data-f="discount" type="number" inputmode="decimal" step="any" value="' + esc(l.discount || '') + '"></div></div>' +
            (l.type === 'PROD' ? '<label style="display:flex;align-items:center;color:#1f2937;font-size:14px"><input type="checkbox" data-i="' + i + '" data-f="taxable"' + (l.taxable ? ' checked' : '') + '>Taxable</label>' : '') + '</div>';
        }).join('') : '<div class="muted">No lines yet.</div>';
        qa('#xlines [data-f]').forEach(function (el) {
          el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input', function () {
            var l = lines[Number(el.getAttribute('data-i'))], f = el.getAttribute('data-f');
            if (f === 'taxable') l.taxable = el.checked;
            else if (f === 'type') { l.type = el.value; l.taxable = el.value === 'PROD'; drawLines(); return; }
            else l[f] = el.value;
            if (f === 'description' && l.type === 'PROD') { var p = D.products.filter(function (x) { return x.item === el.value; })[0]; if (p) { l.rate = p.price; l.taxable = p.taxable; drawLines(); return; } }
            drawTotals();
          });
        });
        qa('[data-del]').forEach(function (b) { b.onclick = function () { lines.splice(Number(b.getAttribute('data-del')), 1); drawHours(); drawLines(); }; });
        drawTotals();
      }
      function drawTotals() {
        var sub = 0, tx = 0;
        lines.forEach(function (l) { var t = r2((Number(l.qty) || 0) * (Number(l.rate) || 0) - (Number(l.discount) || 0)); sub = r2(sub + t); if (l.type === 'PROD' && l.taxable) tx = r2(tx + t); });
        var ex = q('#xexempt').checked;
        var tax = ex ? 0 : r2(tx * (Number(q('#xtax').value) || 0) / 100), dep = r2(Number(q('#xdep').value) || 0);
        autosaveSoon();
        q('#xtot').innerHTML = '<div><span>Subtotal</span><span>' + money(sub) + '</span></div><div><span>Sales tax</span><span>' + (ex ? 'Exempt' : money(tax)) + '</span></div>' + (dep ? '<div><span>Deposit</span><span>-' + money(dep) + '</span></div>' : '') + '<div class="grand"><span>Total</span><span>' + money(sub + tax - dep) + '</span></div>';
      }
      qa('[data-new]').forEach(function (b) { b.onclick = function () { var t = b.getAttribute('data-new'), c = clientOf(); lines.push({ type: t, description: '', qty: t === 'PROD' ? 1 : '', rate: t === 'PROD' ? '' : (c ? c.rate : ''), discount: 0, taxable: t === 'PROD', source: 'manual' }); drawLines(); }; });
      q('#xclient').onchange = function () { lines = lines.filter(function (l) { return l.source !== 'log'; }); applyClient(null); loadHours(); drawLines(); };
      q('#xexempt').onchange = function () { q('#xtax').disabled = q('#xexempt').checked; drawTotals(); };
      // Autosave: every change is kept on the server a moment later, so closing the app never loses work.
      var ready = false, saving = false, asTimer = null;
      function editorState() {
        return { client: q('#xclient').value, number: q('#xnum').value, date: q('#xdate').value, job: q('#xjob').value,
          taxRate: q('#xtax').value, exempt: q('#xexempt').checked, deposit: q('#xdep').value, project: isInv ? '' : q('#xproj').value,
          thru: isInv ? q('#xthru').value : '', draft: q('#xdraft').checked,
          lines: lines.map(function (l) { return { type: l.type, description: l.description, qty: l.qty, rate: l.rate, discount: l.discount, taxable: !!l.taxable, source: l.source, project: l.project, logRate: l.logRate, onInvoice: !!l.onInvoice }; }) };
      }
      // Kept on this device right away, and sent to Google at most one call at a time, 3 seconds after you stop typing.
      var localKey = 'billing.autosave.' + kind + ':' + (ctx.number ? 'edit:' + ctx.number : ctx.fromQuote ? 'from:' + ctx.fromQuote : 'new'), asBusy = false, asAgain = false;
      function autosaveSoon() {
        if (!ready || saving) return;
        try { localStorage.setItem(localKey, JSON.stringify({ ts: Date.now(), at: new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }), state: editorState() })); } catch (e) {}
        clearTimeout(asTimer);
        asTimer = setTimeout(sendAutosave, 3000);
      }
      function sendAutosave() {
        if (saving || !q('#xclient')) return;
        if (asBusy) { asAgain = true; return; }
        asBusy = true;
        call('autosave', { ctx: ctx, state: editorState() }).catch(function () {}).then(function () {
          asBusy = false;
          if (asAgain) { asAgain = false; sendAutosave(); }
        });
      }
      ['#xclient', '#xnum', '#xdate', '#xjob', '#xtax', '#xdep', '#xdraft', '#xexempt'].concat(isInv ? ['#xthru'] : ['#xproj']).forEach(function (id) {
        q(id).addEventListener('input', autosaveSoon); q(id).addEventListener('change', autosaveSoon);
      });
      function restore(saved) {
        var st = saved.state;
        q('#xclient').value = st.client || '';
        if (!doc.isEdit && st.number) q('#xnum').value = st.number;
        if (st.date) q('#xdate').value = st.date;
        q('#xjob').value = st.job || ''; q('#xdep').value = st.deposit || '';
        if (isInv) q('#xthru').value = st.thru || ''; else q('#xproj').value = st.project || '';
        lines = (st.lines || []).map(function (l) { return Object.assign({}, l); });
        applyClient(null);
        q('#xtax').value = st.taxRate; q('#xexempt').checked = !!st.exempt; q('#xtax').disabled = !!st.exempt;
        if (!q('#xdraft').disabled) q('#xdraft').checked = !!st.draft;
        q('#xrestored').innerHTML = '<div class="card" style="background:#e3f3e1">Brought back your unsaved work from ' + esc(saved.at) + '.<div><button class="btn small" id="xover" style="margin-top:8px">Discard it and start over</button></div></div>';
        q('#xover').onclick = function () { ready = false; clearTimeout(asTimer); try { localStorage.removeItem(localKey); } catch (e) {} call('discardAutosave', { ctx: ctx }).then(function () { routes.edit(arg); }).catch(fail); };
      }
      if (isInv) q('#xthru').onchange = loadHours;
      q('#xtax').oninput = drawTotals; q('#xdep').oninput = drawTotals;
      var saveLabel = doc.isEdit ? 'Save changes & make PDF' : 'Save & make PDF';
      function buildPayload() {
        if (!q('#xclient').value) { q('#xmsg').innerHTML = '<div class="err">Pick a client.</div>'; return null; }
        if (!lines.length) { q('#xmsg').innerHTML = '<div class="err">Add at least one line.</div>'; return null; }
        q('#xmsg').innerHTML = '';
        return { kind: kind, isEdit: doc.isEdit, number: doc.isEdit ? doc.number : q('#xnum').value.trim(), numberTyped: !doc.isEdit && q('#xnum').value.trim() !== doc.number,
          client: q('#xclient').value, date: q('#xdate').value, thru: isInv ? q('#xthru').value : '', job: q('#xjob').value, project: isInv ? '' : q('#xproj').value,
          taxRate: (Number(q('#xtax').value) || 0) / 100, taxExempt: q('#xexempt').checked, deposit: Number(q('#xdep').value) || 0, makeDraft: q('#xdraft').checked && !q('#xdraft').disabled, fromQuote: doc.fromQuote,
          lines: lines.map(function (l) { return { type: l.type, description: l.description, qty: l.qty, rate: l.rate, discount: l.discount, taxable: !!l.taxable, source: l.source, project: l.project, logRate: l.logRate, onInvoice: !!l.onInvoice }; }) };
      }
      function closePreview() { var o = q('#pvbg'); if (o) o.remove(); }
      function save() {
        var payload = buildPayload(); if (!payload) return;
        closePreview();
        var b = q('#xsave'); b.disabled = true; b.textContent = 'Saving…';
        saving = true; clearTimeout(asTimer);
        call('save', { doc: payload }).then(function (r) {
          toast((r.kind === 'quote' ? 'Quote ' : 'Invoice ') + r.number + (r.edited ? ' updated' : ' saved') + (r.draftNote ? '. ' + r.draftNote : '') + (r.pdfError ? '. PDF failed: ' + r.pdfError : ''));
          try { localStorage.removeItem(localKey); } catch (e) {}
          location.replace('#' + r.kind + '/' + encodeURIComponent(r.number));
        }).catch(function (e) { saving = false; autosaveSoon(); b.disabled = false; b.textContent = saveLabel; q('#xmsg').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
      }
      function preview() {
        var payload = buildPayload(); if (!payload) return;
        var b = q('#xprev'); b.disabled = true; b.textContent = 'Building preview…';
        call('preview', { doc: payload }).then(function (r) {
          b.disabled = false; b.textContent = 'Preview';
          closePreview();
          var o = document.createElement('div'); o.id = 'pvbg'; o.className = 'pv-bg';
          o.innerHTML = '<div class="pv-bar"><button class="btn small" id="pvback">← Back</button><b style="flex:1">' + (isInv ? 'Invoice' : 'Quote') + ' preview · ' + money(r.total) + '</b><button class="btn small" id="pvx" aria-label="Close preview">✕</button></div>' +
            '<iframe id="pvframe" title="Preview"></iframe>' +
            '<div class="pv-foot"><div class="muted">Nothing is saved yet.' + (r.hours ? ' ' + r.hours + ' Time Log entries will be marked billed when you save.' : '') + '</div><button class="btn primary block" id="pvsave">Looks good: ' + saveLabel.charAt(0).toLowerCase() + saveLabel.slice(1) + '</button></div>';
          document.body.appendChild(o);
          q('#pvframe').srcdoc = r.html;
          // The phone's back button closes the preview instead of leaving the editor.
          history.pushState({ pv: 1 }, '');
          q('#pvback').onclick = q('#pvx').onclick = function () { if (history.state && history.state.pv) history.back(); else closePreview(); };
          q('#pvsave').onclick = save;
        }).catch(function (e) { b.disabled = false; b.textContent = 'Preview'; q('#xmsg').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
      }
      q('#xprev').onclick = preview;
      q('#xsave').onclick = save;
      applyClient(doc.taxRate, true);
      var localSaved = null; try { localSaved = JSON.parse(localStorage.getItem(localKey) || 'null'); } catch (e) {}
      var useLocal = localSaved && localSaved.state && (!D.autosaved || !D.autosaved.state || (localSaved.ts || 0) > (D.autosaved.ts || 0) + 5000);
      if (useLocal) restore(localSaved);
      else if (D.autosaved && D.autosaved.state) restore(D.autosaved);
      drawLines();
      if (isInv && q('#xclient').value) loadHours();
      ready = true;
    }).catch(fail);
  };

  // ---------------------------------------------------------------- More: reports and checks
  routes.more = function (sub) {
    if (sub === 'tax') return routes.tax();
    setTitle('More');
    $view.innerHTML = '<div class="card">' +
      link('#statements', 'Customer statements', 'Open invoices and unbilled work, as a PDF or Gmail draft') +
      link('#tax', 'Sales tax summary', 'By month and quarter, for your Indiana filing') +
      link('#qva', 'Quote vs actual', 'Quoted hours against logged hours, by project') +
      link('#checks', 'Accuracy checks', '$0 rates, duplicates, bad invoice numbers and more') +
      link('#invoices/quotes', 'Quotes', 'Open, accepted and invoiced quotes') + '</div>' +
      '<div class="card"><h2>Reminders</h2><p class="muted" style="margin-top:0">Overdue invoices get a reminder draft in Gmail each morning (at most once a week each). You can also make them now.</p><button class="btn" id="mrem">Draft overdue reminders now</button><div id="mmsg"></div></div>' +
      '<div class="card"><h2>Connection check</h2><p class="muted" style="margin-top:0">If screens are slow or time out, run this and send a screenshot.</p><button class="btn" id="mdiag">Run connection check</button><div id="mdout"></div></div>' +
      '<div class="card"><div class="muted">Signed in as ' + esc(S.email) + '</div><button class="btn block" id="msignout">Sign out</button></div>';
    on('#mrem', function (b) { b.disabled = true; call('remindNow').then(function (r) { q('#mmsg').innerHTML = '<div class="ok">' + (r.drafts.length ? 'Drafts made for ' + r.drafts.map(esc).join(', ') + '. Review them in Gmail.' : 'No overdue invoices need a reminder right now.') + '</div>'; b.disabled = false; }).catch(fail); });
    on('#mdiag', function (b) {
      b.disabled = true; var out = q('#mdout'); out.innerHTML = '<div class="muted">Checking…</div>';
      var res = [], time = function (label, action) {
        var t = Date.now();
        return call(action).then(function (r) { res.push(label + ': ' + ((Date.now() - t) / 1000).toFixed(1) + ' s'); return r; },
          function (e) { res.push(label + ': failed after ' + ((Date.now() - t) / 1000).toFixed(1) + ' s (' + e.message + ')'); });
      };
      time('Reach Google (no sheet)', 'ping').then(function () { return time('Home screen', 'home'); }).then(function () { return time('Customers', 'clients'); })
        .then(function () { return time('Sheet details', 'diag'); }).then(function (d) {
          var html = '<pre style="white-space:pre-wrap;font-size:12px">' + esc(res.join('\n'));
          if (d) {
            html += esc('\n\nOpen sheet ' + d.openMs + ' ms · read Time Log ' + d.timeLogMs + ' ms · read Invoices ' + d.invoicesMs + ' ms\n' +
              d.sheets.map(function (s) { return s.name + ': ' + s.lastRow + ' rows used of ' + s.maxRows + ' × ' + s.maxCols; }).join('\n') +
              '\n\nRecent calls (newest first):\n' + d.log.map(function (l) { return l[0].slice(5, 16).replace('T', ' ') + ' ' + l[1] + ' ' + (l[2] / 1000).toFixed(1) + 's' + (l[3] ? '' : ' ERR'); }).join('\n'));
          }
          out.innerHTML = html + '</pre>'; b.disabled = false;
        });
    });
    on('#msignout', function () { call('signOut').catch(function () {}).then(function () { try { google.accounts.id.disableAutoSelect(); } catch (e) {} signedOut(); }); });
  };
  function link(href, t, sub) { return '<a class="row" href="' + href + '"><div class="main"><div>' + t + '</div><div class="sub">' + sub + '</div></div><div class="amt">›</div></a>'; }
  routes.tax = function (year) {
    year = Number(year) || new Date().getFullYear();
    setTitle('Sales tax ' + year, true); loading();
    call('taxSummary', { year: year }).then(function (t) {
      var rowsHtml = function (list) { return list.map(function (x) { return '<tr><td>' + esc(x.label) + '</td><td class="n">' + x.invoices + '</td><td class="n">' + money(x.sales) + '</td><td class="n">' + money(x.taxable) + '</td><td class="n">' + money(x.tax) + '</td></tr>'; }).join(''); };
      var head = '<tr><th></th><th class="n">#</th><th class="n">Sales</th><th class="n">Taxable</th><th class="n">Tax</th></tr>';
      $view.innerHTML = '<div class="chips">' + [year - 1, year, year + 1].map(function (y) { return '<a class="chip' + (y === year ? ' on' : '') + '" href="#tax/' + y + '">' + y + '</a>'; }).join('') + '</div>' +
        '<div class="card"><h2>By quarter</h2><table class="t">' + head + rowsHtml(t.quarters) + '<tr class="sum"><td>Year</td><td class="n">' + t.total.invoices + '</td><td class="n">' + money(t.total.sales) + '</td><td class="n">' + money(t.total.taxable) + '</td><td class="n">' + money(t.total.tax) + '</td></tr></table></div>' +
        '<div class="card"><h2>By month</h2><table class="t">' + head + rowsHtml(t.months) + '</table><p class="muted">By invoice date, voids left out. Sales are before tax.</p></div>';
    }).catch(fail);
  };
  routes.qva = function () {
    setTitle('Quote vs actual', true); loading();
    call('quoteVsActual').then(function (list) {
      $view.innerHTML = '<div class="card">' + (list.length ? list.map(function (x) {
        var pct = x.pct == null ? '' : x.pct + '%';
        var cls = x.pct == null ? '' : x.pct > 100 ? 'overdue' : x.pct > 85 ? 'Open' : 'Paid';
        return '<a class="row" href="#quote/' + encodeURIComponent(x.quote) + '"><div class="main"><div>' + esc(x.client) + ' · ' + esc(x.project) + '</div><div class="sub">' + esc(x.quote) + ' · quoted ' + x.quotedHours + ' h (' + money(x.quotedEng) + ') · logged ' + x.actualHours + ' h (' + money(x.actualAmount) + ')</div></div><div class="amt"><span class="pill ' + cls + '">' + pct + '</span></div></a>';
      }).join('') : '<div class="muted">No quotes are linked to a project yet. Set the Time Log project when you make a quote.</div>') + '</div>';
    }).catch(fail);
  };
  routes.checks = function () {
    setTitle('Accuracy checks', true); loading();
    call('checks').then(function (list) {
      var groups = {};
      list.forEach(function (x) { (groups[x.kind] = groups[x.kind] || []).push(x); });
      $view.innerHTML = list.length ? Object.keys(groups).map(function (k) {
        return '<div class="card"><h2>' + esc(k) + ' · ' + groups[k].length + '</h2>' + groups[k].map(function (x) { return '<div class="row"><div class="main"><div style="white-space:normal;font-weight:400">' + esc(x.message) + '</div><div class="sub">' + esc(x.where) + '</div></div></div>'; }).join('') + '</div>';
      }).join('') : '<div class="card ok">No problems found.</div>';
    }).catch(fail);
  };

  // ---------------------------------------------------------------- go
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
  if (!S.session || !API) signedOut(); else start();
})();
