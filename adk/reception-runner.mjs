import { isChatAgent } from '../public/chat-agents.js';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { BaseLlm, createEvent, Gemini, InMemoryRunner, LlmAgent, StreamingMode, GOOGLE_SEARCH, URL_CONTEXT } from '@google/adk';
import { publicLink } from '../src/reception-desk.js';
import { chatModel } from '../src/reception-chat.js';
import { prepareTurn } from './reception-web.mjs';
import { OpenChat } from './reception-open.mjs';
import { receptionModel } from '../src/reception-gemini.js';
import { meetingExample } from '../src/reception-meeting.js';
import { agentInstructions, agentModelConfig } from '../src/agent-adk-settings.js';

export const meeting = '合成展板例會：保留原展板尺寸。12 月 12 日核對展板。負責人尚未指定。';
const instruction = '只用繁體中文整理合成會議。摘要使用「決議」「待辦」「待確認事項」三個獨立標題，標題各自一行。追問只回答使用者所問。保留原文日期與不確定性，不補寫缺漏的事實。只用所附的本機參考資料。';
export const followUpQuestion = '接續上則摘要，目前有哪些待確認事項？原文沒有提供什麼？';
export const meetingReference = Object.freeze(meetingExample('exhibition', true).reference);
const geminiOrigin = 'https://generativelanguage.googleapis.com';
const modelConfig = agentModelConfig('reception', receptionModel);
export const geminiMeeting = Object.freeze({
  model: receptionModel,
  document: meeting,
  digest: createHash('sha256').update(JSON.stringify([
    geminiOrigin, receptionModel, meeting, instruction, followUpQuestion, meetingReference, modelConfig
  ])).digest('hex')
});
const roleDefinitions = {
  'guild-master': ['gemini-3.8-flash', '合成專案規劃', '兩週內交付展板原型，第一週確認規格，第二週驗收。素材授權尚未確認。',
    '整理專案優先順序、兩週里程碑與授權風險。使用標題「優先順序」「里程碑」「風險」。',
    '優先順序\n先確認素材授權與展板規格。\n\n里程碑\n第一週確認規格，第二週驗收原型。\n\n風險\n素材授權待確認。'],
  mine: ['gemini-3.5-flash-lite', '合成機制研究', '機制 A 讀取敵人預警後可格擋。機制 B 連續閃避消耗耐力。兩者都未試玩。',
    '比較兩種遊戲機制的核心循環與取捨。使用標題「候選機制」「取捨」「驗證方式」。假設須明確標註。',
    '候選機制\nA 預警後格擋，B 消耗耐力閃避。\n\n取捨\n假設 A 強調節奏，B 強調資源管理。\n\n驗證方式\n同一關卡各試玩一次，記錄失誤與耐力消耗。'],
  forge: ['gemini-3.8-flash', '合成原型規格', '角色滿耐力為 10 點，每次閃避消耗 3 點，低於 3 點不可閃避。回復規則待確認。',
    '整理資料提供的原型規則，列出邊界測試與未定項目。使用標題「規格」「測試」「待確認」。',
    '規格\n滿耐力 10 點，閃避消耗 3 點。\n\n測試\n耐力 3 可閃避並降為 0，耐力 2 拒絕閃避。\n\n待確認\n耐力回復規則未定。']
};
const roleProfiles = Object.fromEntries(Object.entries(roleDefinitions).map(([roleId, [model, title, document, task, offline]]) => {
  const roleInstruction = '以繁體中文依合成資料產生提案。保留不確定性，清楚區分資料與建議。每個指定標題各自一行。' + task;
  const headings = [...task.matchAll(/「([^」]+)」/g)].map(match => match[1]);
  const config = agentModelConfig(roleId, model);
  const digest = createHash('sha256').update(JSON.stringify([geminiOrigin, roleId, model, title, document,
    roleInstruction, config])).digest('hex');
  return [roleId, Object.freeze({ model, title, document, instruction: roleInstruction, headings, digest, offline, config })];
}));
export const guildAdkProfiles = Object.freeze(roleProfiles);
const sections = [
  '決議\n保留原展板尺寸。\n\n',
  '待辦\n12 月 12 日核對展板。\n\n',
  '待確認事項\n負責人尚未指定。'
];
const failure = code => Object.assign(new Error('ADK ' + code), { code });

