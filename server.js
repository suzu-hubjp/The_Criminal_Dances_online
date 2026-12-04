'use strict';
/* 「犯人は踊る」オンライン版サーバー。
ルールはスペース版「犯人は踊る」(第3版ベース) を正としてサーバー側に移植。
秘密情報 (他人の手札・目撃者で見た手札・少年で知った犯人) は当事者にしか送らない。 */
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const G = require('./lib/game');

const PORT = process.env.PORT || 3000;
const RIG_OK = process.env.HANNIN_TEST_RIG === '1'; // テスト時のみ固定配札を許可
const app = express();
app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newCode() {
  let code;
  do { code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join(''); } while (rooms.has(code));
  return code;
}
const uid = () => crypto.randomBytes(8).toString('hex');
const newToken = () => crypto.randomBytes(16).toString('hex');
const MAX_PLAYERS = 8;
const MIN_PLAYERS = 3;

/* 通常時の待ち時間 (ms)。スペース版/ゼノ版のテンポ (各段階1.6〜2.4秒) に合わせる。
room.fast のときはテスト用に短縮される。 */
const T = {
  cpuThink: 1600,  // CPUが考えてから出すまで
  cpuStage: 2100,  // CPUが出したカードの提示
  cpuMid: 1800,    // 効果解決の途中段階
  resultHold: 2100, // 効果結果の表示保持
  turnGap: 900,    // ターン間の間
};
const d = (room, key) => room.fast ? 15 : T[key];

function makeSeat(name, isCpu) {
  return {
    id: uid(), name, isCpu: !!isCpu, token: isCpu ? null : newToken(),
    ws: null, connected: !!isCpu, isHost: false,
    // ゲーム状態
    hand: [], discards: [], plotter: false, aiKnowCulprit: null,
  };
}

function addLog(room, text) {
  room.log.push({ seq: room.log.length + 1, text });
  if (room.log.length > 300) room.log = room.log.slice(-300);
}
function pushHistory(room, player, card, target, text) {
  room.history.unshift({
    turnNo: room.plays, playerId: player.id, playerName: player.name,
    cardType: card.type, targetId: target ? target.id : null, targetName: target ? target.name : null, text,
  });
  if (room.history.length > 80) room.history = room.history.slice(0, 80);
}
function setSpotlight(room, player, card, text, waiting, reveal) {
  room.spotlight = { playerId: player.id, playerName: player.name, cardType: card.type, text, waiting: !!waiting, reveal: reveal || null };
}
function finishSpotlight(room, player, card, text, historyTarget, historyText, reveal) {
  setSpotlight(room, player, card, text, false, reveal);
  pushHistory(room, player, card, historyTarget || null, historyText || text);
}
function currentRound(room) { return Math.floor(room.plays / room.players.length) + 1; }

/* ---------- 秘密情報を含まない公開状態 (viewer ごとに手札と秘密だけ差し替える) ---------- */
function viewerAction(room, viewer) {
  const a = room.action;
  if (!a || !viewer) return null;
  if (a.kind === 'eventName' && a.playerId === viewer.id) return { kind: 'eventName' };
  if (a.kind === 'play' && a.playerId === viewer.id) return { kind: 'play', opening: !!a.opening };
  if (a.kind === 'target' && a.playerId === viewer.id) return { kind: 'target', cardType: a.card.type, purpose: a.purpose };
  if (a.kind === 'infoPass' && a.participants.includes(viewer.id) && a.selections[viewer.id] == null)
    return { kind: 'infoChoose' };
  if (a.kind === 'tradeGive' && a.actorId === viewer.id)
    return { kind: 'tradeGive', targetId: a.targetId, targetName: (room.players.find(p => p.id === a.targetId) || {}).name || '' };
  if (a.kind === 'tradeReceive' && a.targetId === viewer.id)
    return { kind: 'tradeReceive', fromId: a.actorId, fromName: (room.players.find(p => p.id === a.actorId) || {}).name || '' };
  return null;
}
function publicState(room, viewer) {
  const st = {
    type: 'state', code: room.code, phase: room.phase,
    isHost: viewer ? !!viewer.isHost : false,
    youId: viewer ? viewer.id : null,
    players: room.players.map((p, idx) => ({
      id: p.id, name: p.name, isCpu: p.isCpu, isHost: p.isHost, connected: p.connected, colorIdx: idx,
      handCount: p.hand.length,
      discards: p.discards.map(c => c.type),
      plotter: p.plotter,
    })),
    log: room.log, history: room.history,
    spotlight: room.spotlight,
    // カード枚数カスタマイズ設定はルームの公開情報として全員に配信する (ロビーでホストだけが変更可)
    cardCounts: room.cardCounts || G.defaultCardCounts(),
    // 事件名は公開情報 (秘密保持の対象外)。eventSeq はゲームごとに単調増加し、クライアントのスプラッシュ再表示防止に使う
    eventName: room.eventName || null,
    eventSeq: room.eventSeq || 0,
    eventNaming: room.action && room.action.kind === 'eventName' ? {
      holderId: room.action.playerId,
      holderName: (room.players.find(p => p.id === room.action.playerId) || {}).name || '',
    } : null,
    unusedCount: room.unusedCount != null ? room.unusedCount : null,
    currentId: room.phase === 'playing' && room.game ? room.players[room.game.current].id : null,
    turnNo: room.plays + 1,
    round: currentRound(room),
    opening: room.game ? !!room.game.opening : false,
    winners: room.winners ? room.winners.map(p => p.id) : null,
    losers: room.losers ? room.losers.map(p => p.id) : null,
    endReason: room.endReason || null,
    finalHands: room.phase === 'gameEnd'
      ? room.players.map(p => ({ playerId: p.id, types: p.hand.map(c => c.type), discards: p.discards.map(c => c.type) }))
      : null,
    action: viewerAction(room, viewer),
    secret: null,
    needAck: false,
    infoProgress: room.action && room.action.kind === 'infoPass' ? {
      selectedIds: room.action.participants.filter(id => room.action.selections[id] != null),
      waitingIds: room.action.participants.filter(id => room.action.selections[id] == null),
    } : null,
    yourHand: viewer ? viewer.hand.map(c => ({ id: c.id, type: c.type })) : [],
    notice: room.notice || null,
    abortVote: room.abortVote ? {
      proposerId: room.abortVote.proposerId,
      proposerName: (room.players.find(p => p.id === room.abortVote.proposerId) || {}).name || '',
      voterIds: room.abortVote.voterIds.slice(),
      agreedIds: room.abortVote.voterIds.filter(id => room.abortVote.votes[id] === true),
      pendingIds: room.abortVote.voterIds.filter(id => room.abortVote.votes[id] === undefined),
    } : null,
    abortCooldownSec: room.abortCooldownUntil ? Math.max(0, Math.ceil((room.abortCooldownUntil - Date.now()) / 1000)) : 0,
  };
  // 秘密モーダル (目撃者・少年) は当事者にだけ
  if (room.secret && viewer && room.secret.forIds.includes(viewer.id)) {
    st.secret = room.secret.data;
    st.needAck = room.pendingAck.has(viewer.id);
  }
  return st;
}
function send(p, obj) { if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(obj)); }
function broadcast(room) { if (room.dissolved) return; for (const p of room.players) if (!p.isCpu) send(p, publicState(room, p)); }

