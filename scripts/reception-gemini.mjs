import { parseArgs } from 'node:util';
import { receptionCases, receptionLimits, receptionModel, receptionModels, runReceptionGemini } from '../src/reception-gemini.js';

try {
  const { values } = parseArgs({ options: {
    live: { type: 'boolean' },
    case: { type: 'string' },
    model: { type: 'string', default: receptionModel }
  } });
  if (!receptionModels.includes(values.model)) throw new Error();
  if (!values.live) {
    console.log(JSON.stringify({ role: '櫃檯小姐', cloud: 'Gemini', model: values.model,
      availableModels: receptionModels, cases: receptionCases, ...receptionLimits, tools: [] }, null, 2));
  } else {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.once('SIGINT', cancel);
    try {
      const result = await runReceptionGemini(values.case, {
        model: values.model, key: process.env.GEMINI_API_KEY, signal: controller.signal
      });
      console.log(JSON.stringify(result, null, 2));
      if (result.status === 'failed') process.exitCode = 1;
    } finally {
      process.off('SIGINT', cancel);
    }
  }
} catch {
  console.error('用法：node scripts/reception-gemini.mjs [--live --case S01] [--model 可用的 Gemini 型號]');
  process.exitCode = 1;
}
