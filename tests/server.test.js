import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { localDate, MAX_DATA_BYTES, shiftDate } from '../src/config.js';
import { dashboardServer, listen } from '../src/server.js';
import { isDashboard, startOrReuse } from '../src/launch.js';
import { emptyData } from '../src/storage.js';
import { visibleReviews } from '../public/warehouse.js';
import { filterResources } from '../public/resources.js';
import { importSgf } from '../mini-apps/katago-go/public/modules/sgf.js';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), '本機 工作台 '));
  let time = new Date(2026, 10, 29, 23, 59);
  const clock = () => time;
  const makeServer = () => dashboardServer({ dataDir: directory, clock });
  const server = await listen(makeServer(), 0);
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const request = (path, options) => fetch(origin + path, options);
  const post = (path, body, headers = {}) => request(path, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  });
  return { directory, server, port, origin, request, post, clock, makeServer,
    setTime: value => { time = new Date(value); },
    advance: () => { time = new Date(2026, 10, 30, 0, 0); } };
}

test('啟動於本機、提供前端資源，初次開啟維持空白', async t => {
  const { request, server, directory } = await fixture(t);
  assert.equal(server.address().address, '127.0.0.1');
  for (const [path, contentType] of [
    ['/', 'text/html'], ['/styles.css', 'text/css'], ['/app.js', 'text/javascript'],
    ['/planner.js', 'text/javascript'], ['/pending.js', 'text/javascript'],
    ['/expedition.html', 'text/html'], ['/expedition/preview.js', 'text/javascript'],
    ['/expedition/preview.css', 'text/css'], ['/expedition/battle.css', 'text/css'],
    ['/expedition/battle.js', 'text/javascript'],
    ['/global-search.js', 'text/javascript'], ['/schedules.js', 'text/javascript']
  ]) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), new RegExp(contentType));
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.ok((await response.text()).length > 100);
  }
  const config = await request('/expedition/spriteConfig.json');
  assert.match(config.headers.get('content-type'), /application\/json/);
  assert.deepEqual(await config.json(), JSON.parse(await readFile(new URL('../public/expedition/spriteConfig.json', import.meta.url))));
  const scenery = await request('/expedition/scenery.webp');
  assert.equal(scenery.headers.get('content-type'), 'image/webp');
  assert.equal(Buffer.from(await scenery.arrayBuffer()).toString('ascii', 8, 12), 'WEBP');
  const state = await (await request('/api/today')).json();
  assert.deepEqual(state.tasks, []);
  assert.equal(state.growth.level, 1);
  assert.equal(state.reviews[0].rate, null);
  assert.deepEqual(await readdir(directory), []);
  const history = await (await request('/api/history')).json();
  assert.equal(history.summary, null);
});

test('工作台提供實物彈窗樣式、書冊及備用背景，參考截圖不對外提供', async t => {
  const { request } = await fixture(t);
  const root = '/guild-art/sample2-v1/dialog/';
  const css = await request('/guild-objects.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /^text\/css/);
  const objects = ['scroll', 'board', 'calendar', 'map', 'folio', 'seal', 'talk', 'bench', 'table'];
  for (const file of ['bounty.png', 'notice.png', 'book.png', 'library-book.png', 'scroll.webp', 'calendar.png',
    ...objects.map(name => 'guild-' + name + '.webp')]) {
    const response = await request(root + file);
    assert.equal(response.status, 200, file);
    assert.equal(response.headers.get('content-type').split(';')[0], file.endsWith('.webp') ? 'image/webp' : 'image/png');
    assert.ok((await response.arrayBuffer()).byteLength > 0, file);
  }
  assert.equal((await request(root + '1.png')).status, 404);
});

test('塔羅牌桌使用專屬 iframe 路徑、腳本雜湊與本機資源', async t => {
  const { request, origin } = await fixture(t);
  const path = '/mini-apps/tarot/tarot_free_table.html';
  const page = await request('/?view=tarot&from=church');
  assert.ok(page.headers.get('content-security-policy').split('; ').includes('frame-src ' + origin + path + ' ' + origin + '/guild-territory.html'));
  assert.match(await page.text(), /<iframe id="tarot-table"[^>]*data-src="\/mini-apps\/tarot\/tarot_free_table\.html"/);
  const response = await request(path);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/html/);
  const policy = response.headers.get('content-security-policy').split('; ');
  assert.ok(policy.includes("frame-ancestors 'self'"));
  assert.ok(policy.includes("default-src 'none'"));
  const content = (await response.text()).replace(/\r\n?/g, '\n');
  const [, script] = content.match(/<script>([\s\S]+?)<\/script>/);
  const hash = createHash('sha256').update(script).digest('base64');
  assert.ok(policy.includes(`script-src 'sha256-${hash}'`));
  assert.doesNotMatch(content, /<script[^>]+src=|https:\/\/cdn\.tailwindcss\.com/);
  assert.equal((await request('/mini-apps/tarot/missing.html')).status, 404);
});

test('圍棋彈窗資源由工作台提供，棋譜寫入獨立檔案', async t => {
  const { request, directory, origin } = await fixture(t);
  const page = await request('/?view=katago-go&from=expedition');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<section id="katago-go"/);
  for (const path of ['/guild-art/sample2-v1/c/go-board.png', '/mini-apps/katago-go/app.js', '/mini-apps/katago-go/styles.css']) {
    const resource = await request(path);
    assert.equal(resource.status, 200, path);
    await resource.arrayBuffer();
  }

  const libraryPath = '/api/katago-go/library';
  const response = await request(libraryPath);
  assert.equal(response.status, 200);
  const library = await response.json();
  assert.deepEqual(library.games, []);
  const sgf = await readFile(new URL('../mini-apps/katago-go/data/sample.sgf', import.meta.url), 'utf8');
  library.games.push(importSgf(sgf));
  const anonymousWrite = await request(libraryPath, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(library)
  });
  assert.equal(anonymousWrite.status, 403);
  const anonymousAnalysis = await request('/api/katago-go/analyze', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  });
  assert.equal(anonymousAnalysis.status, 403);
  const save = () => request(libraryPath, {
    method: 'PUT',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(library)
  });
  const saved = await save();
  assert.equal(saved.status, 200);
  const expected = await saved.json();
  assert.equal(expected.revision, library.revision + 1);
  assert.deepEqual(await (await request(libraryPath)).json(), expected);
  assert.deepEqual(await readdir(directory), ['katago-go']);
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'katago-go', 'library.json'), 'utf8')), expected);
  const stale = await save();
  assert.equal(stale.status, 409);
  await stale.arrayBuffer();
});

