import { specialtySkills } from '../public/chat-agents.js';
import { randomUUID } from 'node:crypto';
import { skills as catalogSkills } from '../public/guild-catalog.js';
import { fields, InputError, isRecordId, requireValid } from './validation.js';

const builtInSkills = { ...catalogSkills, ...specialtySkills };

export const agentTemplates = {
  'guild-master': '專案規劃',
  mine: '機制研究',
  forge: '原型規格'
};

function text(value, limit, label) {
  requireValid(typeof value === 'string' && value.length <= limit && value.trim(), label + '必須填寫，最多 ' + limit + ' 字。');
  return value.trim();
}

export function createAgentRegistry(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS custom_agents (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, duties TEXT NOT NULL, templateId TEXT NOT NULL,
    status TEXT NOT NULL, version INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS agent_skills (
    id TEXT PRIMARY KEY, name TEXT, description TEXT, enabled INTEGER NOT NULL
  );`);
  const skillColumns = new Set(db.prepare('PRAGMA table_info(agent_skills)').all().map(({ name }) => name));
  if (!skillColumns.has('source')) db.exec("ALTER TABLE agent_skills ADD COLUMN source TEXT NOT NULL DEFAULT ''");
  if (!skillColumns.has('version')) db.exec('ALTER TABLE agent_skills ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
  if (!skillColumns.has('reviewStatus')) db.exec("ALTER TABLE agent_skills ADD COLUMN reviewStatus TEXT NOT NULL DEFAULT 'pending'");
  const getAgent = db.prepare('SELECT * FROM custom_agents WHERE id = ?');
  const allAgents = db.prepare('SELECT * FROM custom_agents ORDER BY rowid');
  const liveRuns = db.prepare(`SELECT 1 FROM runs WHERE roleId = ?
    AND (status IN ('ready', 'queued', 'held', 'scheduled', 'running') OR (status = 'done' AND reviewedAt IS NULL)) LIMIT 1`);
  const allSkills = db.prepare('SELECT * FROM agent_skills ORDER BY rowid');
  const getSkill = db.prepare('SELECT * FROM agent_skills WHERE id = ?');

  return {
    agent(id) { return typeof id === 'string' ? getAgent.get(id) : undefined; },
    agents() { return allAgents.all(); },
    skills() {
      const saved = allSkills.all();
      const overrides = new Map(saved.map(item => [item.id, item.enabled]));
      return [
        ...Object.entries(builtInSkills).map(([id, [name, description]]) =>
          ({ id, name, description, enabled: overrides.get(id) !== 0, builtIn: true })),
        ...saved.filter(item => item.name !== null).map(item => ({ ...item, enabled: Boolean(item.enabled), builtIn: false }))
      ];
    },
    changeAgent(input) {
      if (input?.action === 'agent.add') {
        fields(input, ['action', 'name', 'duties', 'templateId']);
        const name = text(input.name, 48, '角色名稱');
        const duties = text(input.duties, 240, '角色職責');
        requireValid(typeof input.templateId === 'string' && Object.hasOwn(agentTemplates, input.templateId), '請選擇合成任務模板。');
        const id = randomUUID();
        db.prepare("INSERT INTO custom_agents VALUES (?, ?, ?, ?, 'active', 1)").run(id, name, duties, input.templateId);
        return id;
      }
      const editing = input?.action === 'agent.edit';
      fields(input, editing ? ['action', 'id', 'version', 'name', 'duties', 'templateId'] : ['action', 'id', 'version']);
      requireValid(isRecordId(input.id) && Number.isSafeInteger(input.version), '請選擇自訂 Agent。');
      const saved = getAgent.get(input.id);
      if (!saved || saved.status === 'archived' || saved.version !== input.version) {
        throw new InputError('角色已封存、找不到，或已在其他頁面更新。', 409);
      }
      if (editing) {
        const name = text(input.name, 48, '角色名稱');
        const duties = text(input.duties, 240, '角色職責');
        requireValid(typeof input.templateId === 'string' && Object.hasOwn(agentTemplates, input.templateId), '請選擇合成任務模板。');
        db.prepare('UPDATE custom_agents SET name = ?, duties = ?, templateId = ?, version = version + 1 WHERE id = ?')
          .run(name, duties, input.templateId, saved.id);
      } else {
        const statuses = { 'agent.enable': 'active', 'agent.disable': 'disabled', 'agent.archive': 'archived' };
        requireValid(Object.hasOwn(statuses, input.action), 'Agent 操作不符。');
        if (input.action === 'agent.archive' && (saved.status !== 'disabled' || liveRuns.get(saved.id))) {
          throw new InputError('請先停用角色，處理未結束的任務並審查已完成的成果。', 409);
        }
        db.prepare('UPDATE custom_agents SET status = ?, version = version + 1 WHERE id = ?')
          .run(statuses[input.action], saved.id);
      }
      return saved.id;
    },
    changeSkill(input) {
      const editing = input?.action === 'skill.edit';
      if (input?.action === 'skill.add' || editing) {
        fields(input, ['action', 'name', 'description', ...(editing ? ['id', 'version'] : [])], ['source']);
        const name = text(input.name, 48, 'Skill 名稱');
        const description = text(input.description, 600, 'Skill 指引');
        const source = Object.hasOwn(input, 'source') ? input.source : '';
        requireValid(typeof source === 'string' && source.length <= 240, 'Skill 來源最多 240 字。');
        if (editing) {
          const saved = getSkill.get(text(input.id, 48, 'Skill ID'));
          if (!saved?.name || saved.version !== input.version) throw new InputError('Skill 已更新或移除，請重新載入。', 409);
          db.prepare(`UPDATE agent_skills SET name = ?, description = ?, source = ?, version = version + 1,
            reviewStatus = 'pending' WHERE id = ?`).run(name, description, source.trim(), saved.id);
        } else {
          db.prepare('INSERT INTO agent_skills (id, name, description, enabled, source) VALUES (?, ?, ?, 1, ?)')
            .run(randomUUID(), name, description, source.trim());
        }
        return;
      }
      if (input?.action === 'skill.review') {
        fields(input, ['action', 'id', 'version', 'status']);
        requireValid(isRecordId(input.id) && ['pending', 'approved'].includes(input.status), 'Skill 審查狀態不符。');
        const saved = getSkill.get(input.id);
        if (!saved?.name || saved.version !== input.version) throw new InputError('Skill 已更新或移除，請重新載入。', 409);
        db.prepare('UPDATE agent_skills SET reviewStatus = ? WHERE id = ?').run(input.status, saved.id);
        return;
      }
      fields(input, ['action', 'id']);
      requireValid(typeof input.id === 'string' && ['skill.enable', 'skill.disable', 'skill.remove'].includes(input.action), 'Skill 操作不符。');
      const builtIn = Object.hasOwn(builtInSkills, input.id);
      const existing = getSkill.get(input.id);
      if (!builtIn && !existing) throw new InputError('找不到此 Skill。', 404);
      if (input.action === 'skill.remove') {
        requireValid(!builtIn, '內建 Skill 可停用，保留目錄項目。');
        db.prepare('DELETE FROM agent_skills WHERE id = ?').run(input.id);
        return;
      }
      db.prepare(`INSERT INTO agent_skills (id, enabled) VALUES (?, ?)
        ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled`).run(input.id, Number(input.action === 'skill.enable'));
    }
  };
}
