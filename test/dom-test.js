'use strict';
/* 実DOMクリック検証 (jsdom が必要: `npm install --no-save jsdom` してから `node test/dom-test.js`)。
   本物の index.html / card-art.js / app.js を jsdom で読み込み、本物のサーバーに WebSocket でつないで、
   クリック操作だけでゲームが決着まで進むことを確認する。あわせて以下も検証する:
   - カードにイラスト (SVG) が入り、種類名と効果チップが表示されること
   - 右パネルの「カード効果一覧」がデフォルト表示で12種そろい、各行に詳しい説明文 (全文) が載っていること
   - カード選択時に確定ボタン付近へ効果詳細 (.sel-effect) が出ること
   - 左パネルの捨て札が種類名の文字ラベル (番号付き) で表示されること
   - プレイ履歴が構造化カード (プレイヤー名+カード名チップ+結果) で表示されること
   - 自分の手札が下部バーに常時表示されること
   - ゲーム画面下部に試合全体のルール (.game-rules) が常時表示されること
   - 試合中に古い部屋への再接続エラーが割り込んでも、ゲーム画面に「部屋が見つかりません」が出ない/残らないこと
   - テーブルUI: 人数分の多角形スロットがあり自分が最下点、中央に伏せ札の山 (余り枚数) があること、
     出したカードがスロットに表示されること、左の捨て札表示が残っていること
   - いぬで引いたカードがフリップ (.flip-card) で公開されること (固定配札シナリオ)
   - レイアウト改修: テーブルとスポットライトが .center-stage 内に横並びで両方存在すること、
     手札バーの折りたたみトグルが機能し、たたんでも種類名サマリーがDOMに残ること
   - UI切り替え (PC/スマホ): トグル20回連打後も選択状態が保たれ、確定操作でゲームが進行できること
     (パパヨーの連打バグ回帰テスト。切り替えはクラス付け替え+スロット位置再計算のみが前提)
   - 周回/手番表示がテーブル外 (.game-meta) にあり最上点スロットと重ならないこと (幾何計算でも検証)
   - 事件名フェーズ: 第一発見者がタイピングで事件名を決め、スプラッシュ表示→ゲーム中タイトル→結果画面に残ること、
     HTML文字列が実行されず文字列として表示されること (XSSエスケープ)
   - 回帰テスト: 古いセッションの自動再接続失敗ではトップに赤字エラーが出ずセッションだけ破棄され、
     手動 join の失敗では赤字エラーが出ること (ゼノ版で再発したバグの切り分け)
   - ヘッダーのルールボタン: モーダルが開閉 (ボタン/背景/Esc) でき、全文が表示され、開閉後も操作が継続できること
   - 目撃者の閲覧表示: 相手の手札4枚が横スクロール可能なコンテナ (.secret-cards, overflow-x:auto) に全て描画されること
   テスト高速化のため、create メッセージにだけ fast:true を差し込む WebSocket ラッパを使う。
   固定配札シナリオ用に、次回 create へ riggedHands/riggedStart を差し込む仕組み (nextRig) も使う。 */
const { spawn } = require('child_process');
const path = require('path');
let JSDOM, WS;
try { ({ JSDOM } = require('jsdom')); } catch { console.log('SKIP: jsdom が無いので DOM 検証をスキップします'); process.exit(0); }
WS = require('ws');