test('場景摘要只讀取既有紀錄，顯示進度及到期提醒且不補寫固定任務', async t => {
  const { request, post, directory, advance } = await fixture(t);
  const json = async response => {
    assert.equal(response.status, 200);
    return response.json();
  };
  const summary = async () => json(await request('/api/scene-summary'));
  const empty = await summary();
  assert.equal(empty.reviews.length, 7);
  assert.deepEqual(empty.tasks, []);
  assert.deepEqual(await readdir(directory), []);

  await json(await post('/api/actions', {
    action: 'recurring.create', date: empty.date, includeToday: false, content: { name: '合成固定任務' }
  }));
  await json(await post('/api/schedules', { action: 'create', name: '合成提醒', date: '2026-11-30', time: '00:00' }));
  const { projectId } = await json(await post('/api/ai-dashboard', { action: 'project.save', id: '', name: '合成專案' }));
  const { dashboard: { tasks: [task] } } = await json(await post('/api/ai-dashboard', {
    action: 'task.save', id: '', name: '合成待辦', tool: 'chatgpt', project: projectId, link: '', threadId: '', turnId: ''
  }));
  await json(await post('/api/ai-dashboard', { action: 'task.status', id: task.id, status: 'done' }));
  const main = join(directory, 'dashboard.json');
  const before = await readFile(main);
  advance();
  const snapshot = await summary();
  assert.deepEqual(snapshot.tasks, []);
  assert.deepEqual(snapshot.projects, [{ name: '合成專案', total: 1, done: 1 }]);
  assert.equal(snapshot.dueReminders, 1);
  assert.equal(snapshot.queuedCommissions, 0);
  assert.deepEqual(await readFile(main), before);

  const today = await json(await request('/api/today'));
  assert.equal(today.tasks[0].name, '合成固定任務');
  const written = await readFile(main);
  assert.equal((await summary()).tasks[0].name, '合成固定任務');
  assert.deepEqual(await readFile(main), written);
});

test('台北排程跨日到期、停用與改期，只保存設定且重啟保持同一提醒', async t => {
  const { request, post, setTime, directory, makeServer } = await fixture(t);
  const path = '/api/schedules';
  const main = join(directory, 'dashboard.json');
  const json = async response => {
    assert.equal(response.status, 200);
    return response.json();
  };
  setTime('2026-12-08T15:59:59.999Z');
  assert.deepEqual(await json(await request(path)), []);
  assert.deepEqual(await readdir(directory), []);
  const draft = { action: 'create', name: '  合成跨日提醒  ', date: '2026-12-09', time: '00:00' };
  for (const invalid of [{ name: ' ' }, { date: '2026-02-30' }, { time: '24:00' }, { date: '2026-12-08' }]) {
    assert.equal((await post(path, { ...draft, ...invalid })).status, 400);
  }
  const { id, schedules: [entry] } = await json(await post(path, draft));
  assert.deepEqual(entry, {
    id, name: '合成跨日提醒', scheduledAt: '2026-12-08T16:00:00.000Z', enabled: true, date: draft.date, time: draft.time, due: false
  });
  const beforeDue = await readFile(main);
  setTime(entry.scheduledAt);
  for (let index = 0; index < 3; index++) {
    assert.deepEqual(await json(await request(path)), [{ ...entry, due: true }]);
  }
  assert.equal((await post(path, draft)).status, 400);
  assert.deepEqual((await json(await request('/api/today'))).tasks, []);
  assert.deepEqual(await json(await request('/api/guild')), { roles: {}, commissions: [], paused: false });
  assert.deepEqual(await readFile(main), beforeDue);
  const reopened = await listen(makeServer(), 0);
  try {
    assert.deepEqual(await json(await fetch('http://127.0.0.1:' + reopened.address().port + path)), [{ ...entry, due: true }]);
    assert.deepEqual(await readFile(main), beforeDue);
  } finally {
    await new Promise(resolve => reopened.close(resolve));
  }
  const change = (action, details) => post(path, { action, id, ...details });
  const state = async (action, details) => (await json(await change(action, details))).schedules[0];
  assert.equal((await state('disable')).enabled, false);
  const beforeRejected = await readFile(main);
  assert.equal((await change('enable')).status, 400);
  assert.equal((await change('edit', { name: entry.name, date: entry.date, time: '00:00:01' })).status, 400);
  assert.deepEqual(await readFile(main), beforeRejected);
  const reenabled = await state('enable', { name: entry.name, date: entry.date, time: '00:01' });
  assert.deepEqual(reenabled, { ...entry, time: '00:01', scheduledAt: '2026-12-08T16:01:00.000Z' });
  await state('disable');
  assert.equal((await state('enable')).enabled, true);
  setTime(reenabled.scheduledAt);
  const renamed = await state('edit', { name: '到期後改名', date: entry.date, time: reenabled.time });
  assert.equal(renamed.due, true);
  assert.equal(renamed.name, '到期後改名');
  const moved = await state('edit', { name: renamed.name, date: entry.date, time: '00:02' });
  assert.equal(moved.due, false);
  assert.equal(moved.id, id);
  assert.equal((await json(await request(path))).length, 1);
});

test('排程提醒隨一般備份還原，錯誤資料或無法寫入還原前備份均保留原檔', async t => {
  const { request, post, clock, directory, setTime } = await fixture(t);
  const main = join(directory, 'dashboard.json');
  const backups = join(directory, 'backups');
  const read = async path => (await request(path)).json();
  const restore = data => post('/api/restore', data, { 'X-Dashboard-Date': localDate(clock()) });
  setTime('2026-12-08T15:50:00Z');
  const previous = await read('/api/backup');
  assert.equal(Object.hasOwn(previous, 'schedules'), false);
  for (const name of ['隔離啟用', '隔離停用']) {
    const response = await post('/api/schedules', { action: 'create', name, date: '2026-12-09', time: '00:00' });
    assert.equal(response.status, 200);
    const { id } = await response.json();
    if (name === '隔離停用') assert.equal((await post('/api/schedules', { action: 'disable', id })).status, 200);
  }
  const backup = await read('/api/backup');
  assert.deepEqual(backup.schedules.map(entry => entry.enabled), [true, false]);
  assert.ok(backup.schedules.every(entry => Object.keys(entry).sort().join('/') === 'enabled/id/name/scheduledAt'));
  const original = await readFile(main);
  for (const schedules of [null, [backup.schedules[0], backup.schedules[0]],
    [{ ...backup.schedules[0], scheduledAt: '2026-12-08T16:00:00.001Z' }],
    [{ ...backup.schedules[0], enabled: 'false' }], [{ ...backup.schedules[0], due: true }]]) {
    assert.equal((await restore({ ...backup, schedules })).status, 400);
  }
  assert.deepEqual(await readFile(main), original);
  assert.deepEqual(await readdir(directory), ['dashboard.json']);
  const restored = await restore(previous);
  assert.equal(restored.status, 200);
  assert.deepEqual(await readFile(join(backups, (await restored.json()).backup)), original);
  assert.deepEqual(await read('/api/schedules'), []);
  assert.equal((await restore(backup)).status, 200);
  assert.deepEqual(await read('/api/backup'), backup);
  const previousBackups = await readdir(backups);
  // A restore must not replace the main file if it cannot create a recovery copy.
  await rename(backups, join(directory, 'saved-backups'));
  await writeFile(backups, 'synthetic blocker');
  assert.equal((await restore(previous)).status, 500);
  assert.deepEqual(await readFile(main), original);
  assert.deepEqual(await readdir(join(directory, 'saved-backups')), previousBackups);
});

