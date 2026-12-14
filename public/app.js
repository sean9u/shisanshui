/* =====================================================================
   十三水 · 联机版客户端
   服务端是唯一裁判：发牌、校验、结算都在服务端，这里只负责界面与输入
   ===================================================================== */
(function () {
  'use strict';

  var E = window.ENGINE;
  var $ = function (s) { return document.querySelector(s); };
  var cardOf = function (id) { return { r: Math.floor(id / 4), s: id % 4, id: id }; };
  var isRed = function (c) { return c.s === 1 || c.s === 3; };
  var ROW_NAMES = ['头道', '中道', '尾道'];
  var ROW_CAP = [3, 5, 5];

  var S = {
    ws: null, connected: false, retryTimer: null, dotTimer: null,
    pid: null, token: null,
    room: null, me: null,
    allCards: [], placed: [[], [], []], selected: [],
    dirty: false, submitted: false, roundKey: null,
    result: null, offset: 0, tickTimer: null, resClosedKey: null
  };

  /* ---------------- 连接 ---------------- */
  function wsUrl() {
    var p = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return p + '//' + location.host + '/ws';
  }
  function setDot(on, txt) {
    var d = $('#dot');
    if (!d) return;
    d.classList.toggle('on', !!on);
    $('#dotTxt').textContent = txt || (on ? '已连接' : '未连接');
  }
  function send(obj) {
    if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(obj));
    else toast('还没连上服务器');
  }
  function connect() {
    if (S.ws && (S.ws.readyState === 0 || S.ws.readyState === 1)) return;
    var ws;
    try { ws = new WebSocket(wsUrl()); } catch (e) { setTimeout(connect, 2000); return; }
    S.ws = ws;
    ws.onopen = function () {
      S.connected = true;
      setDot(true);
      var s = loadSession();
      if (s) send({ t: 'resume', room: s.room, pid: s.pid, token: s.token });
    };
    ws.onmessage = function (ev) {
      var m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      onMsg(m);
    };
    ws.onclose = function () {
      S.connected = false;
      setDot(false, '重连中');
      clearTimeout(S.retryTimer);
      S.retryTimer = setTimeout(connect, 1500);
    };
    ws.onerror = function () {};
  }
  /* 心跳：既保连接，也让免费云不被判空闲 */
  setInterval(function () {
    if (S.ws && S.ws.readyState === 1) send({ t: 'ping' });
  }, 20000);

  /* ---------------- 本地存储 ---------------- */
  function loadSession() {
    try { return JSON.parse(localStorage.getItem('sss13_sess') || 'null'); } catch (e) { return null; }
  }
  function saveSession(o) {
    try { localStorage.setItem('sss13_sess', JSON.stringify(o)); } catch (e) {}
  }
  function clearSession() {
    try { localStorage.removeItem('sss13_sess'); } catch (e) {}
  }
  function loadName() {
    try { return localStorage.getItem('sss13_name') || ''; } catch (e) { return ''; }
  }
  function saveName(n) {
    try { localStorage.setItem('sss13_name', n); } catch (e) {}
  }

  /* ---------------- 消息 ---------------- */
  function onMsg(m) {
    if (m.t === 'joined') {
      S.pid = m.pid; S.token = m.token;
      saveSession({ room: m.room, pid: m.pid, token: m.token });
      return;
    }
    if (m.t === 'state') { applyState(m); return; }
    if (m.t === 'error') { toast(m.msg || '出错了'); return; }
    if (m.t === 'expired') {
      clearSession();
      S.room = null; S.pid = null; S.token = null; S.result = null;
      showScreen('home');
      toast('房间已失效，重新建一个吧');
      return;
    }
    if (m.t === 'left') {
      clearSession();
      S.room = null; S.result = null;
      showScreen('home');
      return;
    }
  }

  function applyState(m) {
    S.offset = m.now - Date.now();
    S.room = m.room;
    S.me = m.me;
    S.result = m.result || null;

    var phase = m.room.phase;
    var key = m.room.id + '#' + m.room.round;

    if (phase === 'playing') {
      S.lastPlayedKey = key;
      if (S.roundKey !== key) {
        S.roundKey = key;
        S.resClosedKey = null;
        $('#anaOverlay').hidden = true;
        $('#btnResOpen').hidden = true;
        var p0 = m.placed || { head: [], mid: [], tail: [] };
        S.placed = [p0.head.slice(), p0.mid.slice(), p0.tail.slice()];
        S.allCards = (m.hand || []).concat(p0.head, p0.mid, p0.tail);
        S.selected = [];
        S.dirty = false;
        S.submitted = !!(m.me && m.me.submitted);
      } else if (!S.dirty) {
        var p = m.placed || { head: [], mid: [], tail: [] };
        if (!S.allCards || !S.allCards.length) S.allCards = [].concat(p.head, p.mid, p.tail);
        S.placed = [p.head.slice(), p.mid.slice(), p.tail.slice()];
        S.submitted = !!(m.me && m.me.submitted);
        S.selected = [];
      }
    } else {
      S.selected = [];
    }

    if (!S.room) { showScreen('home'); return; }
    if (S.room.phase === 'lobby') {
      showScreen('room');
      renderRoom();
      $('#resOverlay').hidden = true;
      $('#btnResOpen').hidden = true;
      $('#anaOverlay').hidden = true;
    } else {
      showScreen('table');
      renderTable();
      var rk = S.room.id + '#' + S.room.round;
      if (S.result) {
        renderResult(S.result);
        recordHistory(m);
        var closed = S.resClosedKey === rk;
        $('#resOverlay').hidden = closed;
        $('#btnResOpen').hidden = !closed;
        if (closed) $('#anaOverlay').hidden = true;
      } else {
        $('#resOverlay').hidden = true;
        $('#btnResOpen').hidden = true;
        $('#anaOverlay').hidden = true;
      }
    }
    startTick();
  }

  function showScreen(name) {
    $('#home').hidden = name !== 'home';
    $('#room').hidden = name !== 'room';
    $('#table').hidden = name !== 'table';
  }

  /* ---------------- 房间 ---------------- */
  function renderRoom() {
    var r = S.room;
    $('#roomCode').textContent = r.id;
    var mySeat = S.me ? S.me.seat : -1;
    var html = '';
    for (var i = 0; i < 4; i++) {
      var p = r.seats[i];
      if (!p) {
        html += '<div class="seat empty"><span>座位 ' + (i + 1) + '</span><span style="margin-left:auto">空着</span></div>';
        continue;
      }
      var tags = '';
      if (p.isHost) tags += '<span class="tag host">房主</span>';
      if (p.bot) tags += '<span class="tag bot">AI</span>';
      if (i === mySeat) tags += '<span class="tag">你</span>';
      var st = p.bot ? '自动' : (p.connected ? '在线' : '掉线');
      html += '<div class="seat"><span class="nm">' + esc(p.name) + '</span>' + tags +
        '<span class="st">' + st + '</span></div>';
    }
    $('#seatList').innerHTML = html;

    var isHost = S.me && S.me.isHost;
    $('#btnStart').hidden = !isHost;
    var n = r.seats.filter(function (x) { return x && !x.bot; }).length;
    $('#roomTip').textContent = isHost
      ? ('现在房间里有 ' + n + ' 个真人，空位开局时自动补 AI。把房号 ' + r.id + ' 或链接发给朋友。')
      : '等房主开局。没进去的人可以用房号 ' + r.id + ' 进来。';
  }

  /* ---------------- 牌桌 ---------------- */
  function opponents() {
    var out = [];
    for (var i = 0; i < 4; i++) {
      if (i === S.me.seat) continue;
      out.push({ seat: i, p: S.room.seats[i] });
    }
    return out;
  }

  function renderTable() {
    var r = S.room;
    $('#tRound').textContent = '第 ' + r.round + ' 局';
    $('#tCode').textContent = '房号 ' + r.id;

    /* 对手 */
    var html = '';
    opponents().forEach(function (o) {
      var p = o.p;
      if (!p) { html += '<div class="op"><div class="n">空位</div><div class="s">—</div></div>'; return; }
      var status = '';
      var cls = 's';
      if (S.result) { status = '已亮牌'; }
      else if (p.bot) { cls += ' ok'; status = 'AI 已摆好'; }
      else if (p.submitted) { cls += ' ok'; status = '已摆好'; }
      else if (!p.connected) { status = '掉线'; }
      else { status = '摆牌中'; }
      html += '<div class="op"><div class="n">' + esc(p.name) + '</div><div class="' + cls + '">' + status + '</div>';
      if (S.result && S.result.seats && S.result.seats[o.seat]) {
        var s = S.result.seats[o.seat];
        html += '<div class="r"><span class="lb">头</span>' + seatRow(s.head, s, 3) + '</div>';
        html += '<div class="r"><span class="lb">中</span>' + seatRow(s.mid, s, 5) + '</div>';
        html += '<div class="r"><span class="lb">尾</span>' + seatRow(s.tail, s, 5) + '</div>';
      }
      html += '</div>';
    });
    $('#ops').innerHTML = html;

    /* 我的三道 */
    var rhtml = '';
    for (var ri = 0; ri < 3; ri++) {
      var arr = S.placed[ri];
      var full = arr.length === ROW_CAP[ri];
      var canPlace = S.placed[0].length + S.placed[1].length + S.placed[2].length < 13;
      rhtml += '<div class="rowBox' + (full ? ' full' : '') + (S.selected.length && canPlace ? ' active' : '') + '" data-slot="' + ri + '">' +
        '<div class="rowLabel"><span class="t">' + ROW_NAMES[ri] + '</span><span class="c">' + arr.length + '/' + ROW_CAP[ri] + '</span></div>' +
        '<div class="slot">' +
        (arr.length
          ? arr.map(function (id) { return cardHTML(id, '', 'data-out="' + id + '"'); }).join('')
          : '<span class="ph">点这里放 ' + ROW_CAP[ri] + ' 张</span>') +
        '</div>' + typeTag(ri, arr) + '</div>';
    }
    $('#myRows').innerHTML = rhtml;

    /* 手牌 */
    var used = S.placed[0].concat(S.placed[1], S.placed[2]);
    var hand = S.allCards.filter(function (id) { return used.indexOf(id) < 0; });
    hand.sort(function (a, b) {
      var ca = cardOf(a), cb = cardOf(b);
      return cb.r - ca.r || ca.s - cb.s;
    });
    $('#handCount').textContent = hand.length;
    $('#hand').innerHTML = hand.map(function (id) {
      return cardHTML(id, S.selected.indexOf(id) >= 0 ? 'sel' : '', 'data-hand="' + id + '"');
    }).join('');

    /* 提示条 */
    renderNotice();

    /* 按钮 */
    var done = used.length === 13;
    $('#btnAuto').disabled = !!S.submitted;
    $('#btnClear').disabled = !!S.submitted || used.length === 0;
    $('#btnSubmit').textContent = S.submitted ? '已提交' : '摆好了';
    $('#btnSubmit').disabled = !!S.submitted;
  }

  function seatRow(cards, s, cap) {
    if (s.special) return '<span class="ht">' + s.special.name + '</span>';
    if (!cards || !cards.length) return '<span class="ht">—</span>';
    var h = cap === 3 ? E.eval3(cards.map(cardOf)) : E.eval5(cards.map(cardOf));
    var b = E.bonusOf(h, cap === 3 ? 0 : (cards === s.mid ? 1 : 2));
    return '<span class="ht">' + h.name + (b > 1 ? ' +' + b : '') + '</span>';
  }

  function typeTag(row, arr) {
    if (arr.length !== ROW_CAP[row]) return '';
    var h = row === 0 ? E.eval3(arr.map(cardOf)) : E.eval5(arr.map(cardOf));
    var b = E.bonusOf(h, row);
    return '<span class="htype">' + h.name + (b > 1 ? ' <em>+' + b + '</em>' : '') + '</span>';
  }

  function renderNotice() {
    var n = $('#notice');
    if (!S.room || S.room.phase !== 'playing') { n.hidden = true; return; }
    n.hidden = false;

    if (S.me && S.me.special && !S.submitted) {
      n.className = 'notice good';
      n.innerHTML = '<span>你有【' + S.me.special.name + '】，亮牌每家收 ' + S.me.special.pay + ' 水</span>' +
        '<button class="btn" id="btnDeclare">亮牌</button>';
      $('#btnDeclare').onclick = function () { send({ t: 'declare' }); S.submitted = true; renderTable(); };
      return;
    }
    if (S.submitted) {
      n.className = 'notice good';
      n.innerHTML = '<span>已经交牌，等其他人…</span>';
      return;
    }
    var used = S.placed[0].concat(S.placed[1], S.placed[2]);
    if (used.length === 13) {
      var h3 = E.eval3(S.placed[0].map(cardOf));
      var m5 = E.eval5(S.placed[1].map(cardOf));
      var t5 = E.eval5(S.placed[2].map(cardOf));
      var bad = !(E.cmpHand(h3, m5) < 0 && E.cmpHand(m5, t5) <= 0);
      if (bad) {
        n.className = 'notice bad';
        n.innerHTML = '<span>牌力顺序反了，这样是倒水（每家赔 6 水）</span>';
      } else {
        n.className = 'notice good';
        n.innerHTML = '<span>' + h3.name + ' · ' + m5.name + ' · ' + t5.name + '，顺序正确</span>';
      }
      return;
    }
    n.className = 'notice info';
    n.innerHTML = '<span>已摆 ' + used.length + ' / 13 张，头道 &lt; 中道 ≤ 尾道</span>';
  }

  /* 倒计时 */
  function startTick() {
    if (S.tickTimer) return;
    S.tickTimer = setInterval(tick, 500);
    tick();
  }
  function tick() {
    var el = $('#tTimer');
    if (!el) return;
    if (!S.room || S.room.phase !== 'playing') { el.textContent = S.room && S.room.phase === 'settled' ? '本局结束' : '—'; el.classList.remove('warn'); return; }
    if (!S.room.limitSec) { el.textContent = '不限时'; el.classList.remove('warn'); return; }
    var left = Math.max(0, Math.ceil((S.room.deadline - (Date.now() + S.offset)) / 1000));
    el.textContent = left > 0 ? ('剩 ' + left + ' 秒') : '时间到，结算中…';
    el.classList.toggle('warn', left <= 10);
  }

  /* ---------------- 结算 ---------------- */
  function renderResult(res) {
    if (!res.seats) return;
    $('#anaBox').hidden = true;
    $('#anaBox').innerHTML = '';
    var grid = '';
    for (var i = 0; i < 4; i++) {
      var s = res.seats[i];
      var d = res.delta ? res.delta[i] : 0;
      var cls = d > 0 ? 'plus' : d < 0 ? 'minus' : 'zero';
      var body = '';
      if (s.special) {
        body = '<div class="spNote">' + s.special.name + '（每家 ' + s.special.pay + ' 水）</div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:2px">' + (s.all || []).map(miniHTML).join('') + '</div>';
      } else {
        if (s.douShui) body += '<div class="spNote bad">倒水</div>';
        body += resRowHTML('头', s.head, s, 3);
        body += resRowHTML('中', s.mid, s, 5);
        body += resRowHTML('尾', s.tail, s, 5);
      }
      grid += '<div class="resCol"><div class="resName">' + esc(s.name) + (s.bot ? ' · AI' : '') + '</div>' +
        '<div class="resDelta ' + cls + '">' + (d > 0 ? '+' : '') + d + ' 水</div>' + body + '</div>';
    }
    $('#resGrid').innerHTML = grid;

    var lines = [];
    (res.pairs || []).forEach(function (pr) {
      var ni = nameAt(res, pr.i), nj = nameAt(res, pr.j);
      if (pr.kind === 'special') {
        if (pr.tie) { lines.push({ rk: ni + ' ↔ ' + nj, html: '同为特殊牌型，平局' }); return; }
        var wn = nameAt(res, pr.winner);
        lines.push({ rk: ni + ' ↔ ' + nj, html: '<b>' + esc(wn) + '</b> 亮牌，收 <b>' + pr.value + ' 水</b>' });
        return;
      }
      var txt = (pr.rows || []).map(function (rw) {
        if (rw.by === null || rw.by === undefined) return ROW_NAMES[rw.r] + ' 平';
        return ROW_NAMES[rw.r] + ' ' + esc(nameAt(res, rw.by)) + ' +' + rw.v + (rw.v > 1 ? '(加注)' : '');
      }).join(' · ');
      var tag = '';
      if (pr.allWin) tag = (res.sweptAll && res.sweptAll[pr.i]) ? '全垒打 ×4' : '打枪 ×2';
      else if (pr.allLose) tag = (res.sweptAll && res.sweptAll[pr.j]) ? '全垒打 ×4' : '打枪 ×2';
      txt += '　' + (tag ? '<b style="color:#ffe0a3">' + tag + '</b> ' : '') +
        '→ <b>' + (pr.final > 0 ? '+' : '') + pr.final + '</b> 水';
      lines.push({ rk: ni + ' ↔ ' + nj, html: txt });
    });
    $('#resDetail').innerHTML = lines.map(function (l) {
      return '<div class="ln"><span class="rk">' + l.rk + '</span>' + l.html + '</div>';
    }).join('');

    var isHost = S.me && S.me.isHost;
    $('#btnNext').hidden = !isHost;
    $('#nextTip').hidden = !!isHost;
    if (res.totals) $('#tRound').textContent = '第 ' + res.round + ' 局结束';
  }

  function resRowHTML(lb, cards, s, cap) {
    if (!cards || !cards.length) return '<div class="resRow"><span class="lb">' + lb + '</span><span class="ht">—</span></div>';
    var h = cap === 3 ? E.eval3(cards.map(cardOf)) : E.eval5(cards.map(cardOf));
    var b = E.bonusOf(h, cap === 3 ? 0 : (lb === '中' ? 1 : 2));
    return '<div class="resRow"><span class="lb">' + lb + '</span>' +
      cards.map(miniHTML).join('') +
      '<span class="ht">' + h.name + (b > 1 ? ' +' + b : '') + '</span></div>';
  }

  function nameAt(res, seat) {
    var s = res.seats && res.seats[seat];
    return s ? s.name : ('座位' + (seat + 1));
  }

  /* ---------------- 卡牌 HTML ---------------- */
  function cardHTML(id, cls, attr) {
    var c = cardOf(id);
    return '<div class="card ' + (isRed(c) ? 'red ' : '') + (cls || '') + '" ' + (attr || '') + '>' +
      '<span class="r">' + E.rankLabel(c.r) + '</span><span class="s">' + E.SUITS[c.s] + '</span></div>';
  }
  function miniHTML(id) {
    var c = cardOf(id);
    return '<div class="card mini ' + (isRed(c) ? 'red' : '') + '">' +
      '<span class="r">' + E.rankLabel(c.r) + '</span><span class="s">' + E.SUITS[c.s] + '</span></div>';
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------------- 操作 ---------------- */
  function placeSelected(row) {
    if (S.submitted || !S.selected.length) return;
    var used = S.placed[0].length + S.placed[1].length + S.placed[2].length;
    if (used + S.selected.length > 13) return;
    if (S.placed[row].length + S.selected.length > ROW_CAP[row]) {
      toast(ROW_NAMES[row] + '只能放 ' + ROW_CAP[row] + ' 张');
      return;
    }
    S.placed[row] = S.placed[row].concat(S.selected);
    S.selected = [];
    S.dirty = true;
    renderTable();
  }

  function takeBack(id) {
    if (S.submitted) { toast('已经交牌了，等这把结算'); return; }
    for (var r = 0; r < 3; r++) {
      var i = S.placed[r].indexOf(id);
      if (i >= 0) { S.placed[r].splice(i, 1); S.dirty = true; renderTable(); return; }
    }
  }

  function autoArrange() {
    if (S.submitted) return;
    var all = S.allCards.slice();
    if (all.length !== 13) { toast('牌数不对'); return; }
    var best = E.bestArrangements(all.map(cardOf), 1)[0];
    if (!best) { toast('这手牌摆不出合法牌型'); return; }
    S.placed = [
      best.head.map(function (c) { return c.id; }),
      best.mid.map(function (c) { return c.id; }),
      best.tail.map(function (c) { return c.id; })
    ];
    S.selected = [];
    S.dirty = true;
    renderTable();
  }

  function clearAll() {
    if (S.submitted) return;
    S.placed = [[], [], []];
    S.selected = [];
    S.dirty = true;
    renderTable();
  }

  function submit() {
    if (S.submitted) return;
    var used = S.placed[0].length + S.placed[1].length + S.placed[2].length;
    if (used !== 13) { toast('还有 ' + (13 - used) + ' 张牌没摆'); return; }
    var h3 = E.eval3(S.placed[0].map(cardOf));
    var m5 = E.eval5(S.placed[1].map(cardOf));
    var t5 = E.eval5(S.placed[2].map(cardOf));
    var bad = !(E.cmpHand(h3, m5) < 0 && E.cmpHand(m5, t5) <= 0);
    if (bad && !window.confirm('牌力顺序反了（要 头道 < 中道 ≤ 尾道），这样算倒水，每家赔 6 水。确定这样交？')) return;
    send({ t: 'arrange', head: S.placed[0], mid: S.placed[1], tail: S.placed[2] });
    S.submitted = true;
    S.dirty = false;
    renderTable();
  }

  /* ---------------- 战绩 ---------------- */
  var HIST_KEY = 'sss13_hist';
  var SYNC_KEY = 'sss13_sync';
  function loadHist() {
    try { var a = JSON.parse(localStorage.getItem(HIST_KEY) || '[]'); return Array.isArray(a) ? a : []; }
    catch (e) { return []; }
  }
  function saveHist(a) {
    try { localStorage.setItem(HIST_KEY, JSON.stringify(a.slice(0, 60))); } catch (e) {}
  }
  function loadSync() {
    try { return localStorage.getItem(SYNC_KEY) || ''; } catch (e) { return ''; }
  }
  function saveSync(v) {
    try { localStorage.setItem(SYNC_KEY, v); } catch (e) {}
  }
  function setSyncTip(txt) {
    var el = $('#syncTip');
    if (el) el.textContent = txt || '';
  }
  function newRecId() {
    return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }
  function pushCloud(rec) {
    var code = loadSync();
    if (!code) return;
    fetch('/api/hist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code, record: rec })
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (j && j.ok) setSyncTip('云端已同步，共 ' + j.count + ' 局');
      else setSyncTip('这局只存在本机：' + ((j && (j.msg || j.error)) || '云端没接收'));
    }).catch(function () { setSyncTip('这局只存在本机（网络问题）'); });
  }
  function refreshCloud() {
    var code = loadSync();
    if (!code) { setSyncTip('没填同步码：战绩只存这台设备'); return; }
    setSyncTip('正在从云端拉取…');
    fetch('/api/hist?code=' + encodeURIComponent(code))
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok) { setSyncTip('云端不可用：' + ((j && (j.msg || j.error)) || '未知原因')); return; }
        var cloud = j.records || [];
        var map = {};
        loadHist().concat(cloud).forEach(function (r) {
          if (!r) return;
          map[r.id || ((r.room || '') + '#' + r.round + '#' + r.t)] = r;
        });
        var merged = Object.keys(map).map(function (k) { return map[k]; })
          .sort(function (a, b) { return (b.t || 0) - (a.t || 0); })
          .slice(0, 60);
        saveHist(merged);
        renderHist();
        setSyncTip('云端 ' + cloud.length + ' 局 · 本机合并后 ' + merged.length + ' 局');
      })
      .catch(function () { setSyncTip('云端不可用（网络问题）'); });
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function fmtTime(t) {
    var d = new Date(t);
    return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function recordHistory(m) {
    if (!m.result || !m.result.seats || !m.me) return;
    var key = m.room.id + '#' + m.room.round;
    if (S.histKey === key) return;
    if (S.lastPlayedKey !== key) return;   // 中途进房间看别人的结算，不算我的战绩
    S.histKey = key;
    var res = m.result, me = m.me.seat;
    var rec = {
      id: newRecId(),
      t: Date.now(), room: m.room.id, round: m.room.round, seat: me,
      delta: res.delta ? res.delta[me] : 0,
      total: res.totals ? res.totals[me] : 0,
      seats: res.seats.map(function (s) {
        return {
          name: s.name, bot: !!s.bot, seat: s.seat,
          special: s.special ? s.special.name : null,
          douShui: !!s.douShui, head: s.head, mid: s.mid, tail: s.tail,
          all: s.all, delta: res.delta ? res.delta[s.seat] : 0
        };
      })
    };
    var h = loadHist();
    h.unshift(rec);
    saveHist(h);
    pushCloud(rec);
  }
  function seatRowText(s) {
    if (s.special) return s.special;
    if (s.douShui) return '倒水';
    var h3 = E.eval3((s.head || []).map(cardOf));
    var m5 = E.eval5((s.mid || []).map(cardOf));
    var t5 = E.eval5((s.tail || []).map(cardOf));
    return h3.name + ' / ' + m5.name + ' / ' + t5.name;
  }
  function dcls(v) { return v > 0 ? 'plus' : v < 0 ? 'minus' : 'zero'; }
  function sign(v) { return (v > 0 ? '+' : '') + v; }
  function seatCardsHTML(s) {
    var row = function (label, ids) {
      if (!ids || !ids.length) return '';
      return '<div class="hrow"><span class="lb">' + label + '</span>' + ids.map(miniHTML).join('') + '</div>';
    };
    if (s.special) return row('牌', s.all);
    return row('头', s.head) + row('中', s.mid) + row('尾', s.tail);
  }
  function renderHist() {
    var h = loadHist();
    var sum = 0;
    h.forEach(function (r) { sum += r.delta; });
    $('#histSum').innerHTML = h.length
      ? ('最近 ' + h.length + ' 局，累计 <b class="' + dcls(sum) + '">' + sign(sum) + '</b> 水（点一条看那局四家的牌）')
      : '还没有记录。打完一局就会自动存下来。';
    if (!h.length) { $('#histList').innerHTML = '<div class="histEmpty">空空的</div>'; return; }
    $('#histList').innerHTML = h.map(function (r, i) {
      var body = r.seats.map(function (s) {
        var mine = s.seat === r.seat;
        return '<div class="hseat"><div class="hseatHead">' +
          '<span class="nm"' + (mine ? ' style="color:#ffe0a3"' : '') + '>' +
          esc(s.name) + (s.bot ? '·AI' : '') + '</span>' +
          '<span class="htype">' + seatRowText(s) + '</span>' +
          '<span class="' + dcls(s.delta) + '">' + sign(s.delta) + '</span>' +
          '</div>' + seatCardsHTML(s) + '</div>';
      }).join('');
      return '<div class="histItem"><div class="histHead" data-hist="' + i + '">' +
        '<span class="when">' + fmtTime(r.t) + '</span>' +
        '<span class="room">房 ' + r.room + ' · 第 ' + r.round + ' 局</span>' +
        '<span class="dd ' + dcls(r.delta) + '">' + sign(r.delta) + '</span></div>' +
        '<div class="histBody" data-body="' + i + '" hidden>' + body +
        '<div style="margin-top:4px;color:#8fae9f">这一局结束时累计 ' + sign(r.total) + ' 水</div></div></div>';
    }).join('');
  }

  /* ---------------- 本局分析 ---------------- */
  function rowsOfSeat(s) {
    if (s.special) return null;
    return [E.eval3((s.head || []).map(cardOf)), E.eval5((s.mid || []).map(cardOf)), E.eval5((s.tail || []).map(cardOf))];
  }
  function handOfSeat(s) {
    if (s.special) return (s.all || []).slice();
    return [].concat(s.head || [], s.mid || [], s.tail || []);
  }
  function cardsLine(ids) {
    return '<div class="anaCards">' + ids.map(miniHTML).join('') + '</div>';
  }
  function runAnalyze() {
    var res = S.result;
    if (!res || !res.seats || !S.me) { toast('这局还没结束，没有可分析的牌'); return; }
    var me = S.me.seat;
    var box = $('#anaBox');
    box.hidden = false;
    box.scrollTop = 0;
    box.innerHTML = '<div class="tip">正在穷举所有摆法，稍等一下…</div>';
    $('#anaOverlay').hidden = false;

    setTimeout(function () {
      var t0 = Date.now();
      try {
        var mine = res.seats[me];
        var cards = handOfSeat(mine);
        if (cards.length !== 13) { box.innerHTML = '<div class="tip">这局的牌不完整，分析不了。</div>'; return; }

      var opps = [];
      res.seats.forEach(function (s, i) {
        if (i === me) return;
        opps.push({ rows: rowsOfSeat(s), douShui: !!s.douShui, special: s.special ? { name: s.special.name, pay: s.special.pay } : null });
      });

      var out = [];
      var actualDelta = res.delta ? res.delta[me] : 0;
      var actualRows = rowsOfSeat(mine);
      var actualCheck = actualRows && !mine.douShui ? E.myDelta(actualRows, opps, false).delta : null;

      var sp = null;
      try { sp = E.detectSpecial(cards.map(cardOf)); } catch (e) {}
      var spGain = sp ? sp.pay * opps.length : 0;

      out.push('<div class="anaTitle">你这一手的 13 张</div>' + cardsLine(cards.slice().sort(function (a, b) {
        return Math.floor(b / 4) - Math.floor(a / 4) || (a % 4) - (b % 4);
      })));

      /* 实际 */
      out.push('<div class="anaTitle">你这局的摆法</div>');
      if (mine.special) {
        out.push('<div>亮牌【' + mine.special.name + '】，每家收 ' + mine.special.pay +
          ' 水，共 <b class="' + dcls(actualDelta) + '">' + sign(actualDelta) + '</b> 水</div>');
      } else {
        var rr = [['头', mine.head, 0], ['中', mine.mid, 1], ['尾', mine.tail, 2]];
        rr.forEach(function (it) {
          var hd = it[2] === 0 ? E.eval3(it[1].map(cardOf)) : E.eval5(it[1].map(cardOf));
          out.push('<div class="anaRow"><span class="lb">' + it[0] + '</span>' +
            it[1].map(miniHTML).join('') + '<span class="ht">' + hd.name + '</span></div>');
        });
        out.push('<div>' + (mine.douShui ? '<span class="minus">倒水（顺序反了）</span>，' : '') +
          '本局 <b class="' + dcls(actualDelta) + '">' + sign(actualDelta) + '</b> 水</div>');
      }

      /* 最优 */
      var r = E.bestAgainst(cards.map(cardOf), opps, false, 3);
      var best = r.best;
      if (!best) {
        out.push('<div class="tip">这手牌摆不出合法牌型。</div>');
      } else {
        var h = best.hands;
        out.push('<div class="anaTitle">拿同样三家对手回算，最好的摆法是</div>');
        out.push('<div class="anaRow"><span class="lb">头</span>' + best.head.map(function (c) { return miniHTML(c.id); }).join('') +
          '<span class="ht">' + h[0].name + '</span></div>');
        out.push('<div class="anaRow"><span class="lb">中</span>' + best.mid.map(function (c) { return miniHTML(c.id); }).join('') +
          '<span class="ht">' + h[1].name + '</span></div>');
        out.push('<div class="anaRow"><span class="lb">尾</span>' + best.tail.map(function (c) { return miniHTML(c.id); }).join('') +
          '<span class="ht">' + h[2].name + '</span></div>');
        out.push('<div>这样摆本局 <b class="' + dcls(best.delta) + '">' + sign(best.delta) + '</b> 水' +
          (E.myDelta(h, opps, false).sweepAll ? '（三墩全赢，能吃打枪 ×2、全垒打 ×4）' : '') + '</div>');

        var diff = best.delta - actualDelta;
        if (mine.special) {
          out.push('<div class="verdict ' + (spGain >= best.delta ? 'good' : 'hint') + '">你选择亮牌：' + spGain + ' 水' +
            (spGain >= best.delta ? '，比正常摆（' + sign(best.delta) + '）更划算，选对了。'
              : '，其实正常摆能收 ' + sign(best.delta) + ' 水，这把亮牌亏了 ' + (best.delta - spGain) + ' 水。') + '</div>');
        } else if (diff > 0) {
          out.push('<div class="verdict hint">有更好的摆法：' +
            (actualDelta < 0 && best.delta <= 0 ? '能少输 ' + diff + ' 水' : '能多收 ' + diff + ' 水') + '</div>');
        } else {
          out.push('<div class="verdict good">你这把就是最优摆法，没得挑。</div>');
        }
      }

      if (sp && !mine.special) {
        out.push('<div class="verdict hint">另外：你手上有【' + sp.name + '】，亮牌直接收 ' + spGain + ' 水（每家 ' + sp.pay + '），下次记得亮。</div>');
      }

      out.push('<div class="tip" style="margin-top:8px">说明：这是拿本局另外三家的实际牌型回算的"如果换个摆法能收多少"，共试了 ' +
        r.tried + ' 种合法摆法，用时 ' + (Date.now() - t0) + 'ms。它不预测以后遇到什么牌。</div>');
      box.innerHTML = out.join('');
      } catch (err) {
        box.innerHTML = '<div class="tip">分析出错了：' + esc(String((err && err.message) || err)) + '</div>';
      }
    }, 30);
  }

  /* ---------------- 事件 ---------------- */
  document.addEventListener('click', function (e) {
    var hand = e.target.closest('[data-hand]');
    if (hand) {
      if (S.submitted) { toast('已经交牌了，点已摆的牌可以改'); return; }
      var id = Number(hand.getAttribute('data-hand'));
      var i = S.selected.indexOf(id);
      if (i >= 0) S.selected.splice(i, 1);
      else {
        var cap = 13 - (S.placed[0].length + S.placed[1].length + S.placed[2].length);
        if (S.selected.length >= cap) return;
        S.selected.push(id);
      }
      renderTable();
      return;
    }
    var out = e.target.closest('[data-out]');
    if (out) { takeBack(Number(out.getAttribute('data-out'))); return; }
    var slot = e.target.closest('[data-slot]');
    if (slot) { placeSelected(Number(slot.getAttribute('data-slot'))); return; }
  });

  $('#btnCreate').onclick = function () {
    var name = ($('#name').value || '').trim() || '玩家';
    saveName(name);
    // 已在大厅里就别重复开房
    var sess = loadSession();
    if (sess) clearSession();
    send({ t: 'create', name: name, limitSec: Number($('#limit').value), bots: $('#bots').checked });
  };
  $('#btnJoin').onclick = function () {
    var code = ($('#code').value || '').replace(/\D/g, '');
    if (code.length !== 4) { toast('房号是 4 位数字'); return; }
    var name = ($('#name').value || '').trim() || '玩家';
    saveName(name);
    send({ t: 'join', room: code, name: name });
  };
  $('#btnShare').onclick = function () {
    var url = location.origin + location.pathname + '?r=' + (S.room ? S.room.id : '');
    var ok = function () { toast('链接已复制，发微信群里就行'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(ok, function () { prompt('复制这个链接发给朋友：', url); });
    } else {
      prompt('复制这个链接发给朋友：', url);
    }
  };
  $('#btnStart').onclick = function () { send({ t: 'start' }); };
  $('#btnExit').onclick = function () {
    send({ t: 'leave' });
    clearSession();
    S.room = null;
    showScreen('home');
  };
  $('#btnAuto').onclick = autoArrange;
  $('#btnClear').onclick = clearAll;
  $('#btnSubmit').onclick = submit;
  $('#btnNext').onclick = function () { send({ t: 'next' }); };
  $('#btnRules').onclick = function () { $('#rulesOverlay').hidden = false; };
  $('#rulesClose').onclick = function () { $('#rulesOverlay').hidden = true; };
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('#btnAna') : null;
    if (b) { runAnalyze(); }
  });
  $('#btnAnaClose').onclick = function () { $('#anaOverlay').hidden = true; };
  $('#anaOverlay').addEventListener('click', function (e) {
    if (e.target === $('#anaOverlay')) $('#anaOverlay').hidden = true;
  });
  $('#btnResClose').onclick = function () {
    S.resClosedKey = S.room ? (S.room.id + '#' + S.room.round) : null;
    $('#resOverlay').hidden = true;
    $('#anaOverlay').hidden = true;
    $('#btnResOpen').hidden = false;
  };
  $('#btnResOpen').onclick = function () {
    S.resClosedKey = null;
    $('#resOverlay').hidden = false;
    $('#btnResOpen').hidden = true;
  };
  $('#btnHist').onclick = function () { renderHist(); $('#histOverlay').hidden = false; refreshCloud(); };
  $('#btnHist2').onclick = function () { renderHist(); $('#histOverlay').hidden = false; refreshCloud(); };
  $('#btnExit2').onclick = function () { $('#btnExit').click(); };
  $('#histClose').onclick = function () { $('#histOverlay').hidden = true; };
  $('#syncSave').onclick = function () {
    var v = ($('#syncCode').value || '').trim();
    if (!/^[A-Za-z0-9_-]{4,24}$/.test(v)) { toast('同步码要 4-24 位：字母、数字、- 或 _'); return; }
    saveSync(v);
    toast('同步码已记住，正在同步战绩…');
    refreshCloud();
  };
  $('#syncCode').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') $('#syncSave').click();
  });
  $('#histClear').onclick = function () {
    var code = loadSync();
    if (!window.confirm(code ? ('清空战绩？本机和云端（同步码 ' + code + '）都会清掉') : '清空所有战绩记录？')) return;
    saveHist([]);
    renderHist();
    if (!code) return;
    fetch('/api/hist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code, action: 'clear' })
    }).then(function (r) { return r.json(); })
      .then(function (j) { toast(j && j.ok ? '本机和云端都清空了' : '本机清空了，云端没清掉'); })
      .catch(function () { toast('本机清空了，云端没清掉'); });
  };
  $('#histOverlay').addEventListener('click', function (e) {
    if (e.target === $('#histOverlay')) { $('#histOverlay').hidden = true; return; }
    var head = e.target.closest('[data-hist]');
    if (head) {
      var i = head.getAttribute('data-hist');
      var body = document.querySelector('[data-body="' + i + '"]');
      if (body) body.hidden = !body.hidden;
    }
  });
  $('#rulesOverlay').addEventListener('click', function (e) {
    if (e.target === $('#rulesOverlay')) $('#rulesOverlay').hidden = true;
  });

  function toast(msg) {
    var t = $('#toast');
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(toast._h);
    toast._h = setTimeout(function () { t.classList.remove('on'); }, 1900);
  }

  /* ---------------- 启动 ---------------- */
  (function boot() {
    var nm = loadName();
    if (nm) $('#name').value = nm;
    var sc = loadSync();
    if (sc) $('#syncCode').value = sc;
    var q = new URLSearchParams(location.search);
    var r = (q.get('r') || '').replace(/\D/g, '');
    if (r) {
      $('#code').value = r;
      $('#code').scrollIntoView({ block: 'center' });
    }
    showScreen('home');
    connect();
    setDot(false, '连接中');
  })();
})();