import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { filterResearch, findIntakeDuplicates, parseGameDna, parseLabIdea } from '../public/research.js';
import { researchTransferDraft } from '../public/research-transfer.js';
import { versionTransferDraft, versionTransferOptions } from '../public/version-transfer.js';
import { localDate, MAX_DATA_BYTES } from '../src/config.js';
import { dashboardServer, listen } from '../src/server.js';

const api = '/api/mine/research';
const handoffs = '/api/forge/research-handoffs';
const handoffInput = entry => ({ researchId: entry.id, expectedRevision: entry.revision });
const now = new Date('2026-12-06T02:00:00.000Z');

test('Game DNA maps a single index and preserves multiline observations', () => {
  const index = ' 2028-02-29 | 相鄰接力｜移動後交換標記 | 棋盤｜首輪會卡住嗎？  ';
  assert.deepEqual(parseGameDna(index, '第一行\n\n 第二行\n', ' https://example.test/spec '), {
    fields: {
      name: '2028-02-29｜相鄰接力', question: '首輪會卡住嗎？',
      observations: '取材偏好：棋盤\n\n第一行\n\n 第二行\n', summary: '移動後交換標記',
      source: '每週 Game DNA 機制研究｜2028-02-29', url: 'https://example.test/spec', category: 'Game DNA'
    }
  });
  assert.equal(parseGameDna(index).fields.observations, '取材偏好：棋盤');
});

test('Game DNA rejects invalid index, dates, excessive content and URLs by field', () => {
  const index = '2028-02-29|機制|規則|棋盤|問題';
  for (const value of ['', '2028-02-29|機制|規則', index + '|多一欄', index + '\n' + index,
    index.replace('棋盤', ''), ...['2027-02-29', '2026-04-31', '0000-01-01', '2028-2-29'].map(date => index.replace('2028-02-29', date))]) {
    assert.equal(parseGameDna(value).field, 'index', value);
  }
  for (const [value, length] of [['機制', 110], ['規則', 4001], ['棋盤', 20000], ['問題', 2001]]) {
    assert.equal(parseGameDna(index.replace(value, '文'.repeat(length))).field, 'index', value);
  }
  assert.equal(parseGameDna(index, '文'.repeat(19991)).fields.observations.length, 20000);
  assert.equal(parseGameDna(index, '文'.repeat(19992)).field, 'body');
  for (const url of ['ftp://example.test', 'https://user:pass@example.test', 'https://ex\nample.test',
    'https://example.test/' + 'a'.repeat(2048)]) {
    assert.equal(parseGameDna(index, '', url).field, 'url');
  }
});

test('lab intake maps required and optional fields without altering multiline body', () => {
  const category = 'AI 遊戲創意實驗室';
  const minimal = { name: '合成路徑', summary: '交換路線' };
  assert.deepEqual(parseLabIdea(minimal), {
    fields: { ...minimal, observations: '', url: '', question: '', category, source: category }
  });
  const observations = '  第一段\n\n<strong>第二段</strong>\n';
  assert.deepEqual(parseLabIdea({ ...minimal, batch: ' 2028-02-29-01 ', observations, url: ' https://example.test/notes ' }), {
    fields: {
      ...minimal, observations, url: 'https://example.test/notes', question: '', category, source: category + '｜2028-02-29-01'
    }
  });
  for (const [field, value] of [
    ['name', ' '], ['summary', '\n'], ['batch', '2027-02-29-01'], ['batch', '2028-02-29-1'],
    ['batch', '0000-01-01-01'], ['name', '文'.repeat(121)], ['summary', '文'.repeat(4001)],
    ['observations', '文'.repeat(20001)], ['url', 'ftp://example.test'], ['url', 'https://example.test/' + 'a'.repeat(2048)]
  ]) {
    assert.equal(parseLabIdea({ ...minimal, [field]: value }).field, field);
  }
});

test('lab duplicate candidates match batch, equivalent URL or name within the lab', () => {
  const category = 'AI 遊戲創意實驗室';
  const first = parseLabIdea({ name: '合成路徑', summary: '交換路線', batch: '2028-02-29-01', url: 'https://example.test/notes' }).fields;
  const entries = [first, { ...first, category: 'Game DNA' }, {
    ...first, name: '獨立構想', source: category, url: ''
  }];
  for (const draft of [
    { ...first, name: '不同名稱', url: '' },
    { ...first, name: '不同名稱', source: category, url: 'https://EXAMPLE.test:443/notes' },
    { ...first, source: category, url: '' }
  ]) {
    assert.deepEqual(findIntakeDuplicates(entries, draft, category), [first]);
  }
  assert.deepEqual(findIntakeDuplicates(entries, { ...first, name: '新構想', source: category, url: '' }, category), []);
  assert.deepEqual(findIntakeDuplicates(entries, { ...first, category: 'Game DNA' }, 'Game DNA'), [entries[1]]);
});

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'dashboard-research-'));
  const start = () => listen(dashboardServer({ dataDir: directory, clock: () => now }), 0);
  let server = await start();
  const close = () => new Promise(resolve => server.close(resolve));
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });

  async function request(path, input, expectedCode = 200) {
    const origin = 'http://127.0.0.1:' + server.address().port;
    const response = await fetch(origin + path, input === undefined ? undefined : {
      method: 'POST', headers: {
        Origin: origin, 'Content-Type': 'application/json', 'X-Dashboard-Date': localDate(now)
      }, body: JSON.stringify(input)
    });
    const body = await response.json();
    const message = JSON.stringify(response.ok ? { path } : body);
    if (Array.isArray(expectedCode)) assert.ok(expectedCode.includes(response.status), message);
    else assert.equal(response.status, expectedCode, message);
    return body;
  }

  return {
    directory, request, list: () => request(api), detail: id => request(api + '/item?id=' + id),
    create: (fields, code) => request(api, { action: 'create', ...fields }, code),
    update: (entry, changes, code) => {
      const { id, revision, createdAt, updatedAt, ...content } = entry;
      return request(api, { ...content, ...changes, action: 'update', id, expectedRevision: revision }, code);
    },
    backup: () => request('/api/backup'),
    restore: (value, code) => request('/api/restore', value, code),
    restart: async () => { await close(); server = await start(); }
  };
}