/* ---------- 部屋の解散 (ホスト専用・ロビーのみ、パパヨー/ゼノ外部版と同仕様) ---------- */
function dissolveRoom(room) {
  room.dissolved = true;
  clearTimers(room);
  for (const p of room.players) {
    if (!p.isCpu) send(p, { type: 'roomDissolved', message: 'ホストが部屋を解散しました。トップページに戻ります。' });
  }
  rooms.delete(room.code);
}

/* ---------- 試合の中断投票 (全員同意、パパヨー/ゼノ外部版と同仕様) ---------- */
const ABORT_COOLDOWN_MS = 30000;
function resetGameState(room) {
  room.game = null; room.action = null; room.secret = null;
  room.pendingAck = new Set(); room.afterAck = null;
  room.eventName = null; // eventSeq はスプラッシュ再表示防止のためリセットしない (ルーム内で単調増加)
  room.spotlight = null; room.unusedCount = null; room.winners = null; room.losers = null; room.endReason = null;
  room.history = []; room.plays = 0;
  room.players.forEach(p => { p.hand = []; p.discards = []; p.plotter = false; p.aiKnowCulprit = null; });
}
function abortToLobby(room, message) {
  clearTimers(room);
  room.phase = 'lobby';
  resetGameState(room);
  room.abortVote = null;
  room.notice = message;
  room.log = [];
  addLog(room, message);
  broadcast(room);
}
function evaluateAbortVote(room) {
  const v = room.abortVote;
  if (!v) return;
  if (v.voterIds.length && v.voterIds.every(id => v.votes[id] === true)) {
    addLog(room, '全員の同意が揃ったので試合を中断します');
    abortToLobby(room, '🛑 試合は全員の同意で中断されました。進行中のゲームは破棄され、ロビーに戻りました。');
  }
}
function proposeAbort(room, player) {
  if (room.phase !== 'playing') throw new Error('今は中断を提案できません');
  if (player.isCpu) throw new Error('CPUは提案できません');
  if (room.abortVote) throw new Error('すでに中断の投票中です');
  const remain = room.abortCooldownUntil ? Math.ceil((room.abortCooldownUntil - Date.now()) / 1000) : 0;
  if (remain > 0) throw new Error(`否決直後のため、あと ${remain} 秒は再提案できません`);
  const voters = room.players.filter(p => !p.isCpu && p.connected);
  room.abortVote = { proposerId: player.id, voterIds: voters.map(p => p.id), votes: { [player.id]: true } };
  room.notice = null;
  addLog(room, `🗳 ${player.name} が試合の中断を提案した (接続中の人間全員の同意が必要)`);
  broadcast(room);
  evaluateAbortVote(room);
}
function voteAbort(room, player, agree) {
  const v = room.abortVote;
  if (!v) throw new Error('今は投票していません');
  if (!v.voterIds.includes(player.id)) throw new Error('あなたは投票対象ではありません');
  if (v.votes[player.id] !== undefined) throw new Error('すでに投票済みです');
  if (!agree) {
    room.abortVote = null;
    const cdMs = room.fast ? 500 : ABORT_COOLDOWN_MS;
    room.abortCooldownUntil = Date.now() + cdMs;
    addLog(room, `🗳 ${player.name} が拒否したので中断提案は否決されました。試合を続行します (${Math.round(cdMs / 1000)}秒間は再提案できません)`);
    broadcast(room);
    return;
  }
  v.votes[player.id] = true;
  addLog(room, `🗳 ${player.name} が中断に同意した`);
  broadcast(room);
  evaluateAbortVote(room);
}
function onPlayerDisconnected(room, player) {
  // 中断投票: 提案者が切断したら取り下げ、それ以外の投票対象者は除外する
  const v = room.abortVote;
  if (v) {
    if (v.proposerId === player.id) {
      room.abortVote = null;
      addLog(room, '🗳 中断の提案者が切断したので、提案は取り下げられました');
    } else if (v.voterIds.includes(player.id)) {
      v.voterIds = v.voterIds.filter(id => id !== player.id);
      delete v.votes[player.id];
      addLog(room, `🗳 ${player.name} が切断したので投票対象から外れました`);
      evaluateAbortVote(room);
      if (!room.abortVote) return; // 中断が成立してロビーに戻った
    }
  }
  // 同時選択 (情報操作) と取り引きの相手選択は、切断した人を自動選択で埋めて詰まらせない
  const a = room.action;
  if (room.phase === 'playing' && a) {
    if (a.kind === 'infoPass' && a.participants.includes(player.id) && a.selections[player.id] == null && player.hand.length) {
      const c = player.hand[Math.floor(Math.random() * player.hand.length)];
      a.selections[player.id] = c.id;
      addLog(room, `${player.name} さんが切断したため、情報操作の選択は自動で決められました`);
      checkInfoComplete(room);
    } else if (a.kind === 'tradeReceive' && a.targetId === player.id) {
      autoTradeReceive(room);
    } else if (a.kind === 'tradeGive' && a.actorId === player.id) {
      const give = G.cpuGiveCard(player);
      if (give) { a.actorCardId = give.id; proceedTradeTarget(room); }
      else {
        const target = room.players.find(p => p.id === a.targetId);
        if (target) failTrade(room, player, a.card, target); // 切断した本人の手札が0枚なら不成立で進める
      }
    }
  }
}