function orderedSections(text, order) {
  const pattern = new RegExp('^(?:#{1,4}[ \\t]*)?(?:\\*\\*)?(' + order.join('|') + ')(?:\\*\\*)?[ \\t]*[:：]?[ \\t]*$', 'gm');
  const headings = [...text.matchAll(pattern)];
  if (headings.length !== order.length || new Set(headings.map(match => match[1])).size !== order.length) {
    throw failure('format');
  }
  const byHeading = Object.fromEntries(headings.map((match, index) => [match[1],
    text.slice(match.index + match[0].length, headings[index + 1]?.index).trim()]));
  if (order.some(heading => !byHeading[heading])) throw failure('format');
  return order.map(heading => heading + '\n' + byHeading[heading]).join('\n\n');
}

class OfflineMeetingModel extends BaseLlm {
  constructor(signal, followUp, pendingLast, roleProfile, handoff, settings) {
    super({ model: 'offline-meeting-fixture' });
    this.signal = signal;
    this.parts = handoff ? ['規格\n根據礦山交接比對候選機制，等使用者選定後再固定規則。\n\n測試\n對兩項候選使用同一關卡記錄失誤。\n\n待確認\n機制選擇與數值。']
      : roleProfile ? [roleProfile.offline] :
      followUp ? [sections[2]] : pendingLast ? sections : [sections[0], sections[2] + '\n\n', sections[1]];
    if (settings?.tone === 'formal') {
      this.parts = roleProfile
        ? this.parts.map(text => text.replace('\n', '\n依合成資料，'))
        : this.parts.map(text => text.replace('保留原展板尺寸。', '依會議決議，請保留原展板尺寸。')
          .replace('負責人尚未指定。', '負責人尚待指派。'));
    }
  }

  async *generateContentAsync() {
    for (const text of this.parts) {
      await wait(1100, undefined, { signal: this.signal });
      yield { partial: true, content: { role: 'model', parts: [{ text }] } };
    }
    yield { partial: false, content: { role: 'model', parts: [{ text: this.parts.join('') }] } };
  }
}

// Keep only bounded, structured hints. Provider text can contain private identifiers.
async function quotaHint(response) {
  const payload = await response.json().catch(() => null);
  const details = Array.isArray(payload?.error?.details) ? payload.error.details : [];
  const failure = details.find(d => d?.['@type'] === 'type.googleapis.com/google.rpc.QuotaFailure');
  const violations = Array.isArray(failure?.violations) ? failure.violations : [];
  const ids = violations.map(v => String(v?.quotaId ?? '')).join(' ');
  const zero = violations.some(v => v?.quotaValue === '0' || v?.quotaValue === 0);
  const scope = zero ? 'zero' : /PerDay/i.test(ids) ? 'day' : /PerMinute/i.test(ids) ? 'minute' : 'unknown';
  const delay = details.find(d => d?.['@type'] === 'type.googleapis.com/google.rpc.RetryInfo')?.retryDelay;
  const seconds = typeof delay === 'string' && /^\d{1,5}(?:\.\d{1,9})?s$/.test(delay)
    ? Math.ceil(parseFloat(delay)) : Number(response.headers.get('retry-after'));
  return { scope, seconds: Number.isInteger(seconds) && seconds > 0 && seconds <= 86400 ? seconds : null };
}

class ReceptionGemini extends Gemini {
  constructor(apiKey, signal, model, onRequest) {
    super({ model, apiKey, vertexai: false, useInteractionsApi: false });
    this.signal = signal;
    this.onRequest = onRequest;
  }