test('到期偵測維持唯讀、重啟後補記並保存名稱和兩種時間，併發及重送皆只有一筆', async t => {
  const { server, origin, setTime, clock, directory, makeServer } = await fixture(t);
  let runningOrigin = origin;
  const request = (route, init) => fetch(runningOrigin + route, init);
  const post = (route, body, headers = {}) => request(route, {
    method: 'POST', headers: { Origin: runningOrigin, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  });
  const path = '/api/schedules/check';
  const main = join(directory, 'dashboard.json');
  const json = async response => {
    assert.equal(response.status, 200);
    return response.json();
  };
  const read = async (route = path) => json(await request(route));
  const record = (...occurrences) => post(path, { occurrences });
  const restore = data => post('/api/restore', data, { 'X-Dashboard-Date': localDate(clock()) });
  const draft = { action: 'create', name: '合成提醒', date: '2026-12-09', time: '00:00' };
  setTime('2026-12-08T15:59:59.999Z');
  const { id, schedules: [entry] } = await json(await post('/api/schedules', draft));
  const oldBackup = await read('/api/backup');
  assert.equal(Object.hasOwn(oldBackup, 'scheduleHistory'), false);
  const original = await readFile(main);
  assert.equal((await read()).schedules[0].due, false);
  setTime(entry.scheduledAt);
  assert.deepEqual(await read(), {
    checkedAt: entry.scheduledAt, schedules: [{ ...entry, due: true, recorded: false }], history: []
  });
  assert.deepEqual(await readFile(main), original);

  await new Promise(resolve => server.close(resolve));
  setTime('2026-12-08T16:03:04.567Z');
  const reopened = await listen(makeServer(), 0);
  t.after(() => new Promise(resolve => reopened.close(resolve)));
  runningOrigin = 'http://127.0.0.1:' + reopened.address().port;
  const first = await read();
  assert.equal(first.schedules[0].recorded, false);
  assert.deepEqual(await readFile(main), original);
  const occurrence = { id, name: entry.name, scheduledAt: entry.scheduledAt, detectedAt: first.checkedAt };
  await json(await post('/api/schedules', { ...draft, action: 'edit', id, name: '已改名' }));
  setTime('2026-12-08T16:03:06.000Z');
  const send = () => record(occurrence).then(json);
  for (const result of await Promise.all([send(), send()])) {
    assert.deepEqual(result.history, [occurrence]);
    assert.equal(result.schedules[0].recorded, true);
  }
  const committed = await readFile(main);
  await send();
  assert.deepEqual(await readFile(main), committed);

  const edit = time => post('/api/schedules', { ...draft, action: 'edit', id, name: '新名稱', time }).then(json);
  const toggle = action => post('/api/schedules', { action, id }).then(json);
  await edit('00:04');
  setTime('2026-12-08T16:04:00.000Z');
  const stale = { id, name: '新名稱', scheduledAt: clock().toISOString(), detectedAt: clock().toISOString() };
  await edit('00:05');
  assert.deepEqual((await json(await record(stale))).history, [occurrence]);
  const second = { ...stale, scheduledAt: '2026-12-08T16:05:00.000Z', detectedAt: '2026-12-08T16:05:00.000Z' };
  assert.deepEqual((await json(await record(second))).history, [occurrence]);
  setTime(second.detectedAt);
  await toggle('disable');
  assert.deepEqual((await json(await record(second))).history, [occurrence]);
  await json(await post('/api/schedules', { ...draft, action: 'enable', id, name: '新名稱', time: '00:06' }));
  setTime('2026-12-08T16:06:00.000Z');
  const rescheduled = { ...second, scheduledAt: clock().toISOString(), detectedAt: clock().toISOString() };
  assert.deepEqual((await json(await record(rescheduled))).history, [rescheduled, occurrence]);
  await toggle('disable');
  const newBackup = await read('/api/backup');
  const beforeRestore = await readFile(main);
  for (const history of [null, [occurrence, occurrence], [{ ...occurrence, id: randomUUID() }],
    [{ ...occurrence, detectedAt: '2026-12-08T15:59:59.999Z' }]]) {
    assert.equal((await restore({ ...newBackup, scheduleHistory: history })).status, 400);
  }
  assert.deepEqual(await readFile(main), beforeRestore);
  assert.deepEqual(await readdir(directory), ['dashboard.json']);
  await json(await restore(oldBackup));
  assert.equal((await read()).schedules[0].recorded, false);
  const backfill = { ...occurrence, detectedAt: clock().toISOString() };
  assert.deepEqual((await json(await record(backfill))).history, [backfill]);
  await json(await restore(newBackup));
  await json(await record(rescheduled));
  assert.deepEqual(await read('/api/backup'), newBackup);
  const backups = join(directory, 'backups');
  await rename(backups, join(directory, 'saved-backups'));
  await writeFile(backups, 'synthetic blocker');
  assert.equal((await restore(oldBackup)).status, 500);
  assert.deepEqual(await readFile(main), beforeRestore);
});

test('到期提醒可讀但容量不足時不留下紀錄，釋出空間後用首次偵測時間重試', async t => {
  const { request, post, setTime, directory } = await fixture(t);
  const path = '/api/schedules/check';
  const main = join(directory, 'dashboard.json');
  const scheduledAt = '2026-12-08T16:00:00.000Z';
  setTime(scheduledAt);
  const data = emptyData(scheduledAt);
  const id = randomUUID();
  const name = '容量測試';
  data.schedules = [{ id, name, scheduledAt, enabled: true }];
  data.events = Array.from({ length: 2500 }, () => ({
    id: randomUUID(), name: '合成活動', date: '2026-12-09', category: '合成',
    start: '09:00', end: '10:00', notes: ''
  }));
  const remaining = MAX_DATA_BYTES - Buffer.byteLength(JSON.stringify(data));
  const size = Math.floor(remaining / data.events.length);
  for (const [index, event] of data.events.entries()) {
    event.notes = 'x'.repeat(size + Number(index < remaining % data.events.length));
  }
  const original = JSON.stringify(data);
  assert.equal(Buffer.byteLength(original), MAX_DATA_BYTES);
  await writeFile(main, original);
  const before = await (await request(path)).json();
  const occurrence = { id, name, scheduledAt, detectedAt: before.checkedAt };
  const record = () => post(path, { occurrences: [occurrence] });
  assert.equal(before.schedules[0].due, true);
  assert.equal((await record()).status, 413);
  assert.equal(await readFile(main, 'utf8'), original);
  assert.deepEqual(await (await request(path)).json(), before);
  assert.equal((await request('/api/today')).status, 200);
  assert.equal((await request('/api/guild')).status, 200);
  assert.equal((await post('/api/actions', {
    action: 'event.delete', date: '2026-12-09', id: data.events[0].id
  })).status, 200);
  setTime('2026-12-08T16:05:00.000Z');
  for (let index = 0; index < 2; index++) {
    const saved = await record();
    assert.equal(saved.status, 200);
    assert.deepEqual((await saved.json()).history, [occurrence]);
  }
});

test('倉庫驗證分類與半星、重啟保留新增時間，刪除分類時完整移到未分類', async t => {
  const { port, request, post, clock, advance, directory } = await fixture(t);
  const path = '/api/warehouse';
  const current = async () => (await request(path)).json();
  const change = payload => post(path, payload);
  assert.equal((await request('/warehouse.js')).status, 200);
  const legacy = await (await request('/api/backup')).json();
  assert.deepEqual(await current(), { categories: [], reviews: [] });
  assert.deepEqual(await readdir(directory), []);
  const createCategory = name => change({ action: 'category.create', name });
  const categoryResponse = await createCategory('  電影  ');
  assert.equal(categoryResponse.status, 200);
  const { category } = await categoryResponse.json();
  assert.equal(category.name, '電影');
  for (const name of ['電影 ', '   ', '未分類']) assert.equal((await createCategory(name)).status, 400);
  const movie = { action: 'review.create', name: '  測試電影  ', categoryId: category.id, rating: 3.5, notes: '觀後感\n第二行' };
  for (const invalid of [{ name: '  ' }, { categoryId: null }, { rating: 0 }, { rating: 3.6 }, { rating: 5.5 }, { rating: '3.5' }, { notes: null }]) {
    assert.equal((await change({ ...movie, ...invalid })).status, 400);
  }
  for (const key of ['name', 'categoryId', 'rating']) {
    const incomplete = { ...movie };
    delete incomplete[key];
    assert.equal((await change(incomplete)).status, 400);
  }
  const first = await change(movie);
  assert.equal(first.status, 200);
  const { review } = await first.json();
  assert.deepEqual(review, {
    id: review.id, name: '測試電影', categoryId: category.id, rating: 3.5, notes: movie.notes, createdAt: clock().toISOString()
  });
  advance();
  for (const rating of [0.5, 5]) {
    assert.equal((await change({ ...movie, rating, notes: undefined })).status, 200);
  }
  const snapshot = await current();
  const restarted = await listen(dashboardServer({ dataDir: directory, clock }), 0);
  try {
    assert.notEqual(restarted.address().port, port);
    const response = await fetch('http://127.0.0.1:' + restarted.address().port + path);
    assert.deepEqual(await response.json(), snapshot);
  } finally {
    await new Promise(resolve => restarted.close(resolve));
  }
  const backup = await (await request('/api/backup')).json();
  assert.deepEqual(backup.warehouse, snapshot);
  const deletion = { action: 'category.delete', id: category.id, expectedCount: 3 };
  assert.equal((await change({ ...deletion, expectedCount: 2 })).status, 409);
  assert.deepEqual(await current(), snapshot);
  assert.equal((await change(deletion)).status, 200);
  assert.deepEqual(await current(), {
    categories: [], reviews: snapshot.reviews.map(entry => ({ ...entry, categoryId: null }))
  });
  assert.equal((await change(movie)).status, 409);

  const restore = data => post('/api/restore', data, { 'X-Dashboard-Date': localDate(clock()) });
  const broken = structuredClone(backup);
  broken.warehouse.categories = [];
  assert.equal((await restore(broken)).status, 400);
  assert.equal((await restore(legacy)).status, 200);
  assert.deepEqual(await current(), { categories: [], reviews: [] });
  assert.equal((await restore(backup)).status, 200);
  assert.deepEqual(await current(), snapshot);
});

test('倉庫原地更新評價並保留新增時間，亦可編輯已移到未分類的評價', async t => {
  const { request, post, clock, advance, directory } = await fixture(t);
  const path = '/api/warehouse';
  const change = body => post(path, body);
  const save = async body => {
    const response = await change(body);
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const film = (await save({ action: 'category.create', name: '電影' })).category.id;
  const book = (await save({ action: 'category.create', name: '書籍' })).category.id;
  const { review } = await save({ action: 'review.create', name: '舊標題', categoryId: film, rating: 3.5, notes: '原感想' });
  advance();
  const newer = (await save({ action: 'review.create', name: '較新的評價', categoryId: film, rating: 5 })).review;
  const update = { action: 'review.update', id: review.id, name: '  新標題  ', categoryId: book, rating: 4.5, notes: '' };
  assert.equal((await change({ ...update, id: randomUUID() })).status, 409);
  assert.equal((await change({ ...update, categoryId: randomUUID() })).status, 409);
  assert.equal((await change({ ...update, categoryId: null })).status, 400);
  assert.equal((await change({ ...update, rating: 4.6 })).status, 400);
  assert.equal((await change({ ...update, name: '   ' })).status, 400);
  assert.deepEqual((await (await request(path)).json()).reviews, [review, newer]);

  const edited = { ...review, name: '新標題', categoryId: book, rating: 4.5, notes: '' };
  const updated = await save(update);
  assert.deepEqual(updated.review, edited);
  assert.deepEqual(updated.warehouse.reviews, [edited, newer]);
  await save({ action: 'category.delete', id: book, expectedCount: 1 });
  await save({ ...update, categoryId: null, notes: '補上感想' });
  const restarted = await listen(dashboardServer({ dataDir: directory, clock }), 0);
  try {
    const response = await fetch('http://127.0.0.1:' + restarted.address().port + path);
    assert.deepEqual((await response.json()).reviews, [{ ...edited, categoryId: null, notes: '補上感想' }, newer]);
  } finally {
    await new Promise(resolve => restarted.close(resolve));
  }
  const recategorized = await save({ ...update, categoryId: film, rating: 0.5 });
  assert.deepEqual(recategorized.warehouse.reviews, [{ ...edited, categoryId: film, rating: 0.5 }, newer]);
});

test('倉庫支援四種排序、同分優先顯示較新評價，以及分類和星等交集', () => {
  const reviews = [
    { id: 'a', categoryId: 'film', rating: 3.5, createdAt: '2026-11-28T01:00:00.000Z' },
    { id: 'b', categoryId: 'film', rating: 5, createdAt: '2026-11-28T02:00:00.000Z' },
    { id: 'c', categoryId: 'book', rating: 3.5, createdAt: '2026-11-28T03:00:00.000Z' },
    { id: 'd', categoryId: null, rating: 0.5, createdAt: '2026-11-28T04:00:00.000Z' }
  ];
  const ids = (order, category = '', rating = '') => visibleReviews(reviews, { order, category, rating }).map(entry => entry.id);
  assert.deepEqual(ids('recent'), ['d', 'c', 'b', 'a']);
  assert.deepEqual(ids('oldest'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids('highest'), ['b', 'c', 'a', 'd']);
  assert.deepEqual(ids('lowest'), ['d', 'c', 'a', 'b']);
  assert.deepEqual(ids('recent', 'film', '3.5'), ['a']);
  assert.deepEqual(ids('recent', 'film'), ['b', 'a']);
  assert.deepEqual(ids('recent', '', '3.5'), ['c', 'a']);
  assert.deepEqual(ids('recent', null), ['d']);
  assert.deepEqual(ids('recent', 'film', '0.5'), []);
});

const resourcesPath = '/api/warehouse/resources';
const assetResource = {
  name: 'ＡＩ 素材', type: 'asset', category: '共用', url: 'https://example.test/asset',
  description: '本機描述', source: '測試作者', license: '測試授權', sourceVersion: '1.2'
};
const promptResource = { name: 'AI 指令', type: 'prompt', category: '共用', content: '保留空白\n  <b>純文字</b>' };
const templateResource = { name: 'AI 模板', type: 'template', category: '文件', content: '第一行\n第二行' };

test('評價刪除保留分類，自訂資源類型可備份還原並防止誤刪使用中類型及過期版本', async t => {
  const { request, post, clock } = await fixture(t);
  const warehouse = body => post('/api/warehouse', body);
  const { category } = await (await warehouse({ action: 'category.create', name: '素材' })).json();
  const { review } = await (await warehouse({ action: 'review.create', name: '範例', categoryId: category.id, rating: 4 })).json();
  const deletion = { action: 'review.delete', id: review.id };
  assert.deepEqual((await (await warehouse(deletion)).json()).warehouse, { categories: [category], reviews: [] });
  assert.equal((await warehouse(deletion)).status, 409);
  const write = body => post(resourcesPath, body);
  const types = async () => (await request(resourcesPath + '/types')).json();
  const type = await (await write({ action: 'type.create', name: '  草圖  ' })).json();
  assert.equal(type.name, '草圖');
  assert.deepEqual(await types(), [type]);
  for (const name of ['草圖', '模板', ' ', '字'.repeat(41)]) {
    assert.equal((await write({ action: 'type.create', name })).status, 400);
  }
  assert.equal((await write({ action: 'type.delete', id: 'asset' })).status, 400);
  const content = { ...templateResource, type: type.id };
  const first = await (await write({ ...content, action: 'create' })).json();
  const dropType = { action: 'type.delete', id: type.id };
  assert.equal((await write(dropType)).status, 409);
  const updated = await (await write({ ...content, action: 'update', id: first.id, name: '第二版',
    expectedUpdatedAt: first.updatedAt })).json();
  const backup = await (await request('/api/backup')).json();
  const remove = { action: 'delete', id: first.id, expectedUpdatedAt: first.updatedAt };
  assert.equal((await write(remove)).status, 409);
  assert.equal((await write({ ...remove, expectedUpdatedAt: updated.updatedAt })).status, 200);
  assert.equal((await write(dropType)).status, 200);
  assert.deepEqual(await types(), []);
  assert.deepEqual(await (await request(resourcesPath)).json(), []);
  const restore = value => post('/api/restore', value, { 'X-Dashboard-Date': localDate(clock()) });
  assert.equal((await restore({ ...backup, resourceTypes: [] })).status, 400);
  assert.equal((await restore(backup)).status, 200);
  assert.deepEqual(await types(), [type]);
  assert.deepEqual(await (await request(resourcesPath + '/item?id=' + first.id)).json(), updated);
});

test('固定任務刪除停止生成，保留已完成的今日任務與 XP', async t => {
  const { request, post, clock, advance } = await fixture(t);
  const act = async command => (await post('/api/actions', { ...command, date: localDate(clock()) })).json();
  const first = await act({ action: 'recurring.create', includeToday: true, content: { name: '值勤' } });
  const id = first.recurringTasks[0].id;
  const done = await act({ action: 'task.check', id: first.tasks[0].id, completed: true });
  await act({ action: 'recurring.disable', id });
  const next = await act({ action: 'recurring.delete', id });
  assert.deepEqual(next.recurringTasks, []);
  assert.deepEqual(next.tasks, [{ ...done.tasks[0], recurringId: null }]);
  assert.equal(next.growth.totalXp, done.growth.totalXp);
  assert.deepEqual((await (await request('/api/backup')).json()).settings.generated, []);
  advance();
  assert.deepEqual((await (await request('/api/today')).json()).tasks, []);
});

test('遠征可刪除完成紀錄，不干擾進行中的計時器或其他紀錄', async t => {
  const { request, post, clock, setTime } = await fixture(t);
  const path = '/api/expedition';
  const view = async () => (await request(path)).json();
  const goalId = (await view()).goals[0].id;
  const start = async () => (await post(path, { action: 'start', goalId, minutes: 1 })).json();
  const finish = async () => {
    await start();
    setTime(clock().getTime() + 61000);
    return (await view()).records.at(-1);
  };
  const first = await finish();
  const second = await finish();
  const remove = record => post(path, { action: 'record.delete', id: record.id });
  assert.equal((await (await remove(second)).json()).completed, false);
  const active = (await start()).active;
  assert.equal((await remove(active)).status, 409);
  const result = await (await remove(first)).json();
  assert.deepEqual(result.records, []);
  assert.deepEqual(result.active, active);
});

test('倉庫資源新增、詳情、交集查詢、並行編輯與重啟，保留既有識別碼與來源資料', async t => {
  const { request, post, directory, clock } = await fixture(t);
  assert.deepEqual(await (await request(resourcesPath)).json(), []);
  assert.deepEqual(await readdir(directory), []);
  assert.equal((await request('/resources.js')).status, 200);
  const saved = [];
  for (const entry of [assetResource, promptResource, templateResource]) {
    const response = await post(resourcesPath, { action: 'create', ...entry });
    assert.equal(response.status, 200);
    const resource = await response.json();
    saved.push(resource);
    for (const [key, value] of Object.entries(entry)) assert.equal(resource[key], value);
    assert.equal(resource.createdAt, clock().toISOString());
    assert.equal(resource.updatedAt, resource.createdAt);
    assert.deepEqual(await (await request(resourcesPath + '/item?id=' + resource.id)).json(), resource);
  }
  assert.equal(new Set(saved.map(entry => entry.id)).size, 3);
  assert.equal(saved[1].license, '');
  const list = await (await request(resourcesPath)).json();
  assert.equal(filterResources(list, { query: ' ai ' }).length, 3);
  const filters = { query: 'ai', type: 'asset', category: '共用' };
  assert.deepEqual(filterResources(list, filters), [{
    id: saved[0].id, name: assetResource.name, type: assetResource.type,
    category: assetResource.category, updatedAt: saved[0].updatedAt
  }]);
  assert.deepEqual(filterResources(list, { ...filters, category: '文件' }), []);

  const original = saved[0];
  const update = { ...assetResource, action: 'update', id: original.id, expectedUpdatedAt: original.updatedAt,
    source: '修訂來源', license: '修訂授權', sourceVersion: '2.0' };
  const responses = await Promise.all([post(resourcesPath, update), post(resourcesPath, update)]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const updated = await responses.find(response => response.ok).json();
  assert.equal(updated.id, original.id);
  assert.equal(updated.createdAt, original.createdAt);
  assert.ok(updated.updatedAt > original.updatedAt);
  assert.deepEqual(await (await post(resourcesPath, { ...update, expectedUpdatedAt: updated.updatedAt })).json(), updated);
  const restarted = await listen(dashboardServer({ dataDir: directory, clock }), 0);
  try {
    const response = await fetch('http://127.0.0.1:' + restarted.address().port + resourcesPath + '/item?id=' + original.id);
    assert.deepEqual(await response.json(), updated);
    assert.deepEqual([updated.source, updated.license, updated.sourceVersion], ['修訂來源', '修訂授權', '2.0']);
  } finally {
    await new Promise(resolve => restarted.close(resolve));
  }
});

test('倉庫資源隨 V1 備份還原，無效資料與容量超限保留原檔及還原前備份', async t => {
  const { request, post, clock, directory } = await fixture(t);
  const main = join(directory, 'dashboard.json');
  const backups = join(directory, 'backups');
  const restore = data => post('/api/restore', data, { 'X-Dashboard-Date': localDate(clock()) });
  const library = await post('/api/library', { action: 'create', title: '候選版館藏', type: 'note', content: '合成館藏' });
  assert.equal(library.status, 200);
  const previous = await (await request('/api/backup')).json();
  assert.equal(Object.hasOwn(previous, 'resources'), false);
  assert.equal((await restore(previous)).status, 200);
  assert.deepEqual(await (await request(resourcesPath)).json(), []);
  assert.equal((await post(resourcesPath, { ...assetResource, action: 'create' })).status, 200);
  const backup = await (await request('/api/backup')).json();
  assert.deepEqual(backup.library, previous.library);
  const original = await readFile(main);
  const existingBackups = await readdir(backups);
  for (const invalid of [
    { name: ' ' }, { url: '' }, { url: 'file:///example.png' }, { url: 'https:///example.test' },
    { url: 'https://test:pass@example.test' }, { url: 'https://bad host' }, { content: '錯誤欄位' },
    { type: 'other' }, { category: null }, { license: '字'.repeat(501) }
  ]) {
    assert.equal((await post(resourcesPath, { ...assetResource, ...invalid, action: 'create' })).status, 400);
  }
  assert.equal((await post(resourcesPath, { action: 'create', name: '缺內容', type: 'template', content: '  ' })).status, 400);
  assert.equal((await post(resourcesPath, { ...assetResource, action: 'create' }, { Origin: 'https://example.test' })).status, 403);
  const invalidBackup = structuredClone(backup);
  invalidBackup.resources[0].url = 'javascript:example';
  assert.equal((await restore(invalidBackup)).status, 400);
  invalidBackup.resources = [...backup.resources, ...backup.resources];
  assert.equal((await restore(invalidBackup)).status, 400);
  assert.deepEqual(await readFile(main), original);
  assert.deepEqual(await readdir(backups), existingBackups);

  const restored = await restore(previous);
  assert.equal(restored.status, 200);
  assert.deepEqual(await readFile(join(backups, (await restored.json()).backup)), original);
  assert.deepEqual(await (await request(resourcesPath)).json(), []);
  assert.equal((await restore(backup)).status, 200);
  assert.deepEqual(await (await request('/api/backup')).json(), backup);

  const large = structuredClone(backup);
  const padding = Array.from({ length: 270 }, (_, index) => ({
    ...backup.resources[0], id: randomUUID(), name: '合成容量資源 ' + index, type: 'template', url: '', description: '', content: ''
  }));
  large.resources.push(...padding);
  const bytes = MAX_DATA_BYTES - Buffer.byteLength(JSON.stringify(large)) - 1;
  padding.forEach((entry, index) => {
    entry.content = 'x'.repeat(Math.floor(bytes / padding.length) + Number(index < bytes % padding.length));
  });
  assert.equal((await restore(large)).status, 200);
  const almostFull = await readFile(main);
  assert.equal(almostFull.length, MAX_DATA_BYTES - 1);
  const beforeRejectedWrite = await readdir(backups);
  assert.equal((await post(resourcesPath, { ...templateResource, action: 'create' })).status, 413);
  assert.deepEqual(await readFile(main), almostFull);
  assert.deepEqual(await readdir(backups), beforeRejectedWrite);
});

test('倉庫資源與既有評價及同名分類各自保存', async t => {
  const { request, post } = await fixture(t);
  const reviewPath = '/api/warehouse';
  const change = async input => {
    const response = await post(reviewPath, input);
    assert.equal(response.status, 200);
    return response.json();
  };
  const { category } = await change({ action: 'category.create', name: assetResource.category });
  const { warehouse: before, review } = await change({
    action: 'review.create', name: '合成評價', rating: 3.5, notes: '既有評價文字', categoryId: category.id
  });
  const response = await post(resourcesPath, { ...assetResource, action: 'create' });
  assert.equal(response.status, 200);
  const resource = await response.json();
  assert.equal((await post(resourcesPath, { ...assetResource, description: '編輯後', action: 'update',
    id: resource.id, expectedUpdatedAt: resource.updatedAt })).status, 200);
  assert.deepEqual(await (await request(reviewPath)).json(), before);
  const detailPath = resourcesPath + '/item?id=' + resource.id;
  const resourceBefore = await (await request(detailPath)).json();
  const edited = await change({
    action: 'review.update', id: review.id, name: review.name, categoryId: category.id, rating: 4.5, notes: '更新評價'
  });
  const expected = { ...review, rating: 4.5, notes: '更新評價' };
  assert.deepEqual(visibleReviews(edited.warehouse.reviews, { category: category.id, rating: '4.5' }), [expected]);
  const removed = await change({ action: 'category.delete', id: category.id, expectedCount: 1 });
  assert.deepEqual(removed.warehouse, { categories: [], reviews: [{ ...expected, categoryId: null }] });
  assert.deepEqual(await (await request(detailPath)).json(), resourceBefore);
});

test('月曆活動可增修刪除、跨月份查詢，只在詳情讀取備註，還原前保留活動', async t => {
  const { request, post, clock, origin, directory } = await fixture(t);
  const date = localDate(clock());
  const month = '/api/planner?month=';
  const event = { name: '評審會議', category: '工作', date, start: '09:05', end: '10:20', notes: '完整議題' };
  const legacy = await (await request('/api/backup')).text();
  assert.equal(Object.hasOwn(JSON.parse(legacy), 'events'), false);
  assert.equal((await request(month + '2026-13')).status, 400);
  for (const patch of [{ start: '09:03' }, { end: '09:05' }, { end: '24:00' }, { date: '2026-11-31' }]) {
    assert.equal((await post('/api/actions', { action: 'event.create', date, content: { ...event, ...patch } })).status, 400);
  }
  assert.deepEqual((await (await request(month + '2026-11')).json()).entries, []);
  assert.equal((await post('/api/actions', { action: 'event.create', date, content: event })).status, 200);
  const [entry] = (await (await request(month + '2026-11')).json()).entries;
  const { id } = entry;
  const itemPath = '/api/planner/item?kind=event&id=' + id;
  assert.deepEqual(entry, { kind: 'event', id, date, name: event.name, start: event.start, end: event.end });
  assert.deepEqual(await (await request(itemPath)).json(), { id, ...event });
  const moved = { ...event, date: '2026-12-01', name: '提案會議' };
  assert.equal((await post('/api/actions', { action: 'event.edit', date, id, content: moved })).status, 200);
  assert.deepEqual((await (await request(month + '2026-11')).json()).entries, []);
  assert.equal((await (await request(month + '2026-12')).json()).entries[0].name, moved.name);
  const withEvent = await (await request('/api/backup')).text();
  assert.equal((await post('/api/actions', { action: 'event.delete', date, id })).status, 200);
  assert.equal((await request(itemPath)).status, 404);
  const restore = body => request('/api/restore', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Dashboard-Date': date }, body
  });
  assert.equal((await restore(withEvent)).status, 200);
  assert.deepEqual(await (await request(itemPath)).json(), { id, ...moved });
  const invalid = JSON.parse(withEvent);
  invalid.events.push(invalid.events[0]);
  assert.equal((await restore(JSON.stringify(invalid))).status, 400);
  assert.deepEqual(await (await request(itemPath)).json(), { id, ...moved });
  const restored = await restore(legacy);
  assert.equal(restored.status, 200);
  const { backup } = await restored.json();
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'backups', backup), 'utf8')).events, [{ id, ...moved }]);
  assert.equal((await request(itemPath)).status, 404);
});

