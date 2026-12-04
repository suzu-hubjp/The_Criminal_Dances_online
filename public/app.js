'use strict';
/* 「犯人は踊る」オンライン クライアント。
状態はすべてサーバーから届く state で描画する。手札など秘密情報は自分の分しか届かない。 */
const CARDS = {
  first:    { name: '第一発見者', effect: '事件発生', count: 1, color: '#b8860b', short: '持っている人が最初に出してゲーム開始', desc: '手札に持っている人がゲームの最初に場に出して事件の発生を宣言し、ゲームがスタートするカード。' },
  culprit:  { name: '犯人', effect: '犯人', count: 1, color: '#8e1414', short: '手札が最後の1枚の時だけ出せる。出せれば犯人側の勝ち', desc: '犯人であることを示すカード。手札がこの1枚だけになった時だけ場に出すことができ、出せたら犯人側の勝利。それ以外の時は出すことができない。探偵やいぬに当てられると探偵側の勝利になる。' },
  detective:{ name: '探偵', effect: '告発', count: 4, color: '#3f6fb5', short: '1人を指名して告発。当たれば探偵側の勝ち (アリバイで否定される)', desc: '1人を指名して「犯人はあなたです！」と告発する。指名された人が犯人カードを持っていれば探偵側の勝利。ただし相手がアリバイを持っていれば「違います」と否定され、告発は失敗する。1周目 (全員がまだ1枚も出していない間) は効果が発動しない。' },
  alibi:    { name: 'アリバイ', effect: '否定', count: 5, color: '#4f9e6b', short: '探偵に指名されても否定できる (手札に持っている間だけ)', desc: '探偵に「犯人だ」と指名された時、このカードを手札に持っていれば、たとえ犯人カードも一緒に持っていても「違います」と否定して逃れることができる。場に出してしまうと効果はなく、ただの捨て札になる。' },
  plot:     { name: 'たくらみ', effect: '犯人側', count: 2, color: '#7a5fb0', short: '出した人は犯人側につく。犯人が勝てば一緒に勝利', desc: 'このカードを出した人は犯人側につく。犯人が逃げ切れば一緒に勝利し、犯人が捕まれば一緒に敗北する。' },
  dog:      { name: 'いぬ', effect: '嗅ぎ当て', count: 1, color: '#a9743f', short: '1人の手札から1枚引いて公開。犯人なら探偵側の勝ち', desc: '1人を指名し、その人の手札からランダムに1枚引いて全員に公開する。それが犯人カードなら探偵側の勝利。それ以外のカードなら、そのカードは持ち主の手札に戻り、ゲームが続く。' },
  boy:      { name: '少年', effect: '目撃', count: 1, color: '#e0564b', short: '出した人にだけ、今の犯人が誰か分かる', desc: '場に出すと、その時点で犯人カードを持っている人が、出した本人にだけ分かる (オンライン版ではサーバーからその人にだけ個別に知らされる)。他の人には一切知らされない。' },
  info:     { name: '情報操作', effect: '全員パス', count: 3, color: '#3f8f8a', short: '全員が手札1枚を選んで左隣へ渡す', desc: '全員が同時に自分の手札から1枚を選び、左隣の人へ裏向きで渡す。全員の選択が揃ってから一斉に渡される。犯人カードが音もなく移動することもある。' },
  trade:    { name: '取り引き', effect: '交換', count: 5, color: '#d97c1e', short: '1人と手札1枚ずつを選んで交換する', desc: '1人を指名し、お互いに手札から1枚を選んで交換する。相手が人間の場合は相手の選択を待つ。交換した中身は他の人には公開されない。' },
  rumor:    { name: 'うわさ', effect: '全員ドロー', count: 4, color: '#7d8aa5', short: '全員が右隣の手札からランダムに1枚引く', desc: '全員が右隣の人の手札からランダムに1枚引く。誰が何を引いたかは公開されない。犯人カードが移動することもある。' },
  witness:  { name: '目撃者', effect: '透視', count: 3, color: '#5b8dd9', short: '1人の手札を全て自分だけが見る', desc: '1人を指名し、その人の手札を全て自分だけが見る。見た内容は他の人には一切知らされない。' },
  citizen:  { name: '一般人', effect: 'なし', count: 2, color: '#9a917e', short: '特に効果はない', desc: '特に効果のないカード。場に出すだけ。' },
};
const TYPES = ['first', 'culprit', 'detective', 'alibi', 'plot', 'dog', 'boy', 'info', 'trade', 'rumor', 'witness', 'citizen'];
const cname = t => CARDS[t] ? CARDS[t].name : t;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = id => document.getElementById(id);
/* 自分の手札から1枚選ぶ操作 (出す/渡す/交換) はすべて「選択→確定」の2段階 */
const PICK_KINDS = ['play', 'infoChoose', 'tradeGive', 'tradeReceive'];
const CONFIRM_LABEL = { play: 'このカードを出す', infoChoose: 'このカードを左隣へ渡す', tradeGive: 'このカードを相手に渡す', tradeReceive: 'このカードを相手に渡す' };

let ws = null, S = null, myId = null, session = null;
let selectedCardId = null, secretShownFor = null;
let reconnectAttempt = null;
let lastRevealKey = null; // スポットライトの公開カード (フリップ) を同じ公開で二度アニメーションしないため
let lastSplashKey = null; // 事件名スプラッシュを同じゲームで二度出さないため (再接続時は localStorage でも判定)

/* ---------- 事件名スプラッシュ ----------
   事件名が決まったら全員の画面に大きく表示する。同じゲーム (code:eventSeq) では1回だけ。
   再接続・再読み込みで再表示しないよう、表示済みキーを localStorage にも残す。
   事件名は textContent で入れるので、HTML/スクリプトとして実行されることはない。 */
function maybeShowEventSplash(st) {
  if (!st || !st.eventName || !st.eventSeq) return;
  const key = `${st.code}:${st.eventSeq}`;
  if (lastSplashKey === key) return;
  lastSplashKey = key;
  let seen = null;
  try { seen = localStorage.getItem('hannin-splash-seen'); } catch {}
  if (seen === key) return;
  try { localStorage.setItem('hannin-splash-seen', key); } catch {}
  showEventSplash(st.eventName);
}
function showEventSplash(name) {
  const root = $('splashRoot');
  if (!root) return;
  root.innerHTML = `<div class="event-splash" id="eventSplash"><div class="splash-card"><div class="splash-sub">事件発生!</div><div class="splash-title" id="splashTitle"></div><div class="splash-note">第一発見者が伝えた今回の事件 — クリックで閉じる</div></div></div>`;
  $('splashTitle').textContent = name;
  const close = () => { clearTimeout(root._splashTimer); root.innerHTML = ''; };
  $('eventSplash').addEventListener('click', close);
  root._splashTimer = setTimeout(close, 3000);
}