function later(room, ms, fn) {
  const t = setTimeout(() => { room.timers.delete(t); if (!room.closed) fn(); }, ms);
  room.timers.add(t);
  return t;
}
function clearTimers(room) { for (const t of room.timers) clearTimeout(t); room.timers.clear(); }
function forgetCulprit(room) { for (const p of room.players) p.aiKnowCulprit = null; }

/* ---------- ゲーム進行 ---------- */
function startGame(room, rig) {
  clearTimers(room);
  const n = room.players.length;
  room.players.forEach(p => { p.hand = []; p.discards = []; p.plotter = false; p.aiKnowCulprit = null; });
  let startIdx = 0;
  if (rig && Array.isArray(rig.hands)) {
    const hands = G.buildRigged(rig.hands);
    room.players.forEach((p, i) => { p.hand = hands[i] || []; });
    const totalDealt = room.players.reduce((s, p) => s + p.hand.length, 0);
    room.unusedCount = Math.max(0, 32 - totalDealt); // テーブル中央の伏せ札の山 (使われなかった余りカード)
    const holderIdx = room.players.findIndex(p => p.hand.some(c => c.type === 'first'));
    if (holderIdx >= 0) startIdx = holderIdx;
    else if (rig.start != null) startIdx = Number(rig.start);
  } else {
    const deck = G.buildDeckFor(n, room.cardCounts);
    room.players.forEach(p => { p.hand = deck.splice(0, 4); });
    room.unusedCount = G.cardCountsTotal(room.cardCounts) - n * 4; // テーブル中央の伏せ札の山 (カスタムプールのうち使われなかった余りカード)
    startIdx = room.players.findIndex(p => p.hand.some(c => c.type === 'first'));
    if (startIdx < 0) startIdx = 0;
  }
  const opening = room.players[startIdx].hand.some(c => c.type === 'first');
  room.game = { current: startIdx, opening };
  room.phase = 'playing';
  room.action = null; room.secret = null; room.pendingAck = new Set(); room.afterAck = null;
  room.spotlight = null; room.winners = null; room.losers = null; room.endReason = null;
  room.eventName = null;
  if (room.unusedCount == null) room.unusedCount = 0;
  room.history = []; room.log = []; room.plays = 0; room.abortVote = null; room.notice = null;
  addLog(room, `ゲーム開始! ${n}人で対戦。犯人カードは誰かの手の中にある…。`);
  if (opening) addLog(room, `${room.players[startIdx].name} さんが第一発見者を持っているので、その人から事件発生でスタート。`);
  beginEventNaming(room);
}

/* ---------- 事件名フェーズ (実物の「第一発見者は今回の事件を考えて伝える」の再現) ----------
   配布後、第一発見者 (開始プレイヤー) だけが事件名を決められる。決まるまで第一手番は始まらない。
   CPU の場合はプリセットから自動選択。人間の場合は入力待ちで、切断しても再接続で継続できる。 */
function beginEventNaming(room) {
  const namer = room.players[room.game.current];
  room.action = { kind: 'eventName', playerId: namer.id };
  addLog(room, `第一発見者の ${namer.name} さんが今回の事件を考えている…。`);
  broadcast(room);
  if (namer.isCpu) {
    later(room, room.fast ? 60 : 1600, () => {
      if (room.phase !== 'playing' || !room.action || room.action.kind !== 'eventName') return;
      applyEventName(room, namer, G.randomEventName());
    });
  }
}
function applyEventName(room, namer, name) {
  room.eventName = name;
  room.eventSeq = (room.eventSeq || 0) + 1;
  room.action = null;
  addLog(room, `事件発生! 今回の事件は「${name}」だ。第一発見者の ${namer.name} さんが事件を伝えた。`);
  broadcast(room);
  beginTurn(room);
}
function setEventName(room, p, m) {
  const a = room.action;
  if (!a || a.kind !== 'eventName' || a.playerId !== p.id) throw new Error('今は事件名を設定できません (設定できるのは第一発見者だけです)');
  let name = (m && m.random) ? '' : G.sanitizeEventName(m && m.name);
  if (!name) name = G.randomEventName(); // 空欄 or おまかせ → プリセットからランダム
  applyEventName(room, p, name);
}

function beginTurn(room) {
  if (room.phase !== 'playing') return;
  const g = room.game;
  // 手札0枚のプレイヤーはスキップ。全員0枚なら安全装置として引き分け決着
  let guard = 0;
  while (room.players[g.current].hand.length === 0 && guard <= room.players.length) { g.current = (g.current + 1) % room.players.length; guard++; }
  if (guard > room.players.length) return gameOver(room, [], room.players.slice(), '全員の手札が尽きた (引き分け)');
  const p = room.players[g.current];
  if (p.isCpu) {
    broadcast(room);
    later(room, d(room, 'cpuThink'), () => cpuPlay(room, p));
    return;
  }
  room.action = { kind: 'play', playerId: p.id, opening: g.opening };
  broadcast(room);
}

