/* Ava College – phone app. Talks to the ledger sheet's Apps Script web app (config.js).
 * Everyone: Home, Add (expense + receipt photos), Expenses, Statement, Scholarship pipeline.
 * Nick and Sarah (admins) also: Review queue with suggested splits, Money (529, scholarships, payments,
 * tax benefits), Taxes (AOTC / 529 / Indiana credit by year), Activity log. */
(function () {
  'use strict';
  var API = window.COLLEGE_API, CID = window.COLLEGE_GOOGLE_CLIENT_ID;
  var S = { session: localStorage.getItem('college.session') || '', role: localStorage.getItem('college.role') || '', name: localStorage.getItem('college.name') || '' };
  var $view = document.getElementById('view');
  var cache = {};

  // ---------------------------------------------------------------- helpers
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function money(n) { n = Math.round((Number(n) || 0) * 100) / 100; return (n < 0 ? '-$' : '$') + Math.abs(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function money0(n) { n = Math.round(Number(n) || 0); return (n < 0 ? '-$' : '$') + String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function today() { var d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); }
  function mdy(iso) { if (!iso) return ''; var p = String(iso).split('-'); return p.length === 3 ? Number(p[1]) + '/' + Number(p[2]) + '/' + p[0] : iso; }
  function q(sel, root) { return (root || document).querySelector(sel); }
  function qa(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function toast(msg) { var t = document.getElementById('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { t.hidden = true; }, 3200); }
  function setTitle(t, back) { document.getElementById('title').textContent = t; document.getElementById('back').hidden = !back; }
  function loading() { $view.innerHTML = '<div class="center muted">Loading…</div>'; }
  function admin() { return S.role === 'admin'; }
  function fail(e, where) {
    if (e && e.message === 'SIGNED_OUT') return signedOut();
    (where || $view).insertAdjacentHTML('afterbegin', '<div class="err">' + esc(e && e.message || e) + '</div>');
    if (!where) window.scrollTo(0, 0);
  }
  var LEVEL = { ok: 'OK', error: 'Problem', warn: 'Check', info: 'Note' };
  function pill(status, text) { return '<span class="pill ' + esc(status) + '">' + esc(text || LEVEL[status] || status) + '</span>'; }
  function expPill(e) {
    if (e.status === 'error') return pill('error', 'Problem');
    if (!e.receipts) return pill('warn', 'No receipt');
    if (!e.reviewed) return pill('info', 'To review');
    if (e.status === 'warn') return pill('warn', 'Check');
    return pill('ok', 'Reviewed');
  }
  function checksList(checks) {
    if (!checks || !checks.length) return '';
    return '<ul class="checks">' + checks.map(function (c) { return '<li class="' + esc(c.level) + '">' + esc(c.text) + '</li>'; }).join('') + '</ul>';
  }
  function kv(rows) {
    return '<div class="kv">' + rows.filter(Boolean).map(function (r) { return '<div' + (r[2] ? ' class="tot"' : '') + '><span>' + r[0] + '</span><span>' + r[1] + '</span></div>'; }).join('') + '</div>';
  }
  function opt(v, label, sel) { return '<option value="' + esc(v) + '"' + (String(v) === String(sel) ? ' selected' : '') + '>' + esc(label == null ? v : label) + '</option>'; }

  // Bottom sheet for forms and confirmations.
  function sheet(html) {
    closeSheet();
    var bg = document.createElement('div'); bg.className = 'sheet-bg'; bg.id = 'sheetbg';
    bg.innerHTML = '<div class="sheet">' + html + '</div>';
    bg.addEventListener('click', function (e) { if (e.target === bg) closeSheet(); });
    document.body.appendChild(bg);
    return bg.firstChild;
  }
  function closeSheet() { var b = document.getElementById('sheetbg'); if (b) b.remove(); }
  function confirmBox(title, text, okLabel, danger) {
    return new Promise(function (resolve) {
      var s = sheet('<h3>' + esc(title) + '</h3><p>' + text + '</p><div class="btns"><button class="btn ' + (danger ? 'danger' : 'primary') + '" id="cy">' + esc(okLabel) + '</button><button class="btn" id="cn">Cancel</button></div>');
      q('#cy', s).onclick = function () { closeSheet(); resolve(true); };
      q('#cn', s).onclick = function () { closeSheet(); resolve(false); };
    });
  }

  // ---------------------------------------------------------------- API (same retry rules as Billing and the Hub)
  var READS = /^(home|documents|document|formData|expenses|expense|receipt|statement|pipeline|suggest|funds|taxPlan|activity|ping)$/;
  var BUSY = /too many|simultaneous|rate limit|try again later|timed out|timeout|service unavailable|internal error|server error|temporarily/i;
  function call(action, body) {
    body = body || {}; body.action = action; body.session = S.session;
    var read = READS.test(action);
    if (!read) body.rid = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    var payload = JSON.stringify(body);
    // Uploads are big, so they get one copy and more time; small calls are re-sent if Google is slow to answer.
    var big = payload.length > 200000;
    var START = big ? [0] : read ? [0, 8000, 16000, 26000] : [0, 12000, 24000], DEADLINE = big ? 150000 : 45000;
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
        if (next < START.length) { clearTimeout(timers[next]); timers[next] = setTimeout(launch, 1000); return; }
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
            if (!j) return failed(new Error(read ? 'Google sent back an error page. Tap ⟳ to try again.' : 'Something went wrong. Check before trying again, so nothing is saved twice.'));
            if (!j.ok) {
              if (BUSY.test(j.error || '')) return failed(new Error(j.error));
              hardErr = new Error(j.error || 'Something went wrong.'); return finish(hardErr);
            }
            finish(null, j.result);
          });
        }).catch(function () {
          failed(new Error(read ? 'Could not reach the college sheet on Google. Check your connection, then tap ⟳.'
            : 'The connection dropped. Check before trying again, so nothing is saved twice.'));
        });
      }
      START.forEach(function (ms, k) { if (k) timers[k] = setTimeout(launch, ms); });
      timers.push(setTimeout(function () {
        finish(new Error('The college sheet on Google did not answer.' + (read ? ' Tap ⟳ to try again.' : ' Check before trying again, so nothing is saved twice.')));
      }, DEADLINE));
      launch();
    });
  }

  // ---------------------------------------------------------------- sign-in
  function signedOut() {
    S.session = ''; localStorage.removeItem('college.session');
    document.getElementById('tabs').hidden = true;
    setTitle('Ava College');
    if (!API || !CID) {
      $view.innerHTML = '<div class="card"><h2>Almost ready</h2><p>This app needs the college sheet’s web app address and the Google client ID in <b>config.js</b>.</p></div>';
      return;
    }
    $view.innerHTML = '<div class="signin"><img src="icon-192.png" alt=""><h2>Ava College</h2><p class="muted">Sign in with your Google account.</p><div id="gbtn"></div><div id="sierr"></div></div>';
    function draw() {
      google.accounts.id.initialize({ client_id: CID, auto_select: true, use_fedcm_for_prompt: true, callback: function (r) {
        q('#sierr').innerHTML = '<p class="muted">Signing in…</p>';
        call('signIn', { credential: r.credential }).then(function (s) {
          S.session = s.session; S.role = s.role; S.name = s.name;
          localStorage.setItem('college.session', s.session); localStorage.setItem('college.role', s.role); localStorage.setItem('college.name', s.name);
          start();
        }).catch(function (e) { q('#sierr').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
      } });
      google.accounts.id.renderButton(q('#gbtn'), { theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with' });
      try { google.accounts.id.prompt(); } catch (e) {}
    }
    if (window.google && google.accounts && google.accounts.id) return draw();
    var sc = document.createElement('script'); sc.src = 'https://accounts.google.com/gsi/client'; sc.async = true; sc.onload = draw; document.head.appendChild(sc);
  }
  function signOut() {
    call('signOut').catch(function () {}).then(function () {
      ['session', 'role', 'name'].forEach(function (k) { localStorage.removeItem('college.' + k); });
      try { google.accounts.id.disableAutoSelect(); } catch (e) {}
      location.hash = '#home'; signedOut();
    });
  }

  // ---------------------------------------------------------------- router and tabs
  var routes = {};
  var TABS = {
    admin: [['home', '⌂', 'Home'], ['add', '＋', 'Add'], ['review', '✓', 'Review'], ['money', '$', 'Money'], ['taxes', '%', 'Taxes'], ['more', '≡', 'More']],
    student: [['home', '⌂', 'Home'], ['add', '＋', 'Add'], ['expenses', '🧾', 'Expenses'], ['statement', '📄', 'Statement'], ['pipeline', '🎓', 'Scholarships'], ['documents', '📁', 'Docs']]
  };
  var PARENT = { expense: admin() ? 'review' : 'expenses', edit: 'expenses', expenses: admin() ? 'more' : 'expenses', statement: admin() ? 'more' : 'statement', pipeline: admin() ? 'more' : 'pipeline', activity: 'more', documents: admin() ? 'more' : 'documents' };
  function drawTabs() {
    var nav = document.getElementById('tabs');
    nav.innerHTML = TABS[admin() ? 'admin' : 'student'].map(function (t) {
      return '<a data-tab="' + t[0] + '" href="#' + t[0] + '"><span>' + t[1] + '</span>' + t[2] + (t[0] === 'review' ? '<i class="badge" id="rvbadge" hidden></i>' : '') + '</a>';
    }).join('');
    nav.hidden = false;
  }
  function setBadge(n) { var b = document.getElementById('rvbadge'); if (b) { b.textContent = n; b.hidden = !n; } }
  function route() {
    var h = (location.hash || '#home').slice(1).split('/');
    var name = h[0] || 'home', arg = decodeURIComponent(h.slice(1).join('/'));
    PARENT.expense = admin() ? 'review' : 'expenses'; PARENT.expenses = admin() ? 'more' : 'expenses';
    PARENT.statement = admin() ? 'more' : 'statement'; PARENT.pipeline = admin() ? 'more' : 'pipeline'; PARENT.documents = admin() ? 'more' : 'documents';
    qa('#tabs a').forEach(function (a) { a.classList.toggle('on', a.getAttribute('data-tab') === (PARENT[name] || name)); });
    closeSheet();
    window.scrollTo(0, 0);
    (routes[name] || routes.home)(arg);
  }
  window.addEventListener('hashchange', route);
  document.addEventListener('focusin', function (e) {
    var el = e.target;
    if (el && el.tagName === 'INPUT' && (el.type === 'number' || el.inputMode === 'decimal') && !el.readOnly) setTimeout(function () { try { el.select(); } catch (x) {} }, 0);
  });
  document.getElementById('back').onclick = function () { history.length > 1 ? history.back() : (location.hash = '#home'); };
  document.getElementById('refresh').onclick = function () { cache = {}; route(); };

  function start() {
    drawTabs();
    var go = new URLSearchParams(location.search).get('go');
    if (go) history.replaceState(null, '', location.pathname + '#' + go);
    route();
  }

  // ---------------------------------------------------------------- Home
  // Ava's balance at the top of Home and Statement. Nick sees what she owes now; Ava sees the
  // estimate after the tax credit that's on its way, in calm words (it's a running record, not a bill).
  function nicksIndiana(t) { t = String(t || ''); return /indiana/i.test(t) && !/\bava/i.test(t); }
  function balanceHero(b, adminLabel) {
    var pend = b.pendingCredits > 0;
    if (adminLabel) return '<div class="hero"><small>' + adminLabel + '</small><b>' + money(b.owed) + '</b>' +
      (pend ? '<div class="muted" style="color:#d1d5db;font-size:13px">About ' + money(b.estimated) + ' after ' + money(b.pendingCredits) + ' in credits passed to her</div>' : '');
    return '<div class="hero"><small>Your college balance' + (pend ? ' (estimated)' : '') + '</small><b>' + money(pend ? b.estimated : b.owed) + '</b>';
  }
  function pendingRows(b) {
    if (!(b.pendingCredits > 0)) return '';
    return '<div><span>' + (admin() ? 'Credits passed to her after taxes are filed' : 'Tax savings Dad is passing along (after taxes are filed)') + '</span><span>−' + money(b.pendingCredits) + '</span></div>' +
      '<div><b>Estimated</b><b>' + money(b.estimated) + '</b></div>';
  }
  function calmNote() {
    return admin() ? '' : '<div class="muted" style="color:#d1d5db;font-size:12px;margin-top:8px">This is a running record of what college costs, not a bill, so nothing is a surprise later.</div>';
  }

  routes.home = function () {
    setTitle(admin() ? 'Ava College' : 'Hi ' + (S.name || 'Ava')); loading();
    call('home').then(function (h) {
      var b = h.balance, html = '';
      if (admin()) setBadge(h.alerts.toReview);
      html += balanceHero(b, admin() ? 'Ava owes' : null) + '<div class="split">' +
        '<div><span>College charges</span><span>' + money(b.charges) + '</span></div>' +
        '<div><span>Paid by the 529</span><span>−' + money(b.by529) + '</span></div>' +
        '<div><span>Paid by scholarships</span><span>−' + money(b.bySch) + '</span></div>' +
        (b.taxCredits ? '<div><span>' + (admin() ? 'Tax credits passed to her' : 'Tax savings Dad passed along') + '</span><span>−' + money(b.taxCredits) + '</span></div>' : '') +
        (b.forgiven ? '<div><span>Forgiven</span><span>−' + money(b.forgiven) + '</span></div>' : '') +
        (b.payments ? '<div><span>' + (admin() ? 'Ava’s' : 'Your') + ' payments</span><span>−' + money(b.payments) + '</span></div>' : '') +
        (b.chargeBacks ? '<div><span>' + (admin() ? 'Charge backs' : 'Added to your ledger') + '</span><span>+' + money(b.chargeBacks) + '</span></div>' : '') +
        pendingRows(b) + '</div>' + calmNote() + (b.unreviewedCount ? '<div class="muted" style="color:#d1d5db;font-size:12px;margin-top:6px">' + b.unreviewedCount + ' expense' + (b.unreviewedCount === 1 ? '' : 's') + ' (' + money(b.unreviewed) + ') not reviewed yet, so they count fully for now.</div>' : '') + '</div>';
      html += '<div class="btns" style="margin:0 0 12px"><a class="btn primary" href="#add">＋ Log an expense</a>' + (admin() ? '<a class="btn" href="#review">Review (' + h.alerts.toReview + ')</a>' : '<a class="btn" href="#statement">Statement</a>') + '</div>';
      if (h.missing.length) html += '<a class="banner" href="#expenses/noreceipt">📎 ' + h.missing.length + ' expense' + (h.missing.length === 1 ? ' needs' : 's need') + ' a receipt</a>';
      if (h.unsigned.length && !admin()) html += '<a class="banner" href="#statement">📄 Please review and sign your ' + esc(h.unsigned[0]) + ' statement</a>';
      if (admin() && h.alerts.errors) html += '<a class="banner" href="#expenses/problems" style="background:#fde2e1;color:#7f1d1d">❌ ' + h.alerts.errors + ' problem' + (h.alerts.errors === 1 ? '' : 's') + ' to fix</a>';
      if (admin()) {
        var a = h.account, y = h.year;
        html += '<div class="tiles">' + tile('529 balance', money0(a.current), '#money/529') + tile('529 not matched', money0(a.unmatched), '#money/529', a.unmatched > 0) +
          tile('Scholarships left', money0(h.scholarships.remaining), '#money/scholarships') + tile('Est. AOTC ' + (y ? y.year : ''), y && y.aotc != null ? money0(y.aotc) : 'enter income', '#taxes') + '</div>';
        if (y && y.checks.length) html += '<div class="card"><h2>' + y.year + ' tax checks</h2>' + checksList(y.checks) + '</div>';
      }
      if (h.termRow) {
        var t = h.termRow;
        html += '<div class="card"><h2>' + esc(t.term) + '</h2>' + kv([['Charges', money(t.charges)], ['Paid by the 529', money(t.by529)], ['Paid by scholarships', money(t.bySch)], ['Covered by Dad', money(t.oop), true]]) + '</div>';
      }
      html += docsCard(h.documents || []);
      html += '<div class="card"><h2>Recent expenses</h2>' + (h.recent.length ? h.recent.map(expRow).join('') : '<div class="muted">Nothing logged yet. Tap “Log an expense” to add the first one.</div>') +
        '<a class="btn small" href="#expenses" style="margin-top:8px">See all</a></div>';
      html += '<div class="muted center" style="padding:4px">As of ' + esc(h.asOf) + ' · ' + esc(S.name) + ' · <a href="#" id="so">Sign out</a></div>';
      $view.innerHTML = html;
      q('#so').onclick = function (e) { e.preventDefault(); signOut(); };
      wireDocs(h.documents || [], [], function () { routes.home(); });
    }).catch(function (e) { fail(e); });
  };

  // ---------------------------------------------------------------- Documents: transcripts, report cards, leases, insurance…
  function fileSize(n) { n = Number(n) || 0; return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
  function docIcon(d) { return /^image\//.test(d.type) ? '🖼️' : /pdf/.test(d.type) ? '📄' : '📎'; }
  function docRow(d, tools) {
    return '<div class="row"><a class="main" href="#" data-doc="' + esc(d.id) + '" style="text-decoration:none;color:inherit"><div>' + docIcon(d) + ' ' + esc(d.name) + '</div>' +
      '<div class="sub">' + esc(fileSize(d.size)) + (d.updated ? ' · added ' + esc(mdy(d.updated)) : '') + (d.addedBy ? ' by ' + esc(d.addedBy) : '') + '</div></a>' +
      '<div class="amt"><a class="btn small" href="#" data-doc="' + esc(d.id) + '" aria-label="Download">⬇</a>' +
      (tools && admin() ? ' <a class="btn small" href="#" data-editdoc="' + esc(d.id) + '" aria-label="Edit">✎</a>' : '') + '</div></div>';
  }
  /** Home: the three newest documents and a link to all of them. */
  function docsCard(docs) {
    return '<div class="card" id="docs"><h2>Documents</h2>' + (docs.length ? docs.slice(0, 3).map(function (d) { return docRow(d, false); }).join('') :
      '<div class="muted">Keep transcripts, report cards, leases and insurance papers here.</div>') +
      '<div class="btns" style="margin:8px 0 0"><a class="btn small" href="#documents">📁 All documents' + (docs.length ? ' (' + docs.length + ')' : '') + '</a>' +
      '<a class="btn small" href="#documents/add">＋ Add</a></div></div>';
  }
  function saveBlob(name, type, b64) {
    var bytes = atob(b64), arr = new Uint8Array(bytes.length);
    for (var i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
    var url = URL.createObjectURL(new Blob([arr], { type: type })), a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }
  function wireDocs(docs, types, reload) {
    qa('[data-doc]').forEach(function (b) {
      b.onclick = function (e) {
        e.preventDefault();
        if (b.busy) return; b.busy = true; toast('Downloading…');
        call('document', { id: b.getAttribute('data-doc') }).then(function (r) {
          b.busy = false;
          if (r.tooBig) { location.href = r.url; return; }
          saveBlob(r.name, r.type, r.data);
        }).catch(function (x) { b.busy = false; fail(x); });
      };
    });
    qa('[data-editdoc]').forEach(function (b) {
      b.onclick = function (e) {
        e.preventDefault();
        var d = docs.filter(function (x) { return x.id === b.getAttribute('data-editdoc'); })[0];
        if (d) editDoc(d, types, reload);
      };
    });
  }
  function typeSelect(id, types, sel) { return '<select id="' + id + '">' + types.map(function (t) { return opt(t, t, sel); }).join('') + '</select>'; }
  function addDoc(types, preset, reload) {
    var files = [];
    var s = sheet('<h3>Add a document</h3><label>Type</label>' + typeSelect('dtype', types, preset || types[0]) +
      '<label>Name (optional)</label><input id="dname" placeholder="Fall 2026 lease, Renters insurance policy…">' +
      '<label class="drop">📎 Choose a file or take a photo<br><span class="muted" style="font-weight:400;font-size:13px">PDF, photo, Word… up to 20 MB</span><input type="file" id="dfile"></label><div class="help" id="dpicked"></div>' +
      '<div class="btns"><button class="btn primary" id="dsave">Save</button><button class="btn" id="dcancel">Cancel</button></div>');
    q('#dfile', s).onchange = function () { files = Array.prototype.slice.call(this.files, 0, 1); q('#dpicked', s).textContent = files[0] ? files[0].name : ''; };
    q('#dcancel', s).onclick = closeSheet;
    q('#dsave', s).onclick = function () {
      if (!files.length) { toast('Choose a file first'); return; }
      var btn = this; btn.disabled = true; btn.textContent = 'Saving…';
      var f = files[0];
      (/^image\//.test(f.type) ? prepFile(f) : readAsBase64(f).then(function (data) { return { name: f.name, type: f.type || 'application/octet-stream', data: data }; }))
        .then(function (file) { return call('addDocument', { title: q('#dname', s).value, category: q('#dtype', s).value, file: file }); })
        .then(function (r) { closeSheet(); toast('Saved ' + r.name); reload(); })
        .catch(function (x) { btn.disabled = false; btn.textContent = 'Save'; fail(x, s); });
    };
  }
  function editDoc(d, types, reload) {
    var s = sheet('<h3>Edit document</h3><label>Name</label><input id="ename" value="' + esc(d.name.replace(/\.[A-Za-z0-9]{2,5}$/, '')) + '">' +
      '<label>Type</label>' + typeSelect('etype', types, d.category) +
      '<div class="btns"><button class="btn primary" id="esave">Save</button><button class="btn danger" id="edel">Remove</button><button class="btn" id="ecancel">Cancel</button></div>');
    q('#ecancel', s).onclick = closeSheet;
    q('#esave', s).onclick = function () {
      this.disabled = true;
      call('updateDocument', { id: d.id, title: q('#ename', s).value, category: q('#etype', s).value })
        .then(function () { closeSheet(); toast('Saved'); reload(); }).catch(function (x) { fail(x, s); });
    };
    q('#edel', s).onclick = function () {
      confirmBox('Remove document?', esc(d.name) + ' goes to the Drive trash (you can get it back for 30 days).', 'Remove', true).then(function (ok) {
        if (!ok) return;
        call('deleteDocument', { id: d.id }).then(function () { toast('Removed'); reload(); }).catch(function (x) { fail(x); });
      });
    };
  }
  routes.documents = function (arg) {
    setTitle('Documents', admin()); loading();
    var reload = function () { routes.documents(); };
    call('documents').then(function (r) {
      var docs = r.documents, types = r.types.slice();
      docs.forEach(function (d) { if (types.indexOf(d.category) < 0) types.push(d.category); });
      var html = '<div class="btns" style="margin:0 0 12px"><button class="btn primary" id="adddoc">＋ Add a document</button></div>';
      if (docs.length > 6) html += '<input id="dsearch" placeholder="Search documents" style="margin-bottom:12px">';
      html += types.map(function (t) {
        var list = docs.filter(function (d) { return d.category === t; });
        if (!list.length) return '';
        return '<div class="card" data-type="' + esc(t) + '"><h2>' + esc(t) + ' <span class="muted">(' + list.length + ')</span></h2>' + list.map(function (d) { return docRow(d, true); }).join('') + '</div>';
      }).join('') || '<div class="card muted">Nothing here yet. Add transcripts, report cards, leases, insurance cards and policies, and anything else worth keeping.</div>';
      if (admin()) html += '<div class="muted center" style="padding:4px">Types come from the Lists sheet (Document types). Files are in Ava College Receipts › Documents in Drive.</div>';
      $view.innerHTML = html;
      q('#adddoc').onclick = function () { addDoc(r.types, '', reload); };
      var search = q('#dsearch');
      if (search) search.oninput = function () {
        var v = search.value.trim().toLowerCase();
        qa('.card[data-type] .row').forEach(function (row) { row.style.display = !v || row.textContent.toLowerCase().indexOf(v) >= 0 ? '' : 'none'; });
      };
      wireDocs(docs, types, reload);
      if (arg === 'add') { history.replaceState(null, '', '#documents'); addDoc(r.types, '', reload); }
    }).catch(function (e) { fail(e); });
  };

  function tile(label, value, href, warn) { return '<a class="tile' + (warn ? ' warn' : '') + '" href="' + href + '" style="text-decoration:none;color:inherit"><b>' + value + '</b><small>' + label + '</small></a>'; }
  function expRow(e) {
    return '<a class="row" href="#expense/' + encodeURIComponent(e.id) + '"><div class="main"><div>' + esc(e.vendor) + '</div><div class="sub">' + mdy(e.date) + ' · ' + esc(e.category) + (e.receipts ? ' · 📎' : '') + '</div></div>' +
      '<div class="amt">' + money(e.amount) + '<div>' + expPill(e) + '</div></div></a>';
  }

  // ---------------------------------------------------------------- receipts: pick, shrink, send
  var MAX_SIDE = 2000;
  function readAsBase64(blob) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(String(r.result).split(',')[1] || ''); };
      r.onerror = function () { rej(new Error('Could not read that file.')); };
      r.readAsDataURL(blob);
    });
  }
  /** Photos are shrunk to a sharp but small JPEG (a phone photo goes from ~4 MB to ~400 KB). PDFs go as they are. */
  function prepFile(file) {
    var name = file.name || 'receipt';
    if (!/^image\//.test(file.type) || /gif|svg/.test(file.type)) return readAsBase64(file).then(function (d) { return { name: name, type: file.type || 'application/octet-stream', data: d }; });
    return new Promise(function (res) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var k = Math.min(1, MAX_SIDE / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        res({ name: name.replace(/\.\w+$/, '') + '.jpg', type: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.82).split(',')[1] });
      };
      img.onerror = function () { URL.revokeObjectURL(url); readAsBase64(file).then(function (d) { res({ name: name, type: file.type, data: d }); }); };
      img.src = url;
    });
  }
  function picker(id, files) {
    var html = '<label class="drop">📷 Take a photo or choose a receipt<br><span class="muted" style="font-weight:400;font-size:13px">Photos or PDFs. You can add more than one.</span>' +
      '<input type="file" id="' + id + '" accept="image/*,application/pdf" multiple></label><div class="thumbs" id="' + id + '-th"></div>';
    setTimeout(function () {
      var input = q('#' + id);
      if (!input) return;
      input.onchange = function () { Array.prototype.forEach.call(input.files, function (f) { files.push(f); }); input.value = ''; draw(); };
      function draw() {
        q('#' + id + '-th').innerHTML = files.map(function (f, i) {
          var inner = /^image\//.test(f.type) ? '<img src="' + URL.createObjectURL(f) + '" alt="">' : esc(f.name || 'file');
          return '<div class="th">' + inner + '<button data-i="' + i + '" aria-label="Remove">×</button></div>';
        }).join('');
        qa('#' + id + '-th button').forEach(function (b) { b.onclick = function () { files.splice(Number(b.getAttribute('data-i')), 1); draw(); }; });
      }
    }, 0);
    return html;
  }

  // ---------------------------------------------------------------- Add / edit an expense
  function formData() {
    if (cache.form) return Promise.resolve(cache.form);
    return call('formData').then(function (d) { cache.form = d; return d; });
  }
  function termFor(date, terms) {
    for (var i = 0; i < terms.length; i++) if (date >= terms[i].start && date <= terms[i].end) return terms[i].name;
    return '';
  }
  function expenseFields(d, e) {
    var catHelp = {}; d.cats.forEach(function (c) { catHelp[c.name] = c.help; });
    var html = '<div class="two"><div><label>Date of the charge</label><input type="date" id="f-date" value="' + esc(e.date || d.today) + '"></div>' +
      '<div><label>Amount</label><input id="f-amount" inputmode="decimal" placeholder="0.00" value="' + esc(e.amount || '') + '"></div></div>' +
      '<label>Who was paid (vendor)</label><input id="f-vendor" list="vendors" autocomplete="off" value="' + esc(e.vendor || '') + '" placeholder="Purdue Bursar, Amazon, Chipotle…">' +
      '<datalist id="vendors">' + d.vendors.map(function (v) { return '<option value="' + esc(v) + '">'; }).join('') + '</datalist>' +
      '<label>Category</label><select id="f-cat"><option value="">Pick one…</option>' + d.cats.map(function (c) { return opt(c.name, c.name, e.category); }).join('') + '</select><div class="help" id="f-cathelp">' + esc(catHelp[e.category] || '') + '</div>' +
      '<label>What it was for</label><input id="f-desc" value="' + esc(e.desc || '') + '" placeholder="Calc 2 textbook, fall parking pass…">' +
      '<label>Term</label><select id="f-term"><option value="">(none)</option>' + d.terms.map(function (t) { return opt(t.name, t.name, e.term); }).join('') + '</select>';
    setTimeout(function () {
      var dt = q('#f-date'), tm = q('#f-term'), cat = q('#f-cat'), touched = !!e.term;
      if (!dt) return;
      if (!e.term) tm.value = termFor(dt.value, d.terms);
      tm.onchange = function () { touched = true; };
      dt.onchange = function () { if (!touched) tm.value = termFor(dt.value, d.terms); };
      cat.onchange = function () { q('#f-cathelp').textContent = catHelp[cat.value] || ''; };
    }, 0);
    return html;
  }
  function readExpenseFields() {
    return { date: q('#f-date').value, amount: q('#f-amount').value.replace(/[$,\s]/g, ''), vendor: q('#f-vendor').value.trim(),
      category: q('#f-cat').value, desc: q('#f-desc').value.trim(), term: q('#f-term').value };
  }

  routes.add = function () {
    setTitle('Log an expense'); loading();
    formData().then(function (d) {
      var files = [];
      $view.innerHTML = '<div class="card"><div id="amsg"></div>' + picker('rcpt', files) + expenseFields(d, {}) +
        '<button class="btn primary block" id="asave">Save expense</button></div>' +
        '<p class="muted" style="font-size:13px;padding:0 4px">Log every college charge on Dad’s card here, like an expense report. Nick sorts out the 529, scholarships and taxes.</p>';
      var noReceiptOk = false;
      q('#asave').onclick = function () { save(false); };
      function save(forceDup) {
        var btn = q('#asave'), x = readExpenseFields();
        q('#amsg').innerHTML = '';
        if (!x.amount || !x.vendor || !x.category) { q('#amsg').innerHTML = '<div class="err">Fill in the amount, vendor and category.</div>'; return; }
        if (!files.length && !noReceiptOk) {
          confirmBox('No receipt?', 'You can add the receipt later from the expense. Save without one for now?', 'Save without receipt')
            .then(function (ok) { if (ok) { noReceiptOk = true; save(forceDup); } });
          return;
        }
        btn.disabled = true; btn.textContent = files.length ? 'Uploading receipt…' : 'Saving…';
        var reset = function () { btn.disabled = false; btn.textContent = 'Save expense'; };
        Promise.all(files.map(prepFile)).then(function (prepared) {
          return call('addExpense', { expense: x, files: prepared, force: !!forceDup });
        }).then(function (r) {
          reset();
          if (r.duplicate) {
            var dup = r.duplicate;
            return confirmBox('Already logged?', 'There’s already ' + esc(dup.vendor) + ' for ' + money(dup.amount) + ' on ' + mdy(dup.date) + ' (' + esc(dup.id) + '). Save this one too?', 'Save anyway')
              .then(function (ok) { if (ok) save(true); });
          }
          cache.form = null;
          toast('Saved ' + r.id + (r.receipts ? ' with ' + r.receipts + ' receipt' + (r.receipts === 1 ? '' : 's') : ''));
          location.hash = '#expense/' + r.id;
        }).catch(function (e) { reset(); fail(e, q('#amsg')); });
      }
    }).catch(function (e) { fail(e); });
  };

  routes.edit = function (id) {
    setTitle('Edit ' + id, true); loading();
    Promise.all([formData(), call('expense', { id: id })]).then(function (r) {
      var d = r[0], e = r[1].expense;
      $view.innerHTML = '<div class="card"><div id="emsg"></div>' + expenseFields(d, e) + '<button class="btn primary block" id="esave">Save changes</button></div>';
      q('#esave').onclick = function () {
        var b = this; b.disabled = true;
        call('updateExpense', { id: id, expense: readExpenseFields() }).then(function () { cache.form = null; toast('Saved'); location.hash = '#expense/' + id; })
          .catch(function (err) { b.disabled = false; fail(err, q('#emsg')); });
      };
    }).catch(function (e) { fail(e); });
  };

  // ---------------------------------------------------------------- One expense (and the admin review panel)
  routes.expense = function (id) {
    setTitle(id, true); loading();
    var need = [call('expense', { id: id })];
    if (admin()) need.push(formData());
    Promise.all(need).then(function (r) {
      var x = r[0], e = x.expense, d = r[1];
      var html = '<div class="card"><div style="display:flex;justify-content:space-between;align-items:start"><div><div style="font-size:18px;font-weight:700">' + esc(e.vendor) + '</div>' +
        '<div class="muted">' + mdy(e.date) + ' · ' + esc(e.term || 'no term') + '</div></div><div style="text-align:right"><div style="font-size:20px;font-weight:700">' + money(e.amount) + '</div>' + expPill(e) + '</div></div>' +
        kv([['Category', esc(e.category)], e.desc ? ['For', esc(e.desc)] : null, ['Logged by', esc(e.loggedBy) + (e.loggedAt ? ' · ' + esc(e.loggedAt) : '')],
          e.reviewed ? ['Reviewed', esc(e.reviewedBy) + ' · ' + esc(e.reviewedAt)] : null,
          e.wamt ? ['Paid by the 529', money(e.wamt) + ' (' + esc(e.wid) + ')'] : null, e.samt ? ['Paid by scholarship' + ((e.parts || []).length > 1 ? 's' : ''), money(e.samt) + ' (' + ((e.parts || []).length > 1 ?
            e.parts.map(function (p) { return esc(p.sid) + ' ' + money(p.amount); }).join(' + ') : esc(e.sid)) + ')'] : null,
          ['Covered by Dad', money(e.oop), true], e.notes ? ['Nick’s note', esc(e.notes)] : null]) +
        checksList(e.checks.filter(function (c) { return admin() || c.text !== 'Waiting for review'; })) +
        (x.canEdit ? '<div class="btns"><a class="btn small" href="#edit/' + encodeURIComponent(id) + '">Edit</a><button class="btn small danger" id="del">Delete</button></div>' : '') + '</div>';
      html += '<div class="card"><h2>Receipt' + (e.receipts > 1 ? 's' : '') + '</h2><div id="rview">' + (e.receipts ? '<div class="muted">Loading receipt…</div>' : '<div class="muted">No receipt yet.</div>') + '</div>' +
        '<div id="rmsg"></div>' + picker('more', addFiles) + '<button class="btn block" id="radd" hidden>Upload</button></div>';
      if (admin()) html += reviewPanel(e, x.suggestion, d);
      $view.innerHTML = html;
      if (e.receipts) showReceipt(id, 0, e.receipts);
      var radd = q('#radd');
      var poll = setInterval(function () { if (!document.body.contains(radd)) return clearInterval(poll); radd.hidden = !addFiles.length; }, 300);
      radd.onclick = function () {
        radd.disabled = true; radd.textContent = 'Uploading…';
        Promise.all(addFiles.map(prepFile)).then(function (p) { return call('addReceipt', { id: id, files: p }); })
          .then(function () { addFiles.length = 0; toast('Receipt added'); route(); })
          .catch(function (err) { radd.disabled = false; radd.textContent = 'Upload'; fail(err, q('#rmsg')); });
      };
      var del = q('#del');
      if (del) del.onclick = function () {
        confirmBox('Delete ' + id + '?', esc(e.vendor) + ' for ' + money(e.amount) + '. Its receipt goes to the Drive trash.', 'Delete', true).then(function (ok) {
          if (!ok) return;
          call('deleteExpense', { id: id }).then(function () { cache.form = null; toast('Deleted ' + id); location.hash = admin() ? '#review' : '#expenses'; }).catch(function (err) { fail(err); });
        });
      };
      if (admin()) wireReview(e, x.suggestion, d);
    }).catch(function (err) { fail(err); });
    var addFiles = [];
  };

  function showReceipt(id, n, count) {
    var box = q('#rview');
    call('receipt', { id: id, n: n }).then(function (r) {
      if (!document.body.contains(box)) return;
      var nav = count > 1 ? '<div class="btns" style="margin:0 0 8px">' + Array.apply(null, Array(count)).map(function (_, i) {
        return '<button class="btn small' + (i === n ? ' primary' : '') + '" data-n="' + i + '">' + (i + 1) + '</button>';
      }).join('') + '</div>' : '';
      if (r.tooBig) { box.innerHTML = nav + '<a class="btn" href="' + esc(r.url) + '" target="_blank">Open in Drive</a>'; }
      else {
        var bytes = atob(r.data), arr = new Uint8Array(bytes.length);
        for (var i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
        var url = URL.createObjectURL(new Blob([arr], { type: r.type }));
        box.innerHTML = nav + (/^image\//.test(r.type) ? '<a href="' + url + '" target="_blank"><img class="receipt-img" src="' + url + '" alt="Receipt"></a>' :
          '<a class="btn" href="' + url + '" target="_blank">Open ' + esc(r.name) + '</a>') + '<div class="help">' + esc(r.name) + '</div>';
      }
      qa('[data-n]', box).forEach(function (b) { b.onclick = function () { box.innerHTML = '<div class="muted">Loading…</div>'; showReceipt(id, Number(b.getAttribute('data-n')), count); }; });
    }).catch(function (err) { box.innerHTML = ''; fail(err, box); });
  }

  function ynButtons(id, val) {
    return '<div class="yn" id="' + id + '">' + ['Y', 'N'].map(function (v) { return '<button type="button" class="btn small' + (val === v ? ' on' : '') + '" data-v="' + v + '">' + (v === 'Y' ? 'Yes' : 'No') + '</button>'; }).join('') + '</div>';
  }
  function reviewPanel(e, sg, d) {
    var w = d.withdrawals.filter(function (x) { return x.unmatched > 0.005 || x.id === e.wid; });
    var picked = e.sids || [];
    var s = d.scholarships.filter(function (x) { return x.remaining > 0.005 || picked.indexOf(x.id) >= 0; });
    return '<div class="card"><h2>' + (e.reviewed ? 'Split (reviewed)' : 'Review') + '</h2><div id="rvmsg"></div>' +
      (sg && sg.why.length ? '<div class="why"><b>Suggested</b>' + sg.why.map(function (t) { return '<div>• ' + esc(t) + '</div>'; }).join('') + '<button class="btn small" id="usesg" style="margin-top:6px">Use the suggestion</button></div>' : '') +
      '<div class="two"><div><label>529 qualified?</label>' + ynButtons('rv-q', e.qualified) + '</div><div><label>Counts for AOTC?</label>' + ynButtons('rv-a', e.aotc) + '</div></div>' +
      '<label>Paid with</label><select id="rv-paid">' + d.paidBy.map(function (p) { return opt(p, p, e.paidBy || d.defaultPaidBy); }).join('') + '</select>' +
      '<label>529 withdrawal</label><div class="two"><div><select id="rv-wid"><option value="">None</option>' + w.map(function (x) {
        return opt(x.id, x.id + ' · ' + mdy(x.date) + ' · ' + money(x.unmatched) + ' left', e.wid); }).join('') + '</select></div>' +
      '<div><input id="rv-wamt" inputmode="decimal" placeholder="529 amount" value="' + (e.wamt || '') + '"></div></div>' +
      '<label>Scholarships (tick all that paid it)</label><div id="rv-schs">' + (s.length ? s.map(function (x) {
        return '<label class="check"><input type="checkbox" class="rv-sch" value="' + esc(x.id) + '"' + (picked.indexOf(x.id) >= 0 ? ' checked' : '') + '> ' +
          esc(x.name) + ' <span class="muted">· ' + money(x.remaining) + ' left' + (x.restricted === 'Y' ? ' (restricted)' : '') + '</span></label>'; }).join('') :
        '<div class="muted">No scholarship money left.</div>') + '</div>' +
      '<input id="rv-samt" inputmode="decimal" placeholder="Scholarship amount (all ticked together)" value="' + (e.samt || '') + '">' +
      '<div class="help" id="rv-left"></div>' +
      '<label>Note (Ava sees it)</label><input id="rv-notes" value="' + esc(e.notes || '') + '">' +
      '<div class="btns"><button class="btn primary" id="rv-save">' + (e.reviewed ? 'Save' : 'Mark reviewed') + '</button>' + (!e.reviewed ? '<button class="btn" id="rv-next">Reviewed, next ›</button>' : '') + '</div>' +
      '<p class="help">Hint: the 529 and scholarships can only pay up to the expense. The rest is what Dad covers and Ava repays.</p></div>';
  }
  function wireReview(e, sg, d) {
    var get = function (id) { var on = q('#' + id + ' .on'); return on ? on.getAttribute('data-v') : ''; };
    qa('.yn').forEach(function (g) { qa('button', g).forEach(function (b) { b.onclick = function () { qa('button', g).forEach(function (x) { x.classList.remove('on'); }); b.classList.add('on'); }; }); });
    function setYN(id, v) { qa('#' + id + ' button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-v') === v); }); }
    function left() {
      var l = e.amount - (Number(q('#rv-wamt').value) || 0) - (Number(q('#rv-samt').value) || 0);
      q('#rv-left').textContent = 'Dad covers ' + money(l) + (l < -0.005 ? ' — too much applied' : '');
    }
    q('#rv-wamt').oninput = left; q('#rv-samt').oninput = left; left();
    var sch = function () { return qa('.rv-sch').filter(function (b) { return b.checked; }).map(function (b) { return b.value; }); };
    var setSch = function (ids) { qa('.rv-sch').forEach(function (b) { b.checked = ids.indexOf(b.value) >= 0; }); };
    // Ticking scholarships fills the amount with what they have left (this expense's own share counted back in).
    var typed = !!e.samt;
    q('#rv-samt').addEventListener('input', function () { typed = true; });
    qa('.rv-sch').forEach(function (b) {
      b.onchange = function () {
        if (typed) return;
        var ids = sch(), have = 0;
        d.scholarships.forEach(function (x) {
          if (ids.indexOf(x.id) < 0) return;
          have += x.remaining + (e.parts || []).filter(function (p) { return p.sid === x.id; }).reduce(function (t, p) { return t + p.amount; }, 0);
        });
        var room = e.amount - (Number(q('#rv-wamt').value) || 0);
        q('#rv-samt').value = ids.length ? Math.round(Math.min(have, room) * 100) / 100 : '';
        left();
      };
    });
    if (!e.reviewed && !e.qualified && sg) { setYN('rv-q', sg.qualified); setYN('rv-a', sg.aotc); }
    var use = q('#usesg');
    if (use) use.onclick = function () {
      setYN('rv-q', sg.qualified); setYN('rv-a', sg.aotc);
      q('#rv-paid').value = sg.paidBy; q('#rv-wid').value = sg.wid; q('#rv-wamt').value = sg.wamt || ''; setSch(sg.sid ? [sg.sid] : []); q('#rv-samt').value = sg.samt || '';
      left();
    };
    function save(next) {
      var split = { qualified: get('rv-q'), aotc: get('rv-a'), paidBy: q('#rv-paid').value, wid: q('#rv-wid').value, wamt: q('#rv-wamt').value || 0,
        sids: sch(), samt: q('#rv-samt').value || 0, notes: q('#rv-notes').value };
      qa('#rv-save, #rv-next').forEach(function (b) { b.disabled = true; });
      call('review', { id: e.id, split: split }).then(function () {
        cache.form = null; toast(e.id + ' saved');
        if (!next) return route();
        return call('expenses', { filter: 'review', limit: 1 }).then(function (r) { location.hash = r.expenses.length ? '#expense/' + r.expenses[0].id : '#review'; });
      }).catch(function (err) { qa('#rv-save, #rv-next').forEach(function (b) { b.disabled = false; }); fail(err, q('#rvmsg')); });
    }
    q('#rv-save').onclick = function () { save(false); };
    var nx = q('#rv-next'); if (nx) nx.onclick = function () { save(true); };
  }

  // ---------------------------------------------------------------- Expense lists
  var FILTERS = [['all', 'All'], ['review', 'To review'], ['problems', 'Problems'], ['noreceipt', 'No receipt']];
  routes.expenses = function (f) {
    f = f || 'all';
    setTitle('Expenses', admin()); loading();
    Promise.all([call('expenses', { filter: f }), formData()]).then(function (r) {
      var x = r[0], d = r[1];
      var chips = FILTERS.map(function (c) { return '<a class="chip' + (f === c[0] ? ' on' : '') + '" href="#expenses/' + c[0] + '">' + c[1] + '</a>'; }).join('') +
        d.terms.map(function (t) { var k = 'term:' + t.name; return '<a class="chip' + (f === k ? ' on' : '') + '" href="#expenses/' + encodeURIComponent(k) + '">' + esc(t.name) + '</a>'; }).join('');
      $view.innerHTML = '<div class="chips">' + chips + '</div><div class="card"><h2>' + x.count + ' expense' + (x.count === 1 ? '' : 's') + ' · ' + money(x.total) + '</h2>' +
        (x.expenses.length ? x.expenses.map(expRow).join('') : '<div class="muted">Nothing here.</div>') + '</div>';
    }).catch(function (e) { fail(e); });
  };
  routes.review = function () {
    setTitle('Review'); loading();
    call('expenses', { filter: 'review' }).then(function (x) {
      setBadge(x.count);
      $view.innerHTML = '<div class="card"><h2>' + (x.count ? x.count + ' to review · ' + money(x.total) : 'All caught up') + '</h2>' +
        (x.expenses.length ? '<p class="muted" style="margin-top:0">Oldest first is usually easiest: each one shows a suggested 529 / scholarship split.</p>' + x.expenses.slice().reverse().map(expRow).join('') : '<div class="muted">Nothing waiting for review. 🎉</div>') + '</div>' +
        '<div class="btns"><a class="btn" href="#expenses/problems">Problems</a><a class="btn" href="#expenses/noreceipt">Missing receipts</a><a class="btn" href="#expenses">All expenses</a></div>';
    }).catch(function (e) { fail(e); });
  };

  // ---------------------------------------------------------------- Statement
  routes.statement = function () {
    setTitle('Statement', admin()); loading();
    call('statement').then(function (st) {
      var b = st.balance, html = '';
      html += balanceHero(b, admin() ? esc(st.name) + ' owes' : null) + '<div class="split">' +
        '<div><span>Covered by Dad</span><span>' + money(b.oop) + '</span></div>' +
        (b.taxCredits ? '<div><span>' + (admin() ? 'Tax credits passed to her' : 'Tax savings Dad passed along') + '</span><span>−' + money(b.taxCredits) + '</span></div>' : '') +
        (b.forgiven ? '<div><span>Forgiven</span><span>−' + money(b.forgiven) + '</span></div>' : '') +
        (b.payments ? '<div><span>Payments</span><span>−' + money(b.payments) + '</span></div>' : '') +
        (b.chargeBacks ? '<div><span>' + (admin() ? 'Charge backs' : 'Added to your ledger') + '</span><span>+' + money(b.chargeBacks) + '</span></div>' : '') + pendingRows(b) + '</div>' + calmNote() + '</div>';
      var terms = st.terms.filter(function (t) { return t.count || t.payments || t.forgiven || t.avaSigned; });
      html += terms.length ? terms.map(function (t) {
        var sign = '';
        if (t.avaSigned) sign = '<div class="ok">✔ ' + esc(st.name) + ' signed ' + mdy(t.avaSigned) + (t.avaBalance !== '' ? ' at ' + money(t.avaBalance) : '') + (t.approved ? ' · approved by ' + esc(t.approvedBy) + ' ' + mdy(t.approved) : '') + '</div>';
        if (!admin() && !t.avaSigned) sign += t.unreviewed ? '<div class="help">Nick still has ' + t.unreviewed + ' to review before you can sign.</div>' : '<button class="btn primary small" data-sign="' + esc(t.term) + '">I reviewed this term</button>';
        if (admin() && t.avaSigned && !t.approved) sign += '<button class="btn primary small" data-sign="' + esc(t.term) + '">Approve</button>';
        return '<div class="card"><h2>' + esc(t.term) + '</h2>' + kv([['Charges (' + t.count + ')', money(t.charges)], ['Paid by the 529', '−' + money(t.by529)], ['Paid by scholarships', '−' + money(t.bySch)],
          ['Covered by Dad', money(t.oop), true], t.payments ? ['Payments', '−' + money(t.payments)] : null, t.forgiven ? ['Forgiven', '−' + money(t.forgiven)] : null,
          ['Running balance', money(t.balance), true]]) + '<div class="btns"><a class="btn small" href="#expenses/' + encodeURIComponent('term:' + t.term) + '">See expenses</a></div>' + sign + '</div>';
      }).join('') : '<div class="card muted">No charges yet.</div>';
      html += '<div class="card"><h2>Paying it back</h2><p class="muted" style="margin-top:0">If today’s balance were paid off over…</p>' +
        kv(st.repayment.map(function (p) { return [p.years + ' years', money(p.monthly) + ' / month']; })) + '</div>';
      if (st.payments.length) html += '<div class="card"><h2>Payments and forgiveness</h2>' + st.payments.map(function (p) {
        return '<div class="row"><div class="main"><div>' + esc(p.type) + '</div><div class="sub">' + mdy(p.date) + (p.notes ? ' · ' + esc(p.notes) : '') + '</div></div><div class="amt">' + money(p.amount) + '</div></div>';
      }).join('') + '</div>';
      $view.innerHTML = html;
      qa('[data-sign]').forEach(function (b) {
        b.onclick = function () {
          b.disabled = true;
          call('signTerm', { term: b.getAttribute('data-sign') }).then(function () { toast('Signed'); route(); }).catch(function (e) { b.disabled = false; fail(e); });
        };
      });
    }).catch(function (e) { fail(e); });
  };

  // ---------------------------------------------------------------- Scholarship pipeline
  routes.pipeline = function () {
    setTitle('Scholarships', admin()); loading();
    call('pipeline').then(function (p) {
      cache.pipe = p;
      $view.innerHTML = '<div class="btns" style="margin:0 0 12px"><button class="btn primary" id="padd">＋ Add a scholarship</button></div>' +
        '<div class="card"><h2>Applying for</h2>' + (p.items.length ? p.items.map(function (it, i) {
          var st = it.status === 'Awarded' ? 'ok' : it.status === 'Not awarded' || it.status === 'Declined offer' ? 'error' : /Applied|Awaiting/.test(it.status) ? 'info' : 'warn';
          return '<a class="row" href="#" data-i="' + i + '"><div class="main"><div>' + esc(it.name) + '</div><div class="sub">' + esc(it.sponsor) + (it.deadline ? ' · due ' + esc(/^\d{4}-/.test(it.deadline) ? mdy(it.deadline) : it.deadline) : '') + '</div></div>' +
            '<div class="amt">' + esc(it.awarded ? money(it.awarded) : it.amount) + '<div>' + pill(st, it.status || '—') + '</div></div></a>';
        }).join('') : '<div class="muted">None yet.</div>') + '</div>';
      q('#padd').onclick = function () { pipeForm(null, p); };
      qa('[data-i]').forEach(function (a) { a.onclick = function (e) { e.preventDefault(); pipeForm(p.items[Number(a.getAttribute('data-i'))], p); }; });
    }).catch(function (e) { fail(e); });
  };
  function pipeForm(it, p) {
    it = it || { status: 'Researching' };
    var dl = /^\d{4}-\d{2}-\d{2}$/.test(it.deadline || '') ? it.deadline : '';
    var s = sheet('<h3>' + (it.row ? esc(it.name) : 'New scholarship') + '</h3><div id="pmsg"></div>' +
      '<label>Name</label><input id="p-name" value="' + esc(it.name || '') + '"><label>Sponsor</label><input id="p-sponsor" value="' + esc(it.sponsor || '') + '">' +
      '<div class="two"><div><label>Deadline</label><input type="date" id="p-dl" value="' + esc(dl) + '"></div><div><label>Est. amount</label><input id="p-amt" value="' + esc(it.amount || '') + '"></div></div>' +
      (!dl && it.deadline ? '<div class="help">Was: ' + esc(it.deadline) + '</div>' : '') +
      '<label>Status</label><select id="p-status">' + p.statuses.map(function (x) { return opt(x, x, it.status); }).join('') + '</select>' +
      '<div class="two"><div><label>Amount awarded</label><input id="p-awd" inputmode="decimal" value="' + esc(it.awarded || '') + '"></div><div><label>Renewable?</label><select id="p-ren">' + ['', 'Y', 'N', 'Unknown'].map(function (x) { return opt(x, x || '—', it.renewable); }).join('') + '</select></div></div>' +
      '<label>Link</label><input id="p-link" value="' + esc(it.link || '') + '"><label>Notes (requirements, essays, GPA…)</label><textarea id="p-notes">' + esc(it.notes || '') + '</textarea>' +
      (it.loggedAs ? '<div class="ok">On the Scholarships sheet as ' + esc(it.loggedAs) + '</div>' : '<div class="help">Mark it Awarded with the amount and it goes on the Scholarships list for Nick to apply.</div>') +
      '<div class="btns"><button class="btn primary" id="psave">Save</button><button class="btn" id="pcancel">Cancel</button>' + (it.link ? '<a class="btn" target="_blank" href="' + esc(it.link) + '">Open link</a>' : '') + '</div>');
    q('#pcancel', s).onclick = closeSheet;
    q('#psave', s).onclick = function () {
      var b = this; b.disabled = true;
      var item = { name: q('#p-name').value, sponsor: q('#p-sponsor').value, deadline: q('#p-dl').value || (dl ? '' : it.deadline || ''), amount: q('#p-amt').value,
        status: q('#p-status').value, awarded: q('#p-awd').value.replace(/[$,\s]/g, ''), renewable: q('#p-ren').value, link: q('#p-link').value, notes: q('#p-notes').value,
        type: it.type || '', decision: it.decision || '', originalName: it.name };
      if (item.status === 'Awarded' && !item.decision) item.decision = today();
      call('savePipeline', { row: it.row || 0, item: item }).then(function (r) { closeSheet(); toast(r.loggedAs && !it.loggedAs ? 'Saved and added as ' + r.loggedAs : 'Saved'); route(); })
        .catch(function (e) { b.disabled = false; fail(e, q('#pmsg')); });
    };
  }

  // ---------------------------------------------------------------- Money (admins)
  routes.money = function (seg) {
    seg = seg || '529';
    setTitle('Money'); loading();
    call('funds').then(function (f) {
      cache.funds = f;
      var segs = [['529', '529'], ['scholarships', 'Scholarships'], ['payments', 'Ava’s payments'], ['benefits', 'Tax benefits']];
      var html = '<div class="seg">' + segs.map(function (s) { return '<a href="#money/' + s[0] + '" class="' + (seg === s[0] ? 'on' : '') + '">' + s[1] + '</a>'; }).join('') + '</div>';
      if (seg === '529') {
        var a = f.account;
        html += '<div class="card"><h2>529 account</h2>' + kv([['Starting balance (' + mdy(a.startDate) + ')', money(a.start)], ['+ Deposits since', money(a.deposits)], ['− Withdrawals since', money(a.withdrawals)],
          ['Calculated balance', money(a.calculated), true], ['Statement balance' + (a.actualDate ? ' (' + mdy(a.actualDate) + ')' : ''), a.actual == null ? '—' : money(a.actual)],
          a.growth == null ? null : ['Market gain / loss', money(a.growth)],
          a.currentFrom === 'statement' && (a.depositsAfterStatement || a.withdrawalsAfterStatement) ? ['+ Deposits / − withdrawals since statement', money(a.depositsAfterStatement) + ' / ' + money(a.withdrawalsAfterStatement)] : null,
          a.currentFrom === 'statement' ? ['Balance now', money(a.current), true] : null, ['Withdrawn, not matched yet', money(a.unmatched)]]) +
          '<div class="btns"><button class="btn primary small" data-add="withdrawal">＋ Withdrawal</button><button class="btn small" data-add="deposit">＋ Deposit</button><button class="btn small" id="actual">Update statement balance</button></div></div>';
        html += '<div class="card"><h2>Withdrawals</h2>' + (f.withdrawals.length ? f.withdrawals.map(function (w) {
          return '<div class="row"><div class="main"><div>' + esc(w.id) + ' · ' + mdy(w.date) + '</div><div class="sub">To ' + esc(w.paidTo) + (w.term ? ' · ' + esc(w.term) : '') + ' · matched ' + money(w.matched) + '</div>' + checksList(w.checks) + '</div><div class="amt">' + money(w.amount) + '<div>' + pill(w.status) + '</div></div></div>';
        }).join('') : '<div class="muted">None yet.</div>') + '</div>';
        var md = f.monthlyDeposit || {};
        html += '<div class="card"><h2>Deposits</h2>' + (md.amount > 0 ? '<p class="muted" style="margin-top:0">Automatic: ' + money(md.amount) + ' on day ' + esc(md.day) + ' of each month' + (md.by ? ' by ' + esc(md.by) : '') + '. It’s added here on its own; change or stop it on the Settings sheet (Monthly 529 deposit).</p>' : '') + (f.deposits.length ? f.deposits.map(function (x) {
          return '<div class="row"><div class="main"><div>' + mdy(x.date) + '</div><div class="sub">' + esc(x.by) + (x.notes ? ' · ' + esc(x.notes) : '') + '</div></div><div class="amt">' + money(x.amount) + '</div></div>';
        }).join('') : '<div class="muted">None logged since the starting balance.</div>') + '</div>';
      } else if (seg === 'scholarships') {
        var k = f.scholarshipTotals;
        html += '<div class="card"><h2>Awarded scholarships</h2>' + kv([['Awarded', money(k.awarded)], ['Applied to expenses', money(k.applied)], ['Still available', money(k.remaining), true], ['Taxable to Ava', money(k.taxable)]]) +
          '<div class="btns"><button class="btn primary small" data-add="scholarship">＋ Award</button><a class="btn small" href="#pipeline">Pipeline</a></div></div>';
        html += f.scholarships.map(function (x) {
          return '<div class="card"><div style="display:flex;justify-content:space-between"><b>' + esc(x.name) + '</b>' + pill(x.status) + '</div><div class="muted">' + esc(x.id) + ' · ' + esc(x.sponsor) + ' · paid to ' + esc(x.paidTo) + '</div>' +
            kv([['Awarded', money(x.amount)], ['Applied', money(x.applied)], ['Remaining', money(x.remaining), true], x.restricted === 'Y' ? ['Restricted to', esc(x.allowed || '—')] : null, x.requirements ? ['Renewal', esc(x.requirements)] : null]) + checksList(x.checks) + '</div>';
        }).join('');
      } else if (seg === 'payments') {
        html += '<div class="card"><h2>Payments, forgiveness, charge backs</h2><div class="btns" style="margin-top:0"><button class="btn primary small" data-add="payment">＋ Add</button></div>' +
          (f.payments.length ? f.payments.map(function (p) {
            return '<div class="row"><div class="main"><div>' + esc(p.type) + '</div><div class="sub">' + mdy(p.date) + (p.method ? ' · ' + esc(p.method) : '') + (p.notes ? ' · ' + esc(p.notes) : '') + '</div></div><div class="amt">' + money(p.amount) + '</div></div>';
          }).join('') : '<div class="muted">None yet.</div>') + '</div>';
      } else {
        html += '<div class="card"><h2>Tax benefits</h2><p class="muted" style="margin-top:0">AOTC and Indiana 529 credit by tax year. Pending ones count once you mark them received (after you file). These are your tax credits. The AOTC, and the Indiana credit on deposits added to Ava’s ledger, are passed along to her ledger; the rest of the Indiana credit stays with you.</p><div class="btns" style="margin-top:0"><button class="btn primary small" data-add="benefit">＋ Add</button></div>' +
          (f.benefits.length ? f.benefits.map(function (b) {
            var notAva = b.reduces === 'N' || nicksIndiana(b.type);
            return '<div class="row"><div class="main"><div>' + esc(b.type) + (b.status === 'Pending' ? ' <span class="pill info">Pending</span>' : '') + '</div><div class="sub">' + esc(b.year) +
              (notAva ? ' · stays with you' : ' · passed to Ava’s ledger' + (b.status === 'Pending' ? ' once received' : '')) + (b.notes ? ' · ' + esc(b.notes) : '') + '</div>' +
              '<div class="btns" style="margin-top:6px">' + (b.status === 'Pending' ? '<button class="btn small" data-recv="' + b.row + '">Mark received</button>' : '') + '<button class="btn small" data-bedit="' + b.row + '">Edit</button></div></div><div class="amt">' + money(b.amount) + '</div></div>';
          }).join('') : '<div class="muted">None yet.</div>') + '</div>';
      }
      $view.innerHTML = html;
      qa('[data-add]').forEach(function (b) { b.onclick = function () { recordForm(b.getAttribute('data-add'), f); }; });
      qa('[data-bedit]').forEach(function (b) {
        b.onclick = function () { var row = Number(b.getAttribute('data-bedit')); recordForm('benefit', f, f.benefits.filter(function (x) { return x.row === row; })[0]); };
      });
      qa('[data-recv]').forEach(function (b) {
        b.onclick = function () {
          b.disabled = true;
          call('benefitReceived', { row: Number(b.getAttribute('data-recv')) }).then(function () { toast('Marked received'); route(); }).catch(function (e) { b.disabled = false; fail(e); });
        };
      });
      var ac = q('#actual');
      if (ac) ac.onclick = function () {
        var s = sheet('<h3>529 statement balance</h3><div id="smsg"></div><div class="two"><div><label>Balance</label><input id="s-amt" inputmode="decimal"></div><div><label>As of</label><input type="date" id="s-date" value="' + today() + '"></div></div>' +
          '<div class="btns"><button class="btn primary" id="ssave">Save</button></div>');
        q('#ssave', s).onclick = function () {
          call('set529Actual', { amount: q('#s-amt').value.replace(/[$,\s]/g, ''), date: q('#s-date').value }).then(function () { closeSheet(); toast('Saved'); route(); }).catch(function (e) { fail(e, q('#smsg')); });
        };
      };
    }).catch(function (e) { fail(e); });
  };
  function recordForm(kind, f, edit) {
    var fields = {
      withdrawal: '<label>Date</label><input type="date" id="r-date" value="' + today() + '"><label>Amount</label><input id="r-amount" inputmode="decimal">' +
        '<label>Paid to</label><select id="r-paidTo">' + (f.paidTo529 || ['Nick', 'Ava', 'Purdue']).map(function (x) { return opt(x); }).join('') + '</select>' +
        '<div class="help">Paid to Ava or Purdue makes Ava the 1099-Q recipient; paid to you makes it yours. Either works, just match it to expenses in the same calendar year.</div>' +
        '<label>Term</label><select id="r-term"><option value="">(by date)</option>' + f.terms.map(function (t) { return opt(t); }).join('') + '</select><label>Notes</label><input id="r-notes">',
      deposit: '<label>Date</label><input type="date" id="r-date" value="' + today() + '"><label>Amount</label><input id="r-amount" inputmode="decimal">' +
        '<label>Deposited by</label><select id="r-by">' + (f.depositedBy || ['Nick', 'Sarah', 'Grandparents', 'Other']).map(function (x) { return opt(x); }).join('') + '</select>' +
        '<label>Ava’s ledger</label><select id="r-avaOwes">' + opt('N', 'Not on her ledger') + opt('Y', 'Add to her family ledger') + '</select>' +
        '<div class="help">The deposit is your contribution either way. “Add to her family ledger” also adds the same amount to her ledger today, as a charge back, for college costs it will pay later.</div><label>Notes</label><input id="r-notes">',
      scholarship: '<label>Name</label><input id="r-name"><label>Sponsor</label><input id="r-sponsor"><div class="two"><div><label>Award date</label><input type="date" id="r-date" value="' + today() + '"></div><div><label>Amount</label><input id="r-amount" inputmode="decimal"></div></div>' +
        '<label>Paid to</label><select id="r-paidTo">' + (f.scholarshipPaidTo || ['Purdue', 'Ava', 'Nick']).map(function (x) { return opt(x); }).join('') + '</select>' +
        '<label>Restricted to certain costs?</label><select id="r-restricted">' + opt('N', 'No') + opt('Y', 'Yes') + '</select>' +
        '<label>If restricted, which categories</label><input id="r-allowed" placeholder="' + esc(f.cats.slice(0, 3).join(', ')) + '"><div class="help">Use the category names: ' + esc(f.cats.join(', ')) + '</div>' +
        '<label>Renewable?</label><select id="r-renewable">' + opt('N', 'No') + opt('Y', 'Yes') + '</select><label>Renewal requirements</label><input id="r-requirements" placeholder="3.0 GPA, 30 credits a year…"><label>Notes</label><input id="r-notes">',
      payment: '<label>Type</label><select id="r-type">' + f.payTypes.map(function (x) { return opt(x); }).join('') + '</select><div class="help">Payment = Ava paid you back. Forgiveness = you wiped some off (a gift). Charge back = adds to what she owes.</div>' +
        '<div class="two"><div><label>Date</label><input type="date" id="r-date" value="' + today() + '"></div><div><label>Amount</label><input id="r-amount" inputmode="decimal"></div></div><label>Method</label><input id="r-method" list="r-methods" placeholder="Venmo, Zelle, cash…"><datalist id="r-methods">' + (f.payMethods || []).map(function (x) { return '<option value="' + esc(x) + '">'; }).join('') + '</datalist><label>Notes</label><input id="r-notes">',
      benefit: '<label>Tax year</label><input id="r-year" inputmode="numeric" value="' + (new Date().getFullYear() - 1) + '"><label>Type</label><select id="r-type">' + f.benefitTypes.map(function (x) { return opt(x); }).join('') + '</select>' +
        '<label>Amount</label><input id="r-amount" inputmode="decimal"><label>Reduces Ava’s balance?</label><select id="r-reduces">' + opt('Y', 'Yes') + opt('N', 'No') + '</select>' +
        '<label>Status</label><select id="r-status">' + opt('Pending', 'Pending (until the return is filed)') + opt('Received', 'Received') + '</select>' +
        '<div class="help">The AOTC goes to Ava (it’s on money she pays back). The Indiana 529 credit stays with you, except the part on deposits added to Ava’s ledger: add that as “Indiana 529 credit passed to Ava’s ledger”.</div><label>Notes</label><input id="r-notes">'
    };
    var titles = { withdrawal: '529 withdrawal', deposit: '529 deposit', scholarship: 'Scholarship award', payment: 'Payment or forgiveness', benefit: 'Tax benefit' };
    var s = sheet('<h3>' + (edit ? 'Edit ' + titles[kind].toLowerCase() : titles[kind]) + '</h3><div id="rmsg"></div>' + fields[kind] + '<div class="btns"><button class="btn primary" id="rsave">Save</button><button class="btn" id="rcancel">Cancel</button></div>');
    q('#rcancel', s).onclick = closeSheet;
    if (edit) ['year', 'type', 'amount', 'reduces', 'status', 'notes'].forEach(function (k) { var el = q('#r-' + k, s); if (el && edit[k] != null) el.value = edit[k]; });
    if (kind === 'benefit') {
      var ty = q('#r-type', s), rd = q('#r-reduces', s);
      var sync = function () { var ind = nicksIndiana(ty.value); if (ind) rd.value = 'N'; rd.disabled = ind; };
      ty.onchange = sync; sync();
    }
    q('#rsave', s).onclick = function () {
      var b = this, rec = {};
      qa('[id^="r-"]', s).forEach(function (el) { rec[el.id.slice(2)] = el.value; });
      if (rec.amount) rec.amount = rec.amount.replace(/[$,\s]/g, '');
      b.disabled = true;
      (edit ? call('updateBenefit', { row: edit.row, record: rec }) : call('addRecord', { kind: kind, record: rec })).then(function (r) { closeSheet(); cache.form = null; toast('Saved' + (r.id ? ' ' + r.id : '')); route(); })
        .catch(function (e) { b.disabled = false; fail(e, q('#rmsg')); });
    };
  }

  // ---------------------------------------------------------------- Taxes (admins)
  routes.taxes = function () {
    setTitle('Taxes'); loading();
    call('taxPlan').then(function (t) {
      var html = '<div class="card"><p style="margin:0" class="muted">Enter your best guess of household MAGI for each year (you and Sarah, married filing jointly). The AOTC phases out from ' +
        money0(t.start) + ' to ' + money0(t.end) + '. Planning help, not tax advice: confirm with your CPA.</p></div>';
      html += t.years.map(function (y) {
        return '<div class="card"><h2>' + y.year + '</h2><div class="two"><div><label>Est. MAGI</label><input data-magi="' + y.year + '" inputmode="numeric" value="' + (y.magi === '' ? '' : y.magi) + '" placeholder="e.g. 150000"></div>' +
          '<div><label>Gift exclusion</label><input data-gift="' + y.year + '" inputmode="numeric" value="' + y.gift + '"></div></div>' +
          '<button class="btn small" data-save="' + y.year + '" style="margin-top:8px">Save ' + y.year + '</button>' +
          kv([['AOTC-eligible costs (tuition, fees, books)', money0(y.aotcExpenses)], ['…paid out of pocket', money0(y.aotcBase)], ['Est. AOTC', y.aotc == null ? 'enter MAGI' : money0(y.aotc), true],
            ['529-qualified costs', money0(y.qualified)], ['529 tax-free limit', money0(y.max529)], ['529 withdrawn', money0(y.withdrawn)],
            y.room529 ? ['Can still take tax-free', money0(y.room529)] : null, y.excess529 ? ['Over the limit', money0(y.excess529)] : null,
            ['Scholarships taxable to Ava', money0(y.schTaxable)], ['529 deposits → Indiana credit', money0(y.deposits) + ' → ' + money0(y.indianaCredit)],
            y.forgiven ? ['Forgiven (gift)', money0(y.forgiven)] : null]) + checksList(y.checks) + '</div>';
      }).join('');
      html += '<div class="card"><h2>How it works</h2><div class="help" style="font-size:13px">' +
        '<p><b>AOTC</b>: up to $2,500 a year for 4 tax years (100% of the first $2,000 and 25% of the next $2,000 of tuition, fees and course materials paid out of pocket).</p>' +
        '<p><b>No double dipping</b>: dollars used for the AOTC can’t also come out of the 529 tax-free, so the app holds back $4,000 of tuition-type costs each year while the AOTC is possible.</p>' +
        '<p><b>Scholarships</b>: on tuition, fees and books they’re tax-free; on housing and food they’re taxable to Ava (usually little or no tax at her income). Steering them to housing keeps tuition for the AOTC and the 529.</p>' +
        '<p><b>Indiana</b>: 20% of 529 deposits made in the year, up to $1,500 (so $7,500 of deposits).</p></div></div>';
      $view.innerHTML = html;
      qa('[data-save]').forEach(function (b) {
        b.onclick = function () {
          var y = b.getAttribute('data-save');
          b.disabled = true;
          call('setTaxYear', { year: y, magi: q('[data-magi="' + y + '"]').value.replace(/[$,\s]/g, ''), gift: q('[data-gift="' + y + '"]').value.replace(/[$,\s]/g, '') })
            .then(function () { toast('Saved ' + y); route(); }).catch(function (e) { b.disabled = false; fail(e); });
        };
      });
    }).catch(function (e) { fail(e); });
  };

  // ---------------------------------------------------------------- More (admins) and the activity log
  routes.more = function () {
    setTitle('More');
    $view.innerHTML = '<div class="card">' + [['#documents', '📁 Documents'], ['#statement', '📄 Ava’s statement'], ['#expenses', '🧾 All expenses'], ['#pipeline', '🎓 Scholarship pipeline'], ['#activity', '🕑 Activity log']].map(function (l) {
      return '<a class="row" href="' + l[0] + '"><div class="main"><div>' + l[1] + '</div></div><div class="amt">›</div></a>';
    }).join('') + '<a class="row" href="#" id="sheetlink"><div class="main"><div>📊 Open the Google Sheet</div></div><div class="amt">›</div></a>' +
      '<a class="row" href="#" id="rr"><div class="main"><div>⟳ Refresh the sheet’s dashboard now</div><div class="sub">It also refreshes by itself every 15 minutes after changes</div></div></a>' +
      '<a class="row" href="#" id="so2"><div class="main"><div>Sign out (' + esc(S.name) + ')</div></div></a></div>';
    q('#so2').onclick = function (e) { e.preventDefault(); signOut(); };
    q('#rr').onclick = function (e) { e.preventDefault(); call('refreshReports').then(function () { toast('Dashboard refreshed'); }).catch(function (x) { fail(x); }); };
    q('#sheetlink').onclick = function (e) {
      e.preventDefault();
      call('home').then(function (h) { if (h.sheetUrl) location.href = h.sheetUrl; else toast('Sheet link not available'); }).catch(function (x) { fail(x); });
    };
  };
  routes.activity = function () {
    setTitle('Activity', true); loading();
    call('activity').then(function (a) {
      $view.innerHTML = '<div class="card"><h2>Recent changes</h2>' + (a.items.length ? a.items.map(function (x) {
        return '<div class="row"><div class="main"><div>' + esc(x.action) + (x.id ? ' · ' + esc(x.id) : '') + '</div><div class="sub">' + esc(x.who) + ' · ' + esc(x.when) + '</div><div class="sub">' + esc(x.details) + '</div></div></div>';
      }).join('') : '<div class="muted">Nothing yet.</div>') + '</div>';
    }).catch(function (e) { fail(e); });
  };

  // ---------------------------------------------------------------- go
  if ('serviceWorker' in navigator) { try { navigator.serviceWorker.register('sw.js'); } catch (e) {} }
  if (S.session && API) start(); else signedOut();
})();