test('排定每日任務使用同一筆紀錄，維持 XP 及跨日寫入規則', async t => {
  const { request, post, clock, advance } = await fixture(t);
  const date = localDate(clock());
  const future = shiftDate(date, 1);
  const upcoming = shiftDate(date, 2);
  const month = '/api/planner?month=2026-11';
  const action = async (name, details, day = date) => post('/api/actions', { action: name, date: day, ...details });
  assert.equal((await action('task.plan.create', { taskDate: future, content: { name: '預定任務' } })).status, 200);
  const [{ id }] = (await (await request(month)).json()).entries;
  const getItem = () => request('/api/planner/item?kind=task&id=' + id).then(result => result.json());
  assert.deepEqual((await (await request('/api/today')).json()).tasks, []);
  assert.equal((await action('task.plan.edit', { id, taskDate: upcoming, content: { name: '移到下個月' } })).status, 200);
  assert.deepEqual((await (await request(month)).json()).entries, []);
  assert.equal((await getItem()).date, upcoming);
  assert.equal((await action('task.plan.edit', { id, taskDate: date, content: { name: '今日任務' } })).status, 200);
  assert.equal((await (await request('/api/today')).json()).tasks[0].id, id);
  const completed = await action('task.check', { id, completed: true });
  assert.equal((await completed.json()).growth.totalXp, 10);
  assert.equal((await getItem()).completed, true);
  assert.equal((await action('task.plan.edit', { id, taskDate: future, content: { name: '移動已完成項目' } })).status, 400);
  assert.equal((await action('task.plan.delete', { id, confirmCompleted: false })).status, 409);
  const deleted = await action('task.plan.delete', { id, confirmCompleted: true });
  assert.equal((await deleted.json()).growth.totalXp, 0);

  const created = await action('task.plan.create', { taskDate: date, content: { name: '跨日保留' } });
  const historical = (await created.json()).tasks[0];
  assert.equal((await action('task.plan.create', { taskDate: future, content: { name: '明日待辦' } })).status, 200);
  advance();
  assert.deepEqual((await (await request('/api/today')).json()).tasks.map(task => task.name), ['明日待辦']);
  assert.equal((await action('task.plan.delete', { id: historical.id, confirmCompleted: false })).status, 409);
  assert.equal((await action('task.plan.edit', { id: historical.id, taskDate: date, content: { name: '更改舊日' } }, future)).status, 200);
  assert.equal((await action('task.plan.check', { id: historical.id, taskDate: future, completed: true }, future)).status, 409);
  const checked = await action('task.plan.check', { id: historical.id, taskDate: date, completed: true }, future);
  assert.equal((await checked.json()).growth.totalXp, 10);
  assert.equal((await (await request('/api/history?date=' + date)).json()).tasks[0].name, '更改舊日');
  assert.equal((await action('task.plan.delete', { id: historical.id, confirmCompleted: false }, future)).status, 409);
  const removed = await action('task.plan.delete', { id: historical.id, confirmCompleted: true }, future);
  assert.equal((await removed.json()).growth.totalXp, 0);
  assert.equal((await request('/api/planner/item?kind=task&id=' + historical.id)).status, 404);
});

