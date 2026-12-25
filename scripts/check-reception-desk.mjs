import { runReceptionAdk } from '../adk/reception-runner.mjs';
import { randomUUID } from 'node:crypto';
import { chatModels, planDeskTurn } from '../src/reception-chat.js';
import { receptionModel } from '../src/reception-gemini.js';

const cases = [
  '合成資料：十二月二十五日核對展板，負責人待定。請用一句繁體中文整理。',
  '搜尋 IANA Example Domains 官方網站。請說明用途並附上來源。',
  '請閱讀 https://example.org/ 的標題與內容，以繁體中文簡述用途。'
];
const geminiKey = process.env.GEMINI_API_KEY?.trim();
if (!process.argv.includes('--confirm-free') || !geminiKey) {
  console.log('請確認 GEMINI_API_KEY 所屬專案未啟用付費。合成委託送至 Google Gemini，搜尋關鍵字送至 DuckDuckGo，不讀取工作台資料。');
  console.log(cases);
  console.log('確認後執行 node scripts/check-reception-desk.mjs --confirm-free');
  process.exitCode = 1;
} else {
  const chatKeys = { gemini: geminiKey };
  for (const objective of cases) {
    const desk = planDeskTurn({ action: 'desk.chat', objective, model: receptionModel, thread: randomUUID() }, null, chatModels(chatKeys));
    let chunks = 0;
    try {
      const result = await runReceptionAdk(() => { chunks++; }, AbortSignal.timeout(60_000),
        { mode: 'gemini', chatKeys, desk });
      if (desk.tool === 'web' && (!result.links.length || result.searchOnly)) throw Object.assign(new Error(), { code: 'grounding' });
      if (!result.text?.trim() || !chunks) throw new Error('empty');
      console.log(desk.title, desk.model, '收到回覆', result.text.length, '字，串流', chunks, '段，來源', result.links.length, '筆。');
    } catch (error) {
      const code = ['credential', 'connection', 'quota', 'model', 'grounding', 'format'].includes(error.code)
        ? error.code : 'execution';
      console.error(desk.title, '未通過', code);
      process.exitCode = 1;
      if (['credential', 'connection', 'quota', 'model'].includes(code)) break;
    }
  }
}
