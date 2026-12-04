'use strict';
/* 「犯人は踊る」の純粋ロジック: カード定義・デッキ構築・CPU判断。
   ルールはスペース版「犯人は踊る」(第3版ベース、全32枚・12種類) を正として移植したもの。
   IO は持たず、プレイヤーは {id, hand, discards, isCpu, plotter, aiKnowCulprit} の形で扱う。
   カードは {id, type} で、type は下記の文字列キー。 */

// type -> {name, effect, count, color, short, desc}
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
const MANDATORY = ['first', 'culprit', 'detective', 'alibi', 'plot']; // 人数別デッキに必ず含める種類
const cname = type => CARDS[type] ? CARDS[type].name : type;

let uidSeq = 1;
function mkCard(type) { return { id: uidSeq++, type }; }

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/* 全32枚のフルデッキ (シャッフル前) */
function fullDeckTypes() {
  const t = [];
  for (const ty of TYPES) for (let i = 0; i < CARDS[ty].count; i++) t.push(ty);
  return t;
}

/* ---------- カード枚数のカスタマイズ ----------
   デフォルトは CARDS の count (合計32枚)。第一発見者と犯人はゲーム成立のため
   常に1枚固定で変更不可。それ以外は 0〜9 枚に変更できる。 */
const FIXED_TYPES = ['first', 'culprit'];
function defaultCardCounts() {
  const o = {};
  for (const ty of TYPES) o[ty] = CARDS[ty].count;
  return o;
}
/* 任意の入力 (文字列・小数・範囲外・欠け) を安全な枚数設定に直す。
   固定2種は入力が何であっても1に強制し、その他は整数化して 0〜9 にクランプ、
   欠け/数値化できない値はデフォルトに戻す。未知のキーは無視する。 */
function sanitizeCardCounts(input) {
  const def = defaultCardCounts();
  const out = {};
  for (const ty of TYPES) {
    if (FIXED_TYPES.includes(ty)) { out[ty] = 1; continue; }
    const v = input ? input[ty] : undefined;
    if (v === undefined || v === null || v === '') { out[ty] = def[ty]; continue; }
    const n = Number(v);
    if (!Number.isFinite(n)) { out[ty] = def[ty]; continue; }
    out[ty] = Math.min(9, Math.max(0, Math.floor(n)));
  }
  return out;
}
function cardCountsTotal(counts) {
  const c = counts ? sanitizeCardCounts(counts) : defaultCardCounts();
  return TYPES.reduce((s, t) => s + c[t], 0);
}
function poolTypesFromCounts(counts) {
  const c = sanitizeCardCounts(counts);
  const t = [];
  for (const ty of TYPES) for (let i = 0; i < c[ty]; i++) t.push(ty);
  return t;
}

/* 人数別デッキ: 人数×4枚。必須カード (第一発見者/犯人/探偵/アリバイ/たくらみ) を
   プール内に存在するぶんだけ各1枚含め、残りはプールの残りからランダムに選ぶ。
   合計が人数×4以下ならプール全枚を使う (デフォルト設定で8人なら従来通り全32枚)。
   counts を渡すとカスタム構成のプールから選ぶ。第一発見者と犯人は固定1枚なので
   常にプールに存在し、必ず配布対象に入る。 */
function buildDeckFor(playerCount, counts) {
  const need = playerCount * 4;
  const pool = counts ? poolTypesFromCounts(counts) : fullDeckTypes();
  if (pool.length <= need) return shuffle(pool.map(mkCard));
  const chosen = [];
  for (const m of MANDATORY) {
    const idx = pool.indexOf(m);
    if (idx >= 0) { pool.splice(idx, 1); chosen.push(m); }
  }
  shuffle(pool);
  while (chosen.length < need && pool.length) chosen.push(pool.pop());
  return shuffle(chosen.map(mkCard));
}

/* テスト用の固定配札。handsTypes は席順の type 配列の配列 (枚数は4でなくてもよい)。
   第一発見者がいない配札では opening は発生せず、riggedStart の人から始める。 */
function buildRigged(handsTypes) {
  return handsTypes.map(list => list.map(mkCard));
}

function culpritHolder(players) {
  return players.find(p => p.hand.some(c => c.type === 'culprit')) || null;
}