try { session = JSON.parse(localStorage.getItem('hannin-session') || 'null'); } catch { session = null; }

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}`);
  ws.onopen = () => {
    if (session && session.code && session.token) {
      reconnectAttempt = { code: session.code, token: session.token };
      ws.send(JSON.stringify({ type: 'reconnect', code: session.code, token: session.token }));
    }
  };
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.type === 'joined') {
      myId = m.playerId;
      session = { code: m.code, token: m.token };
      localStorage.setItem('hannin-session', JSON.stringify(session));
      reconnectAttempt = null;
      clearErrors();
      return;
    }
    if (m.type === 'roomDissolved') {
      session = null;
      localStorage.removeItem('hannin-session');
      S = null; myId = null; selectedCardId = null;
      $('roomInfo').classList.add('hidden');
      show('screen-home');
      resetDissolveUi();
      showError(m.message || 'ホストが部屋を解散しました');
      return;
    }
    if (m.type === 'error') {
      if (m.reqType === 'reconnect') {
        /* 自動再接続の失敗では赤字エラーを一切出さない (ゼノ版で2度起きて最終的に直した仕様)。
           - 試行したのが今の部屋/今のセッションと違うもの (古い別部屋の割り込み等) なら、表示もセッション破棄もしない。
           - 今のセッションに対する失敗でも、未入室 (ページを開いただけ) なら無言でセッション記録を破棄するだけ。
             トップ画面に「部屋が見つかりません」を出すのは手動 join の失敗時だけ (下の通常エラー経路)。
           - 入室中に部屋が消えていた場合もトップへ戻すが赤字は出さない (解散は roomDissolved の専用通知で届く)。
           セッションを破棄するので、接続し直しても再接続を繰り返す無限リトライにはならない。 */
        const attempted = reconnectAttempt; reconnectAttempt = null;
        const aboutOtherRoom = attempted && S && attempted.code !== S.code;
        const aboutStaleSession = attempted && session && (attempted.code !== session.code || attempted.token !== session.token);
        if (aboutOtherRoom || aboutStaleSession) return;
        session = null; localStorage.removeItem('hannin-session');
        if (S) {
          S = null; myId = null; selectedCardId = null;
          $('roomInfo').classList.add('hidden');
          show('screen-home');
        }
        return;
      }
      showError(m.message); return;
    }
    if (m.type === 'state') { const prev = S; const cap = captureRects(); S = m; render(); runAnimations(prev, m, cap); maybeShowEventSplash(m); }
  };
  ws.onclose = () => { $('connState').textContent = '(切断 — 再接続中…)'; setTimeout(connect, 1500); };
}
function send(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function clearErrors() {
  for (const id of ['homeError', 'lobbyError', 'gameError']) {
    const el = $(id); if (el) el.textContent = '';
  }
}
function showError(msg) {
  for (const id of ['homeError', 'lobbyError', 'gameError']) {
    const el = $(id); if (!el) continue;
    const scr = el.closest('section, main');
    el.textContent = (scr && scr.classList.contains('hidden')) ? '' : msg;
  }
}

/* ---------- カード描画 ---------- */
function cardHtml(type, opts = {}) {
  const c = CARDS[type];
  const art = (typeof cardArtSvg === 'function') ? cardArtSvg(type) : '';
  return `<div class="gcard ${opts.big ? 'big' : ''} ${opts.mini ? 'mini' : ''} ${opts.pick ? 'pickable' : ''} ${opts.sel ? 'sel' : ''} ${opts.cant ? 'cant' : ''}" data-type="${type}" ${opts.cardId != null ? `data-card="${opts.cardId}"` : ''} title="${esc(c.name)} (${esc(c.effect)}): ${esc(c.short)}">
<div class="cardhead"><span class="nm" style="color:${c.color}">${esc(c.name)}</span></div>
<div class="art">${art}</div>
<div class="effchip" style="background:${c.color}">${esc(c.effect)}</div>
</div>`;
}
function artIcon(type) {
  const art = (typeof cardArtSvg === 'function') ? cardArtSvg(type) : '';
  return `<span class="efficon">${art}</span>`;
}
function cardChip(type) {
  const c = CARDS[type];
  return `<span class="cardchip" style="background:${c ? c.color : '#888'}">${esc(cname(type))}</span>`;
}

/* ---------- 画面描画 ---------- */
function show(id) {
  for (const s of ['screen-home', 'screen-lobby', 'screen-game']) $(s).classList.toggle('hidden', s !== id);
}
function render() {
  if (!S) return;
  clearErrors(); // 正常な状態が届いたら、一時的なエラー表示は消す
  $('roomInfo').classList.remove('hidden');
  $('roomCode').textContent = S.code;
  $('connState').textContent = '';
  if (S.phase === 'lobby') { show('screen-lobby'); renderLobby(); return; }
  show('screen-game');
  renderGame();
}
function renderLobby() {
  $('lobbyCode').textContent = S.code;
  $('lobbyPlayers').innerHTML = S.players.map(p => `
<div class="seat"><span class="rankchip" style="background:${['#b8860b','#3f6fb5','#4f9e6b','#e0564b','#7a5fb0','#3f8f8a','#d97c1e','#7d8aa5'][p.colorIdx % 8]}"><span class="n">${p.colorIdx + 1}</span></span>
<span>${esc(p.name)}</span>
${p.isHost ? '<span class="tag host">ホスト</span>' : ''}
${p.isCpu ? '<span class="tag">CPU</span>' : (p.connected ? '' : '<span class="tag">切断中</span>')}
<span class="spacer"></span>
${S.isHost && p.isCpu ? `<button class="btn small" data-rmcpu="${p.id}">削除</button>` : ''}
</div>`).join('');
  document.querySelectorAll('[data-rmcpu]').forEach(b => b.addEventListener('click', () => send({ type: 'removeCpu', playerId: b.dataset.rmcpu })));
  document.querySelectorAll('.host-only').forEach(el => el.style.display = S.isHost ? '' : 'none');
  $('dissolveControls').classList.toggle('hidden', !S.isHost);
  if (!S.isHost) resetDissolveUi();
  const ln = $('lobbyNotice');
  if (S.notice) { ln.textContent = S.notice; ln.classList.remove('hidden'); } else ln.classList.add('hidden');
  const me = S.players.find(p => p.id === S.youId);
  if (me && document.activeElement !== $('inpMyName')) $('inpMyName').value = me.name;
  $('btnAddCpu').disabled = S.players.length >= 8;
  renderDeckConfig();
  const dc = deckConfigState();
  $('btnStart').disabled = S.players.length < 3 || dc.total < dc.need;
}

/* ---------- カード枚数カスタマイズ (ロビー) ----------
   ホストだけが各種類の枚数をステッパーで変更できる。参加者には現在の設定が読み取り専用で見える。
   設定はサーバーから state.cardCounts として全員に配信される公開情報。
   第一発見者と犯人はゲーム成立のため1枚固定 (変更不可と明示する)。 */
const FIXED_COUNT_TYPES = ['first', 'culprit'];
function deckConfigState() {
  const counts = (S && S.cardCounts) || Object.fromEntries(TYPES.map(t => [t, CARDS[t].count]));
  const total = TYPES.reduce((s, t) => s + (counts[t] || 0), 0);
  const need = S ? S.players.length * 4 : 0;
  return { counts, total, need };
}
function renderDeckConfig() {
  const box = $('deckConfig');
  if (!box || !S) return;
  const { counts, total, need } = deckConfigState();
  const isHost = !!S.isHost;
  const rows = TYPES.map(t => {
    const v = counts[t] || 0;
    const fixed = FIXED_COUNT_TYPES.includes(t);
    let ctrl;
    if (fixed) ctrl = `<span class="dc-fixed">1枚 (固定・変更不可)</span>`;
    else if (isHost) ctrl = `<span class="dc-stepper"><button type="button" class="btn small dc-step" data-dc-dec="${t}" ${v <= 0 ? 'disabled' : ''} aria-label="${esc(CARDS[t].name)}を減らす">−</button><span class="dc-value" data-dc-value="${t}">${v}枚</span><button type="button" class="btn small dc-step" data-dc-inc="${t}" ${v >= 9 ? 'disabled' : ''} aria-label="${esc(CARDS[t].name)}を増やす">＋</button></span>`;
    else ctrl = `<span class="dc-value" data-dc-value="${t}">${v}枚</span>`;
    return `<div class="dc-row" data-dc-row="${t}"><span class="dc-name">${artIcon(t)}<b>${esc(CARDS[t].name)}</b></span>${ctrl}</div>`;
  }).join('');
  const shortage = total < need;
  const noCatch = (counts.detective || 0) === 0 && (counts.dog || 0) === 0;
  box.innerHTML = `<h3>カードの枚数カスタマイズ</h3>
