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
   テスト高速化のため、create メッセージにだけ fast:true を差し込む WebSocket ラッパを使う。 */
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

  class TestWS extends WS {
    send(data) {
      try { const o = JSON.parse(data); if (o && o.type === 'create') { o.fast = true; data = JSON.stringify(o); } } catch {}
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

    console.log('== 本当に部屋が無いセッション (正規のエラー経路) ==');
    {
      const domB = await JSDOM.fromURL(BASE + '/', {
        resources: 'usable', runScripts: 'dangerously', pretendToBeVisual: true,
        beforeParse(window) { window.WebSocket = TestWS; },
      });
      const docB = domB.window.document;
      await waitFor(() => { try { return domB.window.eval('ws && ws.readyState') === 1; } catch { return false; } }, 'ページBのWebSocket接続');
      domB.window.eval(`session = { code: 'ZZZZ', token: 'stale-token' }; localStorage.setItem('hannin-session', JSON.stringify(session)); connect();`);
      await waitFor(() => docB.querySelector('#homeError').textContent.includes('部屋が見つかりません'), 'ページBでトップにエラー表示');
      ok(!docB.querySelector('#screen-home').classList.contains('hidden'), '部屋が無い場合はトップ画面に留まる');
      ok(domB.window.eval('localStorage.getItem("hannin-session")') === null, '存在しない部屋のセッションは破棄される');
      domB.window.close();
    }

    console.log('== 実DOMクリックで通しプレイ ==');
    doc.querySelector('#inpName').value = 'DOMテスト';
    doc.querySelector('#btnCreate').click();
    await waitFor(() => !doc.querySelector('#screen-lobby').classList.contains('hidden'), 'ロビー表示');
    doc.querySelector('#btnAddCpu').click(); doc.querySelector('#btnAddCpu').click(); doc.querySelector('#btnAddCpu').click();
    await waitFor(() => doc.querySelectorAll('#lobbyPlayers .seat').length === 4, '4席そろう');
    doc.querySelector('#btnStart').click();
    await waitFor(() => doc.querySelectorAll('#myHand .gcard').length >= 1, '手札が配られる');
    ok(!!doc.querySelector('.myhand-bar'), '自分の手札の下部固定バー (.myhand-bar) がある');

    let artChecked = false, selEffectSeen = false, spotlightArtSeen = false;
    let strayDone = false, roomErrSeenInGame = false, historyChecked = false;
    const t0 = Date.now();
    let winner = null;
    while (Date.now() - t0 < 150000) {
      winner = doc.querySelector('#actionArea .resultbox .winner');
      if (winner) break;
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
      if (doc.querySelector('#spotlightArea .gcard .art svg')) spotlightArtSeen = true;
      if (!historyChecked && doc.querySelector('#historyList .hitem .cardchip')) {
        historyChecked = true;
        const h = doc.querySelector('#historyList .hitem');
        ok(!!h.querySelector('.hplayer') && !!h.querySelector('.cardchip') && !!h.querySelector('.htext'), 'プレイ履歴が「プレイヤー名+カード名チップ+結果」の構造化カードになっている');
      }
      const ack = doc.querySelector('#btnAck');
      if (ack) { ack.click(); await sleep(150); continue; }
      const handCards = [...doc.querySelectorAll('#myHand .gcard')];
      if (handCards.length && !artChecked) {
        artChecked = true;
        ok(handCards.every(c => c.querySelector('.art svg')), '手札カード全てにイラスト (SVG) が入っている');
        ok(handCards.every(c => c.querySelector('.nm') && c.querySelector('.effchip')), 'カード面に種類名と効果チップがある');
      }
      const confirmBtn = doc.querySelector('#btnConfirm');
      if (confirmBtn) { confirmBtn.click(); await sleep(250); continue; }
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
    ok(selEffectSeen, 'カード選択時に効果詳細ボックスが表示された');
    ok(spotlightArtSeen, 'スポットライトのカードにもイラストが入っている');
    ok(historyChecked, 'プレイ履歴の構造化表示を確認した');
    const dchips = [...doc.querySelectorAll('#playersBar .dchip')];
    ok(dchips.length > 0 && dchips.every(d => /^\d+\. /.test(d.textContent.trim())), `捨て札が種類名の文字ラベル (番号付き) で表示されている (${dchips.length}枚分)`);
    ok(!doc.body.textContent.includes('手札にありません'), '「手札にありません」エラーが出ていない');
    ok(strayDone, '試合中の再接続割り込みチェックを実施した');
    ok(!roomErrSeenInGame && !doc.querySelector('#gameError').textContent.includes('部屋が見つかりません'), '試合開始から決着まで、ゲーム画面に「部屋が見つかりません」が出ていない');
    dom.window.close();
  } finally {
    server.kill();
  }
  console.log(failures === 0 ? '\nDOM TESTS PASSED' : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch(e => { console.error(e); process.exit(1); });