test('行事曆跨日任務可完成及撤回，保留實際完成時間、延續副本及固定任務去重', async t => {
  const { request, post, clock, advance } = await fixture(t);
  const today = localDate(clock()), future = shiftDate(today, 1), earlier = shiftDate(today, -1);
  const action = (name, details) => post('/api/actions', { action: name, date: localDate(clock()), ...details });
  const summary = async date => (await (await request('/api/planner?month=' + date.slice(0, 7))).json()).entries;
  const item = id => request('/api/planner/item?kind=task&id=' + id).then(r => r.json());
  const create = async (date, name, content = {}) => {
    assert.equal((await action('task.plan.create', { taskDate: date, content: { name, ...content } })).status, 200);
    return (await summary(date)).find(entry => entry.name === name).id;
  };
  const past = await create(earlier, '補記過去');
  const next = await create(future, '提前完成', { type: 'quantity', target: 3, unit: '次' });
  assert.equal((await (await action('task.plan.check', { id: past, taskDate: earlier, completed: true })).json()).growth.totalXp, 10);
  assert.equal((await item(past)).completedAt, clock().toISOString());
  assert.equal((await (await action('task.plan.check', { id: past, taskDate: earlier, completed: true })).json()).growth.totalXp, 10);
  assert.equal((await (await action('task.plan.progress', { id: next, taskDate: future, current: 3 })).json()).growth.totalXp, 20);
  assert.equal((await item(next)).completedAt, clock().toISOString());
  assert.equal((await (await action('task.plan.progress', { id: next, taskDate: future, current: 1 })).json()).growth.totalXp, 10);
  assert.equal((await (await action('task.plan.check', { id: past, taskDate: earlier, completed: false })).json()).growth.totalXp, 0);
  assert.equal((await item(past)).completedAt, null);
  const state = await (await action('recurring.create', { content: { name: '來源固定' }, includeToday: true })).json();
  const source = state.tasks.find(task => task.recurringId);
  const recurringId = source.recurringId;
  assert.equal((await action('recurring.disable', { id: recurringId })).status, 200);
  advance();
  const continued = await (await action('task.continue', { id: source.id })).json();
  const copy = continued.tasks.find(task => task.continuedFrom === source.id);
  assert.ok(copy);
  assert.equal((await action('task.plan.check', { id: source.id, taskDate: today, completed: true })).status, 200);
  assert.equal((await action('task.plan.delete', { id: source.id, confirmCompleted: true })).status, 200);
  assert.equal((await item(copy.id)).recurringId, recurringId);
  assert.equal((await item(copy.id)).continuedFrom, null);
  assert.equal((await (await request('/api/today')).json()).tasks.filter(task => task.recurringId === recurringId).length, 1);
  const backup = await (await request('/api/backup')).json();
  assert.equal(backup.settings.generated.filter(record => record.date === future && record.recurringId === recurringId).length, 1);
});