<p class="hint">${isHost ? 'ホストだけが枚数を変えられます。第一発見者と犯人はゲーム成立のため1枚固定です。' : 'ホストが設定したカード構成です (変更はホストだけができます)。'}</p>
<div class="dc-rows">${rows}</div>
<div class="deck-total" id="deckTotal">合計 <b>${total}枚</b> / 開始に必要な枚数 <b>${need}枚</b> (${S.players.length}人×4)</div>
${shortage ? `<p class="deck-warn" id="deckWarn">⚠ カードの合計 (${total}枚) が開始に必要な枚数 (${need}枚) 未満です。このままではゲームを開始できません。カードの枚数を増やしてください。</p>` : ''}
${!shortage && noCatch ? `<p class="deck-note" id="deckNote">注意: 探偵も いぬ も0枚です。犯人を当てる手段がないため、犯人側が有利すぎる構成です (開始はできます)。</p>` : ''}
${isHost ? '<div class="row"><button type="button" class="btn small" id="btnResetCounts">デフォルトに戻す</button></div>' : ''}`;
  if (isHost) {
    box.querySelectorAll('[data-dc-inc]').forEach(b => b.addEventListener('click', () => {
      const t = b.dataset.dcInc;
      const next = { ...counts, [t]: Math.min(9, (counts[t] || 0) + 1) };
      send({ type: 'setCardCounts', counts: next });
    }));
    box.querySelectorAll('[data-dc-dec]').forEach(b => b.addEventListener('click', () => {
      const t = b.dataset.dcDec;
      const next = { ...counts, [t]: Math.max(0, (counts[t] || 0) - 1) };
      send({ type: 'setCardCounts', counts: next });
    }));
    const reset = $('btnResetCounts');
    if (reset) reset.addEventListener('click', () => send({ type: 'resetCardCounts' }));
  }
}
function playerName(id) { const p = S.players.find(x => x.id === id); return p ? p.name : ''; }

/* ---------- テーブルUI (パパヨー外部版方式) ----------
   中央に伏せ札の山 (使われなかった余りカード) を置き、各プレイヤーの場札スロットを
   人数に応じた正多角形の頂点位置に配置する。頂点を結ぶ枠線・面は描かない。
   自分は常に最下点、席順に時計回り。スロットにはそのプレイヤーが直近に出したカードを表示する。
   左パネルの捨て札一覧 (全履歴の精査用) は別にそのまま残してある。 */
const SLOT_COLORS = ['#b8860b', '#3f6fb5', '#4f9e6b', '#e0564b', '#7a5fb0', '#3f8f8a', '#d97c1e', '#7d8aa5'];
/* テーブル幾何: スロット中心の半径 (rx, ry) を箱サイズから決める共有関数。
   スロットが箱からはみ出さず (中心±半サイズ+余白が箱内)、中央の伏せ札の山とも重ならない値にする。
   高さが足りない時は compact (スロットと山を小さく) に切り替える。 */
function tableGeom(aW, aH) {
  const compact = aH < 430;
  const halfW = compact ? 58 : 66, halfH = compact ? 68 : 80;
  return { compact, rx: Math.max(40, aW / 2 - halfW - 6), ry: Math.max(40, aH / 2 - halfH - 6) };
}
/* スロット位置だけを再計算する (DOM再構築なし)。UI切り替え・リサイズ・箱サイズ変化で使う。
   手札・ログ・捨て札・スポットライトには一切触らない。 */
function layoutTableSlots() {
  const box = $('tableArea');
  if (!box) return;
  const slots = box.querySelectorAll('.table-slot');
  if (!slots.length) return;
  const aW = box.clientWidth || 880, aH = box.clientHeight || 430;
  const g = tableGeom(aW, aH);
  box.classList.toggle('compact', g.compact);
  const n = slots.length;
  slots.forEach((el, k) => {
    const ang = (90 + k * (360 / n)) * Math.PI / 180;
    el.style.left = `${(aW / 2 + g.rx * Math.cos(ang)) / aW * 100}%`;
    el.style.top = `${(aH / 2 + g.ry * Math.sin(ang)) / aH * 100}%`;
  });
}
function renderTable() {
  const box = $('tableArea');
  if (!box) return;
  if (S.phase !== 'playing' && S.phase !== 'gameEnd') { box.innerHTML = ''; return; }
  const n = S.players.length;
  const myIdx = Math.max(0, S.players.findIndex(p => p.id === S.youId));
  const aW = box.clientWidth || 880, aH = box.clientHeight || 430;
  const geom = tableGeom(aW, aH);
  box.classList.toggle('compact', geom.compact);
  let html = `<div class="deck-pile" id="deckPile"><div class="pile-card"></div><div class="pile-label">伏せ札 (余り)<br><b>${S.unusedCount != null ? S.unusedCount : 0} 枚</b></div></div>`;
  /* 周回/手番の表示はテーブル内に出さない。テーブル上部中央に絶対配置すると最上点スロットの
     ネームプレートと物理的に重なって見にくくなるため、テーブル外の専用行 (.game-meta) に移した。 */
  for (let k = 0; k < n; k++) {
    const p = S.players[(myIdx + k) % n];
    const ang = (90 + k * (360 / n)) * Math.PI / 180;
    const x = (aW / 2 + geom.rx * Math.cos(ang)) / aW * 100;
    const y = (aH / 2 + geom.ry * Math.sin(ang)) / aH * 100;
    const latest = p.discards.length ? p.discards[p.discards.length - 1] : null;
    html += `<div class="table-slot ${S.currentId === p.id && S.phase === 'playing' ? 'turn' : ''} ${p.id === S.youId ? 'me' : ''}" data-player-id="${p.id}" style="left:${x}%;top:${y}%">
