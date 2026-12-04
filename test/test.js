'use strict';
/* 「犯人は踊る」オンライン版 自動テスト。
   サーバーをテスト用ポート + HANNIN_TEST_RIG=1 で起動し、WebSocket クライアントで検証する。
   - デッキ構成 (人数別・ユニット)
   - 4人通しプレイ (人間1 + CPU3、自動操作) で gameEnd まで進むこと
   - 目撃者の秘密が第三者に漏れないこと
   - 少年の情報が本人にだけ届き、第三者に漏れないこと
   - いぬで犯人を嗅ぎ当てて探偵側が勝つこと
   - 探偵の告発がアリバイで否定されること (ゲーム続行)
   - 犯人が最後の1枚で出て逃げ切ること (たくらみ無しでは犯人だけが勝者)
   - 情報操作の同時選択 (全員揃うまで進まない / 一斉に左隣へ渡る)
   - 取り引き (相手が人間の場合の選択待ち→交換成立 / 中身が第三者に漏れない)
   - 取り引き/情報操作を最後の1枚で出すと、手札0枚で選択を求められず不成立/除外で進行し決着まで到達すること (デッドロック回帰)
   - ブラウザ経路の再現: cardId を文字列で送っても play が通ること
   - 再接続で同じ席に戻れること
   - 部屋の解散: 非ホスト不可 / 全員通知 / 旧コード・旧トークンで再入室不可 / 進行中は不可
   - 試合の中断投票: CPU対象外 / 拒否で否決+クールダウン / 全員同意でロビーへ / 切断者は投票対象から除外
*/
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');
const G = require('../lib/game');

const PORT = 3218;
const URL = `ws://127.0.0.1:${PORT}`;
let failures = 0;
function ok(cond, label) {
  if (cond) console.log(`  PASS: ${label}`);
  else { failures++; console.log(`  FAIL: ${label}`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Client {
  constructor(name) { this.name = name; this.msgs = []; this.states = []; this.raw = []; this.lastState = null; }
  async connect() {
    this.ws = new WebSocket(URL);
    await new Promise((res, rej) => { this.ws.once('open', res); this.ws.once('error', rej); });
    this.ws.on('message', data => {
      const text = data.toString();
      this.raw.push(text);
      let m; try { m = JSON.parse(text); } catch { return; }
      this.msgs.push(m);
      if (m.type === 'state') { this.lastState = m; this.states.push(m); }
      if (m.type === 'joined') { this.joined = m; }
    });
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  close() { try { this.ws.close(); } catch {} }
  async waitFor(pred, label, timeout = 20000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const hit = this.msgs.find(pred);
      if (hit) return hit;
      await sleep(40);
    }
    throw new Error(`timeout: ${label} (${this.name})`);
  }
  async waitState(pred, label, timeout = 20000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (this.lastState && pred(this.lastState)) return this.lastState;
      await sleep(40);
    }
    throw new Error(`timeout(state): ${label} (${this.name})`);
  }
  /* from 以降に届いた state だけを対象に待つ (古い状態への誤反応防止) */
  async waitNewState(from, pred, label, timeout = 20000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      // 最新stateが既に条件を満たしていればそれを使う (入力待ちstateは後続stateで上書きされるため誤反応しない)
      if (this.lastState && pred(this.lastState)) return this.lastState;
      for (let i = from; i < this.states.length; i++) if (pred(this.states[i])) return this.states[i];
      await sleep(40);
    }
    throw new Error(`timeout(newState): ${label} (${this.name})`);
  }
  rawText() { return this.raw.join('\n'); }
  handTypes() { return this.lastState ? this.lastState.yourHand.map(c => c.type) : []; }
}

/* 自分の番の入力待ちに自動応答する (通しプレイ用) */
function autoPlay(client) {
  let lastKey = '';
  const iv = setInterval(() => {
    const s = client.lastState;
    if (!s) return;
    if (s.secret && s.needAck) { client.send({ type: 'ack' }); return; }
    if (s.phase !== 'playing') return;
    const a = s.action;
    if (!a) return;
    const key = `${s.turnNo}|${a.kind}|${s.yourHand.map(c => c.id).join(',')}`;
    if (key === lastKey) return;
    lastKey = key;
    if (a.kind === 'eventName') {
      client.send({ type: 'setEventName', name: 'テスト連続殺人事件' });
    } else if (a.kind === 'play') {
      let c;
      if (a.opening) c = s.yourHand.find(x => x.type === 'first');
      else c = s.yourHand.find(x => x.type !== 'first' && !(x.type === 'culprit' && s.yourHand.length > 1)) || s.yourHand[0];
      if (c) client.send({ type: 'play', cardId: c.id });
    } else if (a.kind === 'target') {
      const t = s.players.find(p => p.id !== s.youId && p.handCount > 0);
      if (t) client.send({ type: 'target', playerId: t.id });
    } else if (a.kind === 'infoChoose') {
      if (s.yourHand[0]) client.send({ type: 'infoChoose', cardId: s.yourHand[0].id });
    } else if (a.kind === 'tradeGive') {
      if (s.yourHand[0]) client.send({ type: 'tradeGive', cardId: s.yourHand[0].id });
    } else if (a.kind === 'tradeReceive') {
      if (s.yourHand[0]) client.send({ type: 'tradeReceive', cardId: s.yourHand[0].id });
    }
  }, 70);
  return () => clearInterval(iv);
}

async function makeRoom(host, rig) {
  await host.connect();
  host.send({ type: 'create', name: host.name, fast: true, riggedHands: rig && rig.hands, riggedStart: rig && rig.start });
  const j = await host.waitFor(m => m.type === 'joined', 'host joined');
  return j.code;
}
async function joinRoom(c, code) {
  await c.connect();
  c.send({ type: 'join', code, name: c.name });
  return c.waitFor(m => m.type === 'joined', `${c.name} joined`);
}
function idOf(client, name) {
  const p = client.lastState.players.find(x => x.name === name);
  return p && p.id;
}
/* ゲーム開始直後の事件名フェーズを片付ける。自分が第一発見者なら入力し、
   CPU/他の人間が第一発見者の場合は決まるまで待つ (CPUはプリセットから自動決定)。 */
async function settleEventName(client, name) {
  let sent = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    const s = client.lastState;
    if (s && s.eventName) return s;
    if (!sent && s && s.action && s.action.kind === 'eventName') {
      client.send({ type: 'setEventName', name: name || 'テスト連続殺人事件' });
      sent = true;
    }
    await sleep(50);
  }
  throw new Error(`timeout: 事件名が決まらない (${client.name})`);
}

