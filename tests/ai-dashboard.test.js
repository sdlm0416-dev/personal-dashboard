import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dashboardServer, listen } from '../src/server.js';
import { createCodexSync } from '../src/codex-sync.js';
import { CodexQueryError } from '../src/codex-rpc.js';

const threadId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), 'AI dashboard '));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test('離線交接只接收固定合成待辦，失敗後可重試並回查原待辦', async t => {
  const dataDir = await directory(t);
  const connect = () => assert.fail('離線交接不可呼叫 Codex');
  const start = () => listen(dashboardServer({ dataDir, geminiKey: '', codexConnect: connect }), 0);
  let server = await start();
  const stop = () => new Promise(resolve => server.close(resolve));
  t.after(stop);
  const dashboard = '/api/ai-dashboard';
  const simulator = dashboard + '/handoff-demo';
  async function request(path, body, status = 200, origin) {
    const base = 'http://127.0.0.1:' + server.address().port;
    const response = await fetch(base + path, body ? {
      method: 'POST', headers: { Origin: origin ?? base, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    } : undefined);
    assert.equal(response.status, status);
    return response.json();
  }
  const official = { action: 'task.save', id: '', name: '既有待辦', project: '', tool: 'chatgpt',
    link: 'https://example.test/original', threadId: '', turnId: '' };
  const { dashboard: before } = await request(dashboard, official);
  const existing = before.tasks[0];
  const create = { action: 'handoff.demo.create', tool: 'chatgpt' };
  await request(dashboard, { ...create, tool: 'codex' }, 400);
  await request(dashboard, { ...create, name: '不允許任意輸入' }, 400);
  const { taskId } = await request(dashboard, create);
  assert.equal((await request(dashboard, create)).taskId, taskId);
  const claude = await request(dashboard, { ...create, tool: 'claude' });
  assert.notEqual(claude.taskId, taskId);
  const taskPath = simulator + '?task=' + taskId;
  const execute = { action: 'handoff.demo.run', id: taskId, outcome: 'failed' };
  await request(simulator + '?task=' + existing.id, null, 404);
  await request(simulator, { ...execute, id: existing.id }, 404);
  await request(simulator, { ...execute, account: 'unexpected' }, 400);
  await request(simulator, { ...execute, outcome: 'unknown' }, 400);
  await request(simulator, execute, 403, 'https://example.test');
  await request(simulator, { action: 'sync.enable', enabled: true }, 400);
  await request(dashboard, { ...official, id: taskId }, 400);
  assert.equal((await request(taskPath)).status, 'ready');
  assert.deepEqual(await request(simulator, execute), {
    id: taskId, name: '合成交接：列出三種紙船', tool: 'chatgpt', status: 'failed'
  });
  assert.equal((await request(taskPath)).status, 'failed');
  assert.equal((await request(simulator, { ...execute, outcome: 'done' })).status, 'done');
  assert.equal((await request(simulator, execute)).status, 'done');
  await stop();
  server = await start();
  const after = await request(dashboard);
  assert.deepEqual(after.tasks.find(task => task.id === existing.id), existing);
  assert.equal(after.syncEnabled, false);
  const carried = after.tasks.find(task => task.id === taskId);
  assert.equal(carried.status, 'todo');
  assert.equal(carried.link, '');
  assert.equal((await request(taskPath)).status, 'done');
  assert.equal((await request(simulator + '?task=' + claude.taskId)).status, 'ready');
});

test('AI 儀表板的工具、專案、四種狀態、來源及新舊備份可保存並重啟讀取', async t => {
  const dataDir = await directory(t);
  const clock = () => new Date(2026, 11, 1, 10);
  const start = () => listen(dashboardServer({ dataDir, clock }), 0);
  let server = await start();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = () => 'http://127.0.0.1:' + server.address().port;
  const request = (path, init) => fetch(origin() + path, init);
  const post = (path, body, headers = {}) => request(path, {
    method: 'POST', headers: { Origin: origin(), 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
  });
  const path = '/api/ai-dashboard';
  const action = async body => {
    const response = await post(path, body);
    const json = await response.json();
    assert.equal(response.status, 200, json.error);
    return json;
  };
  const backup = async () => (await request('/api/backup')).json();
  const old = await backup();
  old.events = [{ id: threadId, name: '舊版活動', category: '工作', notes: '', date: '2026-12-01', start: '09:00', end: '09:30' }];
  const restore = data => post('/api/restore', data, { 'X-Dashboard-Date': '2026-12-01' });
  assert.equal((await restore(old)).status, 200);
  const blank = await (await request(path)).json();
  assert.deepEqual(blank, {
    projects: [], tasks: [], slots: ['chatgpt', 'notion', 'drive', 'claude', 'codex', null, null], syncEnabled: false
  });
  assert.equal(await (await post(path + '/sync', {})).json(), null);
  for (const [file, mime] of [['forge-background.jpg', 'image/jpeg'], ['forge-parchment.png', 'image/png']]) {
    const response = await request('/' + file);
    assert.equal(response.headers.get('content-type'), mime);
    assert.ok((await response.arrayBuffer()).byteLength > 100_000);
  }
  assert.equal((await post(path + '/sync', {}, { Origin: 'https://elsewhere.example' })).status, 403);
  assert.equal((await request('/codex-display-cache.json')).status, 404);
  const a = await action({ action: 'project.save', id: '', name: '測試甲' });
  const b = await action({ action: 'project.save', id: '', name: '測試乙' });
  await action({ action: 'project.save', id: a.projectId, name: '測試甲改名' });
  await action({ action: 'project.save', id: b.projectId, name: '測試乙改名' });
  const linked = { action: 'task.save', id: '', name: '相關待辦', project: a.projectId, tool: 'codex',
    link: 'codex://threads/' + threadId, threadId, turnId: 'turn-1' };
  const first = await action(linked);
  const taskId = first.dashboard.tasks[0].id;
  await action({ ...linked, id: taskId, project: b.projectId });
  await action({ ...linked, name: '未歸類待辦', project: '', tool: 'claude', threadId: '', turnId: '', link: 'https://example.test/' });
  for (const status of ['working', 'review', 'done', 'todo', 'review']) {
    const { dashboard } = await action({ action: 'task.status', id: taskId, status });
    assert.equal(dashboard.tasks.find(task => task.id === taskId).status, status);
  }
  await action({ action: 'shortcut.save', index: 0, slot: 'codex' });
  await action({ action: 'shortcut.save', index: 5, slot: 'codex' });
  await action({ action: 'shortcut.save', index: 0, slot: { name: '自訂', url: 'https://example.test/' } });
  await action({ action: 'shortcut.save', index: 2, slot: null });
  assert.equal((await post(path, { action: 'shortcut.save', index: 1, slot: { name: '測試', url: 'javascript:alert(1)' } })).status, 400);
  assert.equal((await post(path, { ...linked, link: 'https://user:pass@example.test' })).status, 400);
  const current = await backup();
  assert.deepEqual(current.aiDashboard.slots, [{ name: '自訂', url: 'https://example.test/' }, 'notion', null, 'claude', 'chatgpt', 'codex', null]);
  assert.deepEqual(current.events, old.events);
  assert.equal((await restore({ ...current, aiDashboard: { ...current.aiDashboard, slots: Array(7).fill('codex') } })).status, 400);
  await new Promise(resolve => server.close(resolve));
  server = await start();
  assert.deepEqual(await (await request(path)).json(), current.aiDashboard);
  assert.equal((await restore(old)).status, 200);
  assert.deepEqual(await (await request(path)).json(), blank);
  assert.equal((await restore(current)).status, 200);
  assert.deepEqual(await (await request(path)).json(), current.aiDashboard);
});

function fakeCodex() {
  const requests = [];
  const state = { account: 'a', failure: null, usageFailure: null, rateFailure: null, noData: false,
    runtime: 'active', flags: [], turn: 'completed', threadFailure: null, connections: 0 };
  const connect = async query => {
    state.connections++;
    if (state.failure) throw new CodexQueryError(state.failure);
    return query(async (method, params) => {
      requests.push({ method, params });
      switch (method) {
        case 'account/read':
          return { account: state.account ? { type: 'chatgpt', email: state.account + '@test.invalid' } : null };
        case 'account/usage/read':
          if (state.usageFailure) throw new CodexQueryError(state.usageFailure);
          return { dailyUsageBuckets: state.noData ? null : [
            { startDate: '2026-12-01', tokens: 100 }, { startDate: '2026-11-30', tokens: 0 }, { startDate: '2026-11-29', tokens: null }
          ], ignored: 'RAW_RESPONSE' };
        case 'account/rateLimits/read':
          if (state.rateFailure) throw new CodexQueryError(state.rateFailure);
          return { rateLimits: state.noData ? null : { limitId: 'codex', primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1796100000 },
            secondary: { usedPercent: null, windowDurationMins: 10080, resetsAt: null }, credits: { ignored: 'RAW_RESPONSE' } } };
        case 'thread/read':
          if (state.threadFailure) throw new CodexQueryError(state.threadFailure);
          return { thread: { status: { type: state.runtime, activeFlags: state.flags }, preview: 'CHAT_CONTENT' } };
        case 'thread/turns/list':
          assert.equal(params.itemsView, 'notLoaded');
          return { data: [{ id: 'turn-1', status: state.turn }] };
        default: throw new Error(method);
      }
    });
  };
  return { state, requests, connect };
}

test('Codex 狀態、查詢間隔、失敗保留資料、恢復、缺值及帳戶分隔', async t => {
  const dataDir = await directory(t);
  const { state, requests, connect } = fakeCodex();
  let timestamp = Date.UTC(2026, 11, 1);
  const clock = () => new Date(timestamp);
  const service = () => createCodexSync({ dataDir, clock, connect });
  let sync = service();
  const task = { id: 'task', threadId, turnId: '', status: 'review' };
  const board = { syncEnabled: true, tasks: [task] };
  const step = async (minutes = 1) => {
    timestamp += minutes * 60_000;
    return sync.poll(board);
  };
  assert.equal(await sync.poll({ ...board, syncEnabled: false }), null);
  const [running, same] = await Promise.all([step(), sync.poll(board)]);
  assert.deepEqual(running, same);
  assert.equal(state.connections, 1);
  assert.equal(running.signals.task.status, 'running');
  assert.deepEqual(running.usage.rows.map(row => row.tokens), [100, 0, null]);
  assert.deepEqual(running.rates[0].rows[0], { bucket: 'codex', slot: 'primary', minutes: 300, percent: 42, resetsAt: 1796100000 });
  assert.equal(running.rates[0].rows[1].resetsAt, null);
  await step(0.5);
  assert.equal(state.connections, 1);
  state.flags = ['waitingOnApproval'];
  assert.equal((await step(0.5)).signals.task.status, 'approval');
  assert.equal(requests.filter(r => r.method === 'account/usage/read').length, 1);
  state.runtime = 'notLoaded';
  const completed = await step();
  assert.equal(completed.signals.task.status, 'completed');
  assert.equal(completed.signals.task.issue, 'notLoaded');
  state.turn = 'failed';
  assert.equal((await step()).signals.task.status, 'failed');
  state.turn = 'interrupted';
  const interrupted = await step();
  assert.equal(interrupted.signals.task.status, 'failed');
  assert.equal(task.status, 'review');
  state.threadFailure = 'missing';
  state.rateFailure = 'connection';
  const missing = await step();
  assert.equal(missing.signals.task.issue, 'missing');
  assert.equal(missing.signals.task.at, interrupted.signals.task.at);
  assert.equal(missing.ratesIssue, 'connection');
  assert.equal(missing.rates.length, 1);
  state.threadFailure = 'access';
  assert.equal((await step()).signals.task.issue, 'access');
  state.failure = 'connection';
  assert.equal((await step()).lastRatesAt, running.lastRatesAt);
  state.failure = null;
  state.account = null;
  const signedOut = await step();
  assert.equal(signedOut.accountIssue, 'signedOut');
  assert.equal(signedOut.usage, null);
  assert.deepEqual(signedOut.rates, []);
  state.account = 'b';
  state.rateFailure = null;
  state.threadFailure = null;
  state.noData = true;
  const other = await step();
  assert.deepEqual(other.usage.rows, []);
  assert.deepEqual(other.rates[0].rows, []);
  state.account = 'a';
  state.noData = false;
  const restored = await step();
  assert.equal(restored.rates.length, 2);
  sync = service();
  assert.equal((await step()).rates.length, 3);
  assert.doesNotMatch(await readFile(join(dataDir, 'codex-display-cache.json'), 'utf8'), /@test\.invalid|RAW_RESPONSE|CHAT_CONTENT/);
});

test('額度最多保存 500 筆，快取目錄無法存取仍可讀取當次資料', async t => {
  const dataDir = await directory(t);
  const { state, connect } = fakeCodex();
  let time = Date.UTC(2026, 11, 1);
  const clock = () => new Date(time);
  const board = { syncEnabled: true, tasks: [] };
  const path = join(dataDir, 'codex-display-cache.json');
  const sync = createCodexSync({ dataDir, clock, connect });
  const first = await sync.poll(board);
  const data = JSON.parse(await readFile(path, 'utf8'));
  Object.values(data.accounts)[0].rates = Array(500).fill(first.rates[0]);
  await writeFile(path, JSON.stringify(data));
  time += 5 * 60_000;
  const result = await createCodexSync({ dataDir, clock, connect }).poll(board);
  assert.equal(result.rates.length, 500);
  assert.equal(result.rates[0].at, clock().toISOString());
  const brokenDir = await directory(t);
  await mkdir(join(brokenDir, 'codex-display-cache.json'));
  state.noData = false;
  const broken = await createCodexSync({ dataDir: brokenDir, clock, connect }).poll(board);
  assert.equal(broken.cacheIssue, true);
  assert.equal(broken.rates[0].rows[0].percent, 42);
});