<div class="plate" style="background:${SLOT_COLORS[p.colorIdx % 8]}">${esc(p.name)}${p.id === S.youId ? ' (あなた)' : ''}</div>
${latest ? cardHtml(latest, { mini: true }) : '<div class="slot-empty">まだ出して<br>いない</div>'}
<div class="slot-meta">手札 ${p.handCount} 枚${p.connected || p.isCpu ? '' : ' ・ 切断中'}</div>
</div>`;
  }
  box.innerHTML = html;
  if (window.requestAnimationFrame) requestAnimationFrame(layoutTableSlots);
}

/* ---------- 移動アニメーション (ゴースト方式、パパヨー外部版の流儀) ----------
   ゴーストは #fxLayer 上の使い捨て要素で実DOMのカードとは分離する。再描画で実カードが
   作り直されてもゴーストだけが飛んで消えるので二重表示・消失が起きない。
   他人のカードの移動は必ず裏面で表現し、秘密情報 (目撃者・少年・交換の中身) は一切使わない。 */
const REDUCED = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
const slotEl = pid => document.querySelector(`#tableArea .table-slot[data-player-id="${pid}"]`);
const slotRectOf = pid => { const el = slotEl(pid); return el ? el.getBoundingClientRect() : null; };
const handRectOf = () => { const el = $('myHand'); return el ? el.getBoundingClientRect() : null; };
const pileRectOf = () => { const el = document.querySelector('#tableArea .pile-card'); return el ? el.getBoundingClientRect() : null; };
function captureRects() {
  const handByType = new Map(), slotRects = new Map(), playerRects = new Map();
  document.querySelectorAll('#myHand .gcard[data-type]').forEach(el => {
    const t = el.dataset.type;
    if (!handByType.has(t)) handByType.set(t, []);
    handByType.get(t).push(el.getBoundingClientRect());
  });
  document.querySelectorAll('#tableArea .table-slot[data-player-id]').forEach(el => slotRects.set(el.dataset.playerId, el.getBoundingClientRect()));
  document.querySelectorAll('#playersBar .pcard[data-player-id]').forEach(el => playerRects.set(el.dataset.playerId, el.getBoundingClientRect()));
  const handEl = $('myHand');
  return { handByType, slotRects, playerRects, handRect: handEl ? handEl.getBoundingClientRect() : null };
}
function backFaceHtml(label) { return `<div class="card-back-face"><span>${label || '犯人は踊る'}</span></div>`; }
function makeBackGhost(w, h) {
  const d = document.createElement('div');
  d.className = 'fx-card fx-back';
  d.innerHTML = backFaceHtml();
  d.style.width = `${w}px`; d.style.height = `${h}px`;
  return d;
}
function makeFlipGhost(type, startBack, w, h) {
  const d = document.createElement('div');
  d.className = 'fx-card';
  d.innerHTML = `<div class="flip-inner" ${startBack ? '' : 'style="transform:rotateY(180deg)"'}><div class="flip-face back">${backFaceHtml()}</div><div class="flip-face front">${cardHtml(type, { mini: true })}</div></div>`;
  d.style.width = `${w}px`; d.style.height = `${h}px`;
  return d;
}
/* ゴーストを from の中心から to の中心へ実際に移動させる。opts.flip で裏→表のめくりを重ねる */
function flyGhost(el, from, to, opts = {}) {
  if (REDUCED || !from || !to) { return; }
  const layer = $('fxLayer'); if (!layer) return;
  const duration = opts.duration || 420, delay = opts.delay || 0;
  const w = el.offsetWidth || from.width || 54, h = el.offsetHeight || from.height || 76;
  el.style.left = `${from.left + from.width / 2 - w / 2}px`;
  el.style.top = `${from.top + from.height / 2 - h / 2}px`;
  layer.appendChild(el);
  const dx = (to.left + to.width / 2) - (from.left + from.width / 2);
  const dy = (to.top + to.height / 2) - (from.top + from.height / 2);
  const s = opts.endScale != null ? opts.endScale : Math.max(.3, Math.min(1.2, to.width / Math.max(w, 1)));
  const anim = el.animate ? el.animate([
    { transform: 'translate(0,0) scale(1)', opacity: 1 },
    { transform: `translate(${dx}px,${dy}px) scale(${s})`, opacity: opts.endOpacity != null ? opts.endOpacity : 1 },
  ], { duration, delay, easing: 'cubic-bezier(.22,.8,.32,1)', fill: 'forwards' }) : null;
  if (opts.flip) {
    const inner = el.querySelector('.flip-inner');
    if (inner && inner.animate) {
      inner.animate([{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(180deg)' }],
        { duration: Math.round(duration * .45), delay: delay + Math.round(duration * .5), easing: 'ease-out', fill: 'forwards' });
    } else if (inner) {
      setTimeout(() => { inner.style.transform = 'rotateY(180deg)'; }, delay + Math.round(duration * .5));
    }
  }
  const done = () => el.remove();
  if (anim) { anim.onfinish = done; anim.oncancel = done; }
  setTimeout(done, delay + duration + 200); // 保険: 終了イベントが来なくても必ず消す
}
window.addEventListener('resize', () => { const l = $('fxLayer'); if (l) l.innerHTML = ''; layoutTableSlots(); });
/* テーブル箱のサイズ変化 (レイアウト切替・中断パネル出現など) でも位置だけ追随させる */
if (window.ResizeObserver) {
  const tableBox = $('tableArea');
  if (tableBox) new ResizeObserver(() => layoutTableSlots()).observe(tableBox);
}

function spotlightKey(s) { return s && s.spotlight ? `${s.turnNo}:${s.spotlight.playerId}:${s.spotlight.cardType}` : ''; }
function historyKey(s) { const h = s && s.history && s.history[0]; return h ? `${h.turnNo}:${h.playerId}:${h.cardType}` : ''; }
function posOf(pid, next, cap) {
  if (pid === next.youId) return handRectOf() || (cap && cap.handRect);
  return slotRectOf(pid) || (cap && cap.slotRects.get(pid)) || (cap && cap.playerRects.get(pid));
}
function runAnimations(prev, next, cap) {
  if (!prev || REDUCED || !next || next.phase !== 'playing') return;
  try {
    // 手番移行パルス
    if (next.currentId && next.currentId !== prev.currentId) {
      const s = slotEl(next.currentId); if (s) s.classList.add('turn-pulse');
    }
    // 配布: 伏せ札の山 → 各プレイヤー (自分の分は手札エリアへ)
    if (prev.phase !== 'playing') dealAnim(next);
    // 出す: 新しいスポットライト = 新しく出たカード
    if (next.spotlight && spotlightKey(next) !== spotlightKey(prev)) playAnim(next, cap);
    // 交換系: 履歴の先頭が新しく増えたら、その効果の移動を裏面ゴーストで表す
    const hk = historyKey(next), pk = historyKey(prev);
    if (hk && hk !== pk) {
      const h = next.history[0];
      if (h.cardType === 'info') infoAnim(next, cap);
      else if (h.cardType === 'rumor') rumorAnim(next, cap);
      else if (h.cardType === 'trade' && h.targetId) tradeAnim(next, cap, h);
    }
  } catch (e) { /* アニメーションの失敗でゲーム表示を止めない */ }
}
function dealAnim(next) {
  const pile = pileRectOf(); if (!pile) return;
  const from = { left: pile.left, top: pile.top, width: pile.width, height: pile.height };
  next.players.forEach((p, order) => {
    const dest = p.id === next.youId ? handRectOf() : slotRectOf(p.id);
    if (!dest) return;
    const count = p.id === next.youId ? 4 : 3; // 他人の分は間引く
    for (let i = 0; i < count; i++) {
      const g = makeBackGhost(46, 66);
      const to = { left: dest.left + dest.width / 2 - 23 + ((i % 3) - 1) * 10, top: dest.top + dest.height / 2 - 33, width: 46, height: 66 };
      flyGhost(g, from, to, { duration: 430, delay: i * 75 + order * 45, endScale: .8, endOpacity: 0 });
    }
  });
}
function playAnim(next, cap) {
  const sp = next.spotlight;
  const slot = slotEl(sp.playerId); if (!slot) return;
  const real = slot.querySelector('.gcard'); if (!real) return;
  const to = real.getBoundingClientRect();
  let from = null;
  if (sp.playerId === next.youId) {
    const list = cap.handByType.get(sp.cardType);
    from = (list && list[0]) || cap.handRect;
  } else {
    from = cap.slotRects.get(sp.playerId) || cap.playerRects.get(sp.playerId);
  }
  if (!from) return;
  const isMe = sp.playerId === next.youId;
  const g = makeFlipGhost(sp.cardType, !isMe, Math.max(46, Math.min(from.width || 66, 96)), Math.max(66, Math.min(from.height || 92, 128)));
  /* 実カードの表示復帰タイマーはアニメーション開始時に先行予約する。
     途中でUI切り替え等があっても、タイマーが必ず実カードを再表示する (パパヨー修正と同じ方式)。 */
  const restoreTimer = setTimeout(() => { real.style.visibility = ''; }, 460);
  real.style.visibility = 'hidden';
  try { flyGhost(g, from, to, { duration: 380, flip: !isMe }); }
  catch (e) { clearTimeout(restoreTimer); real.style.visibility = ''; }
}
function infoAnim(next, cap) {
  const n = next.players.length;
  next.players.forEach((p, i) => {
    const left = next.players[(i + 1) % n];
    const src = posOf(p.id, next, cap), dest = posOf(left.id, next, cap);
    if (!src || !dest) return;
    flyGhost(makeBackGhost(46, 66), src, dest, { duration: 460, delay: i * 40, endScale: .8, endOpacity: 0 });
  });
}
function rumorAnim(next, cap) {
  const n = next.players.length;
  next.players.forEach((p, i) => {
    const right = next.players[(i - 1 + n) % n];
    const src = posOf(right.id, next, cap), dest = posOf(p.id, next, cap);
    if (!src || !dest) return;
    flyGhost(makeBackGhost(46, 66), src, dest, { duration: 460, delay: i * 40, endScale: .8, endOpacity: 0 });
  });
}
function tradeAnim(next, cap, h) {
  const a = posOf(h.playerId, next, cap), b = posOf(h.targetId, next, cap);
  if (!a || !b) return;
  flyGhost(makeBackGhost(46, 66), a, b, { duration: 480, endScale: .85, endOpacity: 0 });
  flyGhost(makeBackGhost(46, 66), b, a, { duration: 480, delay: 90, endScale: .85, endOpacity: 0 });
}
function playable(card, a) {
  if (!a || a.kind !== 'play') return true;
  if (a.opening) return card.type === 'first';
  if (card.type === 'first') return false;
  if (card.type === 'culprit') return S.yourHand.length === 1;
  return true;
}

function renderGame() {
  const cur = S.players.find(p => p.id === S.currentId);
  const a = S.action;
  let status;
  if (S.phase === 'gameEnd') status = '決着! 結果は中央を見てね';
  else if (S.eventNaming) status = (a && a.kind === 'eventName')
    ? '第一発見者はあなた。今回の事件名を考えて、下の入力欄から伝えてね'
    : `${S.eventNaming.holderName} さんが今回の事件を考え中…`;
  else if (a) status = `あなたの番: ${{ play: a.opening ? '第一発見者を出して事件発生!' : '出すカードを選んでね', target: '誰に使う? 対象を選んでね', infoChoose: '情報操作: 左隣へ渡すカードを1枚選んでね', tradeGive: '取り引き: 相手に渡すカードを1枚選んでね', tradeReceive: '取り引き: 相手に渡すカードを1枚選んでね' }[a.kind] || ''}`;
  else if (cur) status = `${cur.name} さんの番${cur.isCpu ? ' (CPUが考え中…ゆっくり進むよ)' : ''} — ${S.round}周目`;
  else status = '進行中…';
  $('statusBar').textContent = status;

  // 周回/手番チップと事件タイトルは、テーブル外の専用行 (.game-meta) に通常フローで表示する。
  // テーブル内の絶対配置だと最上点スロットと重なるため。textContent で入れるので事件名もエスケープ不要で安全。
  const chip = $('roundTurnChip');
  if (chip) chip.textContent = S.phase === 'gameEnd' ? '決着!' : (S.eventNaming ? '事件名を入力中…' : `${S.round}周目 ・ ${cur ? `${cur.name} さんの番` : '進行中'}`);
  const titleEl = $('eventTitle');
  if (titleEl) titleEl.textContent = S.eventName ? `今回の事件: 「${S.eventName}」` : '今回の事件: 第一発見者が考え中…';

  // 左: プレイヤー一覧と捨て札 (種類名の文字ラベルを出した順に)
  $('playersBar').innerHTML = S.players.map(p => `
<div class="pcard ${S.currentId === p.id && S.phase === 'playing' ? 'turn' : ''}" data-player-id="${p.id}">
<span class="nm">${esc(p.name)}</span> ${p.isCpu ? '<span class="tag">CPU</span>' : ''} ${p.id === S.youId ? '<span class="tag">あなた</span>' : ''} ${p.plotter ? '<span class="tag plotter">たくらみ済み (犯人側)</span>' : ''}
<div class="meta">手札 ${p.handCount} 枚${p.connected || p.isCpu ? '' : ' / 切断中'}</div>
<div class="discards"><span class="dlabel">捨て札 (出した順):</span> ${p.discards.length ? p.discards.map((t, i) => `<span class="dchip">${i + 1}. ${esc(cname(t))}</span>`).join('') : '<span class="meta">なし</span>'}</div>
</div>`).join('');

  renderTable();

  // 中央: スポットライト
  const sp = S.spotlight;
  let revealHtml = '';
  if (sp && sp.reveal) {
    const rKey = `${S.turnNo}:${sp.playerId}:${sp.reveal.fromId}:${sp.reveal.type}`;
    const anim = rKey !== lastRevealKey;
    lastRevealKey = rKey;
    revealHtml = `<div class="reveal-box"><div class="reveal-label">公開されたカード (${esc(sp.reveal.fromName)} さんの手札から)</div>
<div class="flip-card ${anim ? 'anim' : 'settled'}"><div class="flip-inner"><div class="flip-face back"><span>犯人は<br>踊る</span></div><div class="flip-face front">${cardHtml(sp.reveal.type)}</div></div></div>
<div class="reveal-name">${esc(cname(sp.reveal.type))}</div></div>`;
  } else if (!sp) lastRevealKey = null;
  $('spotlightArea').innerHTML = sp ? `
${cardHtml(sp.cardType, { big: true })}
<div><div class="who">いま出たカード — ${esc(sp.playerName)} さん</div>
<div><b>${esc(cname(sp.cardType))}</b></div>
<span class="spotlight-effect" style="background:${CARDS[sp.cardType].color}">${esc(CARDS[sp.cardType].effect)}</span>
<div class="result">${esc(sp.text)}${sp.waiting ? '<br><span style="color:var(--muted)">効果を解決中…</span>' : ''}</div></div>${revealHtml}`
    : '<div class="who">まだ誰もカードを出していないよ</div>';

  renderAction();
  renderAbort();

  // 自分の手札 (下部バーで常時表示。スポットライト/対象選択/効果解決中でも消さない)
  // たたんだ状態でも種類名サマリーは残す。自分の操作番が来たら自動で開く (プレイを妨げない配慮)。
  const sumEl = $('myHandSummary');
  if (sumEl) sumEl.textContent = S.yourHand.length ? S.yourHand.map(c => cname(c.type)).join(' ・ ') : '手札なし';
  if (a && handCollapsed) setHandCollapsed(false);
  const isPick = a && PICK_KINDS.includes(a.kind);
  if (!isPick) selectedCardId = null;
  if (selectedCardId != null && !S.yourHand.some(c => c.id === selectedCardId)) selectedCardId = null;
  $('myHand').innerHTML = S.yourHand.length
    ? S.yourHand.map(c => cardHtml(c.type, { pick: !!(isPick && playable(c, a)), sel: c.id === selectedCardId, cardId: c.id, cant: isPick && !playable(c, a) })).join('')
    : '<span class="hint">手札なし</span>';
  if (isPick) {
    $('myHand').querySelectorAll('.pickable').forEach(el => el.addEventListener('click', () => {
      const id = Number(el.dataset.card);
      if (selectedCardId === id) { doConfirmSelected(); return; }
      selectedCardId = id;
      $('myHand').querySelectorAll('.pickable').forEach(x => x.classList.toggle('sel', Number(x.dataset.card) === id));
      renderConfirm();
    }));
    if (selectedCardId != null) renderConfirm();
  }

  // 右: プレイ履歴 (構造化カード表示・新しい順) とログ
  $('historyList').innerHTML = S.history.map(h => `<div class="hitem">
<div class="hhead"><span class="hplayer">${esc(h.playerName)}</span> ${cardChip(h.cardType)}${h.targetName ? `<span class="htarget">→ ${esc(h.targetName)}</span>` : ''}</div>
<div class="htext">${esc(h.text)}</div></div>`).join('') || '<div class="hint">まだないよ</div>';
  $('historyList').scrollTop = 0;
  $('logBox').innerHTML = S.log.map(l => `<div class="li">${esc(l.text)}</div>`).join('');
  $('logBox').scrollTop = $('logBox').scrollHeight;

  renderSecret();
}

/* 選択中のカードの確定UI (2段階操作の2段目) */
function renderConfirm() {
  const a = S && S.action;
  const c = S && S.yourHand.find(x => x.id === selectedCardId);
  if (!c || !a || !PICK_KINDS.includes(a.kind)) return;
  const el = $('actionArea');
  el.innerHTML = `<div class="sel-effect">${artIcon(c.type)}<div class="sel-effect-body">
<div class="sel-effect-title">選択中: <b>${esc(cname(c.type))}</b> <span class="eff" style="background:${CARDS[c.type].color}">${esc(CARDS[c.type].effect)}</span></div>
<div class="sel-effect-desc">${esc(CARDS[c.type].desc)}</div>
</div></div>
<div class="row"><button class="btn primary" id="btnConfirm">${CONFIRM_LABEL[a.kind]}</button><button class="btn" id="btnCancel">選び直す</button></div>
<p class="hint">出す前に上の効果をチェックしてね。選択中のカードをもう一度クリックしても確定できるよ。</p>`;
  $('btnConfirm').addEventListener('click', doConfirmSelected);
  $('btnCancel').addEventListener('click', () => {
    selectedCardId = null;
    $('myHand').querySelectorAll('.pickable').forEach(x => x.classList.remove('sel'));
    renderAction();
  });
}
function doConfirmSelected() {
  if (selectedCardId == null || !S || !S.action) return;
  const kind = S.action.kind;
  const id = selectedCardId;
  selectedCardId = null;
  if (kind === 'play') send({ type: 'play', cardId: id });
  else if (kind === 'infoChoose') send({ type: 'infoChoose', cardId: id });
  else if (kind === 'tradeGive') send({ type: 'tradeGive', cardId: id });
  else if (kind === 'tradeReceive') send({ type: 'tradeReceive', cardId: id });
}

/* 試合の中断投票UI (全員同意) */
function renderAbort() {
  const box = $('abortArea');
  if (!box) return;
  box.innerHTML = '';
  if (!S || S.phase !== 'playing') return;
  const nameOf = id => { const p = S.players.find(x => x.id === id); return p ? p.name : ''; };
  const v = S.abortVote;
  if (v) {
    const panel = document.createElement('div'); panel.className = 'abort-panel';
    const title = document.createElement('div'); title.className = 'abort-title';
    title.textContent = `🗳 ${v.proposerName} さんが試合の中断を提案しています (接続中の人間全員の同意で中断・進行中のゲームは破棄されます)`;
    const stat = document.createElement('div'); stat.className = 'abort-status';
    stat.textContent = `同意済み: ${v.agreedIds.map(nameOf).join('、') || 'なし'} / まだ: ${v.pendingIds.map(nameOf).join('、') || 'なし'} (CPU席は投票対象外)`;
    panel.append(title, stat);
    if (v.pendingIds.includes(S.youId)) {
      const row = document.createElement('div'); row.className = 'row';
      const ok = document.createElement('button'); ok.className = 'btn primary'; ok.textContent = '中断に同意する';
      ok.addEventListener('click', () => send({ type: 'voteAbort', agree: true }));
      const ng = document.createElement('button'); ng.className = 'btn'; ng.textContent = '拒否する (試合続行)';
      ng.addEventListener('click', () => send({ type: 'voteAbort', agree: false }));
      row.append(ok, ng); panel.appendChild(row);
    } else if (v.voterIds.includes(S.youId)) {
      const w = document.createElement('div'); w.textContent = 'あなたは同意済みです。他の人の投票を待っています…'; panel.appendChild(w);
    }
    box.appendChild(panel);
    return;
  }
  const b = document.createElement('button'); b.className = 'btn small'; b.textContent = '試合の中断を提案する';
  if (S.abortCooldownSec > 0) { b.disabled = true; b.textContent = `試合の中断を提案する (否決直後のためあと ${S.abortCooldownSec} 秒は提案できません)`; }
  b.addEventListener('click', () => send({ type: 'proposeAbort' }));
  box.appendChild(b);
}

/* 部屋の解散 (ホスト専用・ロビーのみ) */
function resetDissolveUi() {
  const c = $('dissolveConfirm'); if (c) c.classList.add('hidden');
  const b = $('dissolveBtn'); if (b) b.disabled = false;
}

function renderAction() {
  const el = $('actionArea');
  const a = S.action;
  if (S.phase === 'gameEnd') {
    const winners = (S.winners || []).map(playerName);
    const losers = (S.losers || []).map(playerName);
    el.innerHTML = `<div class="resultbox"><div class="winner">🏆 勝者: ${winners.length ? esc(winners.join('、')) : 'なし'}</div>
${S.eventName ? `<div class="result-event">今回の事件: 「${esc(S.eventName)}」</div>` : ''}
<div class="losers">敗者: ${losers.length ? esc(losers.join('、')) : 'なし'}</div>
<p class="hint">${esc(S.endReason || '')}</p>
${(S.finalHands || []).map(fh => `<div>${esc(playerName(fh.playerId))}: 残り手札 ${fh.types.length ? fh.types.map((t, i) => `<span class="reveal-chip" style="background:${CARDS[t].color};animation-delay:${i * 110}ms">${esc(cname(t))}</span>`).join('') : '(なし)'} / 捨て札 ${fh.discards.length ? fh.discards.map(t => esc(cname(t))).join('・') : 'なし'}</div>`).join('')}
<div class="row">${S.isHost ? '<button class="btn primary" id="btnAgain">もう一局</button><button class="btn" id="btnLobby">ロビーへ戻る</button>' : '<span class="hint">ホストの操作待ち…</span>'}</div></div>`;
    if (S.isHost) {
      $('btnAgain').addEventListener('click', () => send({ type: 'start' }));
      $('btnLobby').addEventListener('click', () => send({ type: 'backToLobby' }));
    }
    return;
  }
  if (a && a.kind === 'eventName') {
    /* 事件名入力フォーム。状態が再送されても入力中の文字を消さないよう、既にフォームがあれば作り直さない */
    if (el.dataset.mode === 'eventName' && $('eventNameInput')) return;
    el.dataset.mode = 'eventName';
    el.innerHTML = `<div class="event-form"><h3>今回の事件を考えて伝えよう</h3>
<p class="hint">第一発見者のあなたが、この事件の名前を決められます。決めると全員の画面に大きく表示され、このゲームのタイトルになります。</p>
<input id="eventNameInput" maxlength="30" placeholder="例: 〇〇連続殺人事件">
<div class="row"><button class="btn primary" id="btnEventSet">この事件名で決定</button><button class="btn" id="btnEventRandom">おまかせ (ランダム)</button></div>
<p class="hint">30文字まで。空欄で決定すると「おまかせ」と同じくランダムな事件名になります。</p></div>`;
    $('btnEventSet').addEventListener('click', () => send({ type: 'setEventName', name: $('eventNameInput').value }));
    $('btnEventRandom').addEventListener('click', () => send({ type: 'setEventName', random: true }));
    $('eventNameInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); send({ type: 'setEventName', name: $('eventNameInput').value }); }
    });
    return;
  }
  if (el.dataset.mode) el.dataset.mode = '';
  if (!a) {
    if (S.eventNaming) {
      el.innerHTML = `<p class="hint">第一発見者の ${esc(S.eventNaming.holderName)} さんが事件を考え中… 決まったら全員の画面にバチッと表示されるよ。</p>`;
      return;
    }
    if (S.infoProgress) {
      const waiting = S.infoProgress.waitingIds.map(playerName).join('、');
      el.innerHTML = `<p class="hint">情報操作の選択待ち… まだ選んでいない人: ${esc(waiting || 'なし')}</p>`;
      return;
    }
    el.innerHTML = '<p class="hint">相手の番 or 効果の解決中… 上のスポットライトを見てね。</p>'; return;
  }
  if (a.kind === 'play') { el.innerHTML = `<p class="hint">下の自分の手札から出すカードをクリックで選んでね (選択→もう一度クリック or 確定ボタン)。${a.opening ? '最初は第一発見者しか出せないよ。' : '犯人は手札が最後の1枚の時だけ出せるよ。'}</p>`; return; }
  if (a.kind === 'infoChoose') { el.innerHTML = '<p class="hint">情報操作: 左隣へ渡すカードを下の手札から選んでね。全員の選択が揃ったら一斉に渡されるよ。</p>'; return; }
  if (a.kind === 'tradeGive') { el.innerHTML = `<p class="hint">取り引き: ${esc(a.targetName)} さんに渡すカードを下の手札から選んでね。</p>`; return; }
  if (a.kind === 'tradeReceive') { el.innerHTML = `<p class="hint">取り引き: ${esc(a.fromName)} さんから交換の申し出。下の手札から渡すカードを1枚選んでね。</p>`; return; }
  if (a.kind === 'target') {
    const card = a.cardType;
    const purposeText = { detective: '告発する相手', dog: 'いぬに嗅がせる相手', witness: '手札を見る相手', trade: '取り引きする相手' }[a.purpose] || '対象';
    el.innerHTML = `<div class="hint">出すカード: <b>${esc(cname(card))}</b> — ${esc(CARDS[card].desc)}</div><h3>${purposeText}は?</h3>` +
      S.players.filter(p => p.id !== S.youId && p.handCount > 0).map(p => `<button class="btn targetbtn" data-target="${p.id}"><span>${esc(p.name)} さん</span><span class="rem">手札 ${p.handCount} 枚 / 捨て札 ${p.discards.length} 枚</span></button>`).join('');
    el.querySelectorAll('[data-target]').forEach(b => b.addEventListener('click', () => send({ type: 'target', playerId: b.dataset.target })));
    return;
  }
  el.innerHTML = '';
}

/* 秘密モーダル (目撃者・少年) — 当事者にだけ届く */
function renderSecret() {
  const root = $('overlayRoot');
  if (!S.secret || !S.needAck) {
    if (!S.secret) { root.innerHTML = ''; secretShownFor = null; }
    return;
  }
  const s = S.secret;
  const key = JSON.stringify(s);
  if (secretShownFor === key) return;
  secretShownFor = key;
  let body = '';
  if (s.kind === 'witness') {
    body = `<h2>目撃者の結果</h2><p class="hint">${esc(s.targetName)} さんの手札はこれ。あなただけ確認してね。</p><div class="handrow secret-cards">${s.cards.map(c => cardHtml(c.type)).join('')}</div>${s.cards.length > 2 ? '<p class="hint scroll-hint">カードは横にスクロールして全部見られるよ →</p>' : ''}`;
  } else if (s.kind === 'boy') {
    body = `<h2>少年の目撃情報</h2><p class="hint">今、犯人カードを持っているのは…</p><p class="boy-holder">${esc(s.holderName)} さん</p><p class="hint">この情報はあなたにだけ表示されています。</p>`;
  }
  root.innerHTML = `<div class="overlay"><div class="modal">${body}<div class="row"><button class="btn primary" id="btnAck">確認した (隠す)</button></div></div></div>`;
  $('btnAck').addEventListener('click', () => { root.innerHTML = ''; send({ type: 'ack' }); });
}

/* ---------- ルール表示 (ヘッダーの「ルール」ボタン) ----------
   内容は下部の .game-rules と同一の全文リストを複製して使う (単一ソースなので文面がずれない)。
   開閉は専用ルート (#rulesRoot) への出し入れだけで、ゲームの状態・接続・選択中のカードには
   一切触らない (UI切り替えトグルの連打対策と同じ方針)。閉じ方はボタン/背景タップ/Esc。 */
function openRules() {
  const root = $('rulesRoot');
  if (!root || root.firstChild) return;
  const list = document.querySelector('.game-rules .rules-list');
  const overlay = document.createElement('div');
  overlay.className = 'overlay rules-overlay';
  const modal = document.createElement('div');
  modal.className = 'modal rules-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-label', 'ルール');
  const h = document.createElement('h2');
  h.textContent = 'ルール (試合全体)';
  modal.appendChild(h);
  if (list) modal.appendChild(list.cloneNode(true));
  const row = document.createElement('div');
  row.className = 'row';
  const closeBtn = document.createElement('button');
  closeBtn.className = 'btn primary';
  closeBtn.id = 'btnRulesClose';
  closeBtn.type = 'button';
  closeBtn.textContent = '閉じる';
  closeBtn.addEventListener('click', closeRules);
  row.appendChild(closeBtn);
  modal.appendChild(row);
  overlay.appendChild(modal);
  overlay.addEventListener('click', e => { if (e.target === overlay) closeRules(); });
  root.appendChild(overlay);
}
function closeRules() {
  const root = $('rulesRoot');
  if (root) root.innerHTML = '';
}
function initRules() {
  const btn = $('btnRules');
  if (btn) btn.addEventListener('click', openRules);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeRules();
  });
}