function playCard(room, p, cardId) {
  cardId = Number(cardId); // ブラウザの dataset 経由では文字列で届くため数値にそろえる
  const a = room.action;
  if (!a || a.kind !== 'play' || a.playerId !== p.id) throw new Error('あなたの番ではありません');
  const card = p.hand.find(c => c.id === cardId);
  if (!card) throw new Error('そのカードは手札にありません');
  if (a.opening && card.type !== 'first') throw new Error('最初は第一発見者を出して事件発生から始めてください');
  if (!a.opening && card.type === 'first') throw new Error('第一発見者は最初の手番でだけ出せます');
  if (card.type === 'culprit' && p.hand.length > 1) throw new Error('犯人は手札が最後の1枚の時だけ出せます');
  room.action = null;
  doPlay(room, p, card);
}

function doPlay(room, p, card) {
  const g = room.game;
  p.hand = p.hand.filter(c => c.id !== card.id);
  p.discards.push(card);
  room.plays++;
  const roundOfPlay = Math.floor((room.plays - 1) / room.players.length) + 1;
  if (card.type === 'plot') p.plotter = true;
  if (card.type === 'first') g.opening = false;
  addLog(room, `${p.name} さんは ${G.cname(card.type)} を出した。`);
  setSpotlight(room, p, card, `${p.name} さんは「${G.cname(card.type)}」を出した。`, true);
  broadcast(room);

  if (card.type === 'culprit') {
    finishSpotlight(room, p, card, `${p.name} さんが最後の1枚で犯人を出した! 犯人側の逃げ切りだ。`, null, `${p.name} さんが最後の1枚で犯人を出して逃げ切った`);
    broadcast(room);
    later(room, d(room, 'resultHold'), () => culpritWin(room, p));
    return;
  }
  const stageDelay = p.isCpu ? d(room, 'cpuStage') : (room.fast ? 15 : 500);
  later(room, stageDelay, () => {
    if (room.phase !== 'playing') return;
    resolveEffect(room, p, card, roundOfPlay);
  });
}

function resolveEffect(room, actor, card, roundOfPlay) {
  switch (card.type) {
    case 'first':
      finishSpotlight(room, actor, card, '事件発生! ここから推理と駆け引きが始まる。', null, '事件発生! ゲームスタート');
      return finishEffect(room, actor);
    case 'alibi':
      finishSpotlight(room, actor, card, `${actor.name} さんはアリバイを出した (場に出すと効果はない)。`, null, 'アリバイを出したが効果はない');
      return finishEffect(room, actor);
    case 'citizen':
      finishSpotlight(room, actor, card, `${actor.name} さんは一般人を出した (効果なし)。`, null, '一般人を出した (効果なし)');
      return finishEffect(room, actor);
    case 'plot':
      finishSpotlight(room, actor, card, `${actor.name} さんはたくらみを出した。犯人側についた (犯人が勝てば一緒に勝利)。`, null, `${actor.name} さんは犯人側についた`);
      return finishEffect(room, actor);
    case 'boy': return applyBoy(room, actor, card);
    case 'rumor': return applyRumor(room, actor, card);
    case 'info': return startInfoPass(room, actor, card);
    case 'detective': {
      if (roundOfPlay < 2) {
        addLog(room, '探偵は1周目なので効果が発動しなかった。');
        finishSpotlight(room, actor, card, '探偵は1周目なので効果が発動しなかった。告発は2周目からだよ。', null, '探偵を出したが1周目で効果不発');
        return finishEffect(room, actor);
      }
      return askTarget(room, actor, card, 'detective');
    }
    case 'dog': return askTarget(room, actor, card, 'dog');
    case 'witness': return askTarget(room, actor, card, 'witness');
    case 'trade': return askTarget(room, actor, card, 'trade');
    default: return finishEffect(room, actor);
  }
}

function askTarget(room, actor, card, purpose) {
  if (actor.isCpu) {
    const t = G.cpuPickTarget(room.players, actor, purpose);
    if (!t) return finishEffect(room, actor);
    applyTarget(room, actor, card, t, purpose);
  } else {
    room.action = { kind: 'target', playerId: actor.id, card, purpose };
    broadcast(room);
  }
}
function chooseTarget(room, p, targetId) {
  const a = room.action;
  if (!a || a.kind !== 'target' || a.playerId !== p.id) throw new Error('今は対象を選べません');
  const t = room.players.find(x => x.id === targetId);
  if (!t || t.id === p.id) throw new Error('その相手は選べません');
  if (t.hand.length === 0) throw new Error('その相手は手札がありません');
  room.action = null;
  applyTarget(room, p, a.card, t, a.purpose);
}
function applyTarget(room, actor, card, target, purpose) {
  setSpotlight(room, actor, card, `対象は ${target.name} さん。効果の結果を確認してね。`, true);
  broadcast(room);
  const mid = actor.isCpu ? d(room, 'cpuMid') : (room.fast ? 15 : 500);
  later(room, mid, () => {
    if (room.phase !== 'playing') return;
    if (purpose === 'detective') applyDetective(room, actor, card, target);
    else if (purpose === 'dog') applyDog(room, actor, card, target);
    else if (purpose === 'witness') applyWitness(room, actor, card, target);
    else if (purpose === 'trade') startTrade(room, actor, card, target);
  });
}

/* 探偵: 犯人を持っていれば当たり。ただしアリバイを持っていれば否定されて外れ。
   外れの理由 (犯人を持っていない / アリバイで否定) は公開情報にも本人にも出さない。 */
function applyDetective(room, actor, card, target) {
  const hasCulprit = target.hand.some(c => c.type === 'culprit');
  const hasAlibi = target.hand.some(c => c.type === 'alibi');
  addLog(room, `${actor.name} さんの告発: 「${target.name} さん、犯人はあなたです！」`);
  if (hasCulprit && !hasAlibi) {
    finishSpotlight(room, actor, card, `告発が当たった! ${target.name} さんが犯人だった。探偵側の勝利!`, target, `告発が当たり ${target.name} さんが犯人だった`);
    broadcast(room);
    later(room, d(room, 'resultHold'), () => detectiveWin(room, target));
    return;
  }
  addLog(room, `${target.name} さんは「違います」と否定した。告発は失敗に終わった。`);
  finishSpotlight(room, actor, card, `${target.name} さんは「違います」と否定した。告発は当たらなかった… (犯人を持っていないのか、アリバイで逃れたのかは分からない)。`, target, `${target.name} さんへの告発は当たらなかった`);
  finishEffect(room, actor);
}

