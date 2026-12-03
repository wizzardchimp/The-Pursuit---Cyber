/* Pursuit finale: CashGrab Admin -> trace the money -> protect victims -> freeze -> seize -> shut down.
   To change answers or wording, edit CONFIG, STEPS and LESSONS. Nothing else needs touching. */
(function () {
  'use strict';

  /* ── SETTINGS ─────────────────────────────────────────────── */
  var CONFIG = {
    // Address of the dashboard service on Railway (see dashboard/README.md).
    LIVE_SERVICE: 'https://pursuit-dashboard.up.railway.app',
    CARD_NAME: ['maddox', 'mmaddox', 'mrmmaddox', 'mrmaddox'],   // spaces, dots and capitals are ignored
    CARD_LAST4: '7306',
    BALANCE: 29255,
    PAYEE: 'nationalfraudcrimeunit',
    SEIZE_SORT: '000000',
    MULE_SORT: '204567',
    MULE_ACCOUNT: '73846291',
    LOCK_SECONDS: 15
  };
  // test setups only: this Mac, or a home-network address (so a phone on the same Wi-Fi can test)
  var local = /^(localhost|127\.0\.0\.1|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2})$/.test(location.hostname);
  var SERVICE = local ? 'http://' + location.hostname + ':8787' : CONFIG.LIVE_SERVICE;

  var CASE_KEY = 'pursuit-case-v1';
  var HINT_KEY = 'pursuit-hints-v1';

  /* ── STATE (per phone, reset by the entry passphrase) ─────── */
  function randomId() {
    var a = new Uint8Array(12), s = '';
    (window.crypto || window.msCrypto).getRandomValues(a);
    for (var i = 0; i < a.length; i++) s += ('0' + a[i].toString(16)).slice(-2);
    return s;
  }
  function fresh() { return { runId: randomId(), step: 0, wrong: 0, lockUntil: 0, done: false, team: '', sent: false, closed: false, code: '', draft: {}, counted: false }; }
  // whatever is saved on the phone (old versions, damaged data) is checked and repaired before use
  function clean(d) {
    var f = fresh();
    if (!d || typeof d !== 'object') return f;
    if (/^[a-f0-9]{16,40}$/.test(d.runId)) f.runId = d.runId;
    var s = Math.floor(Number(d.step));
    f.step = s >= 0 ? Math.min(s, 5) : 0;
    f.wrong = Math.max(0, Math.floor(Number(d.wrong)) || 0);
    f.lockUntil = Number(d.lockUntil) > 0 ? Number(d.lockUntil) : 0;
    f.team = typeof d.team === 'string' ? d.team.slice(0, 24) : '';
    f.code = typeof d.code === 'string' ? d.code.slice(0, 12) : '';
    f.sent = d.sent === true; f.closed = d.closed === true; f.counted = d.counted === true;
    if (d.draft && typeof d.draft === 'object') {
      Object.keys(d.draft).slice(0, 60).forEach(function (k) {
        var v = d.draft[k];
        if (typeof v === 'boolean' || (typeof v === 'string' && v.length <= 100)) f.draft[k] = v;
      });
    }
    if (f.step >= 5 && !f.sent && !f.code) f.step = 4;      // finished without a result to show: back to the last step
    if (f.step < 5) f.closed = false;
    return f;
  }
  function load() {
    var d = null;
    try { d = JSON.parse(localStorage.getItem(CASE_KEY)); } catch (e) {}
    return clean(d);
  }
  var state = load();
  function save() { try { localStorage.setItem(CASE_KEY, JSON.stringify(state)); } catch (e) {} }
  function hintCount() {
    try { var s = JSON.parse(localStorage.getItem(HINT_KEY) || '{}').shown || {}, n = 0; for (var k in s) n += s[k]; return n; }
    catch (e) { return 0; }
  }

  /* ── RESULT CODE (backup if the phone can't reach the service)
     Must match decodeResultCode() in the leaderboard's CYBER.html. ── */
  var ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function normTeam(t) { return String(t).toLowerCase().replace(/[^a-z0-9]/g, ''); }
  function fnv(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function makeCode(team, hints, wrong) {
    var h = Math.min(31, hints), w = Math.min(31, wrong);
    var x = fnv('pursuit-cyber|' + normTeam(team) + '|' + h + '|' + w);
    var chk = '';
    for (var i = 0; i < 4; i++) chk += ABC[(x >>> (i * 5)) & 31];
    var mask = fnv('mask|' + chk);
    var c = ABC[h ^ (mask & 31)] + ABC[w ^ ((mask >>> 5) & 31)] + chk;
    return c.slice(0, 3) + '-' + c.slice(3);
  }

  /* ── SMALL DOM HELPERS ────────────────────────────────────── */
  var root = document.getElementById('caseRoot');
  function el(tag, attrs, kids) {
    var e = document.createElement(tag), k;
    for (k in (attrs || {})) {
      if (k === 'text') e.textContent = attrs[k];
      else if (k === 'class') e.className = attrs[k];
      else e.setAttribute(k, attrs[k]);
    }
    (kids || []).forEach(function (c) { if (c) e.appendChild(c); });
    return e;
  }
  function money(n) { return '£' + n.toLocaleString('en-GB'); }
  function digits(v) { return String(v).replace(/\D/g, ''); }
  function letters(v) { return String(v).toLowerCase().replace(/[^a-z]/g, ''); }
  // "£23,100", "23100" and "23,100.00" all count as the same answer
  function number(v) { return String(v).replace(/[£,\s]/g, '').replace(/\.00$/, ''); }

  /* Remember what has been typed or picked, so players can go and check the app and come back. */
  function boxes(form) { return [].slice.call(form.querySelectorAll('input, select')); }
  function boxKey(b) { return b.type === 'checkbox' ? b.name + ':' + b.value : b.id; }
  function restoreEntries(form) {
    if (!state.draft) state.draft = {};
    boxes(form).forEach(function (b) {
      var k = boxKey(b);
      if (Object.prototype.hasOwnProperty.call(state.draft, k)) {
        if (b.type === 'checkbox') b.checked = state.draft[k] === true; else b.value = state.draft[k];
      }
    });
  }
  function keepEntries(form) {
    restoreEntries(form);
    function remember(ev) {
      if (ev.target && ev.target.removeAttribute) ev.target.removeAttribute('aria-invalid');
      var b = ev.target;
      if (!b || !boxKey(b)) return;
      state.draft[boxKey(b)] = b.type === 'checkbox' ? b.checked : b.value;
      save();
    }
    form.addEventListener('input', remember);
    form.addEventListener('change', remember);
  }

  function field(label, id, opts) {
    opts = opts || {};
    var input = el('input', { id: id, type: 'text', autocomplete: 'off', autocorrect: 'off', autocapitalize: opts.caps || 'off', spellcheck: 'false' });
    if (opts.numeric) input.setAttribute('inputmode', 'numeric');
    if (opts.placeholder) input.setAttribute('placeholder', opts.placeholder);
    if (opts.max) input.setAttribute('maxlength', opts.max);
    return el('label', { class: 'f' }, [el('span', { text: label }), input]);
  }
  function select(label, id, options) {
    var s = el('select', { id: id }, [el('option', { value: '', text: 'Choose…' })]);
    options.forEach(function (o) { s.appendChild(el('option', { value: o[0], text: o[1] })); });
    return el('label', { class: 'f' }, [el('span', { text: label }), s]);
  }
  function ticks(legend, name, options) {
    var box = el('fieldset', {}, [el('legend', { text: legend })]);
    options.forEach(function (o) {
      var c = el('input', { type: 'checkbox', name: name, value: o[0] });
      box.appendChild(el('label', { class: 'tick' }, [c, el('span', { text: o[1] })]));
    });
    return box;
  }
  function val(id) { var e = document.getElementById(id); return e ? e.value.trim() : ''; }
  function ticked(name) {
    return [].slice.call(document.querySelectorAll('input[name="' + name + '"]:checked')).map(function (c) { return c.value; }).sort().join(',');
  }

  /* ── THE STEPS ────────────────────────────────────────────── */
  var PEOPLE = [['stephen', 'Stephen'], ['sarah', 'Sarah'], ['david', 'David'], ['james', 'James'], ['lisa', 'Lisa']];

  var STEPS = [
    {
      key: 'verify', title: 'Server verification', intro: 'Verify the card that pays for this service.', button: 'Verify card',
      build: function () { return [field('Name on card', 'cName', { caps: 'characters' }), field('Last 4 digits', 'cLast', { numeric: true, max: 4 })]; },
      check: function () { return CONFIG.CARD_NAME.indexOf(letters(val('cName'))) > -1 && digits(val('cLast')) === CONFIG.CARD_LAST4; }
    },
    {
      key: 'trace', title: 'Gather the evidence', intro: 'You are in. Open each CashGrab page below to find the answers, then come back with Back to Admin. Your entries are saved.', button: 'Check the evidence',
      build: function () {
        return [
          field('Ticket Tout Hub: how many tickets are still for sale?', 'qTickets', { numeric: true, max: 3 }),
          field('Crypto Cash Hub: total money taken from investors (£)', 'qInvested', { numeric: true, max: 9 }),
          field('myMessage: how many conversations are in the message centre?', 'qMessages', { numeric: true, max: 3 }),
          field('Details Database: price of the most expensive data set (£)', 'qData', { numeric: true, max: 9 })
        ];
      },
      check: function () { return number(val('qTickets')) === '4' && number(val('qInvested')) === '23100' && number(val('qMessages')) === '7' && number(val('qData')) === '2200'; }
    },
    {
      key: 'protect', title: 'Protect the victims', intro: 'Victims come before the money.', button: 'Send safeguarding actions',
      build: function () {
        return [
          select('Investor with the lowest return, who is also being recruited', 'pRisk', PEOPLE),
          select('Your action for that person', 'pRiskDo', [
            ['dump', 'Dump their account before they notice'],
            ['warn', 'Contact them through official channels, tell them to stop paying and sharing details'],
            ['wait', 'Message them from the suspect’s account and wait']
          ]),
          select('Person who has already sent money to the criminals', 'pSent', PEOPLE),
          select('Your action for that person', 'pSentDo', [
            ['arrest', 'Treat them only as a criminal'],
            ['ignore', 'Nothing, the money has gone'],
            ['support', 'Safeguard and speak to them: they may be a victim as well as a mule']
          ])
        ];
      },
      check: function () { return val('pRisk') === 'sarah' && val('pRiskDo') === 'warn' && val('pSent') === 'david' && val('pSentDo') === 'support'; }
    },
    {
      key: 'freeze', title: 'Freeze the mule account', intro: 'Find the account the criminals told a victim to pay.', button: 'Request account freeze',
      build: function () {
        return [
          field('Sort code', 'fSort', { numeric: true, max: 8, placeholder: '00-00-00' }),
          field('Account number', 'fAcc', { numeric: true, max: 8 }),
          ticks('Pick the two best pieces of evidence', 'why', [
            ['a', 'The account number looks unusual'],
            ['b', 'A victim was told to send money to this account'],
            ['c', 'The account is with a well-known bank'],
            ['d', 'The payment followed a fake job “training package”']
          ])
        ];
      },
      check: function () { return digits(val('fSort')) === CONFIG.MULE_SORT && digits(val('fAcc')) === CONFIG.MULE_ACCOUNT && ticked('why') === 'b,d'; }
    }
  ];

  var LESSONS = {
    verify: ['Follow the money', 'The card in a false name pays for CashGrab. Payments can link a false identity to a criminal service. A real case needs more evidence too, such as bank records.'],
    trace: ['How CashGrab makes money', 'Tickets that may never arrive. Fake investment gains, then the operator “dumps” the investor and takes the money. Victims’ payments moved through mules. Stolen logins and identities sold on. Warning signs: pressure, promises that are too good, and being asked to pay in ways that are hard to reverse.'],
    protect: ['Getting help', 'Anyone paying a scammer should stop, contact their bank using a number they trust, and report it to Report Fraud (formerly Action Fraud). Forward scam emails to report@phishing.gov.uk and scam texts to 7726.'],
    freeze: ['Money mules', '“Receive money and send it on” job offers turn people into money mules. Mules can lose their bank account, damage their credit record and be prosecuted, even if they were tricked into it.']
  };

  /* ── SCREENS ──────────────────────────────────────────────── */
  function show(nodes) {
    root.textContent = '';
    nodes.forEach(function (n) { if (n) root.appendChild(n); });
    window.scrollTo(0, 0);
  }
  var STEP_NAMES = ['Server verification', 'Gather the evidence', 'Protect the victims', 'Freeze the mule account', 'Seize the funds'];
  var view = null;                       // a finished step being looked at again (null = the current step)
  function viewStep(j) { view = j; render(); }
  function progress(active, viewing) {
    var names = ['Verify', 'Evidence', 'Protect', 'Freeze', 'Seize'];
    return el('ol', { class: 'steps' }, names.map(function (n, j) {
      var here = (viewing === undefined || viewing === null) ? j === active : j === viewing;
      var li = el('li', { class: here ? 'now' : (j < active ? 'ok' : '') });
      if ((j < active || (viewing !== undefined && viewing !== null && j === active)) && !here) {      // finished steps; and, when reviewing, the current one
        var b = el('button', { type: 'button', 'aria-label': 'Look at ' + STEP_NAMES[j] + ' again', text: n });
        b.addEventListener('click', function () { viewStep(j); });
        li.appendChild(b);
      } else li.textContent = n;
      return li;
    }));
  }
  // what was typed or picked in a finished step, read back from the saved entries
  function answersFor(j) {
    var box = el('div', {}, STEPS[j].build());
    restoreEntries(box);
    var rows = [];
    [].slice.call(box.querySelectorAll('label.f')).forEach(function (l) {
      var inp = l.querySelector('input, select');
      var v = inp.tagName === 'SELECT' ? (inp.selectedIndex > 0 ? inp.options[inp.selectedIndex].text : '') : inp.value;
      rows.push([l.querySelector('span').textContent, v]);
    });
    [].slice.call(box.querySelectorAll('fieldset')).forEach(function (fs) {
      var picked = [].slice.call(fs.querySelectorAll('input:checked')).map(function (c) { return c.parentNode.textContent; });
      rows.push([fs.querySelector('legend').textContent, picked.join(' · ')]);
    });
    return rows;
  }
  function recapScreen(j) {
    var l = LESSONS[STEPS[j].key];
    var back = el('button', { type: 'button', class: 'go', text: 'Back to ' + STEP_NAMES[state.step] });
    back.addEventListener('click', function () { view = null; render(); });
    show([
      progress(state.step, j),
      el('h2', { text: STEPS[j].title }),
      el('p', { class: 'intro', text: 'You have done this step. This is what you entered.' }),
      el('div', { class: 'recap' }, answersFor(j).map(function (r) { return el('div', { class: 'ans' }, [el('small', { text: r[0] }), el('b', { text: r[1] || '—' })]); })),
      el('div', { class: 'lesson' }, [el('h2', { text: l[0] }), el('p', { text: l[1] })]),
      back
    ]);
  }

  var lockTimer = null;
  function watchLock(btn, label, msg) {
    clearInterval(lockTimer);
    function tick() {
      var left = Math.ceil((state.lockUntil - Date.now()) / 1000);
      if (left > 0 && left <= CONFIG.LOCK_SECONDS) { btn.setAttribute('aria-disabled', 'true'); btn.textContent = 'Locked for ' + left + 's'; return; }
      clearInterval(lockTimer); btn.removeAttribute('aria-disabled'); btn.textContent = label;
    }
    lockTimer = setInterval(tick, 250); tick();
  }
  function locked() { var left = state.lockUntil - Date.now(); return left > 0 && left <= CONFIG.LOCK_SECONDS * 1000; }
  function penalise(msg, text) {
    state.wrong += 1; state.lockUntil = Date.now() + CONFIG.LOCK_SECONDS * 1000; save();
    msg.className = 'msg bad';
    msg.textContent = text + ' 30 seconds added to your score.';
  }

  function stepScreen(i) {
    var s = STEPS[i];
    var msg = el('div', { class: 'msg', role: 'status' });
    var btn = el('button', { type: 'submit', class: 'go', text: s.button });
    var form = el('form', { novalidate: '' }, s.build().concat([msg, btn]));
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (locked()) return;
      var blanks = [].slice.call(form.querySelectorAll('input[type="text"], select')).filter(function (f) { return !f.value.trim(); });
      if (blanks.length) {
        blanks.forEach(function (f) { f.setAttribute('aria-invalid', 'true'); });
        msg.className = 'msg bad'; msg.textContent = 'Fill in every box first.';
        blanks[0].focus();
        try { blanks[0].scrollIntoView({ block: 'center' }); } catch (e) {}
        return;
      }
      if (!s.check()) { penalise(msg, 'Something there isn’t right.'); watchLock(btn, s.button); return; }
      state.step = i + 1; save();
      lessonScreen(i);
    });
    keepEntries(form);
    var where = null;
    if (s.key === 'trace') {
      where = el('div', { class: 'where' }, [el('small', { text: 'Look in (your answers are saved):' }), el('div', {}, [
        ['Ticket Tout Hub', 'cashgrab-tickets.html'], ['Crypto Cash Hub', 'cashgrab-crypto.html'],
        ['myMessage', 'mymessage.html'], ['Details Database', 'cashgrab-database.html']
      ].map(function (p) { return el('a', { href: p[1], text: p[0] + ' ›' }); }))]);
    }
    show([
      i > 0 ? progress(i) : null,
      el('h2', { text: s.title }),
      el('p', { class: 'intro', text: s.intro }),
      where,
      form
    ]);
    if (locked()) watchLock(btn, s.button);
  }

  function lessonScreen(i) {
    var l = LESSONS[STEPS[i].key];
    var next = el('button', { type: 'button', class: 'go', text: 'Continue' });
    next.addEventListener('click', render);
    show([
      progress(i + 1),
      el('div', { class: 'lesson' }, [el('div', { class: 'tickmark', text: '✓' }), el('h2', { text: l[0] }), el('p', { text: l[1] })]),
      next
    ]);
  }

  /* ── SEIZE ────────────────────────────────────────────────── */
  function send(payload) {
    if (!SERVICE) return Promise.reject(new Error('no service'));
    var ctl = window.AbortController ? new AbortController() : null;
    var t = setTimeout(function () { if (ctl) ctl.abort(); }, 6000);
    return fetch(SERVICE + '/api/seize', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: ctl ? ctl.signal : undefined
    }).then(function (r) {
      clearTimeout(t);
      return r.json().catch(function () { return {}; }).then(function (b) { return { status: r.status, body: b }; });
    }, function (e) { clearTimeout(t); throw e; });
  }

  function seizeScreen() {
    var msg = el('div', { class: 'msg', role: 'status' });
    var payee = el('div', { class: 'payee', role: 'status' });
    var hold = el('button', { type: 'button', class: 'go hold' }, [el('i', {}), el('span', { text: 'Hold to seize funds' })]);
    var fallback = el('button', { type: 'button', class: 'alt', text: 'No signal? Get a backup code' });
    fallback.style.display = 'none';
    var form = el('form', { novalidate: '' }, [
      field('Account name', 'sName', { caps: 'words' }), payee,
      field('Sort code', 'sSort', { numeric: true, max: 8, placeholder: '00-00-00' }),
      field('Account number', 'sAcc', { numeric: true, max: 8 }),
      field('Amount: the full CashGrab balance (£)', 'sAmount', { numeric: true, max: 9 }),
      field('Reference: your team name', 'sTeam', { caps: 'words', max: 24 }),
      el('p', { class: 'small', text: 'Use a team name, not your real name. It will appear on the room screen.' }),
      msg, hold, fallback
    ]);
    show([
      progress(4),
      el('h2', { text: 'Seize the funds' }),
      el('p', { class: 'intro', text: 'Move the CashGrab balance into the seizure account shown on the room screen.' }),
      el('p', { class: 'sim', text: 'Training simulation. In real cases police freeze money first, and a court decides whether it is forfeited.' }),
      form
    ]);
    if (state.team) document.getElementById('sTeam').value = state.team;
    keepEntries(form);
    var typedName = letters(val('sName'));
    if (typedName) {
      payee.className = 'payee ' + (typedName === CONFIG.PAYEE ? 'good' : 'bad');
      payee.textContent = typedName === CONFIG.PAYEE ? '✓ Account name matches' : '✕ Account name does not match. Check before sending.';
    }

    var nameBox = document.getElementById('sName');
    nameBox.addEventListener('input', function () { payee.textContent = ''; payee.className = 'payee'; });
    nameBox.addEventListener('blur', function () {
      if (!nameBox.value.trim()) return;
      var ok = letters(nameBox.value) === CONFIG.PAYEE;
      payee.className = 'payee ' + (ok ? 'good' : 'bad');
      payee.textContent = ok ? '✓ Account name matches' : '✕ Account name does not match. Check before sending.';
    });

    var busy = false;
    function localCheck() {
      var ids = ['sName', 'sSort', 'sAcc', 'sAmount', 'sTeam'];
      if (ids.some(function (id) { return !val(id); })) { msg.className = 'msg bad'; msg.textContent = 'Fill in every box first.'; return null; }
      var team = val('sTeam').replace(/\s+/g, ' ').slice(0, 24);
      if (normTeam(team).length < 2) { msg.className = 'msg bad'; msg.textContent = 'Use a team name with at least two letters or numbers.'; return null; }
      var amount = val('sAmount').replace(/[£,\s]/g, '').replace(/\.00$/, '');
      var acc = digits(val('sAcc'));
      if (letters(val('sName')) !== CONFIG.PAYEE || digits(val('sSort')) !== CONFIG.SEIZE_SORT || amount !== String(CONFIG.BALANCE) || !/^00\d{6}$/.test(acc)) {
        penalise(msg, 'Payment rejected. Check every detail.'); watchHold(); return null;
      }
      return { account: acc, team: team };
    }
    var holdLabel = hold.querySelector('span'), watching = null;
    function watchHold() {
      clearInterval(watching);
      watching = setInterval(function () {
        var left = Math.ceil((state.lockUntil - Date.now()) / 1000);
        if (left > 0 && left <= CONFIG.LOCK_SECONDS) { holdLabel.textContent = 'Locked for ' + left + 's'; return; }
        clearInterval(watching); holdLabel.textContent = 'Hold to seize funds';
      }, 250);
    }
    if (locked()) watchHold();

    function submit() {
      if (busy || locked()) return;
      var d = localCheck();
      if (!d) return;
      busy = true; state.team = d.team; save();
      msg.className = 'msg'; msg.textContent = 'Sending…';
      holdLabel.textContent = 'Sending…';
      var payload = { account: d.account, team: d.team, hints: hintCount(), wrong: state.wrong, runId: state.runId };
      function attempt(n) {
        return send(payload).catch(function (e) {
          if (n >= 2) throw e;
          return new Promise(function (ok) { setTimeout(ok, 1500); }).then(function () { return attempt(n + 1); });
        });
      }
      attempt(1).then(function (res) {
        busy = false; holdLabel.textContent = 'Hold to seize funds';
        if (res.status === 200 && res.body.ok) { state.sent = true; state.code = ''; if (res.body.team) state.team = res.body.team; state.step = 5; save(); render(); return; }
        if (res.body.error === 'account') { penalise(msg, 'Payment rejected. Check every detail.'); watchHold(); return; }
        msg.className = 'msg bad';
        if (res.body.error === 'name') msg.textContent = 'That team name is already on the board. Choose another.';
        else if (res.body.error === 'slow') msg.textContent = 'Too many tries from this network. Wait a minute and try again.';
        else { msg.textContent = 'The service couldn’t take your payment. Try again or use a backup code.'; fallback.style.display = 'block'; }
      }, function () {
        busy = false; holdLabel.textContent = 'Hold to seize funds';
        msg.className = 'msg bad'; msg.textContent = 'Can’t reach the leaderboard. Hold to try again, or use a backup code.';
        fallback.style.display = 'block';
      });
    }

    var timer = null;
    function start(ev) {
      if (ev.type === 'keydown' && ev.key !== ' ' && ev.key !== 'Enter') return;
      ev.preventDefault();
      if (timer || busy || locked()) return;
      hold.classList.add('holding');
      timer = setTimeout(function () { stop(); submit(); }, 1500);
    }
    function stop() { clearTimeout(timer); timer = null; hold.classList.remove('holding'); }
    hold.addEventListener('pointerdown', start);
    ['pointerup', 'pointerleave', 'pointercancel', 'keyup', 'blur'].forEach(function (t) { hold.addEventListener(t, stop); });
    hold.addEventListener('keydown', start);
    hold.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    form.addEventListener('submit', function (e) { e.preventDefault(); });

    fallback.addEventListener('click', function () {
      if (locked()) return;
      var d = localCheck();
      if (!d) return;
      state.team = d.team; state.code = makeCode(d.team, hintCount(), state.wrong); state.sent = false; state.step = 5; save(); render();
    });
  }

  function seizedScreen() {
    var amount = el('div', { class: 'amount', text: money(CONFIG.BALANCE) });
    var close = el('button', { type: 'button', class: 'go danger', text: 'Close CashGrab' });
    close.addEventListener('click', function () { state.closed = true; save(); render(); });
    var head = state.sent ? 'Funds seized' : 'Show this to your facilitator';
    show([
      el('h2', { text: head }),
      el('p', { class: 'intro', text: state.sent ? 'The leaderboard has your team: ' + state.team + '.' : 'Your phone couldn’t reach the leaderboard. Type this code into it now. You are not on the board yet.' }),
      state.sent ? null : el('div', { class: 'code' }, [el('small', { text: 'Team name' }), el('b', { text: state.team }), el('small', { text: 'Completion code' }), el('b', { class: 'mono', text: state.code })]),
      el('div', { class: 'balance' }, [el('small', { text: 'CashGrab balance' }), amount]),
      safeAccountWarning(),
      close
    ]);
    if (!state.counted) {
      var t0 = null;
      requestAnimationFrame(function f(t) {
        if (!t0) t0 = t;
        var k = Math.min((t - t0) / 2200, 1);
        amount.textContent = money(Math.round(CONFIG.BALANCE * (1 - k)));
        if (k < 1) requestAnimationFrame(f); else { state.counted = true; save(); }
      });
    } else amount.textContent = '£0';
  }

  function safeAccountWarning() {
    return el('div', { class: 'warn' }, [
      el('b', { text: 'Remember' }),
      el('p', { text: 'Police and banks will never ask you to move your money to a “safe account”. If someone does, stop and contact your bank using a number you trust.' })
    ]);
  }

  function takedownScreen() {
    document.body.classList.add('takedown');
    var rows = ['Ticket Tout Hub', 'Crypto Cash Hub', 'myMessage', 'Details Database'].map(function (n, i) {
      var li = el('li', {}, [el('span', { text: n }), el('b', { text: 'OFFLINE' })]);
      li.style.animationDelay = (0.5 + i * 0.5) + 's';
      return li;
    });
    var hints = hintCount();
    show([
      el('div', { class: 'over' }, [
        el('div', { class: 'shield', text: '✓' }),
        el('h2', { text: 'Operation disrupted' }),
        el('p', { text: 'CashGrab Hub has been shut down.' })
      ]),
      el('ul', { class: 'services' }, rows),
      el('div', { class: 'result' }, [
        el('div', {}, [el('b', { text: state.team }), el('small', { text: 'Team' })]),
        el('div', {}, [el('b', { text: String(hints) }), el('small', { text: 'Hints' })]),
        el('div', {}, [el('b', { text: String(state.wrong) }), el('small', { text: 'Wrong answers' })])
      ]),
      state.sent ? null : el('div', { class: 'code' }, [el('small', { text: 'Backup code, if not yet entered' }), el('b', { class: 'mono', text: state.code })]),
      el('div', { class: 'lesson' }, [el('h2', { text: 'Talk it through' }), el('p', { text: 'Sarah was being recruited while already investing. David sent £450. Who would you safeguard first, and what would you tell them?' })]),
      safeAccountWarning()
    ]);
  }

  function render() {
    clearInterval(lockTimer);
    try {
      if (state.closed) takedownScreen();
      else if (state.step >= 5) seizedScreen();
      else if (view !== null && view >= 0 && view < state.step) recapScreen(view);
      else if (state.step === 4) { view = null; seizeScreen(); }
      else { view = null; stepScreen(state.step); }
    } catch (e) { failed(); }
  }
  // if anything still goes wrong the page says so, and offers a way out, instead of staying blank
  function failed() {
    var again = el('button', { type: 'button', class: 'go', text: 'Start the Admin steps again' });
    again.addEventListener('click', function () {
      var keepTeam = state && typeof state.team === 'string' ? state.team : '';
      state = fresh(); state.team = keepTeam; save();
      try { render(); } catch (e) { location.reload(); }
    });
    show([
      el('h2', { text: 'Admin couldn’t load' }),
      el('p', { class: 'intro', text: 'The progress saved on this phone may be out of date. Starting again keeps your hints count and takes a moment.' }),
      again
    ]);
  }

  if (root) { save(); render(); }
})();