test('Host、Origin、跨站請求、格式、大小與靜態路徑受到限制', async t => {
  const { request, post, port, clock, directory } = await fixture(t);
  const wrongHost = httpRequest({ host: '127.0.0.1', port, path: '/api/today', headers: { Host: 'unexpected.invalid' } });
  const responseEvent = once(wrongHost, 'response');
  wrongHost.end();
  const [response] = await responseEvent;
  assert.equal(response.statusCode, 403);
  response.resume();

  const action = { action: 'task.create', date: localDate(clock()), content: { name: '測試' } };
  assert.equal((await post('/api/actions', action, { Origin: 'http://unexpected.invalid' })).status, 403);
  const missingOrigin = await request('/api/actions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action) });
  assert.equal(missingOrigin.status, 403);
  const crossSite = await request('/api/today', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(crossSite.status, 403);
  assert.equal(crossSite.headers.has('access-control-allow-origin'), false);
  assert.equal((await request('/api/today', { headers: { 'Sec-Fetch-Site': 'same-site' } })).status, 403);
  assert.equal((await post('/api/actions', action, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post('/api/actions', { ...action, content: { name: 'x'.repeat(17000) } })).status, 413);
  assert.equal((await post('/api/actions', { ...action, content: { name: 'x', importance: { toString: null } } })).status, 400);
  assert.equal((await post('/api/actions', { ...action, content: { name: 'x', unknown: true } })).status, 400);
  assert.equal((await request('/%2e%2e%2fpackage.json')).status, 404);
  assert.equal((await request('/data/dashboard.json')).status, 404);
  assert.equal((await request('/api/history?date=2026-02-30')).status, 400);
  assert.deepEqual(await readdir(directory), []);
});

test('實際 API 並行新增、跨日歷史、備份匯出與安全還原', async t => {
  const { request, post, advance, clock, directory } = await fixture(t);
  const previous = localDate(clock());
  const makeTask = name => post('/api/actions', { action: 'task.create', date: previous, content: { name } });
  const writes = await Promise.all([makeTask('第一項'), makeTask('第二項')]);
  assert.deepEqual(writes.map(response => response.status), [200, 200]);
  const original = await request('/api/backup');
  assert.match(original.headers.get('content-disposition'), /attachment.*\.json/);
  const backup = await original.json();
  assert.equal(backup.tasks.length, 2);
  const withoutChanges = await readFile(join(directory, 'dashboard.json'), 'utf8');
  advance();
  assert.equal((await makeTask('跨日舊畫面')).status, 409);
  assert.equal((await post('/api/restore', backup, { 'X-Dashboard-Date': previous })).status, 409);
  const history = await (await request('/api/history?date=' + previous)).json();
  assert.equal(history.tasks.length, 2);
  const date = localDate(clock());
  const withBrokenLink = structuredClone(backup);
  withBrokenLink.tasks[0].recurringId = withBrokenLink.tasks[1].id;
  assert.equal((await post('/api/restore', withBrokenLink, { 'X-Dashboard-Date': date })).status, 400);
  assert.equal(await readFile(join(directory, 'dashboard.json'), 'utf8'), withoutChanges);
  const after = await post('/api/actions', { action: 'task.create', date, content: { name: '今日任務' } });
  assert.equal(after.status, 200);
  const latest = await (await request('/api/backup')).json();
  const restored = await post('/api/restore', backup, { 'X-Dashboard-Date': date });
  assert.equal(restored.status, 200);
  const { backup: safetyCopy } = await restored.json();
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'backups', safetyCopy), 'utf8')), latest);
  assert.deepEqual(await (await request('/api/backup')).json(), backup);
});