/* いぬ: 対象の手札からランダム1枚を引いて全員に公開。犯人なら探偵側勝利、それ以外は戻す。 */
function applyDog(room, actor, card, target) {
  if (!target.hand.length) return finishEffect(room, actor);
  const drawn = target.hand[Math.floor(Math.random() * target.hand.length)];
  // 公開情報: 引いたカードは全員に公開されるので、クライアントのフリップ演出用に構造化して載せる
  const reveal = { type: drawn.type, fromId: target.id, fromName: target.name };
  addLog(room, `${actor.name} さんのいぬが ${target.name} さんの手札から「${G.cname(drawn.type)}」を嗅ぎ当てた。`);
  if (drawn.type === 'culprit') {
    finishSpotlight(room, actor, card, `いぬが嗅ぎ当てたのは犯人カード! ${target.name} さんが犯人だった。探偵側の勝利!`, target, `いぬが ${target.name} さんの犯人カードを嗅ぎ当てた`, reveal);
    broadcast(room);
    later(room, d(room, 'resultHold'), () => detectiveWin(room, target));
    return;
  }
  finishSpotlight(room, actor, card, `いぬが嗅ぎ当てたのは「${G.cname(drawn.type)}」。犯人ではなかったので、そのカードは ${target.name} さんの手札に戻った。`, target, `いぬが嗅ぎ当てたのは ${G.cname(drawn.type)} で、${target.name} さんの手札に戻った`, reveal);
  finishEffect(room, actor);
}

/* 目撃者: 対象の手札を全て、本人にだけ見せる */
function applyWitness(room, actor, card, target) {
  addLog(room, `${actor.name} さんは ${target.name} さんの手札を目撃した。`);
  if (target.hand.some(c => c.type === 'culprit')) actor.aiKnowCulprit = target.id;
  finishSpotlight(room, actor, card, `${actor.name} さんは ${target.name} さんの手札を全て見た。中身は ${actor.name} さんだけに表示されるよ。`, target, `${actor.name} さんは ${target.name} さんの手札を目撃した (中身は非公開)`);
  if (actor.isCpu) return finishEffect(room, actor);
  room.secret = { forIds: [actor.id], data: { kind: 'witness', targetName: target.name, cards: target.hand.map(c => ({ type: c.type })) } };
  room.pendingAck = new Set([actor.id]);
  room.afterAck = () => finishEffect(room, actor);
  broadcast(room);
}

/* 少年: 出した人にだけ現在の犯人保持者を知らせる。他のクライアントには一切送らない。 */
function applyBoy(room, actor, card) {
  const holder = G.culpritHolder(room.players);
  addLog(room, `${actor.name} さんは少年を出した。犯人の居場所は本人にだけ知らされた。`);
  finishSpotlight(room, actor, card, `少年は犯人を見つけた。その情報は ${actor.name} さんにだけ知らされたよ (他の人には表示されない)。`, null, '少年で犯人の居場所が本人にだけ知らされた');
  if (!holder) return finishEffect(room, actor);
  actor.aiKnowCulprit = holder.id;
  if (actor.isCpu) return finishEffect(room, actor);
  room.secret = { forIds: [actor.id], data: { kind: 'boy', holderId: holder.id, holderName: holder.name } };
  room.pendingAck = new Set([actor.id]);
  room.afterAck = () => finishEffect(room, actor);
  broadcast(room);
}

/* うわさ: 全員が右隣 (手番順の前) の手札からランダム1枚を引く。同時処理でスナップショットから動かす。 */
function applyRumor(room, actor, card) {
  const n = room.players.length;
  const taken = room.players.map((p, i) => {
    const right = room.players[(i - 1 + n) % n];
    if (right === p || !right.hand.length) return null;
    return right.hand[Math.floor(Math.random() * right.hand.length)];
  });
  // まず全員分を右隣の手札から抜き、次に配る (同時に動かすため)
  taken.forEach((c, i) => { if (c) { const right = room.players[(i - 1 + n) % n]; right.hand = right.hand.filter(x => x.id !== c.id); } });
  taken.forEach((c, i) => { if (c) room.players[i].hand.push(c); });
  forgetCulprit(room);
  addLog(room, 'うわさが広まった。全員が右隣の手札から1枚引いた (中身は非公開)。');
  finishSpotlight(room, actor, card, 'うわさが広まった! 全員が右隣の人の手札からランダムに1枚引いた。誰が何を引いたかは公開されないよ。', null, '全員が右隣から1枚引いた (中身は非公開)');
  finishEffect(room, actor);
}

/* 情報操作: 全員が同時に1枚選んで左隣 (手番順の次) へ渡す。人間全員の選択が揃うまで進まない。
   CPUは即自動選択、切断した人間は切断時に自動選択で埋める。 */
