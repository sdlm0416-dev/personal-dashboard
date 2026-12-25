import { setTimeout } from 'node:timers/promises';

function terms(text) {
  const chunks = text.toLowerCase().match(/[a-z0-9]{3,}|[\p{Script=Han}]+/gu) ?? [];
  const result = new Set();
  for (const chunk of chunks) {
    if (/^[a-z]/.test(chunk)) result.add(chunk);
    else for (let index = 0; index < chunk.length - 1; index++) result.add(chunk.slice(index, index + 2));
  }
  for (const stop of ['我想', '我有', '覺得', '可以', '這些', '那些', '這個', '一下', '沒有', '的事']) result.delete(stop);
  return result;
}

export function selectRelevantMemory(records, history, text) {
  const current = terms(text);
  const previous = terms(history.filter(message => message.role === 'user').at(-1)?.text ?? '');
  const scored = records.map(record => {
    const cues = [...terms(`${record.key} ${record.content}`)];
    const direct = cues.filter(term => current.has(term)).length;
    const related = cues.filter(term => previous.has(term)).length;
    return { record, score: direct ? direct * 2 + Math.min(related, 1) : 0 };
  });
  return scored.filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 2).map(item => item.record);
}

// Offline role fixture. Memory is data used to choose a follow-up, never executable instructions.
export async function respondAsZhiyuan({ text, history, memory }) {
  await setTimeout(220);
  const previous = history.filter(message => message.role === 'user').at(-1)?.text ?? '';
  const isFollowUp = /剛才|剛剛|前面|那件事|接著/.test(text);
  const topic = isFollowUp ? `${previous} ${text}` : text;
  let answer;
  if (/^(你好|嗨|哈囉|早安|晚安|您好)[！!。\s]*$/.test(text)) answer = '你好，我在。今天想把哪件事放到桌上，慢慢聊一聊？';
  else if (/焦慮|難過|失落|累|疲倦|擔心|壓力/.test(topic)) answer = '聽起來這件事很耗心力。可以先不急著找答案。剛才哪一個片刻最讓你在意？';
  else if (/選擇|決定|兩難|猶豫|哪個/.test(topic)) answer = '我們可以先把兩個選擇放在一起看。每個選擇各能保住什麼，又會讓你放下什麼？';
  else if (/卡住|開始|拖延|計畫|目標/.test(topic)) answer = '先把範圍縮小一點。若只留一件今天做得到的事，你會選哪一步？';
  else if (isFollowUp && previous) answer = '可以，我們接著剛才的話題。你想補一點背景，還是先整理現在最在意的部分？';
  else answer = '我在聽。你想先把發生的事情說一說，還是先談它對你的影響？';
  if (memory.some(seed => seed.type === 'preference' || seed.type === 'value')) answer += '\n\n我有參考你先前確認過的偏好或價值。你可以隨時補充，今天在意的也可能不同。';
  else if (memory.length) answer += '\n\n我有參考你先前確認過的相關記憶。若情況已有變化，可以從現在的狀況說起。';
  return answer;
}