test('research lists can opt in to source and URL for duplicate checks', async t => {
  const f = await fixture(t);
  const draft = parseLabIdea({ name: '合成構想', summary: '路線切換', batch: '2028-02-29-01', url: 'https://example.test/notes' }).fields;
  await f.create(draft);
  const [ordinary] = await f.list();
  assert.equal(Object.hasOwn(ordinary, 'source'), false);
  assert.equal(Object.hasOwn(ordinary, 'url'), false);
  assert.deepEqual(await f.request(api + '?sources=1'), [{ ...ordinary, source: draft.source, url: draft.url }]);
});

test('礦山成果草稿使用目的地驗證，儲存及備份往返保留獨立副本', async t => {
  const f = await fixture(t);
  const resources = '/api/warehouse/resources';
  const intake = parseLabIdea({
    name: '合成地圖', summary: '第一行\n第二行', observations: '格線\n\n終點', batch: '2028-02-29-01'
  }).fields;
  const pending = await f.create({ ...intake, question: ' \n ', tags: ['合成'] });
  assert.equal(researchTransferDraft(pending, 'library'), null);
  const researching = await f.update(pending, { status: 'researching' });
  assert.equal(researchTransferDraft(researching, 'warehouse'), null);
  const noteResearch = await f.update(researching, { status: 'organized' });
  const noteDraft = researchTransferDraft(noteResearch, 'library');
  assert.deepEqual(noteDraft, {
    type: 'note', title: intake.name, category: intake.category, tags: ['合成'], url: '',
    source: '礦山｜研究紀錄 ID ' + noteResearch.id + '｜原來源說明：' + intake.source,
    content: '成果摘要\n第一行\n第二行\n\n觀察\n格線\n\n終點'
  });
  assert.equal(researchTransferDraft(noteResearch, 'warehouse'), null);
  assert.equal(researchTransferDraft({ ...noteResearch, url: 'ftp://example.test' }, 'warehouse'), null);

  const assetPending = await f.create({ name: '合成素材', url: 'https://example.test/asset', source: '合成手冊' });
  const assetResearch = await f.update(assetPending, { status: 'organized', summary: '文'.repeat(2001) });
  const assetDraft = researchTransferDraft(assetResearch, 'warehouse');
  assert.deepEqual(assetDraft, {
    type: 'asset', name: assetResearch.name, url: assetResearch.url, description: assetResearch.summary,
    source: '礦山｜研究紀錄 ID ' + assetResearch.id + '｜原來源說明：合成手冊',
    category: '', license: '', sourceVersion: '', content: ''
  });
  const before = await f.backup();
  await f.request(resources, { action: 'create', ...assetDraft }, 400);
  await f.request('/api/library', { action: 'create', ...noteDraft, source: '文'.repeat(501) }, 400);
  assert.deepEqual(await f.backup(), before);

  const note = await f.request('/api/library', { action: 'create', ...noteDraft, title: '合成筆記副本' });
  const asset = await f.request(resources, { action: 'create', ...assetDraft, description: '縮短描述', license: '合成授權' });
  const exported = await f.backup();
  assert.deepEqual(exported.mineResearch, before.mineResearch);
  assert.deepEqual(exported.library, [note]);
  assert.deepEqual(exported.resources, [asset]);
  await f.restore(before);
  await f.restore(exported);
  await f.restart();
  assert.deepEqual(await f.request('/api/library/item?id=' + note.id), note);
  assert.deepEqual(await f.request(resources + '/item?id=' + asset.id), asset);
  assert.deepEqual(await f.detail(noteResearch.id), noteResearch);
  assert.deepEqual(await f.detail(assetResearch.id), assetResearch);
});

test('兩筆主題可完成研究流程，驗證無效輸入、來源、組合篩選及重啟', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.list(), []);
  assert.match((await f.create({ name: '  ', question: '先輸入的研究問題' }, 400)).error, /主題名稱/);
  assert.deepEqual(await readdir(f.directory), []);
  const completed = [];
  for (const [name, category, tag] of [['ＡＩ 合成甲', '設計', '謎題'], ['AI 合成乙', '技術', '地圖']]) {
    const created = await f.create({ name: ' ' + name + ' ', question: '可觀察什麼？', category, tags: [tag, '測試'] });
    assert.equal(created.name, name);
    assert.equal(created.status, 'pending');
    assert.equal(created.featured, false);
    const researching = await f.update(created, { status: 'researching' });
    const observations = '  <strong>純文字</strong>\n第二行';
    for (const url of ['ftp://example.test/a', 'https://bad host', 'javascript:alert(1)', 'https://name:pass@example.test']) {
      assert.match((await f.update(researching, { observations, url }, 400)).error, /來源網址/);
    }
    assert.deepEqual(await f.detail(created.id), researching);
    assert.match((await f.update(researching, { tags: [tag, ' ' + tag] }, 400)).error, /標籤/);
    const observed = await f.update(researching, { observations, source: '測試手冊', url: 'https://example.test/guide' });
    assert.match((await f.update(observed, { status: 'organized', summary: ' \n ' }, 400)).error, /成果摘要/);
    assert.deepEqual(await f.detail(created.id), observed);
    const summarized = await f.update(observed, { summary: '合成成果' });
    const organized = await f.update(summarized, { status: 'organized' });
    const featured = await f.update(organized, { featured: true });
    assert.deepEqual(featured, {
      id: created.id, revision: featured.revision, createdAt: created.createdAt, updatedAt: featured.updatedAt,
      name, question: '可觀察什麼？', status: 'organized', observations, summary: '合成成果',
      source: '測試手冊', url: 'https://example.test/guide', category, tags: [tag, '測試'], featured: true
    });
    assert.ok(featured.updatedAt > created.updatedAt);
    assert.notEqual(featured.revision, created.revision);
    completed.push(featured);
  }
  completed[1] = await f.update(completed[1], { featured: false, status: 'researching' });
  const entries = await f.list();
  const filters = { query: ' ai ', status: 'organized', category: '設計', tag: '謎題', featured: true };
  assert.deepEqual(filterResearch(entries, filters).map(entry => entry.id), [completed[0].id]);
  for (const change of [{ query: '觀察' }, { status: 'pending' }, { category: '技術' }, { tag: '地圖' }]) {
    assert.deepEqual(filterResearch(entries, { ...filters, ...change }), []);
  }
  assert.deepEqual(filterResearch(entries, { featured: true }).map(entry => entry.id), [completed[0].id]);
  assert.equal(filterResearch(entries).length, 2);
  assert.ok(entries.every(entry => !Object.hasOwn(entry, 'observations')));
  await f.restart();
  for (const entry of completed) assert.deepEqual(await f.detail(entry.id), entry);
});

