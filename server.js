/* =====================================================================
   十三水 · 联机服务端（Node + ws，无数据库，房间状态存内存）
   - 发牌、摆牌校验、结算全部在服务端完成，客户端改不了牌
   - 缺人自动补 AI，房主一个人也能开局
   - 断线可用 token 重连回原座位
   ===================================================================== */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const E = require('./engine.js');

const PORT = Number(process.env.PORT) || 8080;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_ROOMS = 500;

const rooms = new Map();

/* ---------------- 小工具 ---------------- */
const rid = () => crypto.randomBytes(9).toString('hex');
const cardObj = id => ({ r: Math.floor(id / 4), s: id % 4, id });
const cardsOf = arr => arr.map(cardObj);

function shuffle(a){
  for (let i = a.length - 1; i > 0; i--){
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function deckIds(){
  const ids = [];
  for (let s = 0; s < 4; s++) for (let r = 2; r <= 14; r++) ids.push(r * 4 + s);
  return ids;
}
function code4(){
  let c;
  do { c = String(1000 + Math.floor(Math.random() * 9000)); } while (rooms.has(c));
  return c;
}
function normLimit(v){
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return 0;
  return Math.min(300, Math.max(15, Math.round(n)));
}
function cleanName(s){
  const t = String(s || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 8);
  return t || '玩家';
}

/* ---------------- 房间与玩家 ---------------- */
function newPlayer(name, bot){
  return {
    pid: bot ? 'bot_' + rid().slice(0, 8) : rid(),
    token: rid(),
    name: cleanName(name),
    bot: !!bot,
    ws: null,
    submitted: false,
    placed: null,
    declared: null,
    connected: !!bot
  };
}

function createRoom(limitSec, fillBots){
  const room = {
    id: code4(),
    hostPid: null,
    limitSec: normLimit(limitSec),
    fillBots: fillBots !== false,
    phase: 'lobby',
    round: 0,
    seats: [null, null, null, null],
    hands: [[], [], [], []],
    deadline: 0,
    timer: null,
    result: null,
    totals: [0, 0, 0, 0],
    lastActive: Date.now()
  };
  rooms.set(room.id, room);
  return room;
}

const seatOf = (room, pid) => room.seats.findIndex(p => p && p.pid === pid);
const humans = room => room.seats.filter(p => p && !p.bot);
/* 该结算了：真人要么已交牌，要么已经掉线（掉线的服务端自动帮摆） */
const readyToSettle = room => humans(room).every(p => p.submitted || !p.connected);
const humanCount = room => humans(room).length;

function send(ws, obj){
  if (ws && ws.readyState === 1){
    try { ws.send(JSON.stringify(obj)); } catch (e) { /* ignore */ }
  }
}

function stateFor(room, seat){
  const p = room.seats[seat];
  const hand = room.hands[seat] || [];
  const placed = p && p.placed ? p.placed : { head: [], mid: [], tail: [] };
  const used = new Set([].concat(placed.head, placed.mid, placed.tail));

  let mySpecial = null;
  if (room.phase === 'playing' && hand.length === 13){
    mySpecial = E.detectSpecial(cardsOf(hand));
  }

  return {
    t: 'state',
    now: Date.now(),
    room: {
      id: room.id,
      phase: room.phase,
      round: room.round,
      host: room.hostPid,
      limitSec: room.limitSec,
      deadline: room.deadline,
      seats: room.seats.map((q, i) => q ? {
        seat: i, name: q.name, bot: q.bot, connected: q.connected,
        submitted: q.submitted, isHost: q.pid === room.hostPid
      } : null)
    },
    me: {
      seat: seat,
      pid: p ? p.pid : null,
      name: p ? p.name : '',
      submitted: p ? p.submitted : false,
      isHost: p ? p.pid === room.hostPid : false,
      special: p && p.declared ? p.declared : mySpecial
    },
    hand: room.phase === 'playing' ? hand.filter(id => !used.has(id)) : [],
    placed: room.phase === 'playing' ? placed : null,
    result: room.result
  };
}

function broadcast(room){
  room.lastActive = Date.now();
  room.seats.forEach((p, seat) => {
    if (p && !p.bot && p.ws) send(p.ws, stateFor(room, seat));
  });
}

/* ---------------- 开局 / 摆牌 / 结算 ---------------- */
function startRound(room){
  if (room.phase === 'playing') return { err: '这局还没打完' };
  if (room.phase === 'lobby' || room.phase === 'settled'){
    if (room.fillBots){
      const botNames = ['阿西', '阿北', '阿东'];
      for (let i = 0; i < 4; i++){
        if (!room.seats[i]){
          const b = newPlayer(botNames[(i + 2) % 3], true);
          room.seats[i] = b;
        }
      }
    } else {
      // 不补 AI：把上一局遗留的 bot 清掉，人不够就不让开
      room.seats = room.seats.map(p => (p && p.bot) ? null : p);
      if (room.seats.filter(Boolean).length < 4) return { err: '还差人（4 人才能开局），或者打开"空位补 AI"' };
    }
  }

  const ids = shuffle(deckIds());
  for (let i = 0; i < 4; i++) room.hands[i] = ids.slice(i * 13, i * 13 + 13);
  room.round += 1;
  room.phase = 'playing';
  room.result = null;
  room.seats.forEach(p => { if (p){ p.submitted = false; p.placed = null; p.declared = null; } });

  clearTimeout(room.timer);
  if (room.limitSec > 0){
    room.deadline = Date.now() + room.limitSec * 1000;
    room.timer = setTimeout(() => {
      try { settle(room, true); } catch (e) { console.error('[settle timeout]', e); }
    }, room.limitSec * 1000 + 200);
  } else {
    room.deadline = 0;
  }
  broadcast(room);
  return {};
}

function autoPlace(room, seat){
  const hand = cardsOf(room.hands[seat]);
  const sp = E.detectSpecial(hand);
  if (sp) return { special: sp, placed: null };
  const best = E.bestArrangements(hand, 1)[0];
  if (!best) return { special: null, placed: null };
  return {
    special: null,
    placed: {
      head: best.head.map(c => c.id),
      mid: best.mid.map(c => c.id),
      tail: best.tail.map(c => c.id)
    }
  };
}

function settle(room, byTimeout){
  if (room.phase !== 'playing') return;
  clearTimeout(room.timer);
  room.timer = null;

  const players = [];
  const seats = [];

  for (let seat = 0; seat < 4; seat++){
    const p = room.seats[seat];
    if (!p){ continue; }

    let special = p.declared;
    if (!special && (p.bot || byTimeout || !p.placed)){
      const auto = autoPlace(room, seat);
      if (auto.special) special = auto.special;
      if (!p.placed) p.placed = auto.placed;
    }

    if (special){
      p.declared = special;
      players.push({ id: seat, name: p.name, special: special, rows: null, douShui: false });
      seats[seat] = { seat, name: p.name, bot: p.bot, special: special, douShui: false, head: [], mid: [], tail: [], all: room.hands[seat] };
      continue;
    }

    let placed = p.placed;
    if (!placed){
      // 极端兜底：硬塞一个 3/5/5，按倒水处理
      placed = { head: room.hands[seat].slice(0, 3), mid: room.hands[seat].slice(3, 8), tail: room.hands[seat].slice(8, 13) };
      p.placed = placed;
    }

    const h3 = E.eval3(cardsOf(placed.head));
    const m5 = E.eval5(cardsOf(placed.mid));
    const t5 = E.eval5(cardsOf(placed.tail));
    const bad = !(E.cmpHand(h3, m5) < 0 && E.cmpHand(m5, t5) <= 0);

    players.push({ id: seat, name: p.name, special: null, rows: [h3, m5, t5], douShui: bad });
    seats[seat] = {
      seat, name: p.name, bot: p.bot, special: null, douShui: bad,
      head: placed.head, mid: placed.mid, tail: placed.tail
    };
  }

  if (players.length < 2){
    room.phase = 'settled';
    room.result = { round: room.round, error: '人数不足，本局作废', seats: seats, delta: [0,0,0,0], totals: room.totals, pairs: [] };
    broadcast(room);
    return;
  }

  const res = E.settleRound(players);

  players.forEach(p => { room.totals[p.id] += res.delta[p.id]; });

  const pairs = res.pairs.map(pr => {
    if (pr.kind === 'special'){
      return { i: pr.i, j: pr.j, kind: 'special', value: pr.value, winner: pr.winner, loser: pr.loser, tie: !!pr.tie };
    }
    const base = res.base[pr.i][pr.j] || {};
    return {
      i: pr.i, j: pr.j, kind: 'normal',
      rows: base.rows || [], mult: base.mult || 1, final: base.final || 0,
      allWin: !!base.allWin, allLose: !!base.allLose
    };
  });

  room.phase = 'settled';
  room.result = {
    round: room.round,
    timeout: !!byTimeout,
    seats: seats,
    delta: res.delta,
    totals: room.totals,
    pairs: pairs,
    sweptAll: res.sweptAll
  };
  broadcast(room);
}

/* ---------------- 消息处理 ---------------- */
function handle(ws, msg){
  const t = msg && msg.t;

  if (t === 'ping'){ ws.isAlive = true; return send(ws, { t: 'pong' }); }

  if (t === 'create'){
    if (rooms.size >= MAX_ROOMS) return send(ws, { t: 'error', msg: '房间太多啦，稍后再试' });
    const room = createRoom(msg.limitSec, msg.bots);
    const name = cleanName(msg.name);
    const p = newPlayer(name, false);
    room.seats[0] = p;
    room.hostPid = p.pid;
    p.ws = ws;
    p.connected = true;
    ws._room = room.id; ws._pid = p.pid;
    send(ws, { t: 'joined', room: room.id, pid: p.pid, token: p.token });
    broadcast(room);
    return;
  }

  if (t === 'join'){
    const room = rooms.get(String(msg.room || '').trim());
    if (!room) return send(ws, { t: 'error', msg: '房间不存在，房号再确认一下' });
    if (room.phase === 'playing') return send(ws, { t: 'error', msg: '这局正在打，等这局结束再进' });

    let seat = room.seats.findIndex(x => !x);
    if (seat < 0){
      seat = room.seats.findIndex(x => x && x.bot);
      if (seat < 0) return send(ws, { t: 'error', msg: '房间满了（4 人）' });
    }
    const p = newPlayer(msg.name, false);
    room.seats[seat] = p;
    if (!room.hostPid) room.hostPid = p.pid;
    p.ws = ws;
    p.connected = true;
    ws._room = room.id; ws._pid = p.pid;
    send(ws, { t: 'joined', room: room.id, pid: p.pid, token: p.token });
    broadcast(room);
    return;
  }

  if (t === 'resume'){
    const room = rooms.get(String(msg.room || '').trim());
    if (!room) return send(ws, { t: 'expired' });
    const seat = room.seats.findIndex(p => p && p.pid === msg.pid && p.token === msg.token);
    if (seat < 0) return send(ws, { t: 'expired' });
    const p = room.seats[seat];
    p.ws = ws;
    p.connected = true;
    ws._room = room.id; ws._pid = p.pid;
    send(ws, { t: 'joined', room: room.id, pid: p.pid, token: p.token, resumed: true });
    broadcast(room);
    return;
  }

  // 以下都要先绑定身份
  const room = ws._room ? rooms.get(ws._room) : null;
  if (!room) return send(ws, { t: 'error', msg: '连接已失效，请重新进房' });
  const seat = seatOf(room, ws._pid);
  if (seat < 0) return send(ws, { t: 'error', msg: '你不在这个房间里了' });
  const p = room.seats[seat];

  if (t === 'start'){
    if (room.hostPid !== p.pid) return send(ws, { t: 'error', msg: '只有房主能开局' });
    const r = startRound(room);
    if (r.err) return send(ws, { t: 'error', msg: r.err });
    return;
  }

  if (t === 'arrange'){
    if (room.phase !== 'playing') return;
    const head = Array.isArray(msg.head) ? msg.head : [];
    const mid = Array.isArray(msg.mid) ? msg.mid : [];
    const tail = Array.isArray(msg.tail) ? msg.tail : [];
    if (head.length !== 3 || mid.length !== 5 || tail.length !== 5)
      return send(ws, { t: 'error', msg: '张数不对：头 3、中 5、尾 5' });

    const all = [].concat(head, mid, tail);
    if (new Set(all).size !== 13) return send(ws, { t: 'error', msg: '有重复的牌' });
    const own = new Set(room.hands[seat]);
    if (all.some(id => !own.has(Number(id)))) return send(ws, { t: 'error', msg: '这些牌不是你的' });

    p.placed = { head: head.map(Number), mid: mid.map(Number), tail: tail.map(Number) };
    p.submitted = true;
    broadcast(room);

    if (readyToSettle(room)) settle(room, false);
    return;
  }

  if (t === 'declare'){
    if (room.phase !== 'playing') return;
    const hand = cardsOf(room.hands[seat]);
    const sp = E.detectSpecial(hand);
    if (!sp) return send(ws, { t: 'error', msg: '这手牌没有特殊牌型' });
    p.declared = sp;
    p.submitted = true;
    p.placed = null;
    broadcast(room);
    if (readyToSettle(room)) settle(room, false);
    return;
  }

  if (t === 'next'){
    if (room.hostPid !== p.pid) return send(ws, { t: 'error', msg: '只有房主能开下一局' });
    const r = startRound(room);
    if (r.err) return send(ws, { t: 'error', msg: r.err });
    return;
  }

  if (t === 'leave'){
    leaveRoom(room, seat);
    ws._room = null; ws._pid = null;
    send(ws, { t: 'left' });
    return;
  }
}

function leaveRoom(room, seat){
  const p = room.seats[seat];
  if (!p) return;
  if (room.phase === 'playing' && !p.bot){
    // 打牌中离开：座位保留为"掉线"，等这局结束自动清
    p.ws = null;
    p.connected = false;
    broadcast(room);
    return;
  }
  room.seats[seat] = null;
  if (room.hostPid === p.pid){
    const h = room.seats.find(x => x && !x.bot);
    room.hostPid = h ? h.pid : null;
  }
  if (humanCount(room) === 0 && !room.seats.some(x => x && x.bot)) rooms.delete(room.id);
  else broadcast(room);
}

/* =====================================================================
   云端战绩：把用户数据写进 GitHub 仓库的 data 分支（每个同步码一个文件）
   - 免费、不另开账号；Render 免费实例文件系统是临时的，只能这么存
   - 没配 GH_DATA_TOKEN 时自动降级为"只存本机"
   ===================================================================== */
const GH_TOKEN = process.env.GH_DATA_TOKEN || '';
const GH_REPO = process.env.GH_DATA_REPO || 'sean9u/shisanshui';
const GH_BRANCH = process.env.GH_DATA_BRANCH || 'data';
const GH_API = 'https://api.github.com';
const CLOUD_ON = !!GH_TOKEN;
const MAX_REC = 100;

const cloudCache = new Map();
const cloudQueue = new Map();
let branchReady = false;

const validCode = c => /^[A-Za-z0-9_-]{4,24}$/.test(String(c || ''));
const recPath = code => '/repos/' + GH_REPO + '/contents/hist/' + code + '.json';

async function gh(pathname, opts){
  const o = opts || {};
  const headers = {
    'Authorization': 'Bearer ' + GH_TOKEN,
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'shisanshui-sync',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (o.body) headers['Content-Type'] = 'application/json';
  const r = await fetch(GH_API + pathname, {
    method: o.method || 'GET',
    headers: headers,
    body: o.body ? JSON.stringify(o.body) : undefined
  });
  if (r.status === 404) return { status: 404 };
  if (!r.ok){
    const txt = await r.text().catch(() => '');
    throw new Error('github ' + r.status + ' ' + txt.slice(0, 140));
  }
  return { status: r.status, data: await r.json() };
}

async function ensureBranch(){
  if (branchReady) return;
  const b = await gh('/repos/' + GH_REPO + '/git/ref/heads/' + GH_BRANCH);
  if (b.status === 200){ branchReady = true; return; }
  const m = await gh('/repos/' + GH_REPO + '/git/ref/heads/main');
  if (m.status !== 200) throw new Error('拿不到 main 分支');
  await gh('/repos/' + GH_REPO + '/git/refs', {
    method: 'POST',
    body: { ref: 'refs/heads/' + GH_BRANCH, sha: m.data.object.sha }
  });
  branchReady = true;
}

async function readCloud(code){
  const hit = cloudCache.get(code);
  if (hit && Date.now() - hit.at < 20000) return hit.records;
  await ensureBranch();
  const r = await gh(recPath(code) + '?ref=' + encodeURIComponent(GH_BRANCH));
  let records = [];
  if (r.status === 200){
    try { records = JSON.parse(Buffer.from(r.data.content, 'base64').toString('utf8')); } catch (e) { records = []; }
    if (!Array.isArray(records)) records = [];
  }
  cloudCache.set(code, { records: records, at: Date.now() });
  return records;
}

async function writeCloud(code, records){
  const r = await gh(recPath(code) + '?ref=' + encodeURIComponent(GH_BRANCH));
  const body = {
    message: '战绩同步 ' + code + '（' + records.length + ' 局）',
    content: Buffer.from(JSON.stringify(records)).toString('base64'),
    branch: GH_BRANCH
  };
  if (r.status === 200) body.sha = r.data.sha;
  const w = await gh(recPath(code), { method: 'PUT', body: body });
  if (w.status !== 200 && w.status !== 201) throw new Error('写入失败');
  cloudCache.set(code, { records: records, at: Date.now() });
}

function appendCloud(code, rec){
  const prev = cloudQueue.get(code) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    await ensureBranch();
    const list = cloudCache.get(code) && Date.now() - cloudCache.get(code).at < 20000
      ? cloudCache.get(code).records.slice()
      : (await readCloud(code)).slice();
    if (list.some(x => x && x.id === rec.id)) return list.length;
    list.unshift(rec);
    const cut = list.slice(0, MAX_REC);
    await writeCloud(code, cut);
    return cut.length;
  });
  cloudQueue.set(code, next);
  return next;
}

async function clearCloud(code){
  await ensureBranch();
  const r = await gh(recPath(code) + '?ref=' + encodeURIComponent(GH_BRANCH));
  if (r.status === 200){
    await gh(recPath(code), {
      method: 'DELETE',
      body: { message: '清空战绩 ' + code, sha: r.data.sha, branch: GH_BRANCH }
    });
  }
  cloudCache.delete(code);
}

function jsonOut(res, status, obj){
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(JSON.stringify(obj));
}
function readJsonBody(req){
  return new Promise(resolve => {
    let b = '';
    let over = false;
    req.on('data', c => {
      b += c;
      if (b.length > 400000){ over = true; req.destroy(); }
    });
    req.on('end', () => {
      if (over) return resolve({});
      try { resolve(JSON.parse(b || '{}')); } catch (e) { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

async function handleHist(req, res){
  if (req.method === 'OPTIONS'){
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    return res.end();
  }
  if (!CLOUD_ON) return jsonOut(res, 503, { ok: false, error: 'sync_off', msg: '云端同步未开启' });

  const u = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET'){
      const code = String(u.searchParams.get('code') || '');
      if (!validCode(code)) return jsonOut(res, 400, { ok: false, error: 'bad_code', msg: '同步码要 4-24 位字母数字' });
      const records = await readCloud(code);
      return jsonOut(res, 200, { ok: true, count: records.length, records: records });
    }
    if (req.method === 'POST'){
      const body = await readJsonBody(req);
      const code = String(body.code || '');
      if (!validCode(code)) return jsonOut(res, 400, { ok: false, error: 'bad_code', msg: '同步码要 4-24 位字母数字' });

      if (body.action === 'clear'){
        await clearCloud(code);
        return jsonOut(res, 200, { ok: true, count: 0 });
      }
      const rec = body.record;
      if (!rec || typeof rec !== 'object' || !rec.id) return jsonOut(res, 400, { ok: false, error: 'bad_record', msg: '记录格式不对' });
      if (JSON.stringify(rec).length > 60000) return jsonOut(res, 413, { ok: false, error: 'too_big', msg: '这局数据太大' });
      const n = await appendCloud(code, rec);
      return jsonOut(res, 200, { ok: true, count: n });
    }
    return jsonOut(res, 405, { ok: false, error: 'method' });
  } catch (e){
    console.error('[hist]', e.message || e);
    return jsonOut(res, 500, { ok: false, error: 'cloud_fail', msg: '云端暂时写不进去' });
  }
}

/* ---------------- HTTP 静态服务 ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8'
};

function serveFile(res, file, type){
  fs.readFile(file, (err, buf) => {
    if (err){ res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('not found'); }
    res.writeHead(200, {
      'Content-Type': type || MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(buf);
  });
}

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/health'){ res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (url === '/api/hist'){ handleHist(req, res); return; }
  if (url === '/' || url === '/index.html') return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
  if (url === '/engine.js') return serveFile(res, path.join(__dirname, 'engine.js'));
  if (url === '/app.js') return serveFile(res, path.join(PUBLIC_DIR, 'app.js'));
  const safe = path.normalize(path.join(PUBLIC_DIR, url));
  if (safe.startsWith(PUBLIC_DIR)) return serveFile(res, safe);
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

/* ---------------- WebSocket ---------------- */
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

wss.on('connection', ws => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;
    try { handle(ws, msg); } catch (e) { console.error('[handle]', e); send(ws, { t: 'error', msg: '服务器处理出错' }); }
  });
  ws.on('close', () => {
    const room = ws._room ? rooms.get(ws._room) : null;
    if (!room) return;
    const seat = seatOf(room, ws._pid);
    if (seat < 0) return;
    const p = room.seats[seat];
    p.ws = null;
    p.connected = false;
    if (room.phase === 'lobby' || room.phase === 'settled'){
      // 大厅/结算阶段直接释放座位，免得空占
      setTimeout(() => {
        const r2 = rooms.get(room.id);
        if (!r2) return;
        const s2 = seatOf(r2, p.pid);
        if (s2 >= 0 && !r2.seats[s2].connected) leaveRoom(r2, s2);
      }, 15000);
    } else {
      broadcast(room);
      if (readyToSettle(room)) settle(room, false);
    }
  });
});

/* 心跳：25 秒一次，清掉半死连接 */
setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    try { ws.ping(); } catch (e) {}
  });
}, 25000);