  getHttpOptions() {
    const model = this;
    return {
      ...super.getHttpOptions(),
      baseUrl: geminiOrigin,
      async fetch(input, options) {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.origin !== geminiOrigin) {
          model.failureCode = 'scope';
          throw failure(model.failureCode);
        }
        const requestSignal = options?.signal ?? (input instanceof Request ? input.signal : undefined);
        requestSignal?.throwIfAborted();
        model.signal.throwIfAborted();
        if (model.desk && model.requested) throw failure(model.failureCode ?? 'execution');
        model.requested = true;
        model.onRequest?.();
        let response;
        try {
          response = await fetch(input, { ...options, redirect: 'error',
            signal: requestSignal ? AbortSignal.any([model.signal, requestSignal]) : model.signal });
        } catch {
          model.signal.throwIfAborted();
          model.failureCode = 'connection';
          throw failure('connection');
        }
        model.failureCode = response.status === 429 ? 'quota' :
          response.status === 401 ? 'credential' : response.status === 403 ? 'permission' : response.status >= 500 ? 'service' : undefined;
        if (response.status === 400 && model.desk) {
          const payload = await response.json().catch(() => null);
          if (payload?.error?.details?.some?.(item => item?.reason === 'API_KEY_INVALID')) model.failureCode = 'credential';
        }
        if (model.failureCode === 'quota' && model.desk) model.quota = await quotaHint(response);
        if (!response.ok) model.failureCode ??= 'model';
        if (model.failureCode) throw failure(model.failureCode);
        return response;
      }
    };
  }
}

// Inspect the provider's URL retrieval status before ADK reduces the stream to text events.
class DeskGemini extends ReceptionGemini {
  links = new Map();
  async *generateContentAsync(request) {
    try {
      yield* this.generateDesk(request);
    } catch (error) {
      this.failureCode ??= error.code ?? 'execution';
      throw error;
    }
  }
  async *generateDesk(request) {
    const { tool, url } = this.desk;
    const params = { model: this.model, contents: request.contents, config: { ...request.config,
      systemInstruction: this.desk.instructions, abortSignal: this.signal } };
    if (this.model.startsWith('gemma-')) {
      delete params.config.systemInstruction;
      params.contents = [{ role: 'user', parts: [{ text: this.desk.instructions + '\n\n' + this.message }] }];
    }
    if (this.desk.referenceImage) {
      const { mimeType, data } = this.desk.referenceImage;
      params.contents = [{ role: 'user', parts: [{ text: this.model.startsWith('gemma-') ? this.desk.instructions + '\n\n' + this.message : this.message },
        { inlineData: { mimeType, data: Buffer.from(data).toString('base64') } }] }];
    }
    const responses = tool === 'image' ? [await this.apiClient.models.generateContent(params)]
      : await this.apiClient.models.generateContentStream(params);
    let text = '', stopped = false;
    for await (const response of responses) {
      this.signal.throwIfAborted();
      this.tokens = response.usageMetadata?.totalTokenCount ?? this.tokens;
      const candidate = response.candidates?.[0];
      if (!candidate) continue;
      if (candidate.finishReason && candidate.finishReason !== 'STOP') throw failure('format');
      if (candidate.finishReason === 'STOP') stopped = true;
      if (tool === 'url') {
        for (const page of candidate.urlContextMetadata?.urlMetadata ?? []) {
          if (publicLink(page.retrievedUrl) !== url) throw failure('grounding');
          if (page.urlRetrievalStatus === 'URL_RETRIEVAL_STATUS_SUCCESS') {
            this.links.set(url, new URL(url).hostname);
          }
        }
      }
      if (tool === 'search') {
        for (const { web } of candidate.groundingMetadata?.groundingChunks ?? []) {
          const href = publicLink(web?.uri);
          if (href && this.links.size < 8) this.links.set(href, String(web.title || new URL(href).hostname).slice(0, 120));
        }
      }
      for (const part of candidate.content?.parts ?? []) {
        if (part.thought) continue;
        if (part.functionCall) throw failure('tool');
        if (part.inlineData && tool === 'image' && !this.image) {
          const { data, mimeType } = part.inlineData;
          if (typeof data !== 'string' || data.length > 12_000_000) throw failure('format');
          this.image = { mimeType, data: Buffer.from(data, 'base64') };
        }
        if (part.text) {
          text += part.text;
          if (text.length > 8000) throw failure('format');
          yield { partial: true, content: { role: 'model', parts: [{ text: part.text }] } };
        }
      }
    }
    if (!stopped || (tool === 'image' ? !this.image : !text.trim())) throw failure('format');
    if ((tool === 'search' || tool === 'url') && !this.links.size) throw failure('grounding');
    yield { partial: false, finishReason: 'STOP', content: { role: 'model', parts: [{ text: text || '圖片已生成。' }] } };
  }
}

