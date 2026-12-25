import assert from 'node:assert/strict';
import test from 'node:test';
import { appendMove, createGame, editSetup, handicapSetup, judgeEnd, replay, resign, toGtp, undo, validateGame } from '../mini-apps/katago-go/public/modules/core.js';
import { exportSgf, importSgf } from '../mini-apps/katago-go/public/modules/sgf.js';
import { Engine } from '../mini-apps/katago-go/src/engine.js';
import { createServer } from '../mini-apps/katago-go/src/server.js';
import { once } from 'node:events';

test('9、13、19 路的讓子棋局由白先，棋譜保存讓子與起始落點', () => {
  for (const size of [9, 13, 19]) {
    for (const handicap of [2, 3, 4, 5, 6, 7, 8, 9]) {
      const game = createGame({ size, handicap, mode: 'pvp', komi: 0.5 });
      const state = replay(game);
      assert.equal(state.turn, 'W');
      assert.equal(state.number, 0);
      assert.equal(state.board.filter(stone => stone === 'B').length, handicap);
      assert.equal(state.board[(size * size - 1) / 2] === 'B', handicap >= 5 && handicap % 2 === 1);
      const withMove = appendMove(game, (size * size - 1) / 2 - 1);
      const parsed = importSgf(exportSgf(withMove));
      assert.equal(parsed.handicap, handicap);
      assert.deepEqual(parsed.setup, game.setup);
      assert.deepEqual(parsed.moves, withMove.moves);
      assert.equal(parsed.first, 'W');
    }
  }
  assert.deepEqual(handicapSetup(19, 2).map(([, point]) => toGtp(point, 19)).sort(), ['D4', 'Q16']);
  assert.throws(() => createGame({ handicap: 1 }), /讓子數/);
  assert.doesNotThrow(() => validateGame(createGame()));
});

test('雙人對戰可輪流落子、單手撤銷及由當前方認輸', async () => {
  const start = createGame({ size: 9, mode: 'pvp', handicap: 2 });
  const first = appendMove(start, 40);
  const second = appendMove(first, 41);
  assert.deepEqual(second.moves, [['W', 40], ['B', 41]]);
  assert.deepEqual(undo(second, false).moves, first.moves);
  assert.deepEqual(undo(first, false).setup, start.setup);
  assert.equal(resign(second, replay(second).turn).result, 'B+R');
  const scoring = appendMove(appendMove(second, null), null);
  assert.equal(scoring.status, 'scoring');
  const engine = new Engine();
  await assert.rejects(engine.analyze({ game: second, kind: 'opponent' }), /不使用 AI/);
});

test('擺譜可改起始棋子、指定白先、交替記譜並相容原棋譜格式', () => {
  const start = createGame({ size: 9, mode: 'study', first: 'W' });
  const black = editSetup(start, 'B', 0);
  const white = editSetup(black, 'W', 1);
  const removed = editSetup(white, 'erase', 0);
  assert.deepEqual(removed.setup, [['W', 1]]);
  assert.deepEqual(start.setup, []);
  const withMoves = appendMove(appendMove(removed, 40), 41);
  assert.deepEqual(withMoves.moves, [['W', 40], ['B', 41]]);
  assert.throws(() => editSetup(withMoves, 'B', 0), /開始記譜前/);
  assert.deepEqual(validateGame(JSON.parse(JSON.stringify(withMoves))).moves, withMoves.moves);
  const parsed = importSgf(exportSgf(withMoves));
  assert.deepEqual(parsed.setup, removed.setup);
  assert.deepEqual(parsed.moves, withMoves.moves);
});

function endgame({dame=false, yose=false, unmarkedDead=false}={}) {
  const eyes = new Set([10, 28, 15, 33]);
  if (dame||yose) eyes.add(48);
  if (yose) eyes.add(47);
  if (unmarkedDead) eyes.add(55);
  const setup = [];
  for (let p=0;p<81;p++) {
    if (eyes.has(p)) continue;
    setup.push([p%9<4 && !(unmarkedDead && p===46) ? 'B' : 'W',p]);
  }
  return createGame({size:9,komi:0.5,mode:'pvp',setup});
}
const bothPass = game => appendMove(appendMove(game,null),null);