function startInfoPass(room, actor, card) {
  const participants = room.players.filter(p => p.hand.length > 0).map(p => p.id);
  const selections = {};
  for (const p of room.players) {
    if (!participants.includes(p.id)) continue;
    if (p.isCpu) { const c = G.cpuGiveCard(p); if (c) selections[p.id] = c.id; }
    else if (!p.connected) { const c = p.hand[Math.floor(Math.random() * p.hand.length)]; if (c) selections[p.id] = c.id; }
  }
  room.action = { kind: 'infoPass', actorId: actor.id, card, participants, selections };
  addLog(room, '情報操作! 全員が手札1枚を選んで左隣へ渡す。選択が揃うまで待機中…。');
  setSpotlight(room, actor, card, '情報操作! 全員が渡すカードを1枚選んでね。全員の選択が揃ったら一斉に左隣へ渡されるよ。', true);
  broadcast(room);
  checkInfoComplete(room);
}
function infoChoose(room, p, cardId) {
  cardId = Number(cardId);
  const a = room.action;
  if (!a || a.kind !== 'infoPass') throw new Error('今は情報操作の選択中ではありません');
  if (!a.participants.includes(p.id)) throw new Error('あなたは選択の対象ではありません');
  if (a.selections[p.id] != null) throw new Error('すでに選択済みです');
  const card = p.hand.find(c => c.id === cardId);
  if (!card) throw new Error('そのカードは手札にありません');
  a.selections[p.id] = cardId;
  broadcast(room);
  checkInfoComplete(room);
}
function checkInfoComplete(room) {
  const a = room.action;
  if (!a || a.kind !== 'infoPass') return;
  if (!a.participants.every(id => a.selections[id] != null)) return;
  const actor = room.players.find(p => p.id === a.actorId);
  const n = room.players.length;
  // 全員分を抜いてから左隣へ配る (同時に動かす)
  const gives = new Map();
  for (const p of room.players) {
    if (!a.participants.includes(p.id)) continue;
    const card = p.hand.find(c => c.id === a.selections[p.id]);
    if (card) { p.hand = p.hand.filter(c => c.id !== card.id); gives.set(p.id, card); }
  }
  for (const p of room.players) {
    if (!gives.has(p.id)) continue;
    const left = room.players[(room.players.indexOf(p) + 1) % n];
    left.hand.push(gives.get(p.id));
  }
  room.action = null;
  forgetCulprit(room);
  addLog(room, '情報操作: 全員のカードが一斉に左隣へ渡された (中身は非公開)。');
  finishSpotlight(room, actor, a.card, '全員の選択が揃い、カードが一斉に左隣へ渡された。誰が何を渡したかは公開されないよ。', null, '全員が1枚ずつ左隣へ渡した (中身は非公開)');
  finishEffect(room, actor);
}

/* 取り引き不成立: どちらかに交換できるカードがない場合は選択フェーズに入らず空振りで終える。
   最後の1枚として取り引きを出すと出した人の手札は0枚になり、そのまま選択を要求すると
   選べるカードが無くてゲームが止まってしまうための対策 (デッドロック防止)。 */
function failTrade(room, actor, card, target) {
  room.action = null;
  addLog(room, `交換できるカードがないため取り引きは不成立になった (${actor.name} さんと ${target.name} さんの取り引き)。`);
  finishSpotlight(room, actor, card, `${actor.name} さんの取り引きは不成立。交換できるカードがないため、カードの交換は行われなかった。`, target, '交換できるカードがないため取り引きは不成立');
  finishEffect(room, actor);
}

/* 取り引き: 出した人が自分の1枚を選び、対象も自分の1枚を選んで交換する。
   対象が人間ならその選択を待つ。CPU/切断中の人間は自動選択。 */
function startTrade(room, actor, card, target) {
  if (!actor.hand.length || !target.hand.length) return failTrade(room, actor, card, target);
  room.action = { kind: 'tradeGive', actorId: actor.id, targetId: target.id, card, actorCardId: null, targetCardId: null };
  setSpotlight(room, actor, card, `取り引き: ${actor.name} さんが ${target.name} さんに出すカードを選んでいる…`, true);
  broadcast(room);
  if (actor.isCpu) {
    const give = G.cpuGiveCard(actor);
    if (give) { room.action.actorCardId = give.id; proceedTradeTarget(room); }
  }
}
function tradeGive(room, p, cardId) {
  cardId = Number(cardId);
  const a = room.action;
  if (!a || a.kind !== 'tradeGive' || a.actorId !== p.id) throw new Error('今は取り引きのカード選択中ではありません');
  if (!p.hand.length) { // 万一手札0枚で選択を求められたら不成立で進める (デッドロック防止の二重ガード)
    const target = room.players.find(x => x.id === a.targetId);
    if (target) return failTrade(room, p, a.card, target);
  }
  const card = p.hand.find(c => c.id === cardId);
  if (!card) throw new Error('そのカードは手札にありません');
  a.actorCardId = cardId;
  proceedTradeTarget(room);
}
function proceedTradeTarget(room) {
  const a = room.action;
  if (!a || a.kind !== 'tradeGive') return;
  const target = room.players.find(p => p.id === a.targetId);
  const actor = room.players.find(p => p.id === a.actorId);
  if (!target || !actor || !target.hand.length) return failTrade(room, actor, a.card, target); // 相手に交換できるカードがなければ不成立で進める
  a.kind = 'tradeReceive';
  setSpotlight(room, actor, a.card, `取り引き: ${target.name} さんが出すカードを選んでいる…`, true);
  broadcast(room);
  if (target.isCpu || !target.connected) autoTradeReceive(room);
}
function autoTradeReceive(room) {
  const a = room.action;
  if (!a || a.kind !== 'tradeReceive') return;
  const target = room.players.find(p => p.id === a.targetId);
  const actor = room.players.find(p => p.id === a.actorId);
  const give = target.isCpu ? G.cpuGiveCard(target) : target.hand[Math.floor(Math.random() * target.hand.length)];
  if (give) { a.targetCardId = give.id; executeTrade(room); }
  else failTrade(room, actor, a.card, target); // 手札0枚なら自動選択もできないので不成立で進める (デッドロック防止)
}
function tradeReceive(room, p, cardId) {
  cardId = Number(cardId);
  const a = room.action;
  if (!a || a.kind !== 'tradeReceive' || a.targetId !== p.id) throw new Error('今は取り引きのカード選択中ではありません');
  if (!p.hand.length) { // 相手側も手札0枚なら不成立で進める (デッドロック防止の二重ガード)
    const actor = room.players.find(x => x.id === a.actorId);
    if (actor) return failTrade(room, actor, a.card, p);
  }
  const card = p.hand.find(c => c.id === cardId);
  if (!card) throw new Error('そのカードは手札にありません');
  a.targetCardId = cardId;
  executeTrade(room);
}
function executeTrade(room) {
  const a = room.action;
  const actor = room.players.find(p => p.id === a.actorId);
  const target = room.players.find(p => p.id === a.targetId);
  const c1 = actor.hand.find(c => c.id === a.actorCardId);
  const c2 = target.hand.find(c => c.id === a.targetCardId);
  if (!c1 || !c2) return failTrade(room, actor, a.card, target); // どちらかのカードが無い場合は交換したことにせず不成立にする
  room.action = null;
  actor.hand = actor.hand.filter(c => c.id !== c1.id); actor.hand.push(c2);
  target.hand = target.hand.filter(c => c.id !== c2.id); target.hand.push(c1);
  forgetCulprit(room);
  addLog(room, `${actor.name} さんと ${target.name} さんが手札を1枚ずつ交換した。`);
  finishSpotlight(room, actor, a.card, `${actor.name} さんと ${target.name} さんがカードを1枚ずつ交換した。交換した中身は公開されないよ。`, target, `${actor.name} さんと ${target.name} さんが1枚ずつ交換した (中身は非公開)`);
  finishEffect(room, actor);
}

