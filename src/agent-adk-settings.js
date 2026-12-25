import { createHash } from 'node:crypto';
import { roles, skills } from '../public/guild-catalog.js';
import { receptionLimits, receptionModel, receptionModels } from './reception-gemini.js';
import { fields, requireValid } from './validation.js';

const tones = {
  concise: '專業、平實、精簡，直接列出重點。',
  formal: '使用正式、禮貌的繁體中文文書語氣，保留原文的不確定性。'
};
const defaultModels = {
  reception: receptionModel,
  'guild-master': 'gemini-3.8-flash',
  mine: 'gemini-3.5-flash-lite',
  forge: 'gemini-3.8-flash'
};

export function agentOptions(roleId, sharedSkills, identity) {
  const baseIds = roles[identity?.templateId ?? roleId].skillIds;
  const available = sharedSkills
    ? sharedSkills.filter(skill => skill.enabled && (!skill.builtIn || baseIds.includes(skill.id)))
      .map(skill => [skill.id, [skill.name, skill.description]])
    : baseIds.map(id => [id, skills[id]]);
  return {
    models: identity ? [receptionModel] : [...new Set([defaultModels[roleId], ...receptionModels, ...(roleId === 'reception' ? [] : [defaultModels.mine])])],
    tones,
    skills: Object.fromEntries(available),
    offlineOnly: Boolean(identity)
  };
}

export function defaultAgentSettings(roleId) {
  return { version: 0, mode: 'offline', model: defaultModels[roleId] ?? receptionModel, tone: 'concise', prompt: '', skillIds: [] };
}

export function agentModelConfig(roleId, model) {
  const flash = model === 'gemini-3.8-flash';
  const largeBudget = flash && (roleId === 'guild-master' || roleId === 'forge');
  return {
    maxOutputTokens: largeBudget ? 2048 : receptionLimits.maxOutputTokens,
    httpOptions: { retryOptions: { attempts: 1 } },
    ...(flash ? { thinkingConfig: { thinkingLevel: 'LOW' } } : {})
  };
}

export function validateAgentSettings(roleId, input, options = agentOptions(roleId)) {
  fields(input, ['version', 'mode', 'model', 'tone', 'prompt', 'skillIds']);
  const skillIds = Object.keys(options.skills);
  requireValid(Number.isSafeInteger(input.version) && input.version >= 0 &&
    (input.mode === 'offline' || (!options.offlineOnly && input.mode === 'gemini')) && options.models.includes(input.model) &&
    typeof input.tone === 'string' && Object.hasOwn(tones, input.tone) && typeof input.prompt === 'string' &&
    input.prompt.length <= 1500 && Array.isArray(input.skillIds) && input.skillIds.length <= 12 &&
    input.skillIds.every(id => skillIds.includes(id)) && new Set(input.skillIds).size === input.skillIds.length,
  'Agent 設定不符。請使用此角色清單內的模型、語氣及 Skills。');
  return { version: input.version + 1, mode: input.mode, model: input.model, tone: input.tone,
    prompt: input.prompt.trim(), skillIds: skillIds.filter(id => input.skillIds.includes(id)) };
}

export function agentInstructions(roleId, settings) {
  if (!settings) return '';
  const role = settings.identity ?? roles[roleId];
  return [
    roleId === 'reception' ? '角色：公會櫃檯小姐，負責整理合成會議文書。' : '角色：' + role.name + '，' + role.duties + '。',
    '語氣：' + tones[settings.tone],
    settings.prompt && '自訂系統提示詞：' + settings.prompt,
    ...settings.skillIds.map(id => 'Skill · ' + (settings.skillDefinitions?.[id] ?? skills[id]).join('：'))
  ].filter(Boolean).join('\n');
}

export function agentSettingsDigest(roleId, base, settings) {
  return createHash('sha256').update(JSON.stringify([
    base.digest, settings, agentInstructions(roleId, settings), agentModelConfig(roleId, settings.model)
  ])).digest('hex');
}
