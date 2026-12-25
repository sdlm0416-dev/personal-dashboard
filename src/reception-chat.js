import { fields, isRecordId, requireValid, InputError } from './validation.js';
import { deskPreview, publicLink } from './reception-desk.js';
import { receptionModel } from './reception-gemini.js';

// Only server-approved IDs select endpoints. No request or saved prompt can supply an API key or host.
const catalog = [
  { id: receptionModel, provider: 'gemini', label: 'Gemini 3.1 Flash-Lite' },
  { id: 'gemini-3.8-flash', provider: 'gemini', label: 'Gemini 3.8 Flash' },
  { id: 'gemini-3.5-flash-lite', provider: 'gemini', label: 'Gemini 3.5 Flash-Lite' },
  { id: 'gemma-4-26b-a4b-it', provider: 'gemini', label: 'Gemma 4 · 26B A4B' },
  { id: 'gemma-4-31b-it', provider: 'gemini', label: 'Gemma 4 · 31B' },
  { id: 'openai/gpt-oss-20b', provider: 'groq', label: 'Groq · GPT-OSS 20B' },
  { id: 'openai/gpt-oss-120b', provider: 'groq', label: 'Groq · GPT-OSS 120B' },
  { id: 'qwen/qwen3.8-27b', provider: 'groq', label: 'Groq · Qwen 3.8 27B' },
  { id: 'openrouter/free', provider: 'openrouter', label: 'OpenRouter · 免費自動路由' },
  { id: 'openai/gpt-oss-120b:free', provider: 'openrouter', label: 'OpenRouter · GPT-OSS 120B :free' },
  { id: 'nvidia/nemotron-3.5-bolt-e4b', provider: 'nvidia', label: 'NVIDIA NIM · Nemotron 3.5 Bolt E4B（原型）' }
].map(item => ({ ...item, capabilities: ['text', 'document', 'web', ...(item.id.startsWith('gemini-') ? ['url'] : [])] }));
export function chatModels(keys) {
  return catalog.filter(model => keys[model.provider]?.trim());
}

export function chatModel(id) {
  const model = catalog.find(item => item.id === id);
  if (!model) throw new InputError('請選擇櫃檯支援的模型。');
  return model;
}