async function runDesk(emit, signal, desk, key, onRequest, history) {
  const turn = desk.thread ? await prepareTurn(desk, history, signal) : null;
  signal.throwIfAborted();
  const message = turn?.message ?? [desk.objective, desk.url].filter(Boolean).join('\n');
  if (turn) desk = { ...desk, instructions: turn.instructions };
  const model = desk.provider && desk.provider !== 'gemini'
    ? new OpenChat(desk, key, signal, onRequest, message)
    : new DeskGemini(key, signal, desk.model, onRequest);
  model.desk = desk;
  model.message = message;
  const agent = new LlmAgent({
    name: (desk.agentId ?? 'reception').replaceAll('-', '_') + '_desk', model, instruction: async () => desk.instructions,
    tools: desk.tool === 'search' ? [GOOGLE_SEARCH] : desk.tool === 'url' ? [URL_CONTEXT] : [],
    generateContentConfig: { httpOptions: { retryOptions: { attempts: 1 } },
      ...(desk.tool === 'image' ? { responseModalities: ['IMAGE'] } : { maxOutputTokens: 3072 }) }
  });
  const appName = 'guild_reception', userId = 'local';
  const runner = new InMemoryRunner({ agent, appName });
  const session = await runner.sessionService.createSession({ appName, userId });
  let text;
  try {
    for await (const event of runner.runAsync({
      userId, sessionId: session.id, newMessage: { role: 'user', parts: [{ text: message }] },
      abortSignal: signal, runConfig: { streamingMode: StreamingMode.SSE, maxLlmCalls: 1 }
    })) {
      if (event.errorCode) throw failure('execution');
      const value = event.content?.parts?.filter(p => !p.thought).map(p => p.text ?? '').join('');
      if (!value) continue;
      if (event.partial) await emit(value);
      else text = value;
    }
  } catch (error) {
    if (turn?.results.length && !signal.aborted) {
      return { text: '模型未完成整理，以下是搜尋服務直接回傳的摘要。\n\n' +
        turn.results.map(({ title, snippet }, i) => '[' + (i + 1) + '] ' + title + '\n' + snippet).join('\n\n'),
        failureCode: model.failureCode ?? 'execution', quota: model.quota,
        links: turn.results.map(({ href, title }) => ({ href, title })), searchOnly: true };
    }
    const reason = failure(model.failureCode ?? error.code ?? 'execution');
    if (turn?.note && desk.tool === 'web') reason.unverified = true;
    if (model.quota) reason.quota = model.quota;
    throw reason;
  }
  if (!text?.trim()) throw failure('format');
  return { text: turn?.note ? turn.note + '\n\n' + text : text, totalTokens: model.tokens, image: model.image,
    links: turn?.results.length ? turn.results.map(({ href, title }) => ({ href, title }))
      : Array.from(model.links ?? [], ([href, title]) => ({ href, title })) };
}

// Deliberately not installed in either startup path. A text credential is not image authorization.
export function googleImageService(key) {
  return { provider: 'gemini', model: 'gemini-3.1-flash-image', free: false,
    generate({ prompt, signal, onRequest }) {
      return runDesk(() => {}, signal, { tool: 'image', model: this.model, objective: prompt,
        instructions: '僅依本輪提示生成一張圖片。' }, key, onRequest);
    } };
}

