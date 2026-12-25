import { join } from 'node:path';
import { dashboardServer } from './server.js';
import { createAdkTaskService } from './adk-task-service.js';
import { chatModels } from './reception-chat.js';
import { modelKeys } from './model-keys.js';

// Bind the port before touching the queue. A second start must not interrupt a running job.
export async function agentDashboard({ dataDir, keys = modelKeys(), geminiKey = keys.gemini,
  groqKey = keys.groq, routerKey = keys.openrouter, nvidiaKey = keys.nvidia, ...options }) {
  let adk;
  try {
    adk = await import('../adk/reception-runner.mjs');
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    console.warn('ADK 尚未安裝，請執行 npm.cmd ci --prefix adk --ignore-scripts 後重啟。');
    return dashboardServer({ dataDir, geminiKey, ...options });
  }
  const key = geminiKey?.trim() ?? '';
  const chatKeys = { gemini: key, groq: groqKey?.trim(), openrouter: routerKey?.trim(), nvidia: nvidiaKey?.trim() };
  let tasks;
  const server = dashboardServer({ dataDir, ...options, geminiKey: key, getAdkTasks: () => tasks });
  server.once('listening', () => {
    try {
      tasks = createAdkTaskService(join(dataDir, 'reception-agent'), (emit, signal, mode, context) =>
        adk.runReceptionAdk(emit, signal, { ...context, mode, geminiKey: key, chatKeys }),
        options.clock ?? (() => new Date()), key ? adk.geminiMeeting : undefined,
        { reference: adk.meetingReference, followUpQuestion: adk.followUpQuestion, desk: true, chatModels: chatModels(chatKeys) });
    } catch {
      console.error('櫃檯 Agent 儲存區未能開啟。本次未啟用 ADK。');
    }
  });
  return server;
}