test('官子已收完時可直接判定，沿用中國式面積和貼目並保留原棋譜', () => {
  const game = endgame();
  const verdict = judgeEnd(game);
  assert.deepEqual(verdict.remaining, []);
  assert.equal(verdict.uncertain, false);
  assert.deepEqual(verdict.totals,{black:36,white:45.5,neutral:0,result:'W+9.5'});
  assert.equal(verdict.finished.status,'finished');
  assert.deepEqual(verdict.finished.moves,game.moves);
  assert.equal(validateGame(verdict.finished).result,'W+9.5');
  assert.equal(game.status,'playing');
  assert.equal(judgeEnd(bothPass(game)).finished.result,'W+9.5');
});

test('兩側活棋之間的中立空點不計分，亦不阻擋直接判定', () => {
  const verdict=judgeEnd(endgame({dame:true}));
  assert.deepEqual(verdict.remaining,[]);
  assert.deepEqual(verdict.totals,{black:35,white:45.5,neutral:1,result:'W+10.5'});
  assert.equal(verdict.finished.result,'W+10.5');
});

test('真正可影響地盤的官子依然提醒，並可返回對局補下', () => {
  const game=bothPass(endgame({yose:true}));
  const verdict=judgeEnd(game,{confirmUncertain:true});
  assert.deepEqual(verdict.remaining.map(p=>toGtp(p,9)),['C4']);
  assert.equal(verdict.finished,null);
  const continued=undo(undo(game,false),false);
  assert.equal(continued.status,'playing');
  assert.deepEqual(continued.setup,game.setup);
  assert.ok(judgeEnd(appendMove(continued,48)).finished);
  assert.equal(judgeEnd(createGame({size:9})).finished,null);
});

test('被無條件活棋封住且無法做眼的殘子自動排除，保存終局死子標記', () => {
  const game=endgame({dame:true,unmarkedDead:true});
  const verdict=judgeEnd(game);
  assert.deepEqual(verdict.automaticDead,[46]);
  assert.deepEqual(verdict.remaining,[]);
  assert.equal(verdict.finished.result,'W+10.5');
  assert.deepEqual(validateGame(verdict.finished).dead,[46]);
  assert.deepEqual(game.dead,[]);
  assert.deepEqual(judgeEnd({...game,dead:[46]}).automaticDead,[]);
  assert.equal(judgeEnd(bothPass(game)).finished.result,'W+10.5');
});

test('開放盤面死活未明時不猜測死子或提前結算', () => {
  const open=createGame({size:9,setup:[['B',0],['W',40]]});
  const game=bothPass(open);
  const verdict=judgeEnd(game);
  assert.equal(verdict.uncertain,true);
  assert.equal(verdict.finished,null);
  assert.deepEqual(verdict.automaticDead,[]);
  assert.ok(judgeEnd(game,{confirmUncertain:true}).finished);
  assert.equal(judgeEnd(open,{confirmUncertain:true}).finished,null);
});

test('獨立圍棋服務同源檢查拒絕無來源及跨站寫入和分析', async t => {
  let writes = 0, analyses = 0;
  const { server } = createServer({
    store: { load: async () => ({ games: [] }), save: async data => { writes++; return data; } },
    engine: { status: () => ({ ready: true }), analyze: async () => { analyses++; return { ok: true }; }, close() {} }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  for (const [path, method] of [['library', 'PUT'], ['analyze', 'POST']]) {
    for (const headers of [
      {}, { Origin: 'https://example.test' }, { Origin: origin.replace('http:', 'https:') },
      { Origin: origin, 'Sec-Fetch-Site': 'cross-site' }, { Origin: origin, 'Sec-Fetch-Site': 'same-site' }
    ]) {
      const denied = await fetch(origin + '/api/katago-go/' + path, {
        method, headers: { 'Content-Type': 'application/json', ...headers }, body: '{}'
      });
      assert.equal(denied.status, 403);
    }
  }
  assert.equal(writes + analyses, 0);
  for (const [path, method] of [['library', 'PUT'], ['analyze', 'POST']]) {
    const allowed = await fetch(origin + '/api/katago-go/' + path, {
      method, headers: { 'Content-Type': 'application/json', Origin: origin, 'Sec-Fetch-Site': 'same-origin' }, body: '{}'
    });
    assert.equal(allowed.status, 200);
  }
  assert.equal(writes, 1);
  assert.equal(analyses, 1);
  assert.equal((await fetch(origin + '/api/katago-go/library')).status, 200);
  assert.equal((await fetch(origin + '/api/katago-go/status')).status, 200);
});