test('5 MiB 備份可還原及匯出，超限匯入可拒絕，跨日容量不足可逐步釋出空間', async t => {
  const { request, post, clock, advance, directory, origin, port } = await fixture(t);
  const date = localDate(clock());
  const headers = { 'X-Dashboard-Date': date };
  const main = join(directory, 'dashboard.json');
  assert.equal((await post('/api/actions', { action: 'task.create', date, content: { name: '原始任務' } })).status, 200);
  const original = await readFile(main);

  const instant = clock().toISOString();
  const data = emptyData(instant);
  data.recurringTasks.push({ id: randomUUID(), createdAt: instant, firstDate: shiftDate(date, 1),
    active: true, name: '明日固定任務', notes: 'x'.repeat(2000), importance: 'normal', type: 'check' });
  const event = { id: randomUUID(), name: '可刪除的活動', date, notes: 'x'.repeat(500),
    category: '測試', start: '09:00', end: '10:00' };
  data.events = [event];
  const task = {
    id: randomUUID(), date, name: '測試', notes: '', importance: 'normal', type: 'check',
    completed: false, createdAt: instant, completedAt: null, earnedXp: 0, recurringId: null, continuedFrom: null
  };
  data.tasks = Array.from({ length: 2500 }, () => ({ ...task, id: randomUUID() }));
  const notesTotal = MAX_DATA_BYTES - Buffer.byteLength(JSON.stringify(data));
  const each = Math.floor(notesTotal / data.tasks.length);
  const remainder = notesTotal % data.tasks.length;
  data.tasks.forEach((entry, index) => { entry.notes = 'x'.repeat(each + Number(index < remainder)); });
  const expected = JSON.stringify(data);
  assert.equal(Buffer.byteLength(expected), MAX_DATA_BYTES);

  const restored = await post('/api/restore', data, headers);
  assert.equal(restored.status, 200);
  const { backup } = await restored.json();
  const backups = join(directory, 'backups');
  assert.deepEqual(await readFile(join(backups, backup)), original);
  assert.equal(await (await request('/api/backup')).text(), expected);

  const oversized = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/api/restore',
    headers: { ...headers, Origin: origin, 'Content-Type': 'application/json', 'Content-Length': MAX_DATA_BYTES + 1 } });
  const rejected = once(oversized, 'response');
  oversized.end();
  const [response] = await rejected;
  assert.equal(response.statusCode, 413);
  response.resume();
  advance();
  const today = await request('/api/today');
  assert.equal(today.status, 200);
  const state = await today.json();
  assert.equal(state.date, localDate(clock()));
  assert.equal(state.capacityReached, true);
  assert.deepEqual(state.tasks, []);
  assert.equal((await request('/api/history?date=' + date)).status, 200);
  assert.equal(await readFile(main, 'utf8'), expected);
  assert.deepEqual(await readdir(backups), [backup]);

  const currentDate = localDate(clock());
  const released = await post('/api/actions', { action: 'event.delete', date: currentDate, id: event.id });
  assert.equal(released.status, 200);
  assert.equal((await released.json()).capacityReached, true);
  const partial = JSON.parse(await readFile(main, 'utf8'));
  assert.equal(Object.hasOwn(partial, 'events'), false);
  assert.deepEqual(partial.tasks, data.tasks);
  assert.deepEqual(partial.settings.generated, []);

  const future = await post('/api/actions', { action: 'recurring.create', date: currentDate,
    includeToday: false, content: { name: '未來固定任務' } });
  assert.equal(future.status, 200);
  const planned = await future.json();
  assert.equal(planned.capacityReached, true);
  assert.equal(planned.recurringTasks.find(entry => entry.name === '未來固定任務').firstDate, shiftDate(currentDate, 1));
  assert.deepEqual(planned.tasks, []);

  const disabled = await post('/api/actions', { action: 'recurring.disable', date: currentDate, id: data.recurringTasks[0].id });
  assert.equal(disabled.status, 200);
  assert.equal((await disabled.json()).capacityReached, undefined);
  const after = await (await request('/api/today')).json();
  assert.equal(after.capacityReached, undefined);
  assert.deepEqual(after.tasks, []);
  assert.equal(after.recurringTasks[0].active, false);
  assert.deepEqual(await readdir(backups), [backup]);
});

test('啟動程式只重用同一資料目錄的工作台，並保留占用連接埠的服務', async t => {
  const { directory, origin, port } = await fixture(t);
  assert.equal(await isDashboard(origin, directory), true);
  assert.equal(await startOrReuse({ port, dataDir: directory }), null);
  const otherDirectory = join(directory, '另一份工作台');
  await assert.rejects(startOrReuse({ port, dataDir: otherDirectory }), /另一份工作台/);
  assert.equal(await isDashboard(origin, directory), true);
  assert.deepEqual(await readdir(directory), []);
  const other = await listen(createServer((_request, response) => response.end('other')), 0);
  t.after(() => new Promise(resolve => other.close(resolve)));
  const occupied = other.address().port;
  await assert.rejects(startOrReuse({ port: occupied, dataDir: directory }), /其他服務占用/);
  assert.equal(await (await fetch('http://127.0.0.1:' + occupied + '/')).text(), 'other');
});
