/* =====================================================================
   十三水 · 规则内核（浏览器与 Node 共用同一份代码）
   - 客户端：<script src="/engine.js"></script> 后用 ENGINE.xxx
   - 服务端：const ENGINE = require('./engine.js')
   ===================================================================== */
(function (global) {
'use strict';

const SUITS = ['♠','♥','♣','♦'];
const ROW_NAMES = ['头道','中道','尾道'];
const ROW_CAP = [3,5,5];
const TYPE_NAME = {0:'乌龙',1:'对子',2:'两对',3:'三条',4:'顺子',5:'同花',6:'葫芦',7:'铁支',8:'同花顺'};

function rankLabel(r){ return ({11:'J',12:'Q',13:'K',14:'A'})[r] || String(r); }
function isRed(c){ return c.s === 1 || c.s === 3; }
function mkHand(type, tie){ return { type: type, tie: tie, name: TYPE_NAME[type] }; }

/* 三张牌：只认 三条 / 对子 / 乌龙 */
function eval3(cs){
  const rs = cs.map(c => c.r).sort((a,b) => b - a);
  if (rs[0] === rs[2]) return mkHand(3, [rs[0]]);
  if (rs[0] === rs[1]) return mkHand(1, [rs[0], rs[2]]);
  if (rs[1] === rs[2]) return mkHand(1, [rs[1], rs[0]]);
  return mkHand(0, rs);
}

/* 五张牌 */
function eval5(cs){
  const cnt = new Uint8Array(15);
  let suited = true, s0 = cs[0].s;
  for (let i = 0; i < 5; i++){ cnt[cs[i].r]++; if (cs[i].s !== s0) suited = false; }

  let quad = 0, trip = 0, p1 = 0, p2 = 0, distinct = 0, minR = 0, maxR = 0;
  const singles = [];
  for (let r = 14; r >= 2; r--){
    const n = cnt[r];
    if (!n) continue;
    distinct++;
    if (!maxR) maxR = r;   // 从 14 往下扫，第一个出现的即最大点数
    minR = r;              // 持续下探到最小点数
    if (n === 4) quad = r;
    else if (n === 3) trip = r;
    else if (n === 2){ if (!p1) p1 = r; else p2 = r; }
    else if (n === 1) singles.push(r);
  }

  let straightHigh = 0;
  if (distinct === 5 && maxR - minR === 4) straightHigh = maxR;
  else if (distinct === 5 && cnt[14] && cnt[5] && cnt[4] && cnt[3] && cnt[2]) straightHigh = 5;

  const desc = [];
  for (let r = 14; r >= 2; r--) if (cnt[r]) desc.push(r);

  if (straightHigh && suited) return mkHand(8, [straightHigh]);
  if (quad) return mkHand(7, [quad, singles[0] || 0]);
  if (trip && p1) return mkHand(6, [trip, p1]);
  if (suited) return mkHand(5, desc);
  if (straightHigh) return mkHand(4, [straightHigh]);
  if (trip) return mkHand(3, [trip].concat(singles));
  if (p1 && p2) return mkHand(2, [p1, p2].concat(singles));
  if (p1) return mkHand(1, [p1].concat(singles));
  return mkHand(0, desc);
}

function evalHand(cards){ return cards.length === 3 ? eval3(cards) : eval5(cards); }

/* 比牌：先比牌型，再逐级比点数；返回 >0 / 0 / <0 */
function cmpHand(a, b){
  if (a.type !== b.type) return a.type - b.type;
  const n = Math.max(a.tie.length, b.tie.length);
  for (let i = 0; i < n; i++){
    const x = a.tie[i] || 0, y = b.tie[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

/* 该墩赢了能收多少水（1 = 普通一墩） */
function bonusOf(hand, row){
  if (row === 0) return hand.type === 3 ? 3 : 1;
  if (row === 1) return hand.type === 8 ? 10 : hand.type === 7 ? 8 : hand.type === 6 ? 2 : 1;
  return hand.type === 8 ? 5 : hand.type === 7 ? 4 : 1;
}

/* 组合枚举 */
function kCombos(arr, k){
  const out = [];
  const idx = new Array(k);
  (function rec(start, depth){
    if (depth === k){ out.push(idx.slice()); return; }
    for (let i = start; i <= arr.length - (k - depth); i++){
      idx[depth] = arr[i];
      rec(i + 1, depth + 1);
    }
  })(0, 0);
  return out;
}

/* 三顺子 / 三同花 判定：只看点数 / 只看花色，按"点数窗口"算，避免穷举组合拖慢出牌 */
const W5 = (function(){
  const w = [];
  for (let h = 6; h <= 14; h++) w.push([h - 4, h - 3, h - 2, h - 1, h]); // 2-6 ... 10-A
  w.push([14, 2, 3, 4, 5]);                                             // A2345
  return w;
})();
const W3 = (function(){
  const w = [];
  for (let r = 2; r <= 12; r++) w.push([r, r + 1, r + 2]);              // 2-3-4 ... Q-K-A
  return w;
})();

function canSplit(cards, mode){
  if (mode === 'flush'){
    const cnt = [0,0,0,0];
    cards.forEach(c => cnt[c.s]++);
    for (let a = 0; a < 4; a++){
      if (cnt[a] < 3) continue;
      for (let b = 0; b < 4; b++){
        if (cnt[b] < 5) continue;
        for (let d = 0; d < 4; d++){
          if (cnt[d] < 5) continue;
          const need = [0,0,0,0];
          need[a] += 3; need[b] += 5; need[d] += 5;
          let ok = true;
          for (let s = 0; s < 4; s++) if (cnt[s] < need[s]) ok = false;
          if (ok) return true;
        }
      }
    }
    return false;
  }
  const cnt = new Int8Array(15);
  cards.forEach(c => cnt[c.r]++);
  const take = function(w, d){ for (let i = 0; i < w.length; i++) cnt[w[i]] += d; };
  const has5 = function(w){ for (let i = 0; i < 5; i++) if (cnt[w[i]] < 1) return false; return true; };
  for (const w1 of W5){
    if (!has5(w1)) continue;
    take(w1, -1);
    for (const w2 of W5){
      if (!has5(w2)) continue;
      take(w2, -1);
      let ok = false;
      for (const w3 of W3){
        if (cnt[w3[0]] > 0 && cnt[w3[1]] > 0 && cnt[w3[2]] > 0){ ok = true; break; }
      }
      take(w2, 1);
      if (ok){ take(w1, 1); return true; }
    }
    take(w1, 1);
  }
  return false;
}

/* 特殊牌型（本桌只开这 5 种） */
const SPECIALS = { qinglong:{ name:'清龙', pay:52 }, yitiaolong:{ name:'一条龙', pay:26 },
                   liuduiban:{ name:'六对半', pay:4 }, sanshunzi:{ name:'三顺子', pay:4 }, santonghua:{ name:'三同花', pay:3 } };

function detectSpecial(cards){
  const cnt = new Uint8Array(15);
  let suitAll = [0,0,0,0], distinct = 0;
  cards.forEach(c => { cnt[c.r]++; suitAll[c.s]++; });
  for (let r = 2; r <= 14; r++) if (cnt[r]) distinct++;

  if (distinct === 13 && suitAll.some(n => n === 13)) return SPECIALS.qinglong;
  if (distinct === 13) return SPECIALS.yitiaolong;

  let pairs = 0;
  for (let r = 2; r <= 14; r++) pairs += Math.floor(cnt[r] / 2);
  if (pairs >= 6) return SPECIALS.liuduiban;

  if (canSplit(cards, 'straight')) return SPECIALS.sanshunzi;
  if (canSplit(cards, 'flush')) return SPECIALS.santonghua;
  return null;
}

/* 牌力估值 */
function strength(h){ return h.type + (h.tie[0] || 0) / 15; }

function scoreOf(head, mid, tail){
  let s = strength(head) * 1.0 + strength(mid) * 1.8 + strength(tail) * 2.6;
  s += (bonusOf(head, 0) - 1) * 0.5 + (bonusOf(mid, 1) - 1) * 0.55 + (bonusOf(tail, 2) - 1) * 0.5;
  return s;
}

/* 从 13 张里求最优（前 limit 种）合法摆法 */
function bestArrangements(cards, limit){
  limit = limit || 3;
  const all = cards.map((_, i) => i);
  const out = [];
  const tails = kCombos(all, 5);

  for (let ti = 0; ti < tails.length; ti++){
    const t = tails[ti];
    const tailCards = [cards[t[0]], cards[t[1]], cards[t[2]], cards[t[3]], cards[t[4]]];
    const tail = eval5(tailCards);
    const rest1 = all.filter(i => t.indexOf(i) < 0);
    const mids = kCombos(rest1, 5);

    for (let mi = 0; mi < mids.length; mi++){
      const m = mids[mi];
      const midCards = [cards[m[0]], cards[m[1]], cards[m[2]], cards[m[3]], cards[m[4]]];
      const mid = eval5(midCards);
      if (cmpHand(mid, tail) > 0) continue;

      const hi = rest1.filter(i => m.indexOf(i) < 0);
      const headCards = [cards[hi[0]], cards[hi[1]], cards[hi[2]]];
      const head = eval3(headCards);
      if (cmpHand(head, mid) >= 0) continue;

      const sc = scoreOf(head, mid, tail);
      if (out.length === limit && sc <= out[out.length - 1].score) continue;
      out.push({ score: sc, head: headCards, mid: midCards, tail: tailCards,
                 hands: [head, mid, tail] });
      out.sort((a, b) => b.score - a.score);
      if (out.length > limit) out.pop();
    }
  }
  return out;
}

/* 结算：players = [{id, rows:[hand,hand,hand] | null, douShui:bool, special:{name,pay}|null}] */
function settleRound(players){
  const n = players.length;
  const base = Array.from({ length: n }, () => Array(n).fill(null));
  const pairs = [];

  for (let i = 0; i < n; i++){
    for (let j = i + 1; j < n; j++){
      const A = players[i], B = players[j];

      if (A.special || B.special){
        let rec;
        if (A.special && B.special){
          if (A.special.pay === B.special.pay) rec = { i, j, kind:'special', value:0, tie:true };
          else {
            const aWin = A.special.pay > B.special.pay;
            const w = aWin ? A : B, l = aWin ? B : A;
            rec = { i, j, kind:'special', value:l.special.pay, winner:w.id, loser:l.id, tie:false };
          }
        } else {
          const has = A.special ? A : B;
          rec = { i, j, kind:'special', value:has.special.pay, winner:has.id,
                  loser:(A.special ? B.id : A.id), tie:false };
        }
        pairs.push(rec);
        if (!rec.tie) base[i][j] = rec; // 特殊对特殊带胜负也放进来，后面统一算
        continue;
      }

      if (!A.rows || !B.rows) continue;

      const rows = [];
      let pts = 0, win = 0, lose = 0;
      for (let r = 0; r < 3; r++){
        let c;
        if (A.douShui && B.douShui) c = 0;
        else if (A.douShui) c = -1;
        else if (B.douShui) c = 1;
        else c = cmpHand(A.rows[r], B.rows[r]);

        if (c > 0){ const v = bonusOf(A.rows[r], r); pts += v; win++; rows.push({ r, v, win:true, by:i, bonus:v }); }
        else if (c < 0){ const v = bonusOf(B.rows[r], r); pts -= v; lose++; rows.push({ r, v, win:true, by:j, bonus:v }); }
        else rows.push({ r, v:0, by:null, bonus:1 });
      }
      base[i][j] = { pts, rows, allWin: win === 3, allLose: lose === 3 };
      pairs.push({ i, j, kind:'normal' });
    }
  }

  /* 全垒打：三墩全赢其余所有正常玩家 */
  const sweptAll = players.map((p, i) => {
    if (p.special) return false;
    for (let j = 0; j < n; j++){
      if (j === i) continue;
      const o = players[j];
      if (o.special) continue;
      const rec = base[i][j] || base[j][i];
      if (!rec) return false;
      if (i < j ? !base[i][j].allWin : !base[j][i].allLose) return false;
    }
    return true;
  });

  const matrix = Array.from({ length: n }, () => Array(n).fill(0));
  for (let i = 0; i < n; i++){
    for (let j = i + 1; j < n; j++){
      const rec = base[i][j];
      if (!rec) continue;
      if (rec.kind === 'special'){
        const sign = rec.winner === players[i].id ? 1 : -1;
        matrix[i][j] += sign * rec.value;
        matrix[j][i] -= sign * rec.value;
        continue;
      }
      let mult = 1;
      if (rec.allWin || rec.allLose){
        mult *= 2;
        if ((rec.allWin && sweptAll[i]) || (rec.allLose && sweptAll[j])) mult *= 2;
      }
      const v = rec.pts * mult;
      rec.mult = mult;
      rec.final = v;
      matrix[i][j] += v;
      matrix[j][i] -= v;
    }
  }

  const delta = matrix.map(row => row.reduce((a, b) => a + b, 0));
  return { matrix, delta, pairs, base, sweptAll };
}

/* =====================================================================
   本局分析：只算"我"这一侧的水数（规则与 settleRound 完全一致）
   opponents: [{ rows:[h3,m5,t5]|null, douShui:bool, special:{pay}|null }]
   ===================================================================== */
function pairRes(rowsA, dsA, rowsB, dsB){
  let p = 0, win = 0, lose = 0;
  for (let r = 0; r < 3; r++){
    let c;
    if (dsA && dsB) c = 0;
    else if (dsA) c = -1;
    else if (dsB) c = 1;
    else c = cmpHand(rowsA[r], rowsB[r]);
    if (c > 0){ p += bonusOf(rowsA[r], r); win++; }
    else if (c < 0){ p -= bonusOf(rowsB[r], r); lose++; }
  }
  return { pts: p, allWin: win === 3, allLose: lose === 3 };
}

function myDelta(myRows, opponents, myDouShui){
  const n = opponents.length;
  let total = 0;
  const per = [];

  /* 对手彼此之间的战绩是固定的，先算出来，用来判断"我被他三墩全赢时"他是否构成全垒打 */
  const preSweep = new Array(n).fill(true);
  let hasNormal = false;
  for (let i = 0; i < n; i++){
    if (opponents[i].special){ preSweep[i] = false; continue; }
    for (let j = 0; j < n; j++){
      if (i === j) continue;
      const q = opponents[j];
      if (q.special) continue;               // 特殊牌型不参与"全垒打"判定
      if (!pairRes(opponents[i].rows, opponents[i].douShui, q.rows, q.douShui).allWin){
        preSweep[i] = false;
        break;
      }
    }
  }

  /* 我先跟每家算一次 */
  const mine = [];
  let sweepMe = !myDouShui;
  for (let k = 0; k < n; k++){
    const o = opponents[k];
    if (o.special){ mine.push(null); sweepMe = false; continue; }
    hasNormal = true;
    const r = pairRes(myRows, myDouShui, o.rows, o.douShui);
    mine.push(r);
    if (!r.allWin) sweepMe = false;
  }
  if (!hasNormal) sweepMe = false;

  for (let k = 0; k < n; k++){
    const o = opponents[k];
    if (o.special){
      total -= o.special.pay;
      per.push({ kind:'special', v: -o.special.pay });
      continue;
    }
    const r = mine[k];
    let mult = (r.allWin || r.allLose) ? 2 : 1;
    if ((r.allWin && sweepMe) || (r.allLose && preSweep[k])) mult *= 2;
    const v = r.pts * mult;
    total += v;
    per.push({ kind:'normal', pts: r.pts, allWin: r.allWin, allLose: r.allLose, mult: mult, v: v });
  }
  return { delta: total, per: per, sweepAll: sweepMe };
}

/* 给定对手，穷举所有合法摆法，找水数最高的那一种 */
function bestAgainst(cards, opponents, myDouShui, keep){
  const all = cards.map((_, i) => i);
  const cache = new Map();
  const h5 = function(idx){
    const key = idx[0] + ',' + idx[1] + ',' + idx[2] + ',' + idx[3] + ',' + idx[4];
    let h = cache.get(key);
    if (!h){ h = eval5([cards[idx[0]], cards[idx[1]], cards[idx[2]], cards[idx[3]], cards[idx[4]]]); cache.set(key, h); }
    return h;
  };
  const top = [];
  const limit = keep || 3;
  let tried = 0, best = null;
  const tails = kCombos(all, 5);

  for (let ti = 0; ti < tails.length; ti++){
    const t = tails[ti];
    const tail = h5(t);
    const rest = all.filter(i => t.indexOf(i) < 0);
    const mids = kCombos(rest, 5);
    for (let mi = 0; mi < mids.length; mi++){
      const m = mids[mi];
      const mid = h5(m);
      if (cmpHand(mid, tail) > 0) continue;
      const hi = rest.filter(i => m.indexOf(i) < 0);
      const head = eval3([cards[hi[0]], cards[hi[1]], cards[hi[2]]]);
      if (cmpHand(head, mid) >= 0) continue;
      tried++;
      const d = myDelta([head, mid, tail], opponents, myDouShui).delta;
      if (!best || d > best.delta){
        best = { delta: d, headIdx: hi.slice(), midIdx: m.slice(), tailIdx: t.slice(),
                 head: [cards[hi[0]], cards[hi[1]], cards[hi[2]]],
                 mid: m.map(i => cards[i]), tail: t.map(i => cards[i]),
                 hands: [head, mid, tail] };
      }
      if (top.length < limit || d > top[top.length - 1].delta){
        top.push({ delta: d, headIdx: hi.slice(), midIdx: m.slice(), tailIdx: t.slice(), hands: [head, mid, tail] });
        top.sort((a, b) => b.delta - a.delta);
        if (top.length > limit) top.pop();
      }
    }
  }
  return { best: best, top: top, tried: tried };
}

const API = {
  SUITS, ROW_NAMES, ROW_CAP, TYPE_NAME, SPECIALS,
  rankLabel, isRed, eval3, eval5, evalHand, cmpHand, bonusOf,
  kCombos, canSplit, detectSpecial, scoreOf, strength,
  bestArrangements, settleRound, myDelta, bestAgainst
};

if (typeof module !== 'undefined' && module.exports) module.exports = API;
else global.ENGINE = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