const noNetwork = /(?:不要|不用|不需|禁止|不必|別|無需|請勿|不得|不准|不可|不|勿).{0,6}(?:搜|查|上網|連網|聯網|讀取網頁|瀏覽)|離線回答|僅依(?:據)?(?:原文|下文)|\b(?:offline|no (?:web|search|browsing)|(?:don't|do not) (?:browse|search))\b/i;
// Treat an explicit transmission veto as stronger than any tool or model selection.
const veto = /(?:禁止|避免|不要|不允許|不准|請勿|不得|不可|不能|勿|別|不).{0,48}(?:外送|外傳|上傳|傳出|送出資料|雲端|第三方|外部|傳送|傳給|送給|傳至|送至|傳到|送到|發送|離開|公開|使用模型|呼叫模型)|(?:本機|本地)(?:限定|專用)|onlylocal|local(?:ly)?only|processlocally|staylocal|ondeviceonly|no(?:external|cloud|upload|model|api)|(?:donot|don[’']t|never|mustnot|cannot|can[’']t|without).{0,32}(?:send|share|upload|transmit|leave|cloud|external|models?|api)/i;
const needsSearch = /搜尋|搜索|上網|查證|查詢|查找|查一下|查一查|查資料|查閱|查查|幫我查|查最新|網路上|最新|目前有哪些|今日.{0,6}(?:天氣|新聞|股價|匯率)|即時|現在.{0,8}(?:價格|多少錢|天氣|匯率)|(?:哪些|推薦).{0,15}(?:模型|工具|產品|網站)|(?:模型|工具|產品|網站).{0,8}有哪些|附上?來源|參考連結|\b(?:search|browse|latest|current price|look up|google it)\b/i;
const sensitive = /(?:api[_ -]?key|password|passwd|bearer|token|密碼|身分證|個資|私人|機密|電話|病歷|住址|金鑰|secret|sk-[\w-]{10}|AIza[\w-]+|[\w.+-]+@[\w.-]+\.\w+|\d{8,})/i;

export function planDeskTurn(input, settings, available) {
  fields(input, ['action', 'objective', 'model', 'thread'], ['confirmImage', 'requestId', 'attachmentIds', 'consentId', 'access']);
  requireValid(input.requestId === undefined || isRecordId(input.requestId), '要求識別碼不符。');
  requireValid(input.attachmentIds === undefined || (Array.isArray(input.attachmentIds) && input.attachmentIds.length === 1 &&
    isRecordId(input.attachmentIds[0])), '一次限一個有效附件。');
  requireValid(isRecordId(input.thread) && typeof input.objective === 'string' && input.objective.trim() &&
    input.objective.length <= 4000, '請輸入 1 至 4,000 字的要求。');
  const objective = input.objective.trim();
  const intent = objective.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g, '').replace(/\s+/g, '');
  const local = input.model === 'local-only' || /離線|(?:僅|只|限|純|完全|全程|留在|不要離開).{0,9}(?:本機|本地|這台電腦)|(?:本機|本地)(?:處理|運算|執行|轉檔|完成)|(?:不要|不用|禁止|不得|不可|請勿|不能|別|不准|不許|不允許|勿|不)(?:再|使用|呼叫|送到|傳到|用|向|連接|任何|進行|自動|把資料|將資料){0,4}(?:外送|外傳|上傳|外發|雲端|外部|網路|模型|api)|local[-_]?only|offline|donotsend|noexternal/i.test(intent);
  const model = input.model === 'local-only' ? { provider: 'local', id: input.model } : chatModel(input.model);
  requireValid(model.provider === 'local' || available.some(item => item.id === model.id), '此模型尚未設定金鑰，請重新選擇。');
  const attached = Boolean(input.attachmentIds);
  const localOnly = local || veto.test(intent);
  const offline = noNetwork.test(intent) || noNetwork.test(objective) || localOnly || attached;
  const image = /^(?:請你|請|想請你|幫我|麻煩你|可以|給我|我想要?|能否|協助|可否|直接|來|為我|please){0,6}(?:生圖|畫(?!面|質|風)|繪製|作畫|(?:產生|生成|製作|設計|做).{0,80}(?:插畫|圖片|圖像|海報|圖示|照片|圖案|頭像|圖標|圖$|圖[，。！,!?]|張.{0,40}圖)|draw|paint|(?:generate|create|make).{0,36}(?:image|picture|illustration|photo|icon|poster|logo))/i.test(intent)
    && !/(?:提示詞|教學|怎麼|如何|prompt)/i.test(objective);
  const instruction = objective.split('\n')[0];
  // Inline conversions reserve following lines for data, while ordinary requests may span several lines.
  const inlineData = !attached && objective.includes('\n') && /轉成|轉為|轉換成|存成|另存|匯出|輸出/.test(instruction);
  const directive = inlineData ? instruction : objective;
  const destination = directive.split(/轉(?:換)?[成為到]|另存(?:成|為)?|輸出(?:成|為)?|存成|匯出(?:成|為)?|製作成|產出|整理成|convert.+?\bto\b/i).at(-1);
  const formats = [...destination.matchAll(/(?:txt|markdown|md|csv|excel|xlsx|pptx?|powerpoint|word|docx|pdf|純文字|簡報|文件)(?![a-z])/gi)];
  const target = (formats.filter(m => !['文件','簡報'].includes(m[0])).at(-1) ?? formats.at(-1))?.[0].toLowerCase();
  const format = ({ markdown: 'md', '純文字': 'txt', '文件': 'md', '簡報': 'pptx', ppt: 'pptx', powerpoint: 'pptx', word: 'docx', excel: 'xlsx' })[target] ?? target;
  const rewrite = /摘要|總結|重點|改寫|分析|撰寫|重寫|潤飾|翻譯|說明|解釋|寫一|分類|比較|建議|summari[sz]e|rewrite|translate/i.test(directive);
  const follow = !attached && /上面|上述|剛才|上一[則輪次]|上個|剛剛|以上|這些結果|前面/.test(objective);
  const exportLast = follow && !rewrite && /匯出|輸出|轉成|下載|存成|整理成|做成|製作成/.test(objective);
  const convert = attached && !rewrite && /轉[成換為檔]|另存|匯出|輸出|產出|列出|下載|擷取|提取|讀取|顯示|預覽|合計|加總|總計|convert|extract|export|sum/i.test(objective);
  const inline = !attached && !rewrite && format && /轉成|轉為|轉換成|存成|另存|匯出|輸出/.test(instruction) && objective.includes('\n');
  if (localOnly || convert || exportLast || inline) {
    requireValid(!attached || isRecordId(input.access), '請由原分頁上傳。');
    requireValid(!image && (convert || exportLast || inline || (attached && !rewrite && localOnly)),
      '僅本機模式不會連網或呼叫模型。可擷取文字、轉檔、合計或匯出上一則回答。');
    return { kind: 'desk', thread: input.thread, title: '本機文書', objective, tool: 'local', provider: 'local',
      model: 'local-only', selectedModel: model.id, fromProvider: model.provider, document: true,
      format: format ?? (exportLast ? 'md' : 'txt'), exportLast, label: '本機文書 · 無外送' };
  }
  requireValid(!image || !attached, '生圖不會傳送附件，請先移除附件。');
  const urls = objective.match(/https?:\/\/[^\s<>"'，。；！？）】]+/gi) ?? [];
  requireValid(urls.length <= 1 && urls.every(value => publicLink(value) && !/[?#\\]/.test(value)),
    '請只提供一個不含帳密、查詢參數或片段的公開 HTTPS 網址。');
  const document = Boolean(format && /產出|轉成|寫|整理|輸出|匯出|製作|生成|建立|存成|下載|做成|做一|草擬/.test(objective)) || /(?:整理|輸出|製作|產生|生成|寫|擬).{0,18}(?:文件|草稿|會議紀錄|報告|簡報|企劃書|公告|公文|markdown)|\bmarkdown\b/i.test(objective);
  let tool = document ? 'document' : 'text';
  let query, url;
  const readPage = !offline && urls.length && (/網站|看這|閱讀|摘要|整理|分析|讀取|網頁|這篇|這頁|連結內容|\bread\b|summarize/i.test(objective) || urls[0] === objective);
  if (image) {
    tool = 'image';
  } else if (readPage) {
    requireValid(urls.length === 1 && publicLink(urls[0]) && !/[?#]/.test(urls[0]), '請只貼一個不含帳密、查詢參數或片段的公開 HTTPS 網址。');
    url = publicLink(urls[0]);
    if (model.capabilities.includes('url')) tool = 'url';
    else tool = 'page-reference';
  } else if (!offline && !urls.length && (!follow || /重新搜尋|再次查詢/.test(objective)) && needsSearch.test(objective.split('\n')[0]) &&
      (!document || /搜尋|搜索|上網|查證|查詢|最新|附上?來源/.test(objective.split('\n')[0]))) {
    const first = objective.split(/[\r\n。；？]/)[0];
    const terms = first.replace(/[，,]?\s*(?:請)?(?:備註|補充|附註|附上?來源|提供來源|並附|並整理|然後|接著|我的|以下是).*$/u, '').replace(/^(?:請|幫我|麻煩|你|上網|查詢|查一下|查查|搜尋|搜索|查證|找一下|[：:，,\s])+/u, '').trim();
    const compact = first.normalize('NFKC').replace(/[\s().+_\-\u200b-\u200f\ufeff]/g, '');
    if (terms && terms.length <= 120 && !sensitive.test(compact) && !sensitive.test(first) &&
        !/[<>={}@]|(?:姓名|聯絡人|地址|手機|帳號|護照|信用卡|電子郵件)|[a-z0-9]{32}/i.test(compact)) {
      tool = 'web';
      query = terms;
    } else tool = 'private-text';
  }
  const prompt = tool === 'url' ? objective.replace(urls[0], '').trim() || '請閱讀此頁，摘要主要內容。' : objective;
  const draft = deskPreview({ action: 'desk.preview', objective: prompt,
    tool: ['image', 'url', 'document'].includes(tool) ? tool : 'text', ...(tool === 'url' ? { url } : {}) }, settings);
  const titles = { web: '網路查詢', 'private-text': '文書對話', 'page-reference': '網頁參考' };
  return { ...draft, objective, tool, title: titles[tool] ?? draft.title, query, thread: input.thread,
    provider: model.provider, selectedModel: model.id, model: image ? draft.model : model.id,
    ...(follow && rewrite && { rewritePrevious: true }),
    ...(document && { format: format ?? 'md' }), document, label: image ? draft.model : model.label };
}