const PORT = 3220;
const BASE = `http://127.0.0.1:${PORT}`;
let failures = 0;
function ok(cond, label) {
  if (cond) console.log(`  PASS: ${label}`);
  else { failures++; console.log(`  FAIL: ${label}`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, label, timeout = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { const v = fn(); if (v) return v; await sleep(120); }
  throw new Error(`timeout: ${label}`);
}

async function main() {
  const server = spawn('node', [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HANNIN_TEST_RIG: '1' },
    stdio: 'pipe',
  });
  server.stderr.on('data', d => process.stderr.write(`[server] ${d}`));
  await sleep(900);

  let nextRig = null; // 次の create にだけ固定配札を差し込む (シナリオ用)
  class TestWS extends WS {
    send(data) {
      try {
        const o = JSON.parse(data);
        if (o && o.type === 'create') {
          o.fast = true;
          if (nextRig) { o.riggedHands = nextRig.hands; o.riggedStart = nextRig.start; nextRig = null; }
          data = JSON.stringify(o);
        }
      } catch {}
      super.send(data);
    }
  }

  try {
    const dom = await JSDOM.fromURL(BASE + '/', {
      resources: 'usable', runScripts: 'dangerously', pretendToBeVisual: true,
      beforeParse(window) { window.WebSocket = TestWS; },
    });
    const doc = dom.window.document;
    await waitFor(() => doc.querySelectorAll('#effectList .effrow').length === 12, '効果一覧が描画される');
    console.log('== 効果一覧UI ==');
    const effBox = doc.querySelector('#effectList');
    ok(!effBox.classList.contains('hidden'), 'カード効果一覧がデフォルトで表示されている');
    ok(doc.querySelectorAll('#effectList .effrow').length === 12, '効果一覧に12種そろっている');
    ok([...doc.querySelectorAll('#effectList .effrow')].every(r => r.querySelector('.efficon svg')), '効果一覧の全行にイラスト小アイコンがある');
    ok([...doc.querySelectorAll('#effectList .effrow-short')].every(r => r.textContent.trim().length > 0), '効果一覧の全行に効果1行要約がある');
    ok([...doc.querySelectorAll('#effectList .effrow-desc')].every(r => r.textContent.trim().length > 10), '効果一覧の全行に詳しい説明文 (全文) が載っている');
    ok(doc.querySelectorAll('#cardList .crow .efficon svg').length === 12, 'ホームのカード一覧にもイラストが入った');
    const effText = effBox.textContent;
    ok(effText.includes('アリバイを持っていれば') && effText.includes('否定'), '探偵の説明文にアリバイ否定の全文が載っている');
    ok(effText.includes('手札がこの1枚だけになった時だけ'), '犯人の説明文が全文載っている');
    console.log('== ゲーム画面下部のルール表示 ==');
    const rules = doc.querySelector('#screen-game .game-rules');
    ok(!!rules, 'ゲーム画面にルールセクション (.game-rules) がある');
    const rulesText = rules ? rules.textContent : '';
    for (const kw of ['探偵側の勝ち', '第一発見者', '最後の1枚', 'アリバイ', '情報操作', '秘密情報']) {
      ok(rulesText.includes(kw), `ルールに「${kw}」の説明がある`);
    }

    console.log('== 回帰テスト: 古いセッションの自動再接続失敗はトップに赤字を出さない / 手動join失敗では出す ==');
    {
      const domB = await JSDOM.fromURL(BASE + '/', {
        resources: 'usable', runScripts: 'dangerously', pretendToBeVisual: true,
        beforeParse(window) { window.WebSocket = TestWS; },
      });
      const docB = domB.window.document;
      await waitFor(() => { try { return domB.window.eval('ws && ws.readyState') === 1; } catch { return false; } }, 'ページBのWebSocket接続');
      // 解散済み/消えた部屋の古いセッションを持った状態でトップ画面を開く (= ページ読み込み時の自動再接続が失敗する状況)
      domB.window.eval(`session = { code: 'ZZZZ', token: 'stale-token' }; localStorage.setItem('hannin-session', JSON.stringify(session)); connect();`);
      await waitFor(() => domB.window.eval('localStorage.getItem("hannin-session")') === null, '古いセッションが破棄される', 15000);
      await sleep(600); // エラーが遅れて表示される場合も拾えるよう少し待つ
      ok(!docB.querySelector('#homeError').textContent.includes('部屋が見つかりません'),
        `自動再接続の失敗ではトップ画面に赤字エラーが出ない (homeError="${docB.querySelector('#homeError').textContent}")`);
      ok(docB.querySelector('#homeError').textContent.trim() === '', 'トップ画面のエラー欄は空のまま');
      ok(!docB.querySelector('#screen-home').classList.contains('hidden'), 'トップ画面に留まっている');
      ok(domB.window.eval('localStorage.getItem("hannin-session")') === null, '存在しない部屋のセッションは無言で破棄される (無限リトライにならない)');
      // 手動で存在しないコードを入力して参加した場合は、赤字エラーが出なければならない
      docB.querySelector('#inpCode').value = 'ZZZZ';
      docB.querySelector('#btnJoin').click();
      await waitFor(() => docB.querySelector('#homeError').textContent.includes('部屋が見つかりません'), '手動join失敗でエラー表示', 15000);
      ok(true, '手動でルームコードを入力して参加に失敗した場合は赤字エラーが出る');
      domB.window.close();
    }

    console.log('== ルールボタン (ヘッダーのタイトル横) ==');
    {
      const rulesBtn = doc.querySelector('.topbar #btnRules');
      ok(!!rulesBtn, 'ヘッダーにルールボタン (#btnRules) がある');
      rulesBtn.click();
      const rmodal = doc.querySelector('#rulesRoot .rules-modal');
      ok(!!rmodal, 'ルールボタンでモーダルが開く');
      ok(!!rmodal && rmodal.textContent.includes('探偵側の勝ち') && rmodal.textContent.includes('情報操作') && rmodal.textContent.includes('秘密情報'),
        'ルールモーダルに下部と同じ全文 (目的・勝敗/効果/秘密情報) が表示される');
      doc.querySelector('#btnRulesClose').click();
      ok(!doc.querySelector('#rulesRoot .rules-modal'), '閉じるボタンでルールモーダルが閉じる');
      rulesBtn.click();
      ok(!!doc.querySelector('#rulesRoot .rules-modal'), 'もう一度開ける');
      doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      ok(!doc.querySelector('#rulesRoot .rules-modal'), 'Escキーでルールモーダルが閉じる');
      rulesBtn.click();
      const ov = doc.querySelector('#rulesRoot .rules-overlay');
      ov.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
      ok(!doc.querySelector('#rulesRoot .rules-modal'), '背景タップ (クリック) でもルールモーダルが閉じる');
      ok(!doc.querySelector('#screen-home').classList.contains('hidden'), 'ルールの開閉後もトップ画面のまま (ゲーム状態に影響しない)');
    }

    console.log('== 実DOMクリックで通しプレイ ==');
    doc.querySelector('#inpName').value = 'DOMテスト';
    doc.querySelector('#btnCreate').click();
    await waitFor(() => !doc.querySelector('#screen-lobby').classList.contains('hidden'), 'ロビー表示');
    doc.querySelector('#btnAddCpu').click(); doc.querySelector('#btnAddCpu').click(); doc.querySelector('#btnAddCpu').click();
    await waitFor(() => doc.querySelectorAll('#lobbyPlayers .seat').length === 4, '4席そろう');
    console.log('== カード枚数カスタマイズUI (ロビー・ホスト) ==');
    {
      const dc = doc.querySelector('#deckConfig');
      ok(!!dc, 'ロビーにカード枚数カスタマイズUI (#deckConfig) がある');
      ok(doc.querySelectorAll('#deckConfig .dc-row').length === 12, `枚数UIに12種類の行がある (${doc.querySelectorAll('#deckConfig .dc-row').length})`);
      const totalEl = doc.querySelector('#deckTotal');
      ok(!!totalEl && totalEl.textContent.includes('32枚') && totalEl.textContent.includes('16枚'),
        `合計と必要枚数が常時表示されている (${totalEl ? totalEl.textContent.replace(/\s+/g, ' ') : ''})`);
      const firstRow = doc.querySelector('[data-dc-row="first"]');
      ok(!!firstRow && firstRow.textContent.includes('固定') && !firstRow.querySelector('[data-dc-inc]'),
        '第一発見者は1枚固定と明示され、ステッパーが無い');
      const culpritRow = doc.querySelector('[data-dc-row="culprit"]');
      ok(!!culpritRow && culpritRow.textContent.includes('固定') && !culpritRow.querySelector('[data-dc-inc]'),
        '犯人も1枚固定と明示され、ステッパーが無い');
      ok(!!doc.querySelector('#btnResetCounts'), '「デフォルトに戻す」ボタンがある');
      // ステッパーで変更すると合計表示が更新される
      doc.querySelector('[data-dc-inc="citizen"]').click();
      await waitFor(() => doc.querySelector('[data-dc-value="citizen"]').textContent.includes('3枚'), '一般人を3枚に変更');
      ok(doc.querySelector('#deckTotal').textContent.includes('33枚'), '変更すると合計表示が33枚に更新される');
      doc.querySelector('#btnResetCounts').click();
      await waitFor(() => doc.querySelector('#deckTotal').textContent.includes('32枚'), 'デフォルトに戻すで合計32枚に戻る');
      ok(doc.querySelector('[data-dc-value="citizen"]').textContent.includes('2枚'), 'デフォルトに戻すで一般人が2枚に戻る');
      // 合計不足の警告と開始不可表示
      dom.window.eval(`send({ type: 'setCardCounts', counts: { detective: 0, alibi: 0, plot: 0, dog: 0, boy: 0, info: 0, trade: 0, rumor: 0, witness: 0, citizen: 0 } })`);
      await waitFor(() => doc.querySelector('#deckWarn'), '合計不足で警告が出る');
      ok(doc.querySelector('#deckWarn').textContent.includes('未満') && doc.querySelector('#deckWarn').textContent.includes('開始できません'),
        '不足時の警告に理由 (合計が未満で開始できない) が表示される');
      ok(doc.querySelector('#btnStart').disabled, '合計不足では開始ボタンが押せない表示になる');
      doc.querySelector('#btnResetCounts').click();
      await waitFor(() => !doc.querySelector('#deckWarn'), 'リセットで不足警告が消える');
      ok(!doc.querySelector('#btnStart').disabled, 'リセット後は開始ボタンが押せるようになる');
      // 探偵0+いぬ0 のソフトな注意 (開始はブロックしない)
      dom.window.eval(`send({ type: 'setCardCounts', counts: { detective: 0, dog: 0 } })`);
      await waitFor(() => doc.querySelector('#deckNote'), '探偵0+いぬ0で注意表示が出る');
      ok(doc.querySelector('#deckNote').textContent.includes('犯人を当てる手段がない'), '注意表示に「犯人を当てる手段がない」旨が出る');
      ok(!doc.querySelector('#btnStart').disabled, 'ソフトな注意では開始はブロックされない');
      doc.querySelector('#btnResetCounts').click();
      await waitFor(() => !doc.querySelector('#deckNote'), 'リセットで注意表示が消える');
    }
    doc.querySelector('#btnStart').click();
    await waitFor(() => doc.querySelectorAll('#myHand .gcard').length >= 1, '手札が配られる');
    ok(!!doc.querySelector('.myhand-bar'), '自分の手札の下部バー (.myhand-bar) がある');
    console.log('== レイアウト改修 (盤面+効果+手札の同時表示 / 折りたたみ) ==');
    {
      ok(!!doc.querySelector('.center-stage #tableArea') && !!doc.querySelector('.center-stage #spotlightArea'),
        'テーブルとスポットライトが .center-stage 内に両方ある (同時に見える配置)');
      ok(!!doc.querySelector('#screen-game .bottom-row .myhand-bar') && !!doc.querySelector('#screen-game .bottom-row #actionArea'),
        '手札バーとアクションエリアが .bottom-row 内にある');
      ok(!!doc.querySelector('#uiModeToggle'), 'ヘッダーにUI切り替えトグル (#uiModeToggle) がある');
      ok(doc.body.classList.contains('ui-pc') || doc.body.classList.contains('ui-mobile'), 'body にUIモードのクラスが付いている');
      // 折りたたみトグル: 同期的に確認する (状態メッセージが割り込む前に)
      const names = dom.window.eval('S.yourHand.map(c => CARDS[c.type].name)');
      doc.querySelector('#btnHandToggle').click();
      const bar = doc.querySelector('#myHandBar');
      ok(bar.classList.contains('collapsed'), '手札バーの折りたたみトグルで .collapsed が付く');
      const sum = doc.querySelector('#myHandSummary');
      ok(!!sum && !sum.classList.contains('hidden') && names.some(n => sum.textContent.includes(n)),
        `たたんだ状態でも手札の種類名サマリーが残っている (${sum ? sum.textContent : ''})`);
      ok(dom.window.eval('localStorage.getItem("hannin-hand-collapsed")') === '1', '折りたたみ状態が localStorage に記憶される');
      doc.querySelector('#btnHandToggle').click();
      ok(!bar.classList.contains('collapsed'), 'もう一度押すと手札バーが開く');
    }
    console.log('== テーブルUI (多角形配置・伏せ札の山) ==');
    {
      const slots = [...doc.querySelectorAll('#tableArea .table-slot')];
      ok(slots.length === 4, `多角形スロットが人数分 (4) ある (${slots.length})`);
      const myId2 = dom.window.eval('myId');
      const mine = slots.find(s => s.dataset.playerId === myId2);
      ok(!!mine, '自分のスロットがある');
      if (mine) {
        const myTop = parseFloat(mine.style.top);
        ok(slots.every(s => parseFloat(s.style.top) <= myTop), `自分のスロットが最下点にある (top=${mine.style.top})`);
      }
      const pile = doc.querySelector('#tableArea #deckPile');
      ok(!!pile, 'テーブル中央に伏せ札の山 (#deckPile) がある');
      ok(pile && pile.textContent.includes('16'), `伏せ札の山に余り枚数 (4人なら16枚) が表示される (${pile ? pile.textContent.replace(/\s+/g, ' ') : ''})`);
      ok(!!doc.querySelector('#fxLayer'), 'アニメーション用レイヤー (#fxLayer) がある');
    }
    console.log('== 重なり検証: 周回/手番表示はテーブル外にあり最上点スロットと重ならない ==');
    {
      ok(!doc.querySelector('#tableArea .center-info'), 'テーブル内に周回/手番チップ (.center-info) が存在しない');
      const chip = doc.querySelector('#roundTurnChip');
      ok(!!chip, '周回/手番チップ (#roundTurnChip) がある');
      ok(!!chip && !doc.querySelector('#tableArea').contains(chip), 'チップはテーブル外 (通常フロー) にあり、スロットと重なりようがない');
      ok(!!chip && /周目|入力中|決着/.test(chip.textContent), `チップに周回/手番の情報が表示されている (${chip ? chip.textContent : ''})`);
      const titleEl = doc.querySelector('#eventTitle');
      ok(!!titleEl && !doc.querySelector('#tableArea').contains(titleEl), '事件タイトル (#eventTitle) もテーブル外にある');
      /* 幾何検証 (app.js の tableGeom と同じ半幅・半高でスロット矩形を計算する):
         旧配置のチップ想定矩形 (上部中央 top:8 / 高さ30 / 幅260) は最上点スロットと重なることを再現し、
         新配置では全スロット矩形が箱内に収まり、かつテーブル内に重なる表示要素自体が無いことを確認する。 */
      let allInside = true, oldOverlapSeen = false;
      for (const [w, h] of [[880, 430], [700, 500], [480, 470], [400, 403], [560, 340], [880, 600]]) {
        const g = dom.window.eval(`tableGeom(${w}, ${h})`);
        const halfW = g.compact ? 58 : 66, halfH = g.compact ? 68 : 80;
        for (let n = 3; n <= 8; n++) {
          for (let k = 0; k < n; k++) {
            const ang = (90 + k * (360 / n)) * Math.PI / 180;
            const cx = w / 2 + g.rx * Math.cos(ang), cy = h / 2 + g.ry * Math.sin(ang);
            if (cx - halfW < 0 || cx + halfW > w || cy - halfH < 0 || cy + halfH > h) allInside = false;
            const chipRect = { x1: w / 2 - 130, x2: w / 2 + 130, y1: 8, y2: 38 };
            if (cx - halfW < chipRect.x2 && cx + halfW > chipRect.x1 && cy - halfH < chipRect.y2 && cy + halfH > chipRect.y1) oldOverlapSeen = true;
          }
        }
      }
      ok(oldOverlapSeen, '旧配置 (テーブル上部中央の絶対配置チップ) では最上点スロットと重なるケースがあることを幾何計算で再現した');
      ok(allInside, '人数3〜8人・複数サイズで全スロット矩形がテーブル箱内に収まる (新配置では重なる表示要素がテーブル内に無い)');
    }

    let artChecked = false, selEffectSeen = false, spotlightArtSeen = false, uiSpamDone = false;
    let strayDone = false, roomErrSeenInGame = false, historyChecked = false, rulesGameDone = false;
    let eventTitleChecked = false, splashSeen = false;
    const t0 = Date.now();
    let winner = null;
    while (Date.now() - t0 < 150000) {
      winner = doc.querySelector('#actionArea .resultbox .winner');
      if (winner) break;
      if (doc.querySelector('#eventSplash')) splashSeen = true;
      const titleEl2 = doc.querySelector('#eventTitle');
      if (titleEl2 && titleEl2.textContent.includes('今回の事件:') && !titleEl2.textContent.includes('考え中')) eventTitleChecked = true;
      if (doc.querySelector('#gameError').textContent.includes('部屋が見つかりません')) roomErrSeenInGame = true;
      if (!strayDone && doc.querySelectorAll('#myHand .gcard').length >= 1) {
        strayDone = true;
        const saved = dom.window.eval('JSON.stringify(session)');
        dom.window.eval(`session = { code: 'ZZZZ', token: 'stale-token' }; connect();`);
        await sleep(1100);
        ok(!doc.querySelector('#gameError').textContent.includes('部屋が見つかりません'), '試合中に古い部屋への再接続エラーがゲーム画面に出ない');
        dom.window.eval(`session = ${saved}; connect();`);
        await sleep(700);
        ok(!doc.querySelector('#gameError').textContent.includes('部屋が見つかりません'), '正常な再接続の後もゲーム画面にエラーが残っていない');
        continue;
      }
      if (!rulesGameDone && doc.querySelectorAll('#myHand .gcard').length >= 1) {
        rulesGameDone = true;
        doc.querySelector('#btnRules').click();
        ok(!!doc.querySelector('#rulesRoot .rules-modal'), 'ゲーム中でもルールボタンでモーダルが開く');
        doc.querySelector('#btnRulesClose').click();
        ok(!doc.querySelector('#rulesRoot .rules-modal') && doc.querySelectorAll('#myHand .gcard').length >= 1,
          'ゲーム中にルールを開閉しても手札表示がそのまま残り、操作が継続できる');
        continue;
      }
      if (doc.querySelector('#spotlightArea .gcard .art svg')) spotlightArtSeen = true;
      if (!historyChecked && doc.querySelector('#historyList .hitem .cardchip')) {
        historyChecked = true;
        const h = doc.querySelector('#historyList .hitem');
        ok(!!h.querySelector('.hplayer') && !!h.querySelector('.cardchip') && !!h.querySelector('.htext'), 'プレイ履歴が「プレイヤー名+カード名チップ+結果」の構造化カードになっている');
      }
      const ack = doc.querySelector('#btnAck');
      if (ack) { ack.click(); await sleep(150); continue; }
      const evSet = doc.querySelector('#btnEventSet');
      if (evSet) {
        // 自分が第一発見者の場合の事件名入力フェーズ: 入力して決定する
        const inp = doc.querySelector('#eventNameInput');
        if (inp && !inp.value) inp.value = 'DOMテスト連続事件';
        evSet.click(); await sleep(250); continue;
      }
      const handCards = [...doc.querySelectorAll('#myHand .gcard')];
      if (handCards.length && !artChecked) {
        artChecked = true;
        ok(handCards.every(c => c.querySelector('.art svg')), '手札カード全てにイラスト (SVG) が入っている');
        ok(handCards.every(c => c.querySelector('.nm') && c.querySelector('.effchip')), 'カード面に種類名と効果チップがある');
      }
      const confirmBtn = doc.querySelector('#btnConfirm');
      if (confirmBtn) {
        if (!uiSpamDone) {
          uiSpamDone = true;
          console.log('== UI切り替え連打テスト (パパヨーの連打バグ回帰) ==');
          const before = dom.window.eval('selectedCardId');
          ok(before != null, '連打前にカードが選択されている');
          const modeBtn = doc.querySelector('#uiModeToggle');
          for (let i = 0; i < 20; i++) modeBtn.click();
          ok(dom.window.eval('selectedCardId') === before, 'UIトグル20回連打後も選択中のカードが保持されている');
          ok(!!doc.querySelector('#btnConfirm') && !!doc.querySelector('.sel-effect'), '連打後も確定ボタンと効果詳細がDOMに残っている');
          ok(!!doc.querySelector('#myHand .gcard.sel'), '連打後も手札の選択ハイライトが残っている');
          ok(dom.window.eval('localStorage.getItem("hannin-ui-mode")') === (doc.body.classList.contains('ui-mobile') ? 'mobile' : 'pc'),
            'UIモードが localStorage (hannin-ui-mode) に端末ローカルで保存されている');
          ok(!!doc.querySelector('#tableArea .table-slot'), '連打後もテーブルスロットが残っている');
        }
        confirmBtn.click(); await sleep(250); continue;
      }
      const handPick = doc.querySelector('#myHand .gcard.pickable');
      if (handPick) {
        handPick.click(); await sleep(200);
        const se = doc.querySelector('.sel-effect');
        if (se && se.textContent.includes('選択中')) {
          selEffectSeen = true;
          ok(se.querySelector('.sel-effect-desc').textContent.trim().length > 5, '選択中カードの効果詳細が確定ボタン付近に表示される');
        }
        continue;
      }
      const target = doc.querySelector('#actionArea [data-target]');
      if (target) { target.click(); await sleep(250); continue; }
      await sleep(250);
    }
    ok(!!winner, `クリック操作だけでゲームが決着まで到達した ${winner ? `(${winner.textContent.trim()})` : ''}`);
    ok(eventTitleChecked, '事件名がゲーム中タイトルとして常時表示された (#eventTitle)');
    ok(splashSeen, '事件名が決まった時にスプラッシュ (#eventSplash) が表示された');
    ok(doc.querySelector('#actionArea .resultbox').textContent.includes('今回の事件'), '結果画面にも事件名が表示されている');
    ok(selEffectSeen, 'カード選択時に効果詳細ボックスが表示された');
    ok(spotlightArtSeen, 'スポットライトのカードにもイラストが入っている');
    ok(historyChecked, 'プレイ履歴の構造化表示を確認した');
    const dchips = [...doc.querySelectorAll('#playersBar .dchip')];
    ok(dchips.length > 0 && dchips.every(d => /^\d+\. /.test(d.textContent.trim())), `捨て札が種類名の文字ラベル (番号付き) で表示されている (${dchips.length}枚分)`);
    ok(dchips.length > 0, '左パネルの捨て札表示がテーブルUI追加後も残っている');
    const slotCards = [...doc.querySelectorAll('#tableArea .table-slot .gcard')];
    ok(slotCards.length > 0, `出したカードがテーブル上のスロットに表示されている (${slotCards.length}スロット分)`);
    ok(slotCards.every(c => c.dataset.type), 'スロットのカードに種類 (data-type) が付いている');
    ok(!doc.body.textContent.includes('手札にありません'), '「手札にありません」エラーが出ていない');
    ok(strayDone, '試合中の再接続割り込みチェックを実施した');
    ok(!roomErrSeenInGame && !doc.querySelector('#gameError').textContent.includes('部屋が見つかりません'), '試合開始から決着まで、ゲーム画面に「部屋が見つかりません」が出ていない');
    dom.window.close();

    console.log('== いぬの公開フリップ (固定配札シナリオ) ==');
    {
      nextRig = { hands: [['dog'], ['culprit'], ['alibi']], start: 0 };
      const domC = await JSDOM.fromURL(BASE + '/', {
        resources: 'usable', runScripts: 'dangerously', pretendToBeVisual: true,
        beforeParse(window) { window.WebSocket = TestWS; },
      });
      const docC = domC.window.document;
      await waitFor(() => docC.querySelectorAll('#effectList .effrow').length === 12, 'ページCの初期描画');
      docC.querySelector('#inpName').value = 'フリップ検証';
      docC.querySelector('#btnCreate').click();
      await waitFor(() => !docC.querySelector('#screen-lobby').classList.contains('hidden'), 'ページCのロビー表示');
      docC.querySelector('#btnAddCpu').click(); docC.querySelector('#btnAddCpu').click();
      await waitFor(() => docC.querySelectorAll('#lobbyPlayers .seat').length === 3, 'ページCで3席そろう');
      docC.querySelector('#btnStart').click();
      console.log('== 事件名入力とスプラッシュ / XSSエスケープ (ページC) ==');
      await waitFor(() => docC.querySelector('#eventNameInput'), 'ページCで事件名入力欄が出る', 30000);
      ok(!!docC.querySelector('#btnEventRandom'), '事件名入力に「おまかせ」ボタンがある');
      const xssName = '<b>太字</b>連続事件';
      docC.querySelector('#eventNameInput').value = xssName;
      docC.querySelector('#btnEventSet').click();
      const splash = await waitFor(() => docC.querySelector('#eventSplash'), '事件名スプラッシュが出る', 30000);
      ok(!!splash, '事件名が決まるとスプラッシュが大きく表示される');
      const stEl = docC.querySelector('#splashTitle');
      ok(!!stEl && stEl.textContent === xssName, 'スプラッシュの事件名が入力した文字列そのままで表示される');
      ok(!!stEl && stEl.children.length === 0 && !docC.querySelector('#eventSplash b'), '事件名のHTMLは実行されず文字列として表示される (XSSエスケープ)');
      await waitFor(() => docC.querySelector('#eventTitle').textContent.includes(xssName), '事件タイトルが常時表示される', 30000);
      ok(docC.querySelector('#eventTitle').textContent.includes('今回の事件'), '事件名がゲーム中タイトルとして常時表示されている');
      docC.querySelector('#eventSplash').click(); // クリックでも閉じられる
      ok(!docC.querySelector('#eventSplash'), 'スプラッシュはクリックで閉じられる');
      await waitFor(() => docC.querySelector('#myHand .gcard.pickable'), 'ページCでいぬが出せる手番', 30000);
      docC.querySelector('#myHand .gcard.pickable').click();
      await waitFor(() => docC.querySelector('#btnConfirm'), 'ページCで確定ボタンが出る');
      docC.querySelector('#btnConfirm').click();
      await waitFor(() => docC.querySelector('#actionArea [data-target]'), 'ページCで対象選択が出る', 30000);
      docC.querySelector('#actionArea [data-target]').click(); // 最初の対象 = 犯人持ちのCPU
      const flip = await waitFor(() => docC.querySelector('#spotlightArea .flip-card'), 'いぬの公開カードがフリップ要素で出る', 30000);
      ok(!!flip, 'いぬで引いたカードが .flip-card (めくる演出) で公開された');
      ok(flip.classList.contains('anim') || flip.classList.contains('settled'), 'フリップ要素に anim/settled クラスが付いている');
      const front = flip.querySelector('.flip-face.front .gcard');
      ok(!!front && front.dataset.type === 'culprit', `公開された面が犯人カードになっている (${front ? front.dataset.type : 'なし'})`);
      ok(!!flip.querySelector('.flip-face.back'), 'フリップ要素に裏面 (.flip-face.back) がある');
      await waitFor(() => docC.querySelector('#actionArea .resultbox .winner'), 'ページCでも決着する', 30000);
      ok(true, 'フリップ公開のあとゲームが決着まで進んだ');
      ok(docC.querySelector('#actionArea .resultbox').textContent.includes('<b>太字</b>連続事件'), '結果画面にも事件名が表示される');
      ok(!docC.querySelector('#actionArea .resultbox b'), '結果画面でも事件名のHTMLは実行されていない');
      domC.window.close();
    }

    console.log('== 目撃者の閲覧表示: 4枚でも横スクロールで全部見られる (固定配札シナリオ) ==');
    {
      const fs = require('fs');
      const cssText = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
      ok(/\.secret-cards\s*\{[^}]*overflow-x\s*:\s*auto/.test(cssText), 'スタイルシートで .secret-cards に overflow-x: auto が指定されている');
      nextRig = { hands: [['witness'], ['culprit', 'alibi', 'dog', 'detective'], ['citizen']], start: 0 };
      const domD = await JSDOM.fromURL(BASE + '/', {
        resources: 'usable', runScripts: 'dangerously', pretendToBeVisual: true,
        beforeParse(window) { window.WebSocket = TestWS; },
      });
      const docD = domD.window.document;
      await waitFor(() => docD.querySelectorAll('#effectList .effrow').length === 12, 'ページDの初期描画');
      docD.querySelector('#inpName').value = '目撃者検証';
      docD.querySelector('#btnCreate').click();
      await waitFor(() => !docD.querySelector('#screen-lobby').classList.contains('hidden'), 'ページDのロビー表示');
      docD.querySelector('#btnAddCpu').click(); docD.querySelector('#btnAddCpu').click();
      await waitFor(() => docD.querySelectorAll('#lobbyPlayers .seat').length === 3, 'ページDで3席そろう');
      docD.querySelector('#btnStart').click();
      // 事件名フェーズ (自分が第一発見者役): 入力して決定し、スプラッシュを閉じる
      await waitFor(() => docD.querySelector('#eventNameInput'), 'ページDで事件名入力欄が出る', 30000);
      docD.querySelector('#eventNameInput').value = '目撃者検証事件';
      docD.querySelector('#btnEventSet').click();
      await waitFor(() => docD.querySelector('#eventSplash'), 'ページDでスプラッシュが出る', 30000);
      docD.querySelector('#eventSplash').click();
      await waitFor(() => docD.querySelector('#myHand .gcard.pickable'), 'ページDで目撃者が出せる手番', 30000);
      docD.querySelector('#myHand .gcard.pickable').click();
      await waitFor(() => docD.querySelector('#btnConfirm'), 'ページDで確定ボタンが出る');
      docD.querySelector('#btnConfirm').click();
      await waitFor(() => docD.querySelectorAll('#actionArea [data-target]').length >= 2, 'ページDで対象選択が出る', 30000);
      docD.querySelectorAll('#actionArea [data-target]')[0].click(); // 最初の対象 = 4枚持ちのCPU
      await waitFor(() => docD.querySelector('#btnAck'), 'ページDで目撃者の秘密モーダルが出る', 30000);
      const sc = docD.querySelector('.secret-cards');
      ok(!!sc, '目撃者モーダルに横スクロール用コンテナ (.secret-cards) がある');
      ok(!!sc && sc.querySelectorAll('.gcard').length === 4, `相手の手札4枚が全てコンテナ内に描画されている (${sc ? sc.querySelectorAll('.gcard').length : 0}枚)`);
      ok(!!sc && domD.window.getComputedStyle(sc).overflowX === 'auto', `コンテナの computed style が overflow-x: auto になっている (${sc ? domD.window.getComputedStyle(sc).overflowX : 'なし'})`);
      ok(!!docD.querySelector('.secret-cards .gcard') && !!docD.querySelector('.scroll-hint'), 'スクロールできることが分かるヒント表示がある');
      docD.querySelector('#btnAck').click();
      ok(true, '目撃者モーダルを確認ボタンで閉じられた');
      domD.window.close();
    }

    console.log('== カード枚数カスタマイズUI: 非ホストは読み取り専用 (ページE/F) ==');
    {
      const domE = await JSDOM.fromURL(BASE + '/', {
        resources: 'usable', runScripts: 'dangerously', pretendToBeVisual: true,
        beforeParse(window) { window.WebSocket = TestWS; },
      });
      const docE = domE.window.document;
      await waitFor(() => docE.querySelectorAll('#effectList .effrow').length === 12, 'ページEの初期描画');
      docE.querySelector('#inpName').value = 'ホストE';
      docE.querySelector('#btnCreate').click();
      await waitFor(() => !docE.querySelector('#screen-lobby').classList.contains('hidden'), 'ページEのロビー表示');
      ok(docE.querySelectorAll('#deckConfig [data-dc-inc]').length === 10, `ホストには変更可能な10種類分のステッパーがある (${docE.querySelectorAll('#deckConfig [data-dc-inc]').length})`);
      const codeE = docE.querySelector('#lobbyCode').textContent.trim();
      const domF = await JSDOM.fromURL(BASE + '/', {
        resources: 'usable', runScripts: 'dangerously', pretendToBeVisual: true,
        beforeParse(window) { window.WebSocket = TestWS; },
      });
      const docF = domF.window.document;
      await waitFor(() => docF.querySelectorAll('#effectList .effrow').length === 12, 'ページFの初期描画');
      docF.querySelector('#inpName').value = 'ゲストF';
      docF.querySelector('#inpCode').value = codeE;
      docF.querySelector('#btnJoin').click();
      await waitFor(() => !docF.querySelector('#screen-lobby').classList.contains('hidden'), 'ページFのロビー表示', 30000);
      ok(!!docF.querySelector('#deckConfig'), 'ゲストにもカード枚数設定が見える');
      ok(docF.querySelectorAll('#deckConfig [data-dc-inc]').length === 0 && docF.querySelectorAll('#deckConfig [data-dc-dec]').length === 0,
        'ゲストにはステッパーが表示されず操作できない (読み取り専用)');
      ok(!docF.querySelector('#btnResetCounts'), 'ゲストには「デフォルトに戻す」ボタンも表示されない');
      ok(!!docF.querySelector('#deckTotal') && docF.querySelector('#deckTotal').textContent.includes('32枚'),
        'ゲストにも合計枚数が読み取り専用で見える');
      // ホストが変えるとゲスト側の表示にも反映される
      docE.querySelector('[data-dc-inc="rumor"]').click();
      await waitFor(() => docF.querySelector('[data-dc-value="rumor"]').textContent.includes('5枚'), 'ゲスト側に変更が反映される', 30000);
      ok(true, 'ホストの変更が参加者全員の表示に配信される');
      domE.window.close(); domF.window.close();
    }
  } finally {
    server.kill();
  }
  console.log(failures === 0 ? '\nDOM TESTS PASSED' : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch(e => { console.error(e); process.exit(1); });