/* ---------- UIモード (PC表示/スマホ表示) ----------
   各端末だけのローカル設定 (localStorage の専用キー hannin-ui-mode)。サーバーには一切送らないので、
   異なるUI同士で同じ部屋に入るクロスプレイができる。初回だけ画面幅で自動判定し、手動選択後はそちらを優先。
   切り替え処理は body へのクラス付け替え + テーブルスロット位置の再計算のみ。
   手札・ログ・捨て札・スポットライトのDOM再構築、WebSocket再接続、セッションへのアクセスは行わない
   (パパヨーで起きた「切り替え連打で操作不能になる」バグの事前対策)。選択状態も変数ごと保持される。 */
const UI_MODE_KEY = 'hannin-ui-mode';
let uiMode = null;
try { uiMode = localStorage.getItem(UI_MODE_KEY); } catch { uiMode = null; }
if (uiMode !== 'pc' && uiMode !== 'mobile') uiMode = (window.innerWidth < 768 ? 'mobile' : 'pc');
function applyUiMode(mode, persist) {
  uiMode = mode;
  document.body.classList.toggle('ui-mobile', mode === 'mobile');
  document.body.classList.toggle('ui-pc', mode !== 'mobile');
  const btn = $('uiModeToggle');
  if (btn) {
    btn.textContent = mode === 'mobile' ? 'PC表示に切替' : 'スマホ表示に切替';
    btn.setAttribute('aria-pressed', mode === 'mobile' ? 'true' : 'false');
  }
  if (persist) { try { localStorage.setItem(UI_MODE_KEY, mode); } catch {} }
  /* 進行中のゴーストは消してよいが、実カードの表示は保証する (復帰タイマーは先行予約済み。
     念のためスロット内の実カードの visibility もここで戻す。これは style のみでDOM再構築ではない) */
  const fx = $('fxLayer'); if (fx) fx.innerHTML = '';
  document.querySelectorAll('#tableArea .gcard').forEach(el => { el.style.visibility = ''; });
  if (window.requestAnimationFrame) requestAnimationFrame(layoutTableSlots);
  else layoutTableSlots();
}
function initUiMode() {
  applyUiMode(uiMode, false);
  const btn = $('uiModeToggle');
  if (btn) btn.addEventListener('click', () => applyUiMode(uiMode === 'mobile' ? 'pc' : 'mobile', true));
}

