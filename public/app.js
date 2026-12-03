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
        /* 再接続の失敗は「いま入っている部屋」と無関係な場合がある (解散済みの古いセッション等)。
           試行したのが今の部屋/今のセッションと違うものなら、表示もセッション破棄もしない。 */
        const attempted = reconnectAttempt; reconnectAttempt = null;
        const aboutOtherRoom = attempted && S && attempted.code !== S.code;
        const aboutStaleSession = attempted && session && (attempted.code !== session.code || attempted.token !== session.token);
        if (aboutOtherRoom || aboutStaleSession) return;
        session = null; localStorage.removeItem('hannin-session');
        S = null; myId = null; selectedCardId = null;
        $('roomInfo').classList.add('hidden');
        show('screen-home');
        showError(m.message);
        return;
      }
      showError(m.message); return;
    }
    if (m.type === 'state') { S = m; render(); }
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
  return `<div class="gcard ${opts.big ? 'big' : ''} ${opts.pick ? 'pickable' : ''} ${opts.sel ? 'sel' : ''} ${opts.cant ? 'cant' : ''}" ${opts.cardId != null ? `data-card="${opts.cardId}"` : ''} title="${esc(c.name)} (${esc(c.effect)}): ${esc(c.short)}">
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
  $('btnStart').disabled = S.players.length < 3;
}
function playerName(id) { const p = S.players.find(x => x.id === id); return p ? p.name : ''; }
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
  else if (a) status = `あなたの番: ${{ play: a.opening ? '第一発見者を出して事件発生!' : '出すカードを選んでね', target: '誰に使う? 対象を選んでね', infoChoose: '情報操作: 左隣へ渡すカードを1枚選んでね', tradeGive: '取り引き: 相手に渡すカードを1枚選んでね', tradeReceive: '取り引き: 相手に渡すカードを1枚選んでね' }[a.kind] || ''}`;
  else if (cur) status = `${cur.name} さんの番${cur.isCpu ? ' (CPUが考え中…ゆっくり進むよ)' : ''} — ${S.round}周目`;
  else status = '進行中…';
  $('statusBar').textContent = status;

  // 左: プレイヤー一覧と捨て札 (種類名の文字ラベルを出した順に)
  $('playersBar').innerHTML = S.players.map(p => `
<div class="pcard ${S.currentId === p.id && S.phase === 'playing' ? 'turn' : ''}">
<span class="nm">${esc(p.name)}</span> ${p.isCpu ? '<span class="tag">CPU</span>' : ''} ${p.id === S.youId ? '<span class="tag">あなた</span>' : ''} ${p.plotter ? '<span class="tag plotter">たくらみ済み (犯人側)</span>' : ''}
<div class="meta">手札 ${p.handCount} 枚${p.connected || p.isCpu ? '' : ' / 切断中'}</div>
<div class="discards"><span class="dlabel">捨て札 (出した順):</span> ${p.discards.length ? p.discards.map((t, i) => `<span class="dchip">${i + 1}. ${esc(cname(t))}</span>`).join('') : '<span class="meta">なし</span>'}</div>
</div>`).join('');

  // 中央: スポットライト
  const sp = S.spotlight;
  $('spotlightArea').innerHTML = sp ? `
${cardHtml(sp.cardType, { big: true })}
<div><div class="who">いま出たカード — ${esc(sp.playerName)} さん</div>
<div><b>${esc(cname(sp.cardType))}</b></div>
<span class="spotlight-effect" style="background:${CARDS[sp.cardType].color}">${esc(CARDS[sp.cardType].effect)}</span>
<div class="result">${esc(sp.text)}${sp.waiting ? '<br><span style="color:var(--muted)">効果を解決中…</span>' : ''}</div></div>`
    : '<div class="who">まだ誰もカードを出していないよ</div>';

  renderAction();
  renderAbort();

  // 自分の手札 (下部固定バーで常時表示。スポットライト/対象選択/効果解決中でも消さない)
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
<div class="losers">敗者: ${losers.length ? esc(losers.join('、')) : 'なし'}</div>
<p class="hint">${esc(S.endReason || '')}</p>
${(S.finalHands || []).map(fh => `<div>${esc(playerName(fh.playerId))}: 残り手札 ${fh.types.length ? fh.types.map(t => esc(cname(t))).join('・') : '(なし)'} / 捨て札 ${fh.discards.length ? fh.discards.map(t => esc(cname(t))).join('・') : 'なし'}</div>`).join('')}
<div class="row">${S.isHost ? '<button class="btn primary" id="btnAgain">もう一局</button><button class="btn" id="btnLobby">ロビーへ戻る</button>' : '<span class="hint">ホストの操作待ち…</span>'}</div></div>`;
    if (S.isHost) {
      $('btnAgain').addEventListener('click', () => send({ type: 'start' }));
      $('btnLobby').addEventListener('click', () => send({ type: 'backToLobby' }));
    }
    return;
  }
  if (!a) {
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
    body = `<h2>目撃者の結果</h2><p class="hint">${esc(s.targetName)} さんの手札はこれ。あなただけ確認してね。</p><div class="handrow">${s.cards.map(c => cardHtml(c.type)).join('')}</div>`;
  } else if (s.kind === 'boy') {
    body = `<h2>少年の目撃情報</h2><p class="hint">今、犯人カードを持っているのは…</p><p class="boy-holder">${esc(s.holderName)} さん</p><p class="hint">この情報はあなたにだけ表示されています。</p>`;
  }
  root.innerHTML = `<div class="overlay"><div class="modal">${body}<div class="row"><button class="btn primary" id="btnAck">確認した (隠す)</button></div></div></div>`;
  $('btnAck').addEventListener('click', () => { root.innerHTML = ''; send({ type: 'ack' }); });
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
connect();
