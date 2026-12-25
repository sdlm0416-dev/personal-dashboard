import { randomUUID } from 'node:crypto';
import { chatAgents, specialtyId } from '../public/chat-agents.js';
import { fields, InputError, isRecordId, requireValid } from './validation.js';
import { deskDigest } from './reception-desk.js';

// Prompt instructions only. Keep the simulation settings and their tool scope separate.
export function createChatSkills(db, registry, clock, defaults) {
  db.exec('CREATE TABLE IF NOT EXISTS desk_skill_sets (roleId TEXT PRIMARY KEY, version INTEGER NOT NULL, selection TEXT NOT NULL)');
  const read = db.prepare('SELECT version,selection FROM desk_skill_sets WHERE roleId=?');
  const write = db.prepare(`INSERT INTO desk_skill_sets(roleId,version,selection) VALUES (?,?,?)
    ON CONFLICT(roleId) DO UPDATE SET selection=excluded.selection, version=excluded.version
    WHERE desk_skill_sets.version=excluded.version-1`);
  const prompts = new Map();
  const stale = () => new InputError('角色裝備或 Skill 版本已變動，請重新載入並確認選擇。', 409);
  function catalog() {
    return registry.skills().filter(entry => entry.enabled && (entry.builtIn || entry.reviewStatus === 'approved'))
      .map(({ id, name, description, builtIn, version }) => ({ id, name, description, builtIn, version: version ?? 1 }));
  }
  function assignment(role, items) {
    const row = read.get(role);
    const legacy = Object.keys(chatAgents[role].skills);
    const ids = row ? JSON.parse(row.selection) : role === 'reception' ? defaults()?.skillIds ?? [] :
      legacy.slice(0, 1).map(id => specialtyId(role, id));
    return { version: row?.version ?? 0, selected: items.filter(item => ids.includes(item.id)).map(item => item.id) };
  }
  function view(role) {
    const items = catalog();
    const saved = assignment(role, items);
    return { ...saved, items, digest: deskDigest([role, saved, items]) };
  }
  function save(role, input) {
    fields(input, ['action', 'version', 'digest', 'skillIds']);
    const current = view(role);
    if (current.version !== input.version || current.digest !== input.digest) throw stale();
    const ids = input.skillIds;
    requireValid(Array.isArray(ids) && ids.length <= 12 && new Set(ids).size === ids.length &&
      ids.every(id => typeof id === 'string' && current.items.some(entry => entry.id === id)), '每位角色最多裝備 12 項有效 Skill。');
    const chosen = current.items.filter(item => ids.includes(item.id)).map(item => item.id);
    if (!write.run(role, current.version + 1, JSON.stringify(chosen)).changes) throw stale();
    for (const [id, item] of prompts) if (item.role === role) prompts.delete(id);
    return view(role);
  }
  function resolve(role, input) {
    const state = view(role);
    let ids = state.selected;
    if (input.skillDigest !== undefined) {
      if (input.skillDigest !== state.digest) throw stale();
      requireValid(input.chatSkills === undefined, '已儲存的配置請使用伺服器版本。');
    } else if (input.chatSkills !== undefined) {
      // rc.33 browsers only sent their own three short ids.
      if (state.version) throw stale();
      const legacy = input.chatSkills;
      requireValid(role !== 'reception' && Array.isArray(legacy) && new Set(legacy).size === legacy.length &&
        legacy.every(key => typeof key === 'string' && Object.hasOwn(chatAgents[role].skills, key)), '不支援此舊版 Skill。');
      ids = legacy.map(key => specialtyId(role, key));
    }
    const chosen = state.items.filter(entry => ids.includes(entry.id));
    if (chosen.length !== ids.length) throw stale();
    return {
      skillIds: chosen.map(entry => entry.id),
      skillDefinitions: Object.fromEntries(chosen.map(entry => [entry.id, [entry.name, entry.description]])),
      chatVersions: Object.fromEntries(chosen.map(entry => [entry.id, entry.version])),
      chatExternal: chosen.filter(entry => !entry.builtIn)
    };
  }
  function allowed(settings) {
    if (!settings?.chatVersions) return true;
    const available = new Map(catalog().map(item => [item.id, item]));
    return settings.skillIds.every(id => {
      const item = available.get(id);
      return item && item.version === settings.chatVersions[id] &&
        JSON.stringify([item.name, item.description]) === JSON.stringify(settings.skillDefinitions[id]);
    });
  }
  function authorise(role, desk, input, chosen) {
    if (!chosen.length || ['local','image'].includes(desk.tool)) {
      requireValid(input.skillConsentId === undefined, '此回合無需 Skill 同意。');
      return;
    }
    requireValid(isRecordId(input.requestId), '自訂 Skill 需本次要求識別碼。');
    const now = clock().getTime();
    const { skillConsentId, consentId, ...body } = input;
    const key = deskDigest([role, Object.entries(body).sort(([a], [b]) => a.localeCompare(b)), desk, chosen]);
    for (const [id, item] of prompts) if (item.until <= now) prompts.delete(id);
    if (skillConsentId === undefined) {
      if (prompts.size >= 64) prompts.delete(prompts.keys().next().value);
      const ticket = randomUUID();
      prompts.set(ticket, { role, key, until: now + 300000 });
      return { needsSkillConsent: true, skillConsentId: ticket, model: desk.model, provider: desk.provider,
        role: chatAgents[role].title, skills: chosen.map(({ name, version, description }) => ({ name, version, description })) };
    }
    requireValid(isRecordId(skillConsentId) && prompts.get(skillConsentId)?.key === key,
      'Skill 外送確認已失效或本次要求有所變更，請再確認。');
  }
  return { view, save, resolve, allowed, authorise, consume: id => prompts.delete(id), revoke: () => prompts.clear(),
    assignments() {
      const items = catalog();
      return Object.entries(chatAgents).map(([id, agent]) => ({ name: agent.title, ids: assignment(id, items).selected }));
    }
  };
}