/* ---------- 手札バーの折りたたみ ----------
   たたんでも種類名サマリー (#myHandSummary) が細バーとして残り、手札が完全に見えなくなることはない。
   状態は端末に記憶する (localStorage: hannin-hand-collapsed)。切り替えはクラス付け替えのみで再描画しない。 */
const HAND_KEY = 'hannin-hand-collapsed';
let handCollapsed = false;
try { handCollapsed = localStorage.getItem(HAND_KEY) === '1'; } catch { handCollapsed = false; }
function setHandCollapsed(v) {
  handCollapsed = !!v;
  const bar = $('myHandBar');
  if (bar) bar.classList.toggle('collapsed', handCollapsed);
  const sum = $('myHandSummary');
  if (sum) sum.classList.toggle('hidden', !handCollapsed);
  const btn = $('btnHandToggle');
  if (btn) btn.textContent = handCollapsed ? '開く' : 'たたむ';
  try { localStorage.setItem(HAND_KEY, handCollapsed ? '1' : '0'); } catch {}
}
function initHandBar() {
  setHandCollapsed(handCollapsed);
  const btn = $('btnHandToggle');
  if (btn) btn.addEventListener('click', () => setHandCollapsed(!handCollapsed));
}

/* ---------- 入室まわり ---------- */
$('cardList').innerHTML = TYPES.map(t => `<div class="crow">${artIcon(t)}<span><b>${esc(cname(t))}</b> (${esc(CARDS[t].effect)}) × ${CARDS[t].count} — ${esc(CARDS[t].desc)}</span></div>`).join('');
(function renderEffectList() {
  const box = $('effectList');
  if (!box) return;
  box.innerHTML = TYPES.map(t => `<div class="effrow">${artIcon(t)}<div class="effrow-body"><div class="effrow-title"><b>${esc(CARDS[t].name)}</b> <span class="effmini" style="background:${CARDS[t].color}">${esc(CARDS[t].effect)}</span> <span class="effcount">×${CARDS[t].count}</span></div><div class="effrow-short">${esc(CARDS[t].short)}</div><div class="effrow-desc">${esc(CARDS[t].desc)}</div></div></div>`).join('');
  const btn = $('btnEffectToggle');
  if (btn) btn.addEventListener('click', () => {
    const hide = box.classList.toggle('hidden');
    btn.textContent = hide ? '開く' : '閉じる';
  });
})();
$('btnCreate').addEventListener('click', () => send({ type: 'create', name: $('inpName').value || 'プレイヤー' }));
$('btnJoin').addEventListener('click', () => send({ type: 'join', code: $('inpCode').value.trim().toUpperCase(), name: $('inpName').value || 'プレイヤー' }));
$('btnAddCpu').addEventListener('click', () => send({ type: 'addCpu' }));
$('btnStart').addEventListener('click', () => send({ type: 'start' }));
$('btnRename').addEventListener('click', () => send({ type: 'rename', name: $('inpMyName').value }));
$('dissolveBtn').addEventListener('click', () => { $('dissolveConfirm').classList.remove('hidden'); $('dissolveBtn').disabled = true; });
$('dissolveNo').addEventListener('click', resetDissolveUi);
$('dissolveYes').addEventListener('click', () => send({ type: 'dissolve' }));
initUiMode();
initHandBar();
initRules();
connect();