function ackSecret(room, p) {
  if (!room.pendingAck.has(p.id)) return;
  room.pendingAck.delete(p.id);
  if (room.pendingAck.size === 0 && room.afterAck) {
    const fn = room.afterAck;
    room.afterAck = null; room.secret = null;
    fn();
  } else broadcast(room);
}

/* ---------- 勝敗 ---------- */
function detectiveWin(room, culpritHolder) {
  const winners = room.players.filter(p => p.id !== culpritHolder.id && !p.plotter);
  const losers = room.players.filter(p => p.id === culpritHolder.id || p.plotter);
  gameOver(room, winners, losers, `${culpritHolder.name} さんが犯人だった! 探偵側の勝利 (たくらみを出していた人は犯人側として敗北)`);
}
function culpritWin(room, culpritPlayer) {
  const winners = room.players.filter(p => p.id === culpritPlayer.id || p.plotter);
  const losers = room.players.filter(p => p.id !== culpritPlayer.id && !p.plotter);
  gameOver(room, winners, losers, `${culpritPlayer.name} さんが最後の1枚で犯人を出して逃げ切った! 犯人側の勝利 (たくらみを出していた人も一緒に勝利)`);
}
function gameOver(room, winners, losers, reason) {
  clearTimers(room);
  room.phase = 'gameEnd';
  room.action = null; room.secret = null; room.pendingAck = new Set(); room.afterAck = null;
  room.winners = winners; room.losers = losers; room.endReason = reason;
  addLog(room, reason);
  if (winners.length) addLog(room, `勝者: ${winners.map(w => w.name).join('、')}`);
  broadcast(room);
}

/* 効果の結果を表示し続けてから次のターンへ */
function finishEffect(room, actor) {
  broadcast(room);
  const hold = actor && actor.isCpu ? d(room, 'resultHold') : (room.fast ? 20 : 700);
  later(room, hold, () => endTurn(room));
}
function endTurn(room) {
  if (room.phase !== 'playing') return;
  room.game.current = (room.game.current + 1) % room.players.length;
  later(room, room.fast ? 10 : T.turnGap, () => beginTurn(room));
  broadcast(room);
}

/* ---------- CPUの手番 ---------- */
function cpuPlay(room, cpu) {
  if (room.phase !== 'playing' || !cpu.isCpu) return;
  const card = G.cpuDecide(room.players, cpu, { round: currentRound(room), opening: room.game.opening });
  if (!card) return;
  doPlay(room, cpu, card);
}

/* ---------- カード枚数カスタマイズ (ロビーでホストだけが変更可) ---------- */
function setCardCounts(room, player, counts) {
  if (!player.isHost) throw new Error('カードの枚数を変更できるのはホストだけです');
  if (room.phase !== 'lobby') throw new Error('カードの枚数を変更できるのはロビーだけです');
  room.cardCounts = G.sanitizeCardCounts(counts); // 整数化+クランプ、固定2種はサーバー側で常に1に強制
  addLog(room, `カードの枚数設定が変更された (合計 ${G.cardCountsTotal(room.cardCounts)} 枚)`);
  broadcast(room);
}
function resetCardCounts(room, player) {
  if (!player.isHost) throw new Error('カードの枚数を変更できるのはホストだけです');
  if (room.phase !== 'lobby') throw new Error('カードの枚数を変更できるのはロビーだけです');
  room.cardCounts = G.defaultCardCounts();
  addLog(room, 'カードの枚数設定をデフォルトに戻した');
  broadcast(room);
}

/* ---------- WebSocket ---------- */
function getRoom(code) { const r = rooms.get((code || '').toUpperCase()); if (!r) throw new Error('部屋が見つかりません'); return r; }