test('同一版本並行只允許一次更新，還原後時間相同的不同版本仍能拒絕舊編輯', async t => {
  const f = await fixture(t);
  const created = await f.create({ name: '版本比對' });
  const original = await f.backup();
  const results = await Promise.allSettled([
    f.update(created, { question: '編輯甲' }),
    f.update(created, { question: '編輯乙' })
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected']);
  const current = results.find(result => result.status === 'fulfilled').value;
  const rejected = results.find(result => result.status === 'rejected').reason;
  assert.equal(rejected.actual, 409);
  assert.match(rejected.message, /表單/);
  assert.deepEqual(await f.detail(created.id), current);
  assert.deepEqual(await f.update(current, {}), current);

  await f.restore(original);
  const newer = await f.update(created, { question: '還原後編輯' });
  assert.equal(newer.updatedAt, current.updatedAt);
  assert.notEqual(newer.revision, current.revision);
  await f.update(current, { question: '過時表單的內容' }, 409);
  assert.deepEqual(await f.detail(created.id), newer);
});

test('研究紀錄隨 JSON 備份往返，拒絕無效備份及容量超限並保留舊檔', async t => {
  const f = await fixture(t);
  const createdTask = { action: 'task.create', date: localDate(now), content: { name: '合成原有任務' } };
  await f.request('/api/actions', createdTask);
  const old = await f.backup();
  assert.equal(Object.hasOwn(old, 'mineResearch'), false);
  const pending = await f.create({ name: '合成備份', observations: '測試觀察' });
  const created = await f.update(pending, { status: 'organized', summary: '合成成果' });
  const saved = await f.backup();
  assert.deepEqual(saved.mineResearch, [created]);
  assert.deepEqual(saved.tasks, old.tasks);
  const file = join(f.directory, 'dashboard.json');
  const raw = await readFile(file);
  const { backup } = await f.restore(old);
  assert.deepEqual(await f.list(), []);
  const backups = join(f.directory, 'backups');
  assert.deepEqual(await readFile(join(backups, backup)), raw);
  await f.restore(saved);
  await f.restart();
  assert.deepEqual(await f.detail(created.id), created);
  const before = await readFile(file);
  const files = await readdir(backups);
  for (const invalid of [{ url: 'ftp://example.test' }, { summary: ' ' }, { revision: '無效' }]) {
    await f.restore({ ...saved, mineResearch: [{ ...created, ...invalid }] }, 400);
  }
  await f.restore({ ...saved, mineResearch: [created, created] }, 400);
  assert.deepEqual(await readdir(backups), files);
  assert.deepEqual(await readFile(file), before);

  const padding = Array.from({ length: 270 }, (_, i) => ({
    ...created, id: randomUUID(), revision: randomUUID(), name: '容量測試 ' + i, observations: ''
  }));
  const full = { ...saved, mineResearch: [created, ...padding] };
  const bytes = MAX_DATA_BYTES - Buffer.byteLength(JSON.stringify(full)) - 1;
  padding.forEach((entry, i) => {
    entry.observations = 'x'.repeat(Math.floor(bytes / padding.length) + Number(i < bytes % padding.length));
  });
  await f.restore(full);
  const almostFull = await readFile(file);
  assert.equal(almostFull.length, MAX_DATA_BYTES - 1);
  await f.update(created, { observations: '容量不足時不能覆蓋原有的觀察' }, 413);
  await f.request(handoffs, handoffInput(created), 413);
  assert.deepEqual(await readFile(file), almostFull);
  assert.deepEqual(await f.detail(created.id), created);
  assert.deepEqual(await f.request(handoffs), []);
  await f.restore(saved);
  await f.request(handoffs, handoffInput(created));
  assert.equal((await f.request(handoffs)).length, 1);
});

test('交接只建立一份快照，並行與重試沿用既有紀錄，原研究可以繼續編輯', async t => {
  const f = await fixture(t);
  const draft = parseGameDna('2026-12-07｜合成接力｜交換路線｜棋盤｜如何計分？').fields;
  const pending = await f.create(draft);
  const manual = await f.create({ name: '手動合成研究', summary: '摘要' });
  const researching = await f.update(manual, { status: 'researching' });
  for (const entry of [pending, researching]) {
    assert.match((await f.request(handoffs, handoffInput(entry), 409)).error, /尚未整理/);
  }
  const organized = await f.update(pending, { status: 'organized' });
  const changed = await f.update(organized, { status: 'researching' });
  await f.request(handoffs, handoffInput(organized), 409);
  const ready = await f.update(changed, { status: 'organized' });
  await f.request(handoffs, handoffInput(organized), 409);
  await f.request(handoffs, { researchId: randomUUID(), expectedRevision: ready.revision }, 404);
  const before = await f.backup();
  assert.deepEqual(await f.request(handoffs), []);
  assert.equal(await f.request(handoffs + '?researchId=' + ready.id), null);
  const record = { researchId: ready.id, name: ready.name, summary: ready.summary, handedOffAt: now.toISOString() };
  const requests = [1, 2, 3].map(() => f.request(handoffs, handoffInput(ready)));
  assert.deepEqual(await Promise.all(requests), [record, record, record]);
  assert.deepEqual(await f.detail(ready.id), ready);
  assert.deepEqual(await f.request(handoffs), [record]);
  const latest = await f.update(ready, { name: '合成接力新版', summary: '最新版摘要', status: 'researching' });
  assert.deepEqual(await f.request(handoffs, handoffInput(latest)), record);
  assert.deepEqual(await f.request(handoffs + '?researchId=' + ready.id), record);

  const saved = await f.backup();
  await f.restart();
  assert.deepEqual(await f.request(handoffs), [record]);
  assert.deepEqual(await f.detail(ready.id), latest);
  await f.restore(before);
  assert.deepEqual(await f.request(handoffs), []);
  assert.deepEqual(await f.backup(), before);
  await f.restore(saved);
  assert.deepEqual(await f.backup(), saved);
  for (const invalid of [[record, record], [{ ...record, handedOffAt: '無效時間' }], [{ ...record, summary: '' }]]) {
    await f.restore({ ...saved, forgeResearchHandoffs: invalid }, 400);
  }
  assert.deepEqual(await f.backup(), saved);

  await f.restore({ ...saved, mineResearch: [researching] });
  await f.request(api + '/item?id=' + ready.id, undefined, 404);
  assert.deepEqual(await f.request(handoffs), [record]);
});

test('製作項目每筆交接只建立一次，編輯及備份保留來源與狀態', async t => {
  const f = await fixture(t);
  const production = '/api/forge/production';
  const pending = await f.create({ name: '合成研究', summary: '第一行\n第二行' });
  const organized = await f.update(pending, { status: 'organized' });
  const create = { action: 'create', researchId: organized.id, name: '棋盤原型' };
  const lookup = '?researchId=' + organized.id;
  await f.request(production, create, 404);
  const handoff = await f.request(handoffs, handoffInput(organized));
  const withoutProduction = await f.backup();
  await f.request(production, { ...create, name: ' \t' }, 400);
  await f.request(production, { ...create, status: 'completed' }, 400);
  assert.equal(await f.request(production + lookup), null);
  assert.deepEqual(await f.backup(), withoutProduction);

  const padding = Array.from({ length: 270 }, (_, i) => ({
    ...organized, id: randomUUID(), revision: randomUUID(), name: '容量測試 ' + i, observations: ''
  }));
  const full = { ...withoutProduction, mineResearch: [organized, ...padding] };
  const bytes = MAX_DATA_BYTES - Buffer.byteLength(JSON.stringify(full)) - 1;
  padding.forEach((entry, i) => {
    entry.observations = 'x'.repeat(Math.floor(bytes / padding.length) + Number(i < bytes % padding.length));
  });
  await f.restore(full);
  const file = join(f.directory, 'dashboard.json');
  const beforeFailure = await readFile(file);
  await f.request(production, create, 413);
  assert.deepEqual(await readFile(file), beforeFailure);
  assert.deepEqual(await f.request(production), []);
  await f.restore(withoutProduction);

  const results = await Promise.all(['棋盤原型', '另一分頁草稿', '重送草稿'].map(name =>
    f.request(production, { ...create, name })));
  const [item] = results;
  assert.ok(['棋盤原型', '另一分頁草稿', '重送草稿'].includes(item.name));
  assert.deepEqual(results, [item, item, item]);
  assert.equal(item.status, 'pending');
  assert.equal(item.description, '');
  assert.deepEqual(await f.request(production), [item]);

  const update = {
    ...create, action: 'update', name: '  已編輯棋盤  ', description: '第一行\n\n第二行\n',
    status: 'in-progress', expectedRevision: item.revision
  };
  await f.request(production, { ...update, status: 'unknown' }, 400);
  const inProgress = await f.request(production, update);
  assert.equal(inProgress.name, '已編輯棋盤');
  assert.equal(inProgress.description, update.description);
  assert.equal(inProgress.status, 'in-progress');
  await f.request(production, update, 409);
  const completed = await f.request(production, { ...update, status: 'completed', expectedRevision: inProgress.revision });
  assert.equal(completed.status, 'completed');
  assert.equal(await f.request(production, create).then(record => record.revision), completed.revision);
  assert.deepEqual(await f.request(handoffs + lookup), handoff);
  assert.deepEqual(await f.detail(organized.id), organized);

  const saved = await f.backup();
  await f.restart();
  assert.deepEqual(await f.request(production + lookup), completed);
  for (const invalid of [[completed, completed], [{ ...completed, description: null }], [{ ...completed, status: 'done' }]]) {
    await f.restore({ ...saved, forgeProduction: invalid }, 400);
  }
  assert.deepEqual(await f.backup(), saved);
  await f.restore(withoutProduction);
  assert.deepEqual(await f.request(production), []);
  assert.deepEqual(await f.request(handoffs + lookup), handoff);
  await f.restore(saved);
  assert.deepEqual(await f.backup(), saved);

  await f.restore({ ...saved, forgeResearchHandoffs: [] });
  assert.equal(await f.request(handoffs + lookup), null);
  assert.deepEqual(await f.request(production), [completed]);
  const editedWithoutSource = await f.request(production, { ...update, expectedRevision: completed.revision });
  assert.equal(editedWithoutSource.status, 'in-progress');
});

test('製作項目的 Game DNA 引用檢查資格，保留快照及編輯版本', async t => {
  const f = await fixture(t);
  const production = '/api/forge/production';
  const candidates = production + '/game-dna';
  const gameDna = parseGameDna('2026-12-07｜合成機制｜交換格子｜棋盤｜如何計分？', '', 'https://example.test/first').fields;
  const pending = await f.create(gameDna);
  const first = await f.update(await f.create(gameDna), { status: 'organized' });
  const second = await f.update(await f.create({ ...gameDna, summary: '第二筆摘要', url: '' }), { status: 'organized' });
  const source = await f.update(await f.create({ name: '獨立交接', summary: '合成摘要', category: '原型' }), { status: 'organized' });
  await f.request(handoffs, handoffInput(source));
  const create = { action: 'create', researchId: source.id, name: '合成製作項目' };
  const item = await f.request(production, create);
  assert.equal(item.gameDna, undefined);
  await f.request(production, { ...create, gameDnaResearchId: first.id }, 400);
  assert.deepEqual(await f.request(candidates), [first, second].sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, name, summary, source, url }) => ({ id, name, summary, source, url })));

  const lookup = production + '?researchId=' + source.id;
  const update = { ...create, action: 'update', expectedRevision: item.revision, description: '合成規則\n第一版', status: 'in-progress' };
  for (const id of [pending.id, source.id, randomUUID()]) {
    assert.match((await f.request(production, { ...update, gameDnaResearchId: id }, 409)).error, /目前無法/);
  }
  assert.deepEqual(await f.request(lookup), item);
  const referenced = await f.request(production, { ...update, gameDnaResearchId: first.id });
  assert.deepEqual(referenced.gameDna, { researchId: first.id, name: first.name });
  assert.equal(referenced.description, update.description);
  assert.equal(referenced.status, update.status);
  await f.request(production, { ...update, gameDnaResearchId: second.id }, 409);

  const newer = await f.update(first, { status: 'researching', name: '改名後的研究', category: '新分類' });
  assert.equal((await f.detail(referenced.gameDna.researchId)).name, newer.name);
  const edit = { ...update, expectedRevision: referenced.revision, status: 'completed' };
  const kept = await f.request(production, { ...edit, gameDnaResearchId: first.id });
  assert.deepEqual(kept.gameDna, referenced.gameDna);
  const saved = await f.backup();
  await f.restart();
  assert.deepEqual(await f.request(lookup), kept);
  for (const gameDna of [null, { ...kept.gameDna, researchId: 'invalid' }, { ...kept.gameDna, name: '' }]) {
    await f.restore({ ...saved, forgeProduction: [{ ...kept, gameDna }] }, 400);
  }
  assert.deepEqual(await f.backup(), saved);
  await f.restore({ ...saved, mineResearch: saved.mineResearch.filter(entry => entry.id !== first.id) });
  await f.request(api + '/item?id=' + first.id, undefined, 404);
  const missing = await f.request(production, { ...edit, expectedRevision: kept.revision, description: '來源缺失仍可編輯' });
  assert.deepEqual(missing.gameDna, kept.gameDna);
  const changed = await f.request(production, { ...edit, expectedRevision: missing.revision, gameDnaResearchId: second.id });
  assert.deepEqual(changed.gameDna, { researchId: second.id, name: second.name });
  const removed = await f.request(production, { ...edit, expectedRevision: changed.revision, gameDnaResearchId: null });
  assert.equal(removed.gameDna, undefined);
  await f.restore(saved);
  assert.deepEqual(await f.backup(), saved);
  assert.deepEqual(await f.request(handoffs + '?researchId=' + source.id), saved.forgeResearchHandoffs[0]);
});

test('機制規格共用製作版本，容量與來源變更保護製作資料及規格', async t => {
  const f = await fixture(t);
  const production = '/api/forge/production';
  const specification = production + '/specification';
  const ready = async input => f.update(await f.create(input), { status: 'organized' });
  const source = await ready({ name: '合成研究', summary: '交接說明' });
  const dna = await ready({ name: '合成 Game DNA', summary: '參考摘要', category: 'Game DNA' });
  await f.request(handoffs, handoffInput(source));
  const create = { action: 'create', researchId: source.id, name: '合成製作', description: '獨立說明' };
  const item = await f.request(production, create);
  const lookup = production + '?researchId=' + source.id;
  const draft = {
    researchId: source.id, expectedRevision: item.revision, name: '  合成規格  ',
    rules: '第一行\n\n <strong>第二行</strong>\n', verification: '條件一\n條件二'
  };
  assert.equal(item.specification, undefined);
  for (const invalid of [
    { name: ' ' }, { rules: '\n\t' }, { name: '字'.repeat(121) }, { rules: '字'.repeat(8001) },
    { goal: '字'.repeat(2001) }, { verification: '字'.repeat(4001) }, { verification: null }, { status: 'completed' }
  ]) {
    await f.request(specification, { ...draft, ...invalid }, 400);
  }
  assert.deepEqual(await f.request(lookup), item);

  const initial = await f.backup();
  const padding = Array.from({ length: 270 }, (_, i) => ({
    ...source, id: randomUUID(), revision: randomUUID(), name: '容量測試 ' + i, observations: ''
  }));
  const full = { ...initial, mineResearch: [...initial.mineResearch, ...padding] };
  const bytes = MAX_DATA_BYTES - Buffer.byteLength(JSON.stringify(full)) - 1;
  padding.forEach((entry, i) => {
    entry.observations = 'x'.repeat(Math.floor(bytes / padding.length) + Number(i < bytes % padding.length));
  });
  await f.restore(full);
  const file = join(f.directory, 'dashboard.json');
  const beforeFailure = await readFile(file);
  await f.request(specification, draft, 413);
  assert.deepEqual(await readFile(file), beforeFailure);
  await f.restore(initial);

  const results = await Promise.all([draft, { ...draft, name: '另一份合成草稿' }].map(payload =>
    f.request(specification, payload, [200, 409])));
  const savedItems = results.filter(result => result.specification);
  const [stored] = savedItems;
  assert.equal(savedItems.length, 1);
  assert.match(results.find(result => result.error).error, /已在別處更新/);
  assert.ok(['合成規格', '另一份合成草稿'].includes(stored.specification.name));
  assert.equal(stored.specification.rules, draft.rules);
  assert.equal(stored.specification.verification, draft.verification);
  assert.equal(stored.specification.goal, '');
  assert.equal(stored.description, create.description);
  assert.deepEqual(await f.request(lookup), stored);

  const edit = { ...create, action: 'update', status: 'in-progress', gameDnaResearchId: dna.id };
  await f.request(production, { ...edit, expectedRevision: item.revision }, 409);
  const referenced = await f.request(production, { ...edit, expectedRevision: stored.revision });
  assert.deepEqual(referenced.specification, stored.specification);
  await f.request(specification, { ...draft, expectedRevision: stored.revision }, 409);
  const completed = await f.request(production, {
    ...edit, status: 'completed', gameDnaResearchId: null, expectedRevision: referenced.revision
  });
  assert.deepEqual(completed.specification, stored.specification);
  assert.equal(completed.gameDna, undefined);

  const backup = await f.backup();
  await f.restart();
  assert.deepEqual(await f.request(lookup), completed);
  await f.restore({ ...backup, forgeProduction: [{ ...completed, specification: { ...completed.specification, rules: ' ' } }] }, 400);
  assert.deepEqual(await f.backup(), backup);
  await f.restore({ ...backup, forgeResearchHandoffs: [], mineResearch: [] });
  const changed = await f.request(specification, { ...draft, expectedRevision: completed.revision, goal: '來源缺少仍可編輯' });
  assert.equal(changed.specification.goal, '來源缺少仍可編輯');
  assert.equal(changed.status, 'completed');
  assert.equal(changed.description, create.description);
  await f.restore(backup);
  assert.deepEqual(await f.backup(), backup);
});

test('原型與程式成果驗證網址，與規格共用版本並各自保留資料', async t => {
  const f = await fixture(t);
  const production = '/api/forge/production';
  const outcome = production + '/outcome';
  const specification = production + '/specification';
  const ready = async input => f.update(await f.create(input), { status: 'organized' });
  const source = await ready({ name: '合成研究', summary: '交接摘要' });
  const reference = await ready({ name: '合成 Game DNA', summary: '參考摘要', category: 'Game DNA' });
  await f.request(handoffs, handoffInput(source));
  const create = { action: 'create', researchId: source.id, name: '製作項目', description: '製作說明' };
  const item = await f.request(production, create);
  const lookup = production + '?researchId=' + source.id;
  const notes = '  C:\\合成資料\\原型\n啟動方式\n<strong>純文字</strong>\n';
  const draft = { researchId: source.id, expectedRevision: item.revision };
  await f.request(outcome, { ...draft, notes: ' \n' }, 400);
  for (const key of ['prototypeUrl', 'codeUrl']) {
    for (const invalid of ['example.test/page', 'ftp://example.test', 'file:///C:/example', 'https://user:pass@example.test',
      'https://example.test/a b', 'https://example.test/' + 'a'.repeat(2048), null]) {
      assert.match((await f.request(outcome, { ...draft, [key]: invalid, notes }, 400)).error, /HTTP/);
    }
  }
  await f.request(outcome, { ...draft, notes: '字'.repeat(4001) }, 400);
  assert.deepEqual(await f.request(lookup), item);

  const onlyNotes = await f.request(outcome, { ...draft, notes });
  assert.deepEqual(onlyNotes.outcome, { prototypeUrl: '', codeUrl: '', notes });
  const spec = { ...draft, name: '機制規格', rules: '交換路線\n結束回合' };
  await f.request(specification, spec, 409);
  const withSpec = await f.request(specification, { ...spec, expectedRevision: onlyNotes.revision });
  await f.request(outcome, { ...draft, expectedRevision: onlyNotes.revision, notes: '過時草稿' }, 409);
  assert.deepEqual(withSpec.outcome, onlyNotes.outcome);

  const edit = { ...create, action: 'update', status: 'completed', gameDnaResearchId: reference.id };
  const updated = await f.request(production, { ...edit, expectedRevision: withSpec.revision });
  assert.deepEqual(updated.outcome, onlyNotes.outcome);
  assert.deepEqual(updated.specification, withSpec.specification);
  const linked = await f.request(outcome, {
    ...draft, expectedRevision: updated.revision, notes,
    prototypeUrl: '  http://example.test/prototype  ', codeUrl: 'https://example.test/code?view=main#top'
  });
  assert.equal(linked.outcome.prototypeUrl, 'http://example.test/prototype');
  assert.deepEqual(linked.gameDna, updated.gameDna);
  assert.equal(linked.description, create.description);
  assert.equal(linked.status, 'completed');
  const cleared = await f.request(outcome, {
    ...draft, expectedRevision: linked.revision, ...linked.outcome, codeUrl: ''
  });
  assert.deepEqual(cleared.outcome, { ...linked.outcome, codeUrl: '' });

  const saved = await f.backup();
  await f.restart();
  assert.deepEqual(await f.request(lookup), cleared);
  await f.restore({ ...saved, forgeProduction: [{ ...cleared, outcome: { ...cleared.outcome, codeUrl: 'file:///C:/example' } }] }, 400);
  assert.deepEqual(await f.backup(), saved);
  await f.restore({ ...saved, mineResearch: [], forgeResearchHandoffs: [] });
  const editedWithoutSources = await f.request(outcome, { ...draft, expectedRevision: cleared.revision, notes: '缺少來源仍可儲存' });
  assert.deepEqual(editedWithoutSources.gameDna, cleared.gameDna);
  assert.deepEqual(editedWithoutSources.specification, cleared.specification);
  await f.restore(saved);
  assert.deepEqual(await f.backup(), saved);
});

test('作品版本保存成果快照與同項目的紀錄關聯，並行只登錄一份', async t => {
  const f = await fixture(t);
  const production = '/api/forge/production';
  const versions = production + '/versions';
  const outcome = production + '/outcome';
  const verification = production + '/verification';
  const ready = async name => f.update(await f.create({ name, summary: '合成成果' }), { status: 'organized' });
  const source = await ready('合成研究');
  const separate = await ready('另一筆合成研究');
  const create = async entry => {
    await f.request(handoffs, handoffInput(entry));
    return f.request(production, { action: 'create', researchId: entry.id, name: entry.name, description: '項目說明' });
  };
  let item = await create(source);
  const other = await create(separate);
  const context = record => ({ researchId: record.researchId, expectedRevision: record.revision });
  const outcomeOne = { prototypeUrl: 'https://example.test/v1', codeUrl: 'https://example.test/code1', notes: '成果一\n換行' };
  const outcomeTwo = { prototypeUrl: 'https://example.test/v2', codeUrl: '', notes: '成果二\n換行' };
  item = await f.request(outcome, { ...context(item), ...outcomeOne });
  const failed = { kind: 'technical', title: '回合結束', subject: '原型 v1', result: 'failed', notes: '重現步驟\n未結束' };
  item = await f.request(verification, { ...context(item), ...failed });
  const failedId = item.verificationRecords[0].id;
  const input = { ...context(item), name: ' V0.1 ', notes: '第一版\n初次測試', verificationId: failedId };
  const legacy = await f.backup();
  for (const invalid of [{ name: ' ' }, { notes: '\n ' }, { notes: '字'.repeat(4001) }, { verificationId: randomUUID() },
    { outcome: outcomeTwo }, { recordedAt: now.toISOString() }]) {
    await f.request(versions, { ...input, ...invalid }, 400);
  }
  await f.request(versions, { ...context(other), name: input.name, notes: input.notes, verificationId: failedId }, 400);
  assert.deepEqual(await f.backup(), legacy);
  const empty = await f.request(versions, { ...context(other), name: input.name, notes: '沒有成果或測試' });
  assert.equal(empty.versions[0].verificationId, undefined);
  assert.equal(empty.versions[0].outcome, undefined);
  assert.equal(empty.versions[0].name, 'V0.1');

  const results = await Promise.all([input, input].map(draft => f.request(versions, draft, [200, 409])));
  assert.equal(results.filter(result => result.versions).length, 1);
  assert.match(results.find(result => result.error).error, /草稿已保留/);
  const savedOne = results.find(result => result.versions);
  assert.equal(savedOne.versions.length, 1);
  const first = savedOne.versions[0];
  assert.deepEqual(first, {
    id: first.id, recordedAt: now.toISOString(), name: 'V0.1', notes: input.notes, outcome: outcomeOne, verificationId: failedId
  });
  assert.deepEqual(savedOne.outcome, item.outcome);
  assert.equal(savedOne.status, item.status);
  assert.equal(savedOne.description, item.description);
  assert.match((await f.request(versions, { ...input, ...context(savedOne), name: ' v0.1 ' }, 400)).error, /重複/);

  const changed = await f.request(outcome, { ...context(savedOne), ...outcomeTwo });
  const next = { ...input, ...context(savedOne), name: 'v0.2', notes: '修正回合計分' };
  await f.request(versions, next, 409);
  const passed = await f.request(verification, { ...context(changed), ...failed, subject: '原型 v2', result: 'passed', notes: '' });
  await f.request(versions, { ...next, ...context(changed) }, 409);
  const passedId = passed.verificationRecords[1].id;
  const savedTwo = await f.request(versions, { ...next, ...context(passed), verificationId: passedId });
  const second = savedTwo.versions[1];
  assert.deepEqual(second, {
    id: second.id, recordedAt: now.toISOString(), name: 'v0.2', notes: next.notes, outcome: outcomeTwo, verificationId: passedId
  });
  assert.deepEqual(savedTwo.versions[0], first);
  assert.deepEqual(savedTwo.verificationRecords, passed.verificationRecords);
  const backup = await f.backup();
  const lookup = production + '?researchId=' + source.id;
  await f.restart();
  assert.deepEqual(await f.request(lookup), savedTwo);
  for (const version of [
    { ...second, name: 'v0.1' }, { ...second, id: first.id }, { ...second, verificationId: randomUUID() },
    { ...second, recordedAt: 'invalid' }, { ...second, outcome: { ...outcomeTwo, prototypeUrl: 'file:///C:/example' } }
  ]) {
    await f.restore({ ...backup, forgeProduction: [{ ...savedTwo, versions: [first, version] }, empty] }, 400);
  }
  assert.deepEqual(await f.backup(), backup);
  await f.restore(legacy);
  assert.equal((await f.request(lookup)).versions, undefined);
  await f.restore(backup);
  assert.deepEqual(await f.backup(), backup);
});

test('從保存的作品版本轉存倉庫素材或模板，同一預覽只新增一筆資源', async t => {
  const f = await fixture(t);
  const production = '/api/forge/production';
  const warehouse = '/api/warehouse/resources';
  const createItem = async name => {
    const entry = await f.update(await f.create({ name, summary: '合成成果' }), { status: 'organized' });
    await f.request(handoffs, handoffInput(entry));
    return f.request(production, { action: 'create', researchId: entry.id, name: entry.name });
  };
  const original = await createItem('合成作品');
  const other = await createItem('未轉存作品');
  const context = item => ({ researchId: item.researchId, expectedRevision: item.revision });
  const saved = await f.request(production + '/outcome', {
    ...context(original), prototypeUrl: 'https://example.test/prototype-old', codeUrl: 'https://example.test/code-old',
    notes: '  合成說明\n\n<strong>第二行</strong>\n'
  });
  const first = await f.request(production + '/versions', { ...context(saved), name: 'v0.1', notes: '原版' });
  const [version] = first.versions;
  const changed = await f.request(production + '/outcome', {
    ...context(first), prototypeUrl: 'https://example.test/new', notes: '現在內容'
  });
  const noOutcome = await f.request(production + '/versions', { ...context(other), name: 'v0', notes: '空版本' });
  const options = versionTransferOptions(version.outcome);
  assert.deepEqual(options.map(option => option.key), ['prototypeUrl', 'codeUrl', 'notes']);
  assert.deepEqual(versionTransferOptions({ codeUrl: 'https://example.test/code', notes: '  ' }).map(option => option.key), ['codeUrl']);
  assert.deepEqual(versionTransferOptions({ notes: '合成說明' }).map(option => option.key), ['notes']);
  assert.deepEqual(versionTransferOptions(), []);
  const transfer = option => ({
    action: 'version.transfer', researchId: original.researchId, versionId: version.id,
    transferId: randomUUID(), choice: option.key, ...versionTransferDraft(changed, version, option)
  });
  const asset = transfer(options[0]);
  const template = transfer(options[2]);
  assert.equal(asset.url, saved.outcome.prototypeUrl);
  assert.equal(asset.source, '鐵匠鋪｜製作項目 ID ' + original.researchId);
  assert.equal(asset.sourceVersion, 'v0.1');
  assert.equal(asset.license, '');
  assert.equal(template.content, saved.outcome.notes);
  const before = await f.backup();
  await f.request(warehouse, { ...asset, url: 'file:///C:/example' }, 400);
  await f.request(warehouse, { ...template, name: '字'.repeat(121) }, 400);
  await f.request(warehouse, { ...asset, researchId: other.researchId }, 404);
  await f.request(warehouse, { ...asset, researchId: other.researchId, versionId: noOutcome.versions[0].id }, 400);
  assert.deepEqual(await f.backup(), before);

  const assets = await Promise.all([asset, asset, asset].map(input => f.request(warehouse, input)));
  assert.deepEqual(assets, Array(3).fill(assets[0]));
  const [resource] = assets;
  const savedTemplate = await f.request(warehouse, template);
  const code = await f.request(warehouse, transfer(options[1]));
  assert.equal(code.url, saved.outcome.codeUrl);
  assert.equal(savedTemplate.content, saved.outcome.notes);
  assert.equal((await f.request(warehouse)).length, 3);
  const edited = await f.request(warehouse, {
    action: 'update', id: resource.id, expectedUpdatedAt: resource.updatedAt, name: '獨立倉庫副本', type: 'asset',
    url: resource.url, source: resource.source, sourceVersion: resource.sourceVersion, license: '自行填寫授權'
  });
  assert.deepEqual(await f.request(warehouse, asset), edited);
  assert.deepEqual(await f.request(production + '?researchId=' + original.researchId), changed);
  const after = await f.backup();
  await f.restart();
  assert.deepEqual(await f.request(warehouse + '/item?id=' + edited.id), edited);
  assert.deepEqual(await f.request(warehouse + '/item?id=' + savedTemplate.id), savedTemplate);
  await f.restore({ ...after, resources: [edited, { ...code, transferId: edited.transferId }] }, 400);
  await f.restore(before);
  assert.deepEqual(await f.request(warehouse), []);
  await f.restore(after);
  assert.deepEqual(await f.backup(), after);
});

test('測試與人工驗收僅新增明確儲存的紀錄，沿用製作版本及備份', async t => {
  const f = await fixture(t);
  const production = '/api/forge/production';
  const verification = production + '/verification';
  const source = await f.update(await f.create({ name: '合成研究', summary: '交接說明' }), { status: 'organized' });
  await f.request(handoffs, handoffInput(source));
  const create = { action: 'create', researchId: source.id, name: '製作項目', description: '保持製作說明' };
  const item = await f.request(production, create);
  const reference = await f.update(await f.create({
    name: '合成 Game DNA', category: 'Game DNA', summary: '參考摘要'
  }), { status: 'organized' });
  const edit = { ...create, action: 'update', status: 'in-progress', gameDnaResearchId: reference.id };
  const planned = await f.request(production, { ...edit, expectedRevision: item.revision });
  const spec = await f.request(production + '/specification', {
    researchId: source.id, expectedRevision: planned.revision, name: '規格', rules: '核心規則', verification: '規劃驗證項目'
  });
  const withOutcome = await f.request(production + '/outcome', {
    researchId: source.id, expectedRevision: spec.revision, notes: '合成原型說明'
  });
  const lookup = production + '?researchId=' + source.id;
  const initial = await f.backup();
  const payload = {
    researchId: source.id, expectedRevision: withOutcome.revision, kind: 'technical',
    title: '  檢查回合結束  ', subject: '  合成 v1  ', result: 'failed', notes: '步驟一\n\n<strong>仍未結束</strong>\n'
  };
  for (const invalid of [
    { kind: '' }, { title: ' ' }, { subject: ' ' }, { result: '' }, { notes: '\n ' },
    { result: 'blocked', notes: '' }, { recordedAt: now.toISOString() },
    { title: '字'.repeat(121) }, { subject: '字'.repeat(201) }, { notes: '字'.repeat(4001) }
  ]) {
    await f.request(verification, { ...payload, ...invalid }, 400);
  }
  assert.deepEqual(await f.request(lookup), withOutcome);
  assert.equal(withOutcome.verificationRecords, undefined);

  const padding = Array.from({ length: 270 }, (_, i) => ({
    ...source, id: randomUUID(), revision: randomUUID(), name: '容量測試 ' + i, observations: ''
  }));
  const full = { ...initial, mineResearch: [...initial.mineResearch, ...padding] };
  const bytes = MAX_DATA_BYTES - Buffer.byteLength(JSON.stringify(full)) - 1;
  padding.forEach((entry, i) => {
    entry.observations = 'x'.repeat(Math.floor(bytes / padding.length) + Number(i < bytes % padding.length));
  });
  await f.restore(full);
  const file = join(f.directory, 'dashboard.json');
  const beforeFailure = await readFile(file);
  await f.request(verification, payload, 413);
  assert.deepEqual(await readFile(file), beforeFailure);
  await f.restore(initial);

  const results = await Promise.all([payload, payload].map(draft => f.request(verification, draft, [200, 409])));
  assert.equal(results.filter(result => result.verificationRecords).length, 1);
  assert.match(results.find(result => result.error).error, /草稿已保留/);
  const first = await f.request(lookup);
  assert.equal(first.verificationRecords.length, 1);
  const [failed] = first.verificationRecords;
  assert.deepEqual(failed, {
    id: failed.id, recordedAt: now.toISOString(), kind: 'technical', title: '檢查回合結束',
    subject: '合成 v1', result: 'failed', notes: payload.notes
  });
  const { verificationRecords, revision, ...unchanged } = first;
  const { revision: oldRevision, ...original } = withOutcome;
  assert.deepEqual(unchanged, original);
  assert.notEqual(revision, oldRevision);
  const retry = { ...payload, subject: '合成 v2', result: 'passed', notes: '' };
  await f.request(verification, retry, 409);
  const passed = await f.request(verification, { ...retry, expectedRevision: revision });
  const blocked = await f.request(verification, {
    ...payload, expectedRevision: passed.revision, kind: 'acceptance', result: 'blocked', notes: '缺少合成資料'
  });
  assert.deepEqual(blocked.verificationRecords.map(record => record.result), ['failed', 'passed', 'blocked']);
  assert.equal(new Set(blocked.verificationRecords.map(record => record.id)).size, 3);
  await f.request(production, { ...edit, expectedRevision: revision }, 409);
  const renamed = await f.request(production, { ...edit, name: '改名後的項目', expectedRevision: blocked.revision });
  const revised = await f.request(production + '/specification', {
    researchId: source.id, expectedRevision: renamed.revision, name: '新版規格', rules: '核心規則'
  });
  const final = await f.request(production + '/outcome', {
    researchId: source.id, expectedRevision: revised.revision, notes: '改名後的原型'
  });
  assert.deepEqual(final.verificationRecords, blocked.verificationRecords);
  const saved = await f.backup();
  await f.restart();
  assert.deepEqual(await f.request(lookup), final);
  for (const records of [[failed, failed], [{ ...failed, recordedAt: 'invalid' }], [{ ...failed, notes: '' }]]) {
    await f.restore({ ...saved, forgeProduction: [{ ...final, verificationRecords: records }] }, 400);
  }
  assert.deepEqual(await f.backup(), saved);
  await f.restore(initial);
  assert.equal((await f.request(lookup)).verificationRecords, undefined);
  await f.restore(saved);
  assert.deepEqual(await f.backup(), saved);
});