/* 指定した種類のカードを出す。必要なら対象選択と秘密確認も続けて行う */
async function humanPlay(client, type, opts = {}) {
  await settleEventName(client);
  const from = client.states.length;
  const s = await client.waitNewState(from, st => st.action && st.action.kind === 'play' && st.yourHand.some(c => c.type === type), `${client.name} が ${type} を出せる手番`);
  client.send({ type: 'play', cardId: s.yourHand.find(c => c.type === type).id });
  if (opts.targetId) {
    const from2 = client.states.length;
    await client.waitNewState(from2, st => st.action && st.action.kind === 'target', `${client.name} の対象選択`);
    client.send({ type: 'target', playerId: opts.targetId });
  }
  if (opts.ack) {
    await client.waitFor(m => m.type === 'state' && m.secret && m.needAck, `${client.name} の秘密モーダル`);
    client.send({ type: 'ack' });
  }
}

async function main() {
  console.log('== ユニット: 人数別デッキ構成 ==');
  {
    const full = {};
    for (const t of G.fullDeckTypes()) full[t] = (full[t] || 0) + 1;
    ok(G.fullDeckTypes().length === 32, 'フルデッキは全32枚');
    for (let n = 3; n <= 8; n++) {
      const deck = G.buildDeckFor(n);
      ok(deck.length === n * 4, `${n}人用デッキは ${n * 4} 枚`);
      const counts = {};
      for (const c of deck) counts[c.type] = (counts[c.type] || 0) + 1;
      ok(G.MANDATORY.every(t => (counts[t] || 0) >= 1), `${n}人用に必須カード (第一発見者/犯人/探偵/アリバイ/たくらみ) が各1枚以上入っている`);
      ok(G.TYPES.every(t => (counts[t] || 0) <= full[t]), `${n}人用デッキがフルデッキの枚数を超えていない`);
      if (n === 8) ok(G.TYPES.every(t => counts[t] === full[t]), '8人用は全32枚をそのまま使う');
      ok(new Set(deck.map(c => c.id)).size === deck.length, `${n}人用デッキのカードIDが一意`);
    }
  }

  console.log('== ユニット: カード枚数カスタマイズ (サニタイズ/カスタムデッキ) ==');
  {
    const def = G.defaultCardCounts();
    ok(G.cardCountsTotal(def) === 32, 'デフォルト構成の合計は32枚');
    const s = G.sanitizeCardCounts({ first: 9, culprit: 0, detective: '3', alibi: 99, plot: -2, trade: 2.7, citizen: 'x' });
    ok(s.first === 1 && s.culprit === 1, '第一発見者と犯人は入力が何でも1枚に強制される');
    ok(s.detective === 3, '文字列の枚数は整数化される');
    ok(s.alibi === 9 && s.plot === 0, '範囲外は 0〜9 にクランプされる');
    ok(s.trade === 2, '小数は切り捨てて整数化される');
    ok(s.citizen === def.citizen, '数値化できない値はデフォルトに戻る');
    ok(G.sanitizeCardCounts(null).detective === def.detective, 'null 入力はデフォルトになる');
    const cust = G.sanitizeCardCounts({ citizen: 0, detective: 2 });
    for (let n = 3; n <= 7; n++) {
      const deck = G.buildDeckFor(n, cust);
      const counts = {};
      for (const c of deck) counts[c.type] = (counts[c.type] || 0) + 1;
      ok(deck.length === n * 4, `カスタム構成でも ${n}人用デッキは ${n * 4} 枚`);
      ok(!counts.citizen, `カスタム構成 (${n}人) で一般人0枚が反映される`);
      ok((counts.detective || 0) <= 2, `カスタム構成 (${n}人) で探偵が設定枚数 (2) を超えない`);
      ok(counts.first === 1 && counts.culprit === 1, `カスタム構成 (${n}人) でも第一発見者と犯人が必ず1枚ずつ入る`);
      ok(G.TYPES.every(t => (counts[t] || 0) <= cust[t]), `カスタム構成 (${n}人) で全種類が設定枚数を超えない`);
    }
    const all = G.buildDeckFor(8, cust);
    ok(all.length === G.cardCountsTotal(cust), '合計が人数×4以下の場合はプール全枚を使う');
  }

  console.log('== ユニット: 事件名サニタイズ/プリセット ==');
  {
    ok(G.EVENT_PRESETS.length >= 10, `プリセット事件名が10個以上ある (${G.EVENT_PRESETS.length}個)`);
    ok(G.EVENT_PRESETS.every(n => [...n].length <= 30), 'プリセットは全て30文字以内');
    ok(G.sanitizeEventName('  〇〇連続殺人事件  ') === '〇〇連続殺人事件', 'サニタイズで前後の空白が落ちる');
    ok(G.sanitizeEventName('事\n件\t名') === '事件名', 'サニタイズで制御文字が除去される');
    ok([...G.sanitizeEventName('あ'.repeat(40))].length === 30, 'サニタイズで30文字に丸められる');
    ok(G.sanitizeEventName(null) === '', 'null は空文字になる');
  }

  const server = spawn('node', [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HANNIN_TEST_RIG: '1' },
    stdio: 'pipe',
  });
  server.stderr.on('data', d => process.stderr.write(`[server] ${d}`));
  await sleep(900);

  try {
    console.log('== 通しプレイ: 人間1 + CPU3 で gameEnd まで ==');
    {
      const host = new Client('ホスト');
      const code = await makeRoom(host);
      host.send({ type: 'addCpu' }); host.send({ type: 'addCpu' }); host.send({ type: 'addCpu' });
      await host.waitState(s => s.players.length === 4, '4人揃った');
      const stop = autoPlay(host);
      host.send({ type: 'start' });
      const end = await host.waitState(s => s.phase === 'gameEnd', 'gameEnd到達', 90000);
      ok(!!end.endReason, `ゲームが最後まで進んだ (理由: ${end.endReason})`);
      ok(Array.isArray(end.winners) && Array.isArray(end.losers), '勝者/敗者の情報がある');
      ok(end.finalHands && end.finalHands.length === 4, '最終手札が全員分公開された');
      stop(); host.close();
    }

    console.log('== 目撃者: 秘密は本人だけ、第三者に漏れない ==');
    {
      const a = new Client('A'); const b = new Client('B'); const c = new Client('C');
      const code = await makeRoom(a, { hands: [['witness'], ['dog', 'alibi'], ['citizen']], start: 0 });
      await joinRoom(b, code); await joinRoom(c, code);
      a.send({ type: 'start' });
      await a.waitState(s => s.phase === 'playing', 'ゲーム開始');
      await humanPlay(a, 'witness', { targetId: idOf(a, 'B') });
      const sec = await a.waitFor(m => m.type === 'state' && m.secret && m.secret.kind === 'witness', 'Aに目撃結果が届く');
      ok(JSON.stringify(sec.secret.cards.map(x => x.type).sort()) === JSON.stringify(['alibi', 'dog']), 'AだけがBの手札 (いぬ・アリバイ) を見られた');
      ok(!c.rawText().includes('"type":"dog"'), '第三者CにはBの手札 (いぬ) が一切届いていない');
      ok(!b.msgs.some(m => m.type === 'state' && m.secret), '対象のBにも秘密モーダルは届かない');
      a.send({ type: 'ack' });
      a.close(); b.close(); c.close();
    }

    console.log('== 少年: 犯人の居場所は本人だけ ==');
    {
      const a = new Client('A'); const b = new Client('B'); const c = new Client('C');
      const code = await makeRoom(a, { hands: [['boy'], ['alibi'], ['culprit']], start: 0 });
      await joinRoom(b, code); await joinRoom(c, code);
      a.send({ type: 'start' });
      await a.waitState(s => s.phase === 'playing', 'ゲーム開始');
      await humanPlay(a, 'boy');
      const sec = await a.waitFor(m => m.type === 'state' && m.secret && m.secret.kind === 'boy', 'Aに少年の情報が届く');
      ok(sec.secret.holderName === 'C', 'Aだけが犯人保持者 (C) を知らされた');
      ok(!b.rawText().includes('"kind":"boy"'), '第三者Bには少年の情報が一切届いていない');
      ok(!c.rawText().includes('"kind":"boy"'), '犯人保持者C本人にも少年の情報は届いていない');
      a.send({ type: 'ack' });
      a.close(); b.close(); c.close();
    }

    console.log('== いぬ: 犯人を嗅ぎ当てて探偵側の勝ち ==');
    {
      const a = new Client('A'); const b = new Client('B'); const c = new Client('C');
      const code = await makeRoom(a, { hands: [['dog'], ['culprit'], ['alibi']], start: 0 });
      const jb = await joinRoom(b, code); await joinRoom(c, code);
      a.send({ type: 'start' });
      await a.waitState(s => s.phase === 'playing', 'ゲーム開始');
      await humanPlay(a, 'dog', { targetId: jb.playerId });
      const end = await a.waitState(s => s.phase === 'gameEnd', 'いぬ的中で決着', 30000);
      ok(end.winners.includes(end.youId) && !end.winners.includes(jb.playerId), '探偵側 (A・C) が勝ち、犯人のBは敗者');
      ok(end.endReason.includes('探偵側'), `決着理由が探偵側の勝利 (理由: ${end.endReason})`);
      a.close(); b.close(); c.close();
    }

    console.log('== 探偵: アリバイで否定されるとゲーム続行 ==');
    {
      const a = new Client('A'); const b = new Client('B'); const c = new Client('C');
      const code = await makeRoom(a, {
        hands: [
          ['first', 'detective', 'alibi', 'citizen'],
          ['alibi', 'alibi', 'plot', 'citizen'],
          ['culprit', 'alibi', 'detective', 'plot'],
        ],
      });
      await joinRoom(b, code); await joinRoom(c, code);
      a.send({ type: 'start' });
      await a.waitState(s => s.phase === 'playing', 'ゲーム開始');
      await humanPlay(a, 'first');            // 1周目
      await humanPlay(b, 'alibi');
      await humanPlay(c, 'plot');
      const from = a.states.length;           // 2周目: Aの探偵 → C (犯人+アリバイ持ち) を告発
      await humanPlay(a, 'detective', { targetId: idOf(a, 'C') });
      const denied = await a.waitNewState(from, st => st.spotlight && st.spotlight.text.includes('否定') && st.phase === 'playing', '告発が否定されゲーム続行');
      ok(!!denied, '犯人を持っていてもアリバイで否定され、ゲームは終わらなかった');
      ok(!denied.winners, '勝者はまだ決まっていない');
      const cState = await c.waitState(s => s.yourHand.some(x => x.type === 'culprit'), 'Cは犯人を保持したまま');
      ok(!!cState, 'Cは犯人カードを保持したまま生き残っている');
      a.close(); b.close(); c.close();
    }

    console.log('== 犯人: 最後の1枚で出して逃げ切る ==');
    {
      const a = new Client('A'); const b = new Client('B'); const c = new Client('C');
      const code = await makeRoom(a, {
        hands: [
          ['first', 'citizen', 'alibi', 'culprit'],
          ['alibi', 'citizen', 'witness', 'detective'],
          ['alibi', 'alibi', 'detective', 'dog'],
        ],
      });
      const ja = await joinRoom(b, code); await joinRoom(c, code);
      const hostId = a.joined.playerId;
      a.send({ type: 'start' });
      await a.waitState(s => s.phase === 'playing', 'ゲーム開始');
      await humanPlay(a, 'first');
      await humanPlay(b, 'alibi');
      await humanPlay(c, 'alibi');
      await humanPlay(a, 'citizen');
      await humanPlay(b, 'citizen');
      await humanPlay(c, 'alibi');
      await humanPlay(a, 'alibi');
      await humanPlay(b, 'witness', { targetId: idOf(b, 'C'), ack: true });
      await humanPlay(c, 'detective', { targetId: ja.playerId }); // Bを告発するが外れ (Bの手札は探偵)
      const from = a.states.length;
      await humanPlay(a, 'culprit');
      const end = await a.waitNewState(from, st => st.phase === 'gameEnd', '犯人の逃げ切りで決着', 30000);
      ok(JSON.stringify(end.winners) === JSON.stringify([hostId]), 'たくらみ無しでは犯人 (A) だけが勝者');
      ok(end.losers.length === 2, '他の2人は敗者');
      ok(end.endReason.includes('逃げ切った'), `決着理由が犯人の逃げ切り (理由: ${end.endReason})`);
      a.close(); b.close(); c.close();
    }

    console.log('== 情報操作: 同時選択 (揃うまで進まない→一斉に左隣へ) ==');
    {
      const a = new Client('A'); const b = new Client('B'); const c = new Client('C');
      const code = await makeRoom(a, { hands: [['info', 'citizen'], ['alibi'], ['plot']], start: 0 });
      await joinRoom(b, code); await joinRoom(c, code);
      a.send({ type: 'start' });
      await a.waitState(s => s.phase === 'playing', 'ゲーム開始');
      await humanPlay(a, 'info');
      const sA = await a.waitState(s => s.action && s.action.kind === 'infoChoose', 'Aの情報操作の選択');
      a.send({ type: 'infoChoose', cardId: sA.yourHand.find(x => x.type === 'citizen').id });
      const sB = await b.waitState(s => s.action && s.action.kind === 'infoChoose', 'Bの情報操作の選択');
      b.send({ type: 'infoChoose', cardId: sB.yourHand.find(x => x.type === 'alibi').id });
      await sleep(400);
      ok(JSON.stringify(a.handTypes()) === JSON.stringify(['citizen']), 'Cが選ぶ前は手札はまだ動いていない (全員揃うまで進行しない)');
      const sC = await c.waitState(s => s.action && s.action.kind === 'infoChoose', 'Cの情報操作の選択');
      c.send({ type: 'infoChoose', cardId: sC.yourHand.find(x => x.type === 'plot').id });
      const endA = await a.waitNewState(0, st => st.yourHand.length === 1 && st.yourHand[0].type === 'plot', 'AがCから たくらみ を受け取る', 30000);
      ok(!!endA, 'Aの手札がCから渡った たくらみ になった (左隣へのパス成立)');
      await b.waitNewState(0, st => st.yourHand.length === 1 && st.yourHand[0].type === 'citizen', 'BがAから 一般人 を受け取る', 30000);
      ok(JSON.stringify(b.handTypes()) === JSON.stringify(['citizen']), 'Bの手札がAから渡った 一般人 になった');
      await c.waitNewState(0, st => st.yourHand.length === 1 && st.yourHand[0].type === 'alibi', 'CがBから アリバイ を受け取る', 30000);
      ok(JSON.stringify(c.handTypes()) === JSON.stringify(['alibi']), 'Cの手札がBから渡った アリバイ になった');
      a.close(); b.close(); c.close();
    }

    console.log('== 取り引き: 相手 (人間) の選択待ち→交換成立 / 中身は第三者に漏れない ==');
    {
      const a = new Client('A'); const b = new Client('B'); const c = new Client('C');
      const code = await makeRoom(a, { hands: [['trade', 'citizen'], ['dog'], ['alibi']], start: 0 });
      const jb = await joinRoom(b, code); await joinRoom(c, code);
      a.send({ type: 'start' });
      await a.waitState(s => s.phase === 'playing', 'ゲーム開始');
      await humanPlay(a, 'trade', { targetId: jb.playerId });
      const sGive = await a.waitState(s => s.action && s.action.kind === 'tradeGive', 'Aの出すカード選択');
      a.send({ type: 'tradeGive', cardId: sGive.yourHand.find(x => x.type === 'citizen').id });
      const sRecv = await b.waitState(s => s.action && s.action.kind === 'tradeReceive', 'B (相手) の選択待ち状態になる', 30000);
      ok(!!sRecv, '相手が人間の場合、相手の選択待ち状態 (tradeReceive) になった');
      b.send({ type: 'tradeReceive', cardId: sRecv.yourHand.find(x => x.type === 'dog').id });
      await a.waitNewState(0, st => st.yourHand.length === 1 && st.yourHand[0].type === 'dog', 'Aがいぬを受け取る', 30000);
      ok(JSON.stringify(a.handTypes()) === JSON.stringify(['dog']), 'Aの手札が交換で いぬ になった');
      await b.waitNewState(0, st => st.yourHand.length === 1 && st.yourHand[0].type === 'citizen', 'Bが一般人を受け取る', 30000);
      ok(JSON.stringify(b.handTypes()) === JSON.stringify(['citizen']), 'Bの手札が交換で 一般人 になった');
      ok(!c.rawText().includes('"type":"dog"'), '第三者Cには交換した中身 (いぬ) が一切届いていない');
      a.close(); b.close(); c.close();
    }

    console.log('== 取り引き: 最後の1枚で出すと不成立になって詰まらない (デッドロック回帰) ==');
    {
      const a = new Client('A'); const b = new Client('B'); const c = new Client('C');
      const code = await makeRoom(a, { hands: [['citizen', 'trade'], ['alibi', 'citizen'], ['plot', 'citizen']], start: 0 });
      await joinRoom(b, code); await joinRoom(c, code);
      a.send({ type: 'start' });
      await a.waitState(s => s.phase === 'playing', 'ゲーム開始');
      await humanPlay(a, 'citizen');   // A の手札は [取り引き] だけになる
      await humanPlay(b, 'alibi');
      await humanPlay(c, 'plot');
      const from = a.states.length;
      await humanPlay(a, 'trade', { targetId: idOf(a, 'B') }); // 最後の1枚で取り引き → 出した直後 A の手札は0枚
      const failed = await a.waitNewState(from, st => st.history.length && st.history[0].cardType === 'trade' && st.history[0].text.includes('不成立'), '取り引きが不成立として処理される', 30000);
      ok(!!failed, '手札0枚の状態で交換カードの選択を求められず、取り引きは不成立で処理された');
      ok(failed.log.some(l => l.text.includes('交換できるカードがないため取り引きは不成立')), '公開ログに「交換できるカードがないため取り引きは不成立」が残る');
      ok(!a.states.some(s => s.action && (s.action.kind === 'tradeGive' || s.action.kind === 'tradeReceive')), 'A は tradeGive/tradeReceive の選択フェーズに一度も入っていない');
      ok(!b.states.some(s => s.action && (s.action.kind === 'tradeGive' || s.action.kind === 'tradeReceive')), '相手の B も選択フェーズに入っていない');
      await humanPlay(b, 'citizen');
      await humanPlay(c, 'citizen');
      const end = await a.waitState(s => s.phase === 'gameEnd', 'その後も進行して決着まで到達する', 30000);
      ok(!!end, `不成立の後もゲームは止まらず決着した (理由: ${end.endReason})`);
      a.close(); b.close(); c.close();
    }

    console.log('== 取り引き: CPU が最後の1枚で出しても詰まらない ==');
    {
      const host = new Client('ホスト');
      const code = await makeRoom(host, { hands: [['citizen', 'citizen'], ['trade'], ['alibi', 'citizen']], start: 1 });
      host.send({ type: 'addCpu' }); host.send({ type: 'addCpu' });
      await host.waitState(s => s.players.length === 3, '3人揃った (人間1+CPU2)');
      host.send({ type: 'start' });
      const failed = await host.waitState(st => st.history.some(h => h.cardType === 'trade' && h.text.includes('不成立')), 'CPUの取り引きが不成立として処理される', 30000);
      ok(!!failed, 'CPU が最後の1枚で取り引きを出しても不成立で処理され、進行が止まらない');
      await sleep(600);
      ok(!host.states.some(s => s.action && (s.action.kind === 'tradeGive' || s.action.kind === 'tradeReceive')), '人間側にも交換カードの選択フェーズは届いていない');
      host.close();
    }

    console.log('== 情報操作: 最後の1枚で出すと本人は選択から除外され、受け取るだけで詰まらない ==');
    {
      const a = new Client('A'); const b = new Client('B'); const c = new Client('C');
      const code = await makeRoom(a, { hands: [['citizen', 'info'], ['alibi', 'citizen'], ['plot', 'citizen']], start: 0 });
      await joinRoom(b, code); await joinRoom(c, code);
      a.send({ type: 'start' });
      await a.waitState(s => s.phase === 'playing', 'ゲーム開始');
      await humanPlay(a, 'citizen');   // A の手札は [情報操作] だけになる
      await humanPlay(b, 'alibi');
      await humanPlay(c, 'plot');
      await humanPlay(a, 'info');      // 最後の1枚で情報操作 → A の手札は0枚
      const sB = await b.waitState(s => s.action && s.action.kind === 'infoChoose', 'Bの情報操作の選択');
      b.send({ type: 'infoChoose', cardId: sB.yourHand.find(x => x.type === 'citizen').id });
      const sC = await c.waitState(s => s.action && s.action.kind === 'infoChoose', 'Cの情報操作の選択');
      c.send({ type: 'infoChoose', cardId: sC.yourHand.find(x => x.type === 'citizen').id });
      const got = await a.waitNewState(0, st => st.yourHand.length === 1 && st.yourHand[0].type === 'citizen', 'AがCからカードを受け取る', 30000);
      ok(!!got, '手札0枚の A は選択待ちから除外され、C からのカードを受け取るだけで進行した');
      ok(!a.states.some(s => s.action && s.action.kind === 'infoChoose'), 'A に情報操作の選択フェーズは届いていない');
      const stops = [autoPlay(a), autoPlay(b), autoPlay(c)];
      const end = await a.waitState(s => s.phase === 'gameEnd', 'その後も進行して決着まで到達する', 60000);
      ok(!!end, `情報操作 (最後の1枚) の後もゲームは止まらず決着した (理由: ${end.endReason})`);
      stops.forEach(f => f());
      a.close(); b.close(); c.close();
    }

    console.log('== ブラウザ経路の再現: cardId を文字列で送っても出せる ==');
    {
      const a = new Client('A'); const b = new Client('B'); const c = new Client('C');
      const code = await makeRoom(a, { hands: [['dog'], ['culprit'], ['alibi']], start: 0 });
      const jb = await joinRoom(b, code); await joinRoom(c, code);
      a.send({ type: 'start' });
      await settleEventName(a);
      const sA = await a.waitState(s => s.action && s.action.kind === 'play', 'Aの手番');
      a.send({ type: 'play', cardId: String(sA.yourHand.find(x => x.type === 'dog').id) }); // 文字列で送る
      const sT = await a.waitState(s => s.action && s.action.kind === 'target', '文字列IDでも対象選択に進む', 30000);
      ok(!!sT, '文字列 cardId で play が通り、対象選択に進んだ');
      ok(!a.msgs.some(m => m.type === 'error' && m.message.includes('手札にありません')), '「手札にありません」エラーが出ていない');
      a.send({ type: 'target', playerId: jb.playerId });
      const end = await a.waitState(s => s.phase === 'gameEnd', '決着', 30000);
      ok(end.winners.includes(end.youId), '文字列ID経由でもゲームが決着した');
      a.close(); b.close(); c.close();
    }

    console.log('== 再接続 ==');
    {
      const host = new Client('ホスト'); const guest = new Client('ゲスト');
      const code = await makeRoom(host);
      const j1 = await joinRoom(guest, code);
      const token = guest.joined.token;
      guest.close();
      await sleep(300);
      const guest2 = new Client('ゲスト');
      await guest2.connect();
      guest2.send({ type: 'reconnect', code, token });
      const j2 = await guest2.waitFor(m => m.type === 'joined', '再接続の joined');
      ok(j2.playerId === j1.playerId, '同じ席 (playerId) に戻れた');
      const s = await guest2.waitState(s => s.players.length === 2, '状態が復元された');
      ok(!!s, '再接続後にロビー状態が届く');
      host.close(); guest2.close();
    }

    console.log('== 事件名フェーズ: 第一発見者だけが設定できる / 全員に配信 / 再接続で見える ==');
    {
      const a = new Client('A'); const b = new Client('B'); const c = new Client('C');
      const code = await makeRoom(a, { hands: [['first', 'citizen'], ['alibi'], ['culprit']], start: 0 });
      await joinRoom(b, code); await joinRoom(c, code);
      a.send({ type: 'start' });
      const naming = await a.waitState(s => s.eventNaming && s.action && s.action.kind === 'eventName', 'Aに事件名入力フェーズが届く');
      ok(naming.eventNaming.holderName === 'A', '第一発見者 (A) が事件名の入力者になっている');
      ok(!naming.eventName, '決まるまでは事件名は未設定');
      const bState = await b.waitState(s => !!s.eventNaming, 'Bにも入力中フェーズが見える');
      ok(bState.eventNaming.holderName === 'A' && !bState.action, 'Bには待機用の情報だけ届き、入力アクションは届かない');
      b.send({ type: 'setEventName', name: '他人の事件' });
      await b.waitFor(m => m.type === 'error' && m.reqType === 'setEventName', 'Bの設定リクエストはエラーになる');
      ok(true, '第一発見者以外が設定しようとするとサーバーがエラーで弾く');
      await sleep(250);
      ok(!a.lastState.eventName, '他人のリクエストでは事件名は決まっていない');
      a.send({ type: 'setEventName', name: '〇〇連続殺人事件' });
      const setA = await a.waitState(s => s.eventName === '〇〇連続殺人事件', 'Aに事件名が配信される');
      ok(!!setA && setA.eventSeq >= 1, '事件名「〇〇連続殺人事件」が設定され eventSeq が進んだ');
      const setB = await b.waitState(s => s.eventName === '〇〇連続殺人事件', 'Bにも事件名が配信される');
      const setC = await c.waitState(s => s.eventName === '〇〇連続殺人事件', 'Cにも事件名が配信される');
      ok(!!setB && !!setC, '事件名は全員に配信される (公開情報)');
      const tokenB = b.joined.token;
      b.close(); await sleep(300);
      const b2 = new Client('B');
      await b2.connect();
      b2.send({ type: 'reconnect', code, token: tokenB });
      await b2.waitFor(m => m.type === 'joined', 'Bが再接続する');
      const rs = await b2.waitState(s => s.eventName === '〇〇連続殺人事件', '再接続後に事件名が見える');
      ok(!!rs, '再接続したプレイヤーにも現在の事件名が見える');
      a.close(); b2.close(); c.close();
    }

    console.log('== 事件名フェーズ: CPUが第一発見者ならプリセットから自動で決まる ==');
    {
      const host = new Client('ホスト');
      const code = await makeRoom(host, { hands: [['citizen'], ['first', 'alibi'], ['culprit']], start: 1 });
      host.send({ type: 'addCpu' }); host.send({ type: 'addCpu' });
      await host.waitState(s => s.players.length === 3, '3人揃った (人間1+CPU2)');
      host.send({ type: 'start' });
      const s = await host.waitState(st => !!st.eventName, 'CPUが事件名を自動決定する', 20000);
      ok(G.EVENT_PRESETS.includes(s.eventName), `CPUの事件名はプリセットから選ばれた (${s.eventName})`);
      const prog = await host.waitState(st => !st.eventNaming, '事件名フェーズが終わる');
      ok(!!prog, '事件名が決まった後に通常の手番進行へ進んだ');
      host.close();
    }

    console.log('== 事件名フェーズ: 空欄/おまかせはプリセットになる / HTML文字列は文字列として保持 ==');
    {
      const a = new Client('A'); const b = new Client('B'); const c = new Client('C');
      const code = await makeRoom(a, { hands: [['first'], ['alibi'], ['culprit']], start: 0 });
      await joinRoom(b, code); await joinRoom(c, code);
      a.send({ type: 'start' });
      await a.waitState(s => s.action && s.action.kind === 'eventName', 'Aの入力フェーズ');
      a.send({ type: 'setEventName', name: '' });
      const s1 = await a.waitState(st => !!st.eventName, '空欄でプリセットが決まる');
      ok(G.EVENT_PRESETS.includes(s1.eventName), `空欄で決定するとプリセット事件名になる (${s1.eventName})`);
      a.send({ type: 'backToLobby' });
      await a.waitState(s => s.phase === 'lobby', 'ロビーへ戻る');
      a.send({ type: 'start' });
      await a.waitState(s => s.action && s.action.kind === 'eventName', '再戦でもAの入力フェーズになる');
      a.send({ type: 'setEventName', random: true });
      const s2 = await a.waitState(st => !!st.eventName && st.eventSeq > s1.eventSeq, 'おまかせでプリセットが決まる');
      ok(G.EVENT_PRESETS.includes(s2.eventName), `おまかせ (random) でもプリセット事件名になる (${s2.eventName})`);
      a.send({ type: 'backToLobby' });
      await a.waitState(s => s.phase === 'lobby', '再びロビーへ戻る');
      a.send({ type: 'start' });
      await a.waitState(s => s.action && s.action.kind === 'eventName', '3戦目もAの入力フェーズになる');
      a.send({ type: 'setEventName', name: '<script>alert(1)</script>事件' });
      const s3 = await a.waitState(st => !!st.eventName, 'HTML文字列でも事件名が決まる');
      ok(s3.eventName === '<script>alert(1)</script>事件', 'サーバーは事件名を文字列データとして保持する (表示側のエスケープで無害化される前提)');
      a.close(); b.close(); c.close();
    }

    console.log('== 事件名フェーズ中も中断投票が機能する ==');
    {
      const a = new Client('A'); const b = new Client('B'); const c = new Client('C');
      const code = await makeRoom(a, { hands: [['first'], ['alibi'], ['culprit']], start: 0 });
      await joinRoom(b, code); await joinRoom(c, code);
      a.send({ type: 'start' });
      await a.waitState(s => !!s.eventNaming, '事件名入力フェーズに入る');
      a.send({ type: 'proposeAbort' });
      const v = await a.waitState(s => !!s.abortVote, '入力フェーズ中に中断投票が始まる');
      ok(v.abortVote.voterIds.length === 3, '入力フェーズ中も投票対象は人間3人');
      b.send({ type: 'voteAbort', agree: true });
      c.send({ type: 'voteAbort', agree: true });
      const lobby = await a.waitState(s => s.phase === 'lobby', '全員同意でロビーへ', 30000);
      ok(!!lobby && !lobby.eventName, '入力フェーズ中の中断でロビーに戻り、事件名はクリアされた');
      a.close(); b.close(); c.close();
    }

    console.log('== カード枚数カスタマイズ: 配信/権限/固定/不足エラー/リセット/配布反映 ==');
    {
      const host = new Client('ホスト'); const guest = new Client('ゲスト'); const guest2 = new Client('ゲスト2');
      const code = await makeRoom(host);
      await joinRoom(guest, code); await joinRoom(guest2, code);
      const s0 = await host.waitState(s => !!s.cardCounts, 'ロビー状態に cardCounts が含まれる');
      ok(s0.cardCounts.detective === 4 && s0.cardCounts.citizen === 2, '初期設定はデフォルト構成 (探偵4・一般人2)');
      // 非ホストの変更はサーバーが弾く
      guest.send({ type: 'setCardCounts', counts: { citizen: 0 } });
      await guest.waitFor(m => m.type === 'error' && m.reqType === 'setCardCounts', '非ホストの変更はエラー');
      ok(true, '非ホストからの枚数変更リクエストはサーバーが弾く');
      await sleep(200);
      ok(host.lastState.cardCounts.citizen === 2, '非ホストのリクエストでは設定は変わっていない');
      guest.send({ type: 'resetCardCounts' });
      await guest.waitFor(m => m.type === 'error' && m.reqType === 'resetCardCounts', '非ホストのリセットもエラー');
      ok(true, '非ホストからのデフォルトに戻すリクエストも弾かれる');
      // ホストの変更: 固定2種を変えようとしても1に強制され、文字列も整数化される
      host.send({ type: 'setCardCounts', counts: { first: 9, culprit: 9, citizen: '0', detective: 2 } });
      const s1 = await host.waitState(s => s.cardCounts && s.cardCounts.detective === 2, 'ホストの変更が反映される');
      ok(s1.cardCounts.first === 1 && s1.cardCounts.culprit === 1, '第一発見者と犯人は9と送っても1枚に強制される (無効化)');
      ok(s1.cardCounts.citizen === 0, '一般人0枚が文字列 "0" でも反映される');
      const s1g = await guest.waitState(s => s.cardCounts && s.cardCounts.detective === 2, 'ゲストにも設定が配信される');
      ok(!!s1g, '設定はルームの公開情報として参加者全員に配信される');
      // 合計不足では開始できない (サーバー側検証)
      host.send({ type: 'setCardCounts', counts: { detective: 0, alibi: 0, plot: 0, dog: 0, boy: 0, info: 0, trade: 0, rumor: 0, witness: 0, citizen: 0 } });
      await host.waitState(s => s.cardCounts && s.cardCounts.trade === 0, '全種類0の設定が反映される');
      host.send({ type: 'start' });
      const startErr = await host.waitFor(m => m.type === 'error' && m.reqType === 'start', '合計不足での開始はエラー');
      ok(startErr.message.includes('未満'), `合計不足では開始がエラーになる (${startErr.message})`);
      await sleep(200);
      ok(host.lastState.phase === 'lobby', '合計不足ではゲームは開始されずロビーのまま');
      // デフォルトに戻せる
      host.send({ type: 'resetCardCounts' });
      const s2 = await host.waitState(s => s.cardCounts && s.cardCounts.trade === 5 && s.cardCounts.citizen === 2, 'リセットが反映される');
      ok(JSON.stringify(s2.cardCounts) === JSON.stringify(G.defaultCardCounts()), 'デフォルトに戻すで全種類がデフォルト構成に戻る');
      // カスタム構成で開始し、配布結果に反映されることを決着時の全公開で検証する
      host.send({ type: 'setCardCounts', counts: { citizen: 0, detective: 2 } });
      await host.waitState(s => s.cardCounts && s.cardCounts.citizen === 0, '配布検証用のカスタム設定が反映される');
      const stops = [autoPlay(host), autoPlay(guest), autoPlay(guest2)];
      host.send({ type: 'start' });
      const playing = await host.waitState(s => s.phase === 'playing', 'カスタム構成でゲーム開始');
      ok(playing.unusedCount === 28 - 12, `余りカードはカスタム合計 (28枚) - 配布 (12枚) = 16枚 (実際: ${playing.unusedCount})`);
      const end = await host.waitState(s => s.phase === 'gameEnd', 'カスタム構成でも決着まで到達', 90000);
      const dealt = {};
      for (const fh of end.finalHands) {
        for (const t of fh.types) dealt[t] = (dealt[t] || 0) + 1;
        for (const t of fh.discards) dealt[t] = (dealt[t] || 0) + 1;
      }
      const custCounts = G.sanitizeCardCounts({ citizen: 0, detective: 2 });
      ok(!dealt.citizen, '配布されたカードに一般人は含まれない (0枚設定の反映)');
      ok((dealt.detective || 0) <= 2, `配布された探偵は設定枚数以下 (${dealt.detective || 0}枚)`);
      ok(dealt.first === 1 && dealt.culprit === 1, '配布されたカードに第一発見者と犯人が必ず1枚ずつ含まれる');
      ok(G.TYPES.every(t => (dealt[t] || 0) <= custCounts[t]), '配布された全種類が設定枚数を超えていない');
      ok(Object.values(dealt).reduce((a, b) => a + b, 0) === 12, '配布総数は人数×4 (12枚)');
      stops.forEach(f => f());
      host.close(); guest.close(); guest2.close();
    }

    console.log('== 部屋の解散 ==');
    {
      const host = new Client('ホスト'); const guest = new Client('ゲスト');
      const code = await makeRoom(host);
      const jg = await joinRoom(guest, code);
      const token = guest.joined.token;
      guest.send({ type: 'dissolve' });
      await guest.waitFor(m => m.type === 'error' && m.message.includes('ホストだけ'), '非ホストの解散はエラー');
      ok(true, 'ホスト以外は解散できない (サーバー側チェック)');
      host.send({ type: 'dissolve' });
      await host.waitFor(m => m.type === 'roomDissolved', 'ホストに解散通知');
      await guest.waitFor(m => m.type === 'roomDissolved', 'ゲストにも解散通知');
      ok(true, '解散で全員に roomDissolved が通知された');
      const late = new Client('遅れてきた人');
      await late.connect();
      late.send({ type: 'join', code, name: late.name });
      await late.waitFor(m => m.type === 'error' && m.message.includes('部屋が見つかりません'), '旧コードでは入室不可');
      ok(true, '旧ルームコードでは再入室できない');
      const rec = new Client('再接続試行');
      await rec.connect();
      rec.send({ type: 'reconnect', code, token });
      await rec.waitFor(m => m.type === 'error' && m.message.includes('部屋が見つかりません'), '旧トークンでは再接続不可');
      ok(true, '旧トークンでも再接続できない (ルーム完全削除)');
      host.close(); guest.close(); late.close(); rec.close();
    }

    console.log('== 解散はゲーム進行中はできない ==');
    {
      const host = new Client('ホスト');
      const code = await makeRoom(host);
      host.send({ type: 'addCpu' }); host.send({ type: 'addCpu' });
      await host.waitState(s => s.players.length === 3, '3人揃った');
      host.send({ type: 'start' });
      await host.waitState(s => s.phase === 'playing', 'ゲーム開始');
      host.send({ type: 'dissolve' });
      await host.waitFor(m => m.type === 'error' && m.message.includes('ロビーだけ'), '進行中の解散はエラー');
      ok(true, 'ゲーム進行中は解散できずエラーになる (中断投票と住み分け)');
      host.close();
    }

    console.log('== 試合の中断投票: 拒否→否決+クールダウン / 全員同意→ロビーへ ==');
    {
      const host = new Client('ホスト'); const guest = new Client('ゲスト');
      const code = await makeRoom(host);
      await joinRoom(guest, code);
      host.send({ type: 'addCpu' }); // CPU席は投票対象外の確認用
      await host.waitState(s => s.players.length === 3, '3席 (人間2+CPU1)');
      const stop = autoPlay(host);
      host.send({ type: 'start' });
      await host.waitState(s => s.phase === 'playing', 'ゲーム開始');
      host.send({ type: 'proposeAbort' });
      const v = await host.waitState(s => !!s.abortVote, '中断投票が始まる');
      ok(v.abortVote.voterIds.length === 2, '投票対象は接続中の人間2人だけ (CPUは対象外)');
      ok(v.abortVote.agreedIds.includes(v.youId) && v.abortVote.pendingIds.length === 1, '提案者は自動同意、残り1人が未投票');
      guest.send({ type: 'voteAbort', agree: false });
      const after = await host.waitState(s => !s.abortVote && s.phase === 'playing', '否決で試合続行');
      ok(!!after, '1人の拒否で否決され、試合は続行する');
      await sleep(800); // fast時はクールダウン500ms。切れるのを待つ
      host.send({ type: 'proposeAbort' });
      await host.waitState(s => !!s.abortVote, 'クールダウン後に再提案できる');
      guest.send({ type: 'voteAbort', agree: true });
      const lobby = await host.waitState(s => s.phase === 'lobby', '全員同意でロビーへ', 30000);
      ok(!!lobby, '全員同意で進行中のゲームを破棄してロビーに戻った');
      ok(!!(lobby.notice && lobby.notice.includes('中断')), 'ロビーにお知らせ (notice) が表示される');
      stop(); host.close(); guest.close();
    }

    console.log('== 試合の中断投票: 切断者は投票対象から除外される ==');
    {
      const host = new Client('ホスト'); const g1 = new Client('ゲスト1'); const g2 = new Client('ゲスト2');
      const code = await makeRoom(host);
      const j1 = await joinRoom(g1, code);
      await joinRoom(g2, code);
      const stop = autoPlay(host);
      host.send({ type: 'start' });
      await host.waitState(s => s.phase === 'playing', 'ゲーム開始');
      host.send({ type: 'proposeAbort' });
      const v = await host.waitState(s => !!s.abortVote, '中断投票が始まる');
      ok(v.abortVote.voterIds.length === 3, '投票対象は人間3人');
      g1.close();
      const v2 = await host.waitState(s => s.abortVote && !s.abortVote.voterIds.includes(j1.playerId), '切断者が投票対象から外れる', 30000);
      ok(!!v2, '切断者は投票対象から除外された');
      g2.send({ type: 'voteAbort', agree: true });
      const lobby = await host.waitState(s => s.phase === 'lobby', '残り全員同意でロビーへ', 30000);
      ok(!!lobby, '切断者を除いた全員同意で中断が成立した');
      stop(); host.close(); g2.close();
    }
  } finally {
    server.kill();
  }

  console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch(e => { console.error(e); process.exit(1); });