/* 清理长期没人的人类房间 */
setInterval(() => {
  const now = Date.now();
  rooms.forEach(room => {
    const alive = room.seats.some(p => p && !p.bot && p.connected);
    if (!alive && now - room.lastActive > 30 * 60 * 1000){
      clearTimeout(room.timer);
      rooms.delete(room.id);
    }
    // 打牌阶段掉线的座位，30 秒没回来就补 AI
    if (room.phase === 'playing' && !room.seats.some(p => p && !p.bot && p.connected)){
      try { settle(room, true); } catch (e) {}
    }
  });
}, 60 * 1000);

server.listen(PORT, '0.0.0.0', () => {
  const list = [];
  const nets = os.networkInterfaces();
  Object.keys(nets).forEach(name => {
    (nets[name] || []).forEach(net => {
      if (net.family === 'IPv4' && !net.internal) list.push(net.address);
    });
  });
  console.log('=====================================');
  console.log(' 十三水联机版 已启动');
  console.log(' 本机：   http://localhost:' + PORT);
  list.forEach(ip => console.log(' 局域网： http://' + ip + ':' + PORT + '   ← 同一个 WiFi 的朋友用这个'));
  console.log(' 公网：   用 cloudflared 隧道，见 README');
  console.log(' 云端战绩：' + (CLOUD_ON ? '已开启（' + GH_REPO + ' @ ' + GH_BRANCH + '）' : '未开启（缺 GH_DATA_TOKEN，战绩只存本机）'));
  console.log('=====================================');
});