import { randomUUID } from 'node:crypto';
import { fields, InputError, isRecordId, requireValid } from './validation.js';
import { deskDigest } from './reception-desk.js';

export function receptionThreads(db, clock, roleId = 'reception') {
  // Preserve old browser digests, scope new ones without changing the legacy table.
  const prefix = roleId === 'reception' ? '' : roleId + ':';
  const belongs = row => row && (prefix ? row.client.startsWith(prefix) : !row.client.includes(':'));
  db.exec(`CREATE TABLE IF NOT EXISTS desk_threads (
    id TEXT PRIMARY KEY, client TEXT NOT NULL, owner TEXT NOT NULL,
    title TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
    updatedAt TEXT NOT NULL, named INTEGER NOT NULL DEFAULT 0
  )`);
  const find = db.prepare('SELECT * FROM desk_threads WHERE id=?');
  const digest = (thread, access) => deskDigest([thread, access]);
  const clientDigest = access => {
    requireValid(isRecordId(access), '缺少對話管理授權。');
    return prefix + deskDigest(['reception-browser', access]);
  };
  const sourceScope = "roleId=? AND json_extract(source,'$.kind')='desk' AND json_extract(source,'$.thread')=?";
  const first = db.prepare(`SELECT source, createdAt FROM runs WHERE ${sourceScope} ORDER BY rowid LIMIT 1`);
  const active = db.prepare(`SELECT 1 FROM runs WHERE ${sourceScope} AND status IN ('queued','running','held') LIMIT 1`);
  function title(value) {
    requireValid(typeof value === 'string' && value.trim() && value.trim().length <= 100, '名稱限 1 至 100 字。');
    return value.trim();
  }
  function list(client, query = '') {
    requireValid(typeof query === 'string' && query.length <= 100, '搜尋文字限 100 字。');
    const term = query.trim().toLowerCase(), key = clientDigest(client);
    if (!term) return db.prepare('SELECT id,title,archived,updatedAt FROM desk_threads WHERE client=? ORDER BY updatedAt DESC,id').all(key);
    return db.prepare(`SELECT id,title,archived,updatedAt FROM desk_threads t WHERE client=? AND (
      instr(lower(title),?)>0 OR EXISTS (SELECT 1 FROM runs r WHERE r.roleId=?
        AND json_extract(r.source,'$.kind')='desk' AND json_extract(r.source,'$.thread')=t.id
        AND json_extract(r.source,'$.owner')=t.owner AND
        (instr(lower(json_extract(r.source,'$.objective')),?)>0 OR instr(lower(r.result),?)>0)))
      ORDER BY updatedAt DESC,id`).all(key,term,roleId,term,term);
  }
  function owned(id, client) {
    requireValid(isRecordId(id), '對話識別碼不符。');
    const row = find.get(id);
    if (!row || row.client !== clientDigest(client)) throw new InputError('找不到此對話。', 404);
    return row;
  }
  function change(input, client) {
    const key = clientDigest(client);
    const now = clock().toISOString();
    if (input.action === 'create' || input.action === 'adopt') {
      fields(input, ['action'], ['id','access']);
      const id = input.action === 'create' ? randomUUID() : input.id;
      const access = input.action === 'create' ? client : input.access;
      requireValid(isRecordId(id) && isRecordId(access), '對話授權不符。');
      const owner = digest(id, access);
      const prior = find.get(id);
      if (prior) {
        requireValid(prior.client === key && prior.owner === owner, '對話已屬於其他瀏覽器。');
        return { id, threads: list(client) };
      }
      requireValid(!db.prepare("SELECT 1 FROM runs WHERE roleId<>? AND json_extract(source,'$.thread')=?").get(roleId,id), '對話角色不符。');
      const original = first.get(roleId,id);
      if (original) requireValid(JSON.parse(original.source).owner === owner, '原對話授權不符。');
      const initial = original ? String(JSON.parse(original.source).objective).replace(/\s+/g, ' ').slice(0, 60) : '新對話';
      db.prepare('INSERT INTO desk_threads (id,client,owner,title,updatedAt,named) VALUES (?,?,?,?,?,?)')
        .run(id,key,owner,initial || '新對話',now,Number(Boolean(original)));
      return { id, threads: list(client) };
    }
    fields(input, ['action','id'], ['title','archived']);
    const row = owned(input.id, client);
    if (input.action === 'rename') {
      db.prepare('UPDATE desk_threads SET title=?,named=1 WHERE id=?').run(title(input.title),row.id);
    } else if (input.action === 'archive') {
      requireValid(typeof input.archived === 'boolean', '封存狀態不符。');
      requireValid(!active.get(roleId,row.id), '請先完成或取消這個對話的任務。');
      db.prepare('UPDATE desk_threads SET archived=? WHERE id=?').run(Number(input.archived),row.id);
    } else throw new InputError('不支援此對話操作。');
    return { threads: list(client) };
  }
  function verify(input) {
    requireValid(isRecordId(input.thread), '對話識別碼不符。');
    const row = find.get(input.thread);
    if (!row && roleId === 'reception') return;
    requireValid(belongs(row), '請先建立此角色的對話。');
    requireValid(isRecordId(input.access) && row.owner === digest(input.thread,input.access), '對話授權不符。');
    requireValid(!row.archived, '請先解除封存。');
  }
  function touch(input) {
    const row = find.get(input.thread);
    if (!row) return;
    const suggested = String(input.objective).trim().replace(/\s+/g,' ').slice(0,60);
    db.prepare('UPDATE desk_threads SET updatedAt=?,title=CASE WHEN named=0 THEN ? ELSE title END,named=1 WHERE id=?')
      .run(clock().toISOString(),suggested || '新對話',row.id);
  }
  function history(id, client, access, before) {
    const row = owned(id,client);
    requireValid(isRecordId(access) && row.owner === digest(id,access), '對話授權不符。');
    const cursor = before === null || before === undefined ? Number.MAX_SAFE_INTEGER : Number(before);
    requireValid(Number.isSafeInteger(cursor) && cursor > 0, '對話頁碼不符。');
    const records = db.prepare(`SELECT rowid AS cursor,id,status,createdAt,finishedAt,result,mode,failureCode,source
      FROM runs WHERE ${sourceScope} AND json_extract(source,'$.owner')=? AND rowid<?
      ORDER BY rowid DESC LIMIT 51`).all(roleId,id,row.owner,cursor);
    return { runs: records.slice(0,50).map(record => {
      const source = JSON.parse(record.source);
      delete source.owner;
      delete source.fingerprint;
      return { ...record, task_id: record.id, source,
        ...(record.status === 'done' && { artifact: { task_id: record.id, roleId, text: record.result,
          files: source.artifacts ?? [], imageType: source.imageType,
          ...(source.imageType && { image: { task_id: record.id, mimeType: source.imageType } }) } }) };
    }), older: records.length > 50 ? records[49].cursor : null };
  }
  return { list, change, verify, touch, history, checkThread(id) {
    const row = find.get(id);
    requireValid(belongs(row) || (!row && !prefix), '對話角色不符。');
  } };
}