/* ---------------- 事件名 (第一発見者がゲーム開始時に決める) ---------------- */
/* CPUが第一発見者の時や「おまかせ」で使うプリセット事件名。ユーモアのある汎用的なもの。 */
const EVENT_PRESETS = [
  '深夜のコンビニ連続プリン消滅事件',
  '温泉旅館 浴衣の帯連続ほどけ事件',
  '商店街連続看板ねこ失踪事件',
  '文化祭前夜 模擬店メニュー連続改ざん事件',
  '終電間際の駅 連続忘れ物事件',
  '海の家 連続かき氷シロップ事件',
  '山小屋 連続懐中電灯事件',
  '遊園地 連続風船割り事件',
  '図書室 連続しおり移動事件',
  '結婚式場 連続ブーケ事件',
  'キャンプ場 連続ランタン消灯事件',
  '路地裏 連続自転車ベル事件',
];
const EVENT_NAME_MAX = 30;
/* 事件名の正規化: 制御文字を除去し、前後の空白を落とし、30文字 (コードポイント単位) に丸める。
   HTML のエスケープは表示側 (クライアント) の責務だが、ここでも危険な制御文字は持ち込ませない。 */
function sanitizeEventName(s) {
  const cleaned = String(s == null ? '' : s).replace(/[\u0000-\u001F\u007F]/g, '').trim();
  return [...cleaned].slice(0, EVENT_NAME_MAX).join('');
}
function randomEventName() {
  return EVENT_PRESETS[Math.floor(Math.random() * EVENT_PRESETS.length)];
}

/* ---------------- CPU ---------------- */
function others(players, p) { return players.filter(x => x.id !== p.id); }

/* CPUが出すカードを決める。ctx = {round, opening} */
function cpuDecide(players, cpu, ctx) {
  const hand = cpu.hand;
  if (!hand.length) return null;
  if (ctx.opening) return hand.find(c => c.type === 'first') || hand[0];
  if (hand.length === 1 && hand[0].type === 'culprit') return hand[0]; // 最後の1枚が犯人なら出して勝ち
  const playable = hand.filter(c => !(c.type === 'culprit' && hand.length > 1) && c.type !== 'first');
  if (!playable.length) return hand[0];
  const known = cpu.aiKnowCulprit && cpu.aiKnowCulprit !== cpu.id
    ? players.find(p => p.id === cpu.aiKnowCulprit) : null;
  let best = null;
  for (const card of playable) {
    let score = Math.random() * 1.2;
    switch (card.type) {
      case 'detective': score += ctx.round >= 2 ? (known ? 9 : 2.6) : -2; break;
      case 'witness': score += 4.2; break;
      case 'boy': score += 4.6; break;
      case 'dog': score += known ? 6 : 3.4; break;
      case 'trade': score += hand.some(c => c.type === 'culprit') ? 4.4 : 2.2; break;
      case 'info': score += hand.some(c => c.type === 'culprit') ? 4.0 : 2.8; break;
      case 'rumor': score += 2.6; break;
      case 'plot': score += 0.6; break;
      case 'alibi': score += hand.some(c => c.type === 'culprit') ? -1.5 : 1.2; break; // 犯人を持っていたらアリバイは温存
      case 'citizen': score += 1.4; break;
      default: score += 1;
    }
    if (!best || score > best.score) best = { card, score };
  }
  return best.card;
}

/* CPUの対象選び。purpose = 'detective' | 'dog' | 'witness' | 'trade' */
function cpuPickTarget(players, cpu, purpose) {
  const pool = others(players, cpu).filter(p => p.hand.length > 0);
  if (!pool.length) return null;
  if ((purpose === 'detective' || purpose === 'dog') && cpu.aiKnowCulprit) {
    const known = pool.find(p => p.id === cpu.aiKnowCulprit);
    if (known) return known;
  }
  return pool[Math.floor(Math.random() * pool.length)];
}

/* CPUが渡す/交換に出すカードを選ぶ (情報操作・取り引き)。
   基本は一般人/アリバイ等を出し、犯人を持っていたらたまに犯人を手放して逃げる。 */
function cpuGiveCard(cpu) {
  const hand = cpu.hand;
  if (!hand.length) return null;
  const culprit = hand.find(c => c.type === 'culprit');
  if (culprit && hand.length >= 3 && Math.random() < 0.35) return culprit;
  const pref = ['citizen', 'alibi', 'plot', 'rumor', 'trade', 'info', 'detective', 'witness', 'boy', 'dog'];
  for (const ty of pref) { const c = hand.find(x => x.type === ty); if (c) return c; }
  return hand.find(c => c.type !== 'culprit') || hand[0];
}

module.exports = { CARDS, TYPES, MANDATORY, FIXED_TYPES, cname, mkCard, shuffle, fullDeckTypes, defaultCardCounts, sanitizeCardCounts, cardCountsTotal, poolTypesFromCounts, buildDeckFor, buildRigged, culpritHolder, cpuDecide, cpuPickTarget, cpuGiveCard, EVENT_PRESETS, EVENT_NAME_MAX, sanitizeEventName, randomEventName };
