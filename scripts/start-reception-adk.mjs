import { resolve } from 'node:path';
import { followUpQuestion, geminiMeeting, guildAdkProfiles, meetingReference, runReceptionAdk } from '../adk/reception-runner.mjs';
import { createAdkTaskService } from '../src/adk-task-service.js';
import { chatModels } from '../src/reception-chat.js';
import { modelKeys } from '../src/model-keys.js';
import { dashboardServer, defaultDataDirectory, listen } from '../src/server.js';
import { forgePrototypeVersion, runForgePrototype } from '../src/forge-prototype.js';

const dataDir = resolve(defaultDataDirectory, 'reception-adk-validation');
const clock = () => new Date();
const chatKeys = modelKeys();
const geminiKey = chatKeys.gemini;
const enableCodex = process.argv.includes('--with-codex-sync');
let adkTasks;
let readKnowledge;
const server = dashboardServer({
  dataDir, clock, getAdkTasks: () => adkTasks, geminiKey: '',
  configureAdkKnowledge: load => { readKnowledge = load; },
  ...(enableCodex ? {} : { codexConnect() { throw new Error('ADK 離線試跑停用 Codex 同步。'); } })
});
try {
  // Claim the validation port before opening its persistent job store.
  await listen(server, 4319);
  adkTasks = createAdkTaskService(dataDir, (emit, signal, mode, context) =>
    runReceptionAdk(emit, signal, { ...context, mode, geminiKey, chatKeys }), clock, geminiKey ? geminiMeeting : undefined,
    { reference: meetingReference, followUpQuestion, profiles: guildAdkProfiles, readKnowledge, desk: true, chatModels: chatModels(chatKeys),
      prototype: { version: forgePrototypeVersion, run: runForgePrototype } });
  const stop = () => {
    adkTasks.close();
    server.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  console.log('櫃檯 ADK 驗證 http://127.0.0.1:' + server.address().port + '/?view=reception');
} catch (error) {
  if (server.listening) server.close();
  throw error;
}