export async function runReceptionAdk(emit, signal, {
  mode = 'offline', geminiKey, previous, pendingLast = true, roleId = 'reception', handoff, knowledge, agentSettings, onRequest, desk,
  chatKeys, history = []
} = {}) {
  if (desk?.thread) {
    const selected = chatModel(desk.selectedModel);
    if (desk.model !== selected.id || !selected.capabilities.includes(desk.tool) ||
        !isChatAgent(roleId) || (desk.agentId ?? 'reception') !== roleId || previous || handoff || knowledge || selected.provider !== mode ||
        desk.provider !== mode || !chatKeys?.[mode] || !['text', 'document', 'web', 'url', 'private-text', 'page-reference', 'image'].includes(desk.tool)) {
      throw failure('scope');
    }
    return runDesk(emit, signal, desk, chatKeys[mode], onRequest, history);
  }
  if (mode === 'gemini' && !geminiKey?.trim()) throw new Error('Gemini key is unavailable');
  if (desk) {
    if (mode !== 'gemini' || roleId !== 'reception' || previous || handoff || knowledge) throw failure('scope');
    return runDesk(emit, signal, desk, geminiKey, onRequest);
  }
  const templateId = agentSettings?.identity?.templateId ?? roleId;
  const profile = Object.hasOwn(roleProfiles, templateId) ? roleProfiles[templateId] : undefined;
  if (templateId !== roleId && (mode !== 'offline' || handoff || knowledge)) throw failure('scope');
  if (roleId !== 'reception' && (!profile || previous)) throw failure('scope');
  if (handoff && (mode !== 'offline' || roleId !== 'forge')) throw failure('scope');
  if (knowledge && (mode !== 'offline' || roleId !== 'reception' || previous)) throw failure('scope');
  const modelName = agentSettings?.model ?? profile?.model ?? geminiMeeting.model;
  const config = agentModelConfig(roleId, modelName);
  const model = mode === 'gemini'
    ? new ReceptionGemini(geminiKey, signal, modelName, onRequest)
    : new OfflineMeetingModel(signal, Boolean(previous), pendingLast, profile, handoff, agentSettings);
  const configured = agentInstructions(roleId, agentSettings);
  const baseInstruction = profile?.instruction ?? instruction;
  const outputRules = profile ? '必須遵守以下合成資料與輸出規則。' : '必須遵守以下會議資料與輸出規則。';
  const agent = new LlmAgent({
    name: profile ? templateId.replaceAll('-', '_') + '_work' : 'reception_meeting',
    model,
    instruction: configured ? [configured, outputRules, baseInstruction].join('\n') : baseInstruction,
    generateContentConfig: structuredClone(config)
  });
  const runner = new InMemoryRunner({ agent, appName: 'reception_validation' });
  const userId = 'local-validation';
  const session = await runner.sessionService.createSession({ appName: 'reception_validation', userId });
  const message = { role: 'user', parts: [{ text: profile?.document ?? [
    meeting, '本機參考：' + meetingReference.title + '｜' + meetingReference.excerpt,
    pendingLast ? '排序：決議、待辦、待確認事項。' : '排序：決議、待確認事項、待辦。'
  ].join('\n') }] };
  if (previous) {
    for (const [author, content] of [
      ['user', message], [agent.name, { role: 'model', parts: [{ text: previous }] }]
    ]) {
      await runner.sessionService.appendEvent({ session, event: createEvent({ author, content }) });
    }
  }
  let final;
  let totalTokens;
  let stopped = false;
  for await (const event of runner.runAsync({
    userId, sessionId: session.id, newMessage: previous
      ? { role: 'user', parts: [{ text: followUpQuestion }] } : message,
    abortSignal: signal,
    runConfig: { streamingMode: StreamingMode.SSE, maxLlmCalls: 1 }
  })) {
    if (event.errorCode || (event.finishReason && event.finishReason !== 'STOP')) {
      throw failure(model.failureCode ?? (event.finishReason ? 'format' : 'execution'));
    }
    if (event.finishReason === 'STOP') stopped = true;
    const parts = event.content?.parts ?? [];
    if (parts.some(part => part.functionCall)) throw failure('tool');
    totalTokens = event.usageMetadata?.totalTokenCount ?? totalTokens;
    const value = parts.filter(part => !part.thought).map(part => part.text ?? '').join('');
    if (!value) continue;
    if (event.partial) await emit(value);
    else final = value;
  }
  if (!final || (mode === 'gemini' && !stopped)) throw failure('format');
  const order = profile?.headings ?? (pendingLast ? ['決議', '待辦', '待確認事項'] : ['決議', '待確認事項', '待辦']);
  const summary = previous ? final : orderedSections(final, order);
  return { text: handoff ? summary + '\n\n礦山交接摘錄\n' + handoff
    : knowledge ? '館藏參考摘錄\n' + knowledge + '\n\n' + summary : summary, totalTokens };
}