wss.on('connection', (ws) => {
  let me = null, myRoom = null;
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    try {
      if (myRoom && myRoom.dissolved && !['create', 'join', 'reconnect'].includes(m.type)) {
        me = null; myRoom = null;
        throw new Error('部屋は解散されました');
      }
      switch (m.type) {
        case 'create': {
          const room = {
            code: newCode(), players: [], phase: 'lobby', fast: !!m.fast,
            log: [], history: [], plays: 0, game: null, action: null,
            eventName: null, eventSeq: 0,
            secret: null, pendingAck: new Set(), afterAck: null,
            spotlight: null, winners: null, losers: null, endReason: null,
            timers: new Set(), closed: false, dissolved: false,
            abortVote: null, abortCooldownUntil: 0, notice: null,
            cardCounts: G.defaultCardCounts(),
            rig: RIG_OK && Array.isArray(m.riggedHands) ? { hands: m.riggedHands, start: m.riggedStart != null ? Number(m.riggedStart) : null } : null,
          };
          me = makeSeat(String(m.name || 'プレイヤー').slice(0, 16), false);
          me.isHost = true; me.ws = ws; me.connected = true;
          room.players.push(me); rooms.set(room.code, room); myRoom = room;
          send(me, { type: 'joined', code: room.code, token: me.token, playerId: me.id });
          broadcast(room); break;
        }
        case 'join': {
          const room = getRoom(m.code);
          if (room.phase !== 'lobby') throw new Error('ゲームが始まっています');
          if (room.players.length >= MAX_PLAYERS) throw new Error(`満席です (${MAX_PLAYERS}人まで)`);
          me = makeSeat(String(m.name || 'プレイヤー').slice(0, 16), false);
          me.ws = ws; me.connected = true;
          room.players.push(me); myRoom = room;
          send(me, { type: 'joined', code: room.code, token: me.token, playerId: me.id });
          broadcast(room); break;
        }
        case 'reconnect': {
          const room = getRoom(m.code);
          const p = room.players.find(x => x.token && x.token === m.token);
          if (!p) throw new Error('再接続できませんでした');
          me = p; myRoom = room; p.ws = ws; p.connected = true;
          send(me, { type: 'joined', code: room.code, token: me.token, playerId: me.id });
          broadcast(room); break;
        }
        case 'addCpu': {
          if (!me || !myRoom || !me.isHost || myRoom.phase !== 'lobby') throw new Error('ホストだけがロビーで追加できます');
          if (myRoom.players.length >= MAX_PLAYERS) throw new Error(`満席です (${MAX_PLAYERS}人まで)`);
          const cpu = makeSeat(`CPU${myRoom.players.filter(p => p.isCpu).length + 1}`, true);
          myRoom.players.push(cpu); broadcast(myRoom); break;
        }
        case 'removeCpu': {
          if (!me || !myRoom || !me.isHost || myRoom.phase !== 'lobby') throw new Error('ホストだけがロビーで削除できます');
          myRoom.players = myRoom.players.filter(p => p.id !== m.playerId || !p.isCpu);
          broadcast(myRoom); break;
        }
        case 'rename': {
          if (!me || !myRoom || myRoom.phase !== 'lobby') throw new Error('名前を変えられるのはロビーだけです');
          me.name = String(m.name || me.name).slice(0, 16);
          broadcast(myRoom); break;
        }
        case 'setCardCounts': {
          if (!me || !myRoom) throw new Error('部屋に入っていません');
          setCardCounts(myRoom, me, m.counts); break;
        }
        case 'resetCardCounts': {
          if (!me || !myRoom) throw new Error('部屋に入っていません');
          resetCardCounts(myRoom, me); break;
        }
        case 'start': {
          if (!me || !myRoom || !me.isHost) throw new Error('ホストだけが開始できます');
          if (myRoom.phase !== 'lobby' && myRoom.phase !== 'gameEnd') throw new Error('今は開始できません');
          if (myRoom.players.length < MIN_PLAYERS) throw new Error(`${MIN_PLAYERS}人以上必要です (CPUを追加してください)`);
          // 枚数不足の検証はサーバー側でも行う (クライアント側の警告表示だけに頼らない)
          if (!myRoom.rig) {
            const total = G.cardCountsTotal(myRoom.cardCounts);
            const needCards = myRoom.players.length * 4;
            if (total < needCards) throw new Error(`カードの合計 (${total}枚) が開始に必要な枚数 (${needCards}枚 = ${myRoom.players.length}人×4) 未満です。ロビーでカードの枚数を増やしてください`);
          }
          myRoom.abortVote = null; myRoom.abortCooldownUntil = 0; myRoom.notice = null;
          startGame(myRoom, myRoom.rig); break;
        }
        case 'setEventName': if (!me || !myRoom) throw new Error('部屋に入っていません'); setEventName(myRoom, me, m); break;
        case 'play': if (!me || !myRoom) throw new Error('部屋に入っていません'); playCard(myRoom, me, m.cardId); break;
        case 'target': if (!me || !myRoom) throw new Error('部屋に入っていません'); chooseTarget(myRoom, me, m.playerId); break;
        case 'infoChoose': if (!me || !myRoom) throw new Error('部屋に入っていません'); infoChoose(myRoom, me, m.cardId); break;
        case 'tradeGive': if (!me || !myRoom) throw new Error('部屋に入っていません'); tradeGive(myRoom, me, m.cardId); break;
        case 'tradeReceive': if (!me || !myRoom) throw new Error('部屋に入っていません'); tradeReceive(myRoom, me, m.cardId); break;
        case 'ack': if (!me || !myRoom) throw new Error('部屋に入っていません'); ackSecret(myRoom, me); break;
        case 'proposeAbort': if (!me || !myRoom) throw new Error('部屋に入っていません'); proposeAbort(myRoom, me); break;
        case 'voteAbort': if (!me || !myRoom) throw new Error('部屋に入っていません'); voteAbort(myRoom, me, !!m.agree); break;
        case 'dissolve': {
          if (!me || !myRoom || !me.isHost) throw new Error('ホストだけが部屋を解散できます');
          if (myRoom.phase !== 'lobby') throw new Error('解散できるのはロビーだけです (ゲーム中は中断投票を使ってください)');
          dissolveRoom(myRoom);
          me = null; myRoom = null;
          break;
        }
        case 'backToLobby': {
          if (!me || !myRoom || !me.isHost) throw new Error('ホストだけが戻せます');
          clearTimers(myRoom);
          myRoom.phase = 'lobby';
          resetGameState(myRoom);
          myRoom.abortVote = null; myRoom.notice = null;
          myRoom.log = [];
          broadcast(myRoom); break;
        }
      }
    } catch (e) { ws.send(JSON.stringify({ type: 'error', message: e.message, reqType: (m && m.type) || null })); }
  });
  ws.on('close', () => {
    if (me) { me.connected = false; me.ws = null; if (myRoom && !myRoom.dissolved) { onPlayerDisconnected(myRoom, me); if (!myRoom.dissolved) broadcast(myRoom); } }
  });
});

server.listen(PORT, () => console.log(`Hannin online server listening on ${PORT}`));
