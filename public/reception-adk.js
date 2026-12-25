import { chatAgents, specialtyId } from './chat-agents.js';
import { skills } from './guild-catalog.js';

const labels = {
  ready: '等待啟動', scheduled: '已排程', queued: '排隊中', running: 'ADK 執行中',
  done: '已完成', failed: '失敗', interrupted: '本機服務中斷', cancelled: '已取消',
  held: '等待手動繼續', 'timed-out': '已逾時'
};
export { labels as adkStatusLabels };
const route = '/api/guild/reception-adk';

function resultText(job) {
  if (job.source?.kind === 'desk' && !job.source.thread && job.mode === 'gemini' && job.failureCode === 'quota' && !job.result.includes('429')) {
    return 'Gemini 拒絕請求（HTTP 429）。此筆舊紀錄沒有保留限制類型。';
  }
  return job.result;
}
function tabKey(name, agent = 'reception') {
  const key = 'guild.' + agent + '.' + name;
  if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, crypto.randomUUID());
  return sessionStorage.getItem(key);
}
function downloadBlob(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
async function deskFile(path, options = {}, agent = 'reception') {
  const response = await fetch(route + path + (path.includes('?') ? '&' : '?') + 'role=' + agent + '&thread=' + tabKey('thread', agent), {
    ...options, headers: { ...options.headers, 'X-Desk-Access': tabKey('access', agent) }
  });
  if (!response.ok) throw new Error((await response.json()).error);
  return response;
}

// Build a safe Markdown subset with text nodes. Never load remote images or HTML.
function markdown(root, text) {
  root.replaceChildren();
  function inline(parent, line) {
    for (const part of line.split(/(\*\*[^*]+\*\*|`[^`]+`)/)) {
      const tag = part.startsWith('**') && part.endsWith('**') ? 'strong' : part.startsWith('`') && part.endsWith('`') ? 'code' : '';
      if (!tag) parent.append(part);
      else {
        const el = document.createElement(tag);
        const n = tag === 'strong' ? 2 : 1;
        el.textContent = part.slice(n, -n);
        parent.append(el);
      }
    }
  }
  let code, list, table;
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) {
      if (code) code = null;
      else { code = document.createElement('pre'); root.append(code); }
      list = table = null;
    } else if (code) code.append(line + '\n');
    else if (/^\|.*\|$/.test(line)) {
      list = null;
      if (/^\|[ |:-]+\|$/.test(line)) continue;
      if (!table) { table = document.createElement('table'); root.append(table); }
      const tag = table.rows.length ? 'td' : 'th';
      const row = table.insertRow();
      for (const value of line.slice(1,-1).split('|')) {
        const cell = document.createElement(tag);
        inline(cell, value.trim());
        row.append(cell);
      }
    } else {
      table = null;
      const m = line.match(/^(#{1,6}|[-*+] |\d+\. )\s*(.*)/);
      if (m && !m[1].startsWith('#')) {
        const kind = /^\d/.test(m[1]) ? 'ol' : 'ul';
        if (list?.localName !== kind) { list = document.createElement(kind); root.append(list); }
        const li = document.createElement('li');
        inline(li, m[2]);
        list.append(li);
      } else {
        list = null;
        const p = document.createElement(m ? 'h4' : 'p');
        inline(p, m ? m[2] : line);
        root.append(p);
      }
    }
  }
}

function renderAttachments(container, job, agent = 'reception') {
  const fileRequest = (path, options) => deskFile(path, options, agent);
  const title = chatAgents[agent].title;
  const id = job?.status === 'done' ? job.id : '';
  if (container.dataset.ready === id) return;
  const oldUrl = container.querySelector('img')?.src;
  if (oldUrl?.startsWith('blob:')) URL.revokeObjectURL(oldUrl);
  container.replaceChildren();
  container.className = 'desk-artifacts';
  container.dataset.ready = id;
  if (!id) return;
  const { imageType, links = [] } = job.source;
  for (const { href, title } of links) {
    if (!URL.canParse(href) || new URL(href).protocol !== 'https:') continue;
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = '[' + (container.childElementCount + 1) + '] ' + title;
    container.append(a);
  }
  if (job.source.issue) {
    const note = document.createElement('p');
    note.textContent = job.source.issue + ' 可自行切換模型後重送。';
    container.append(note);
  }
  if (job.source.artifacts?.length) {
    for (const file of job.source.artifacts) {
      const meta = document.createElement('small'), view = document.createElement('pre');
      view.hidden = true;
      meta.textContent = file.name + ' · ' + Math.ceil(file.size / 1024) + ' KiB · ' +
        (file.expires <= Date.now() ? '已過期' : '保留至 ' + new Date(file.expires).toLocaleString());
      container.append(meta);
      if (file.expires <= Date.now() || job.source.thread !== tabKey('thread', agent)) continue;
      for (const preview of [true, false]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'button quiet';
        button.textContent = preview ? '文字預覽' : '下載 ' + file.name.split('.').at(-1).toUpperCase();
        button.onclick = async () => {
          if (preview && !view.hidden) { view.hidden = true; return; }
          try {
            const response = await fileRequest('/artifacts/' + file.id + (preview ? '?preview=1' : ''));
            if (preview) { view.textContent = await response.text(); view.hidden = false; }
            else downloadBlob(await response.blob(), file.name);
          } catch (error) { meta.textContent = error.message; }
        };
        container.append(button);
      }
      container.append(view);
    }
  } else if (imageType) {
    const image = document.createElement('img');
    image.alt = title + '生圖成果';
    image.hidden = true;
    const download = document.createElement('a');
    if (agent === 'reception' && !job.source.thread) {
      image.src = route + '/image?run=' + id;
      image.hidden = false;
      download.href = image.src;
    } else {
      download.hidden = true;
      void fileRequest('/image?run=' + id).then(response => response.blob()).then(blob => {
        if (container.dataset.ready !== id || !container.isConnected) return;
        image.src = URL.createObjectURL(blob);
        image.hidden = download.hidden = false;
        download.href = image.src;
      }).catch(() => { download.hidden = false; download.textContent = '圖片載入失敗，請重新整理。'; });
    }
    download.download = title + '圖片-' + id.slice(0, 8) + (imageType === 'image/png' ? '.png' : '.jpg');
    download.textContent = '下載圖片';
    container.append(image, download);
  } else if (!job.source.thread || job.source.document) {
    const download = document.createElement('button');
    download.type = 'button';
    download.className = 'button quiet';
    download.textContent = '下載文件 · Markdown';
    download.addEventListener('click', () => {
      const citations = links.map(link => link.href).join('\n');
      const output = job.result + (citations ? '\n\n## 來源\n\n' + citations : '');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([output], { type: 'text/markdown;charset=utf-8' }));
      a.download = title + '文件-' + id.slice(0, 8) + '.md';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    });
    container.append(download);
  }
}

export function setupDesk(get, post, agent = 'reception') {
  const profile = chatAgents[agent];
  const namespace = 'guild.' + agent + '.';
  const endpoint = route + '?role=' + agent;
  const fileRequest = (path, options) => deskFile(path, options, agent);
  const skillBox = get('chat-skills'), saveSkills = get('chat-skill-save'), resetSkills = get('chat-skill-reset');
  const skillPanel = get('chat-skill-panel'), skillStatus = get('chat-skill-status');
  const selectedSkills = () => [...skillBox.querySelectorAll('input:checked')].map(node => node.value);
  let library, changingSkills = false, edited = false, conflict = false;
  get('chat-agent').hidden = false;
  get('chat-agent-title').textContent = profile.title;
  get('chat-duty').textContent = profile.duty ?? '文件處理、資料查核與整理';
  get('chat-boundary').textContent = (agent === 'mentor' ? '此為一般公會對話，不讀取教會私密紀錄。請勿輸入個人敏感資料。' : '') +
    'Skill 只調整回覆方式。已審查的自訂指引每次外送前皆需確認。';

  function refreshSkillSummary() {
    if (!library) return;
    const ids = selectedSkills();
    edited = JSON.stringify(ids) !== JSON.stringify(library.selected);
    const names = library.items.filter(entry => library.selected.includes(entry.id)).map(entry => entry.name);
    get('chat-skill-count').textContent = '已選 ' + ids.length + ' / 12';
    get('chat-skill-summary').textContent = '共用 Skill 庫 · ' + (names.join('、') || '未裝備') + (edited ? '（待儲存）' : '');
    saveSkills.disabled = !edited || conflict || changingSkills || ids.length > 12 || Boolean(pending || running || upload);
    resetSkills.disabled = changingSkills || Boolean(pending || running || upload);
  }

  function showSkills(next, reset = false) {
    if (!next || !reset && library?.digest === next.digest) return;
    if (edited && !reset) {
      conflict = true;
      skillStatus.textContent = '其他分頁已變更設定或目錄，請還原選擇後重新勾選。';
      skillPanel.open = true;
      decide?.(false);
      return;
    }
    conflict = false;
    library = next;
    const legacy = agent !== 'reception' && !reset && !library.version ? localStorage.getItem(namespace + 'skills') : null;
    const equipped = legacy === null ? library.selected : legacy.split(',').map(id => specialtyId(agent, id));
    skillBox.replaceChildren(skillBox.querySelector('legend'));
    for (const item of library.items) {
      const option = document.createElement('label'), check = document.createElement('input');
      check.type = 'checkbox';
      check.value = item.id;
      check.checked = equipped.includes(item.id);
      option.title = item.description;
      option.append(check, item.name + (item.builtIn ? '' : ' · 自訂 v' + item.version));
      skillBox.append(option);
    }
    refreshSkillSummary();
    skillStatus.textContent = edited ? '已帶入舊版偏好，請儲存，或還原為預設。' : '';
    if (edited) skillPanel.open = true;
  }
  skillBox.onchange = () => {
    lastRequest = undefined;
    if (!conflict) skillStatus.textContent = '請儲存選擇或還原後再送出。';
    controls();
    if (!edited && !conflict) skillStatus.textContent = '';
  };
  resetSkills.onclick = () => {
    showSkills(live.desk.skillLibrary, true);
    controls();
  };
  saveSkills.onclick = async () => {
    if (changingSkills || saveSkills.disabled) return;
    changingSkills = true;
    controls();
    try {
      const result = await post(endpoint, { action: 'desk.skills', version: library.version,
        digest: library.digest, skillIds: selectedSkills() });
      showSkills(result.skillLibrary, true);
      localStorage.removeItem(namespace + 'skills');
      skillStatus.textContent = '已儲存' + profile.title + '的 Skill。';
      lastRequest = undefined;
    } catch (error) {
      if (error.status === 409) { conflict = true; skillPanel.open = true; }
      skillStatus.textContent = error.message;
    } finally { changingSkills = false; controls(); }
  };
  const form = get('chat-form'), picker = get('chat-model'), input = get('chat-input');
  const send = get('chat-send'), status = get('chat-status'), replies = get('chat-replies');
  const originalThread = sessionStorage.getItem(namespace + 'thread');
  let thread = tabKey('thread', agent);
  const file = get('chat-file'), add = get('chat-add'), remove = get('chat-remove'), name = get('chat-name');
  const consent = get('chat-consent'), scope = get('chat-scope');
  let selected, upload, sending, decide, lastRequest, notice = '';
  const finished = new Map();
  const activeKey = namespace + 'active';
  const preferred = namespace + 'model';
  const entries = new Map();
  let live, running, pending = false, modelKey, disconnected = false, revision = 0;
  const cite = get('chat-reference'), panel = get('chat-artifact'), origin = get('chat-origin');
  const sourceThread = get('chat-source-thread'), output = get('chat-output'), hint = get('chat-reference-note');
  const excerpt = get('chat-reference-text'), picture = get('chat-reference-image');
  let reference, requestVersion = 0;
  function resetReference() {
    requestVersion++;
    reference = undefined;
    panel.hidden = true;
    excerpt.textContent = hint.textContent = '';
    picture.hidden = true;
    if (picture.src.startsWith('blob:')) URL.revokeObjectURL(picture.src);
    picture.removeAttribute('src');
  }
  for (const [id, other] of Object.entries(chatAgents)) {
    if (id !== agent) origin.add(new Option(other.title, id));
  }
  async function pickArtifact(stage) {
    const role = origin.value, prefix = 'guild.' + role + '.';
    resetReference();
    panel.hidden = false;
    const version = requestVersion;
    controls();
    if (stage === 'role') sourceThread.replaceChildren();
    hint.textContent = '讀取本機成果中…';
    if (stage !== 'task') output.replaceChildren(new Option('請選擇已完成成果', ''));
    try {
      const client = localStorage.getItem(prefix + 'browser');
      if (!client) throw Error('這位角色尚無本機對話。');
      const path = route + '/threads';
      if (stage === 'role') {
        const response = await fetch(path + '?role=' + role, { headers: { 'X-Desk-Browser': client } });
        if (!response.ok) throw Error('無法讀取來源清單。');
        const list = await response.json();
        if (version !== requestVersion) return;
        for (const item of list.threads.filter(row => !row.archived)) sourceThread.add(new Option(item.title, item.id));
      }
      const id = sourceThread.value;
      if (!id) throw Error('沒有可用的未封存對話。');
      const access = JSON.parse(localStorage.getItem(prefix + 'thread-access') || '{}')[id] ?? client;
      const headers = { 'X-Desk-Browser': client, 'X-Desk-Access': access };
      const query = new URLSearchParams({ role, thread: id });
      let before, chosen;
      do {
        if (before) query.set('before', before);
        const response = await fetch(path + '/history?' + query, { headers });
        if (!response.ok) throw Error('來源對話授權失效。');
        const page = await response.json();
        if (version !== requestVersion) return;
        for (const job of page.runs) {
          if (!job.artifact) continue;
          if (stage !== 'task') output.add(new Option(new Date(job.createdAt).toLocaleString('zh-TW') + ' · ' +
            (job.artifact.files[0]?.name ?? job.source.objective.slice(0,42)), job.id));
          if (job.id === output.value) chosen = job.artifact;
        }
        before = page.older;
      } while (before && (!chosen || stage !== 'task'));
      if (!chosen && output.options.length > 1) { hint.textContent = '請選擇一筆成果預覽。'; return; }
      if (!chosen) throw Error('此對話沒有已完成的成果。');
      const file = chosen.files[0];
      let preview = '';
      if (file) {
        const response = await fetch(route + '/artifacts/' + file.id + '?' + query + '&preview=1', { headers });
        if (!response.ok) throw Error('文件已過期或無法讀取。');
        preview = await response.text();
      }
      if (version !== requestVersion) return;
      if (chosen.imageType) {
        const response = await fetch(route + '/image?' + query + '&run=' + chosen.task_id, { headers });
        if (!response.ok) throw Error('無法取得圖片。');
        const data = await response.blob();
        if (requestVersion !== version) return;
        picture.src = URL.createObjectURL(data);
        await picture.decode();
        if (requestVersion !== version) return;
        picture.hidden = false;
      }
      if (requestVersion !== version) return;
      excerpt.textContent = [chosen.text, preview].filter(Boolean).join('\n\n').slice(0,8000);
      hint.textContent = '僅本輪引用，最多 8,000 字。' + (file ? '只傳文件文字預覽。' : '') +
        (chosen.imageType ? '將傳送上圖，請選 Gemini。' : '') + '送出時另行確認。';
      reference = { roleId: role, thread: id, access, task_id: chosen.task_id };
    } catch (error) {
      if (version === requestVersion) hint.textContent = error.message;
    } finally { controls(); }
  }
  cite.onclick = origin.onchange = () => pickArtifact('role');
  sourceThread.onchange = () => pickArtifact('thread');
  output.onchange = () => pickArtifact('task');
  get('chat-clear-reference').onclick = () => { resetReference(); controls(); };
  const manager = get('chat-manager'), historyPanel = get('chat-list-panel'), more = get('chat-more');
  let managed = false, managerBusy = false, initialising = false, conversations = [], history = new Map(), older = null;
  let browserKey, accessKeys = {}, managerRenderKey = '', searchTimer, searchMatches;

  function storeSession(id, access) {
    resetReference();
    sessionStorage.setItem(namespace + 'thread', id);
    sessionStorage.setItem(namespace + 'access', access);
    localStorage.setItem(namespace + 'current', id);
    thread = id;
  }
  function saveAccess() {
    localStorage.setItem(namespace + 'thread-access', JSON.stringify(accessKeys));
  }
  async function threadRequest(path = '', body, id) {
    const response = await fetch(route + '/threads' + path + (path.includes('?') ? '&' : '?') + 'role=' + agent, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Desk-Browser': browserKey, ...(id ? { 'X-Desk-Access': accessKeys[id] ?? browserKey } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? '對話操作未完成。');
    return data;
  }
  const currentThread = () => conversations.find(item => item.id === thread);
  function renderManager() {
    if (!managed) return;
    const current = currentThread();
    get('chat-current').textContent = current?.title ?? '新對話';
    get('chat-archive').textContent = current?.archived ? '解除封存' : '封存目前對話';
    const locked = managerBusy || pending || running || upload;
    get('chat-new').disabled = Boolean(locked);
    get('chat-rename').disabled = get('chat-archive').disabled = Boolean(locked || !current);
    const term = get('chat-search').value.trim().toLocaleLowerCase();
    const showArchived = get('chat-archived').checked;
    const list = get('chat-list');
    more.hidden = !older;
    more.disabled = Boolean(locked);
    const renderKey = JSON.stringify([conversations, thread, term, searchMatches, showArchived, Boolean(locked)]);
    if (renderKey === managerRenderKey) return;
    managerRenderKey = renderKey;
    list.replaceChildren();
    for (const item of conversations.filter(item => (!item.archived || showArchived) &&
      (!term || item.title.toLocaleLowerCase().includes(term) || searchMatches?.includes(item.id)))) {
      const li = document.createElement('li'), button = document.createElement('button');
      button.type = 'button';
      button.className = 'button quiet';
      button.textContent = item.title + (item.archived ? '（已封存）' : '');
      button.setAttribute('aria-current', String(item.id === thread));
      button.disabled = Boolean(locked);
      button.onclick = () => void manage(() => selectThread(item.id));
      li.append(button);
      list.append(li);
    }
  }
  async function manage(action) {
    if (managerBusy || pending || running || upload) return;
    managerBusy = true;
    controls();
    try { await action(); }
    catch (error) { inform(notice = error.message); }
    finally { managerBusy = false; controls(); }
  }
  async function loadHistory(id, cursor = null) {
    const query = new URLSearchParams({ thread: id, ...(cursor ? { before: cursor } : {}) });
    return threadRequest('/history?' + query, undefined, id);
  }
  async function selectThread(id, confirmed = false) {
    const result = await loadHistory(id);
    if (!confirmed && id !== thread && input.value.trim() && !window.confirm('切換對話會清除尚未送出的草稿，仍要切換？')) return;
    if (id !== thread) {
      input.value = '';
      choose([]);
      sending = lastRequest = undefined;
      sessionStorage.removeItem(activeKey);
    }
    storeSession(id, accessKeys[id] ?? browserKey);
    history = new Map(result.runs.map(job => [job.id, job]));
    older = result.older;
    finished.clear();
    entries.clear();
    replies.replaceChildren();
    if (live) update(live);
  }
  async function initialiseManager() {
    initialising = true;
    try {
      browserKey = localStorage.getItem(namespace + 'browser') || crypto.randomUUID();
      localStorage.setItem(namespace + 'browser', browserKey);
      accessKeys = JSON.parse(localStorage.getItem(namespace + 'thread-access') || '{}');
      const list = await threadRequest();
      conversations = list.threads;
      let id = originalThread && conversations.some(item => item.id === thread) ? thread :
        localStorage.getItem(namespace + 'current');
      if (originalThread && !conversations.some(item => item.id === originalThread)) {
        const access = tabKey('access', agent);
        const adopted = await threadRequest('', { action: 'adopt', id: originalThread, access });
        accessKeys[originalThread] = access;
        saveAccess();
        conversations = adopted.threads;
        id = originalThread;
      }
      if (!conversations.some(item => item.id === id)) id = conversations.find(item => !item.archived)?.id;
      if (!id) {
        const created = await threadRequest('', { action: 'create' });
        conversations = created.threads;
        id = created.id;
      }
      await selectThread(id, true);
      managed = true;
      manager.hidden = false;
    } catch (error) { inform(notice = '對話管理載入失敗。' + error.message); }
    finally { initialising = false; controls(); }
  }
  get('chat-list-toggle').onclick = () => {
    historyPanel.hidden = !historyPanel.hidden;
    get('chat-list-toggle').setAttribute('aria-expanded', String(!historyPanel.hidden));
    if (!historyPanel.hidden && managed && !managerBusy && !pending && !running) void manage(async () => {
      conversations = (await threadRequest()).threads;
    });
  };
  get('chat-search').oninput = () => {
    clearTimeout(searchTimer);
    const query = get('chat-search').value.trim();
    searchMatches = undefined;
    renderManager();
    if (query) searchTimer = setTimeout(async () => {
      try {
        const result = await threadRequest('?search=' + encodeURIComponent(query));
        if (get('chat-search').value.trim() === query) {
          searchMatches = result.threads.map(item => item.id);
          renderManager();
        }
      } catch (error) { inform(notice = error.message); }
    }, 250);
  };
  get('chat-archived').onchange = renderManager;
  get('chat-new').onclick = () => void manage(async () => {
    if (input.value.trim() && !window.confirm('新增對話會清除尚未送出的草稿，仍要新增？')) return;
    const created = await threadRequest('', { action: 'create' });
    conversations = created.threads;
    await selectThread(created.id, true);
  });
  get('chat-rename').onclick = () => void manage(async () => {
    const title = window.prompt('對話名稱', currentThread()?.title);
    if (title === null || !title.trim()) return;
    conversations = (await threadRequest('', { action: 'rename', id: thread, title })).threads;
  });
  get('chat-archive').onclick = () => void manage(async () => {
    conversations = (await threadRequest('', { action: 'archive', id: thread, archived: !currentThread()?.archived })).threads;
  });
  more.onclick = () => void manage(async () => {
    const page = await loadHistory(thread, older);
    for (const job of page.runs) history.set(job.id, job);
    older = page.older;
    if (live) update(live);
  });

  function inform(message = '') {
    status.textContent = message;
    status.hidden = !message;
  }

  function controls() {
    const active = Boolean(running || upload);
    const manageable = !live?.desk?.threads || managed && !managerBusy && !currentThread()?.archived;
    const ready = Boolean(live?.desk && manageable && picker.value && live.controls.accepting && !live.controls.paused);
    skillBox.disabled = pending || active || !manageable || changingSkills || conflict;
    refreshSkillSummary();
    picker.disabled = pending || active || !live?.desk || !manageable;
    input.readOnly = add.disabled = remove.disabled = pending || active || !manageable;
    cite.disabled = pending || active || !manageable || Boolean(selected);
    panel.disabled = pending || active;
    if (!panel.hidden) add.disabled = true;
    send.disabled = (!active && !panel.hidden && !reference) || (pending && !upload) || (!active && (!ready || disconnected || changingSkills || edited || conflict || !input.value.trim()));
    scope.textContent = picker.value === 'local-only' ? '僅在本機處理，不呼叫模型、搜尋或生圖服務。' :
      picker.value ? '已設定金鑰，權限與額度待確認。文字送至所選模型，查詢關鍵字送 DuckDuckGo。附件外送前另行確認。' : '';
    send.textContent = active ? '停止' : pending ? '傳送中…' : '送出';
    send.title = active ? '停止這次執行' : scope.textContent;
    send.formNoValidate = active;
    renderManager();
  }

  function renderTurn(job) {
    let item = entries.get(job.id);
    if (!item) {
      const row = document.createElement('article');
      const question = document.createElement('p'), label = document.createElement('h3');
      const answer = document.createElement('div'), files = document.createElement('div');
      question.className = 'chat-question';
      question.textContent = job.source.objective;
      answer.className = 'chat-answer';
      row.append(question, label, answer, files);
      item = { row, label, answer, files, question };
      entries.set(job.id, item);
    }
    const { row, label, answer, files, question } = item;
    const state = job.status === 'running' ? job.result ? '回覆中' : job.source.tool === 'web' ? '查詢資料中' : '處理中'
      : job.status === 'done' ? job.source.searchOnly ? '搜尋摘要' : '' : labels[job.status];
    label.textContent = [profile.title, job.source.label, ...(job.source.skillLabels ?? job.source.chatSkills?.map(id => profile.skills[id]?.[0]) ?? []), state].filter(Boolean).join(' · ');
    if (job.source.reference) question.textContent = '引用 ' + chatAgents[job.source.reference.roleId].title + ' · ' + job.source.reference.task_id.slice(0,8) + '\n' + job.source.objective;
    row.dataset.taskId = job.task_id ?? job.id;
    row.dataset.state = job.status;
    const result = resultText(job);
    if (item.rendered !== result || item.state !== job.status) {
      if (job.status === 'done') markdown(answer, result);
      else answer.textContent = result;
      item.rendered = result;
      item.state = job.status;
    }
    renderAttachments(files, job, agent);
    return row;
  }

  let refreshing = false, dirty = false;
  async function syncPrivateHistory() {
    dirty = true;
    if (refreshing) return;
    refreshing = true;
    try {
      while (dirty && live && managed) {
        dirty = false;
        const current = thread, version = revision;
        await new Promise(resolve => setTimeout(resolve, 110));
        if (!live || current !== thread || version !== revision) continue;
        dirty = false;
        const result = await loadHistory(current);
        if (thread !== current || version !== revision || !live) continue;
        update({ ...live, runs: result.runs }, true);
      }
    } catch (error) {
      if (live) inform(error.message);
    } finally { refreshing = false; }
  }
  function update(data, authorised = false) {
    if (!data) {
      resetReference();
      revision++;
      decide?.(false);
      upload?.abort();
      live = running = modelKey = undefined;
      pending = disconnected = false;
      inform();
      controls();
      return;
    }
    if (data.disconnected) {
      disconnected = true;
      inform('串流連線中斷，正在重新連線。');
      controls();
      return;
    }
    disconnected = false;
    live = data;
    if (!authorised && !changingSkills) showSkills(data.desk?.skillLibrary);
    if (data.desk?.threads && !managed && !initialising) void initialiseManager();
    const models = data.desk?.models ?? [];
    const key = JSON.stringify(models);
    if (key !== modelKey) {
      modelKey = key;
      picker.replaceChildren();
      for (const [key, title] of Object.entries({ gemini: 'Google', groq: 'Groq', openrouter: 'OpenRouter', nvidia: 'NVIDIA NIM' })) {
        const group = document.createElement('optgroup');
        group.label = title;
        for (const model of models.filter(m => m.provider === key)) {
          group.append(new Option(model.label + (model.capabilities?.includes('url') ? ' · 網址' : ''), model.id));
        }
        if (group.children.length) picker.append(group);
      }
      picker.append(new Option('僅本機檔案處理', 'local-only'));
      const choice = localStorage.getItem(preferred);
      if (choice === 'local-only' || models.some(model => model.id === choice)) picker.value = choice;
      else if (choice && models.length) {
        picker.prepend(new Option('先前模型已移除，請重新選擇', ''));
        picker.value = '';
      }
    }
    inform(!data.desk?.models ? '尚未載入對話服務，請重新啟動工作台。' :
      !picker.value ? '先前的模型已無法使用，請重新選擇。' :
      !data.controls.accepting || data.controls.paused ? profile.title + '已暫停接收或執行。' : notice);
    if (managed && data.desk?.privateHistory && !authorised) void syncPrivateHistory();
    const liveJobs = (data.runs ?? []).filter(job => job.source?.thread === thread);
    if (managed || initialising) for (const job of liveJobs) history.set(job.id, finished.get(job.id) ?? job);
    const jobs = (managed || initialising ? [...history.values()].sort((a,b) => b.createdAt.localeCompare(a.createdAt)) : liveJobs)
      .map(job => finished.get(job.id) ?? job);
    for (const job of jobs) {
      if (!['done','failed','timed-out','cancelled','interrupted'].includes(job.status)) continue;
      finished.set(job.id, job);
      if (job.source.requestId !== sessionStorage.getItem(activeKey)) continue;
      sessionStorage.removeItem(activeKey);
      if (job.status === 'done' && !job.source.searchOnly) {
        if (input.value === job.source.objective || input.value === sending?.objective) input.value = '';
        choose([]);
        form.dispatchEvent(new Event('guild-draft-saved', { bubbles: true }));
      } else if (!input.value) input.value = job.source.objective;
      sending = lastRequest = undefined;
    }
    while (finished.size > 60) finished.delete(finished.keys().next().value);
    running = jobs.find(job => ['queued', 'running'].includes(job.status));
    for (const [id, item] of entries) {
      if (jobs.some(job => job.id === id)) continue;
      item.row.remove();
      entries.delete(id);
    }
    // Keep the current reply immediately below the composer. Do not reinsert live DOM nodes per token.
    let before = replies.firstChild;
    for (const job of jobs) {
      const row = renderTurn(job);
      if (before !== row) replies.insertBefore(row, before);
      before = row.nextSibling;
    }
    controls();
  }

  function choose(files) {
    if (files.length && !panel.hidden) return inform(notice = '請先移除引用，再加入附件。');
    if (files.length > 1 || files[0]?.size > 10 * 1024 ** 2) {
      choose([]);
      return inform(notice = '一次限一個附件，大小不可超過 10 MiB。請重新選取。');
    }
    notice = '';
    inform();
    selected = files[0];
    file.value = '';
    name.textContent = selected?.name || '單檔上限 10 MiB';
    remove.hidden = !selected;
  }
  add.onclick = () => file.click();
  file.onchange = () => choose(file.files);
  remove.onclick = () => choose([]);
  form.ondragover = e => { e.preventDefault(); form.classList.add('dragging'); };
  form.ondragleave = () => form.classList.remove('dragging');
  form.ondrop = e => {
    e.preventDefault();
    form.classList.remove('dragging');
    if (!input.readOnly && e.dataTransfer.files.length) choose(e.dataTransfer.files);
  };
  input.onpaste = e => {
    if (!input.readOnly && e.clipboardData.files.length) { e.preventDefault(); choose(e.clipboardData.files); }
  };
  picker.addEventListener('change', () => {
    localStorage.setItem(preferred, picker.value);
    notice = '';
    inform();
    controls();
  });
  async function authorize(info, id) {
    inform(notice = '等待確認附件外送。');
    consent.hidden = false;
    get('chat-range').textContent = info.label + ' · ' + info.range + '。將傳送本輪要求、角色指令與下列文字，不含原檔或其他對話。';
    get('chat-excerpt').textContent = info.excerpt;
    get('chat-extract').onclick = async () => {
      try { downloadBlob(await (await fileRequest('/attachments?id=' + id)).blob(), '擷取文字.txt'); }
      catch (error) { inform(error.message); }
    };
    get('chat-deny').focus();
    const ok = await new Promise(resolve => {
      decide = resolve;
      get('chat-allow').onclick = () => resolve(true);
      get('chat-deny').onclick = () => resolve(false);
    });
    decide = undefined;
    consent.hidden = true;
    get('chat-excerpt').textContent = '';
    notice = '';
    inform();
    return ok;
  }
  input.addEventListener('input', () => {
    if (notice) { notice = ''; inform(); }
    controls();
  });
  input.addEventListener('keydown', event => {
    if (pending || event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229 || running) return;
    event.preventDefault();
    if (!send.disabled && !event.repeat) form.requestSubmit();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (upload) { upload.abort(); return; }
    if (pending || send.disabled) return;
    const current = revision;
    pending = true;
    notice = '';
    inform();
    controls();
    try {
      if (running) {
        await post(endpoint, { action: 'cancel', id: running.id, thread, access: tabKey('access', agent) });
        return;
      }
      const body = { action: 'desk.chat', thread, objective: input.value, model: picker.value, access: tabKey('access', agent) };
      if (library) body.skillDigest = library.digest;
      if (selected) {
        const controller = new AbortController();
        upload = controller;
        inform('正在本機檢查並擷取附件…');
        controls();
        try {
          const response = await fileRequest('/attachments', { method: 'POST', body: selected, signal: controller.signal,
            headers: { 'X-File-Name': encodeURIComponent(selected.name), 'Content-Type': selected.type || 'application/octet-stream' } });
          body.attachmentIds = [(await response.json()).id];
        } finally { upload = null; controls(); }
        if (current !== revision || controller.signal.aborted) return;
      }
      if (reference) {
        if (selected) throw Error('引用與附件請分開送出。');
        body.reference = reference;
      }
      body.requestId = !reference && !lastRequest?.reference && !selected && !lastRequest?.attachmentIds && lastRequest?.objective === body.objective && lastRequest.model === body.model && lastRequest.skillDigest === body.skillDigest ?
        lastRequest.requestId : crypto.randomUUID();
      sending = lastRequest = body;
      sessionStorage.setItem(activeKey, body.requestId);
      let accepted = await post(endpoint, body);
      if (current !== revision) return;
      if (accepted.needsReferenceConsent) {
        if (accepted.text !== excerpt.textContent || Boolean(accepted.imageType) !== !picture.hidden)
          throw Error('成果有變動，請重新選取。');
        const ok = window.confirm('本次將預覽中的成果' + (accepted.imageType ? '（含圖片）' : '') +
          '與本輪要求送至 ' + profile.title + ' · ' + accepted.provider + ' · ' + accepted.model +
          '。不含來源對話及原始文件。確認送出？');
        if (!ok || current !== revision) {
          if (current === revision) inform(notice = '已取消交接，本輪尚未送出。');
          return;
        }
        body.referenceConsent = accepted.referenceConsent;
        accepted = await post(endpoint, body);
        if (current !== revision) return;
      }
      if (accepted.needsSkillConsent) {
        const panel = get('chat-skill-consent');
        panel.hidden = false;
        get('chat-skill-scope').textContent = accepted.role + ' · ' + accepted.provider + ' · ' + accepted.model +
          '。本次將指引隨角色指令與你的要求傳至所選模型，不含 Skill 來源欄位。附件另行確認。';
        get('chat-skill-preview').textContent = accepted.skills.map(item =>
          item.name + ' · v' + item.version + '\n' + item.description).join('\n\n');
        get('chat-skill-deny').focus();
        const ok = await new Promise(resolve => {
          decide = resolve;
          get('chat-skill-allow').onclick = () => resolve(true);
          get('chat-skill-deny').onclick = () => resolve(false);
        });
        decide = undefined;
        panel.hidden = true;
        get('chat-skill-preview').textContent = '';
        if (!ok || current !== revision) {
          if (body.attachmentIds) await fileRequest('/attachments?discard=' + body.attachmentIds[0], { method: 'POST' }).catch(() => {});
          if (current === revision) inform(notice = '已取消此次要求，自訂 Skill 未外送。');
          return;
        }
        body.skillConsentId = accepted.skillConsentId;
        accepted = await post(endpoint, body);
        if (current !== revision) return;
      }
      if (accepted.needsFileConsent) {
        const id = body.attachmentIds[0];
        const ok = await authorize(accepted, id);
        if (!ok || current !== revision) {
          await fileRequest('/attachments?discard=' + id, { method: 'POST' }).catch(() => {});
          if (current === revision) inform(notice = '已取消外送，仍可在本機擷取或轉檔。');
          return;
        }
        accepted = await post(endpoint, { ...body, consentId: accepted.consentId });
      }
      if (accepted.needsImageConsent) {
        if (!window.confirm('將僅傳送本次提示詞至 ' + accepted.model + ' 生成圖片，確認外送？')) return;
        accepted = await post(endpoint, { ...body, confirmImage: true });
      }
      if (current !== revision || !accepted.id) return;
      resetReference();
      if (!entries.has(accepted.id) && !finished.has(accepted.id)) running = { id: accepted.id, status: 'queued' };
      if (live?.desk?.privateHistory) void syncPrivateHistory();
      if (managed) {
        try { conversations = (await threadRequest()).threads; } catch {}
      }
      lastRequest = undefined;
    } catch (error) {
      if (current === revision && error.status) lastRequest = undefined;
      if (current === revision) inform(notice = error.name === 'AbortError' ? '已停止附件處理。' : error.message);
    } finally {
      if (current === revision) {
        pending = false;
        controls();
      }
    }
  });
  return { update };
}

export const skillReviewLabels = { pending: '待審查', approved: '已審查' };

export function skillSnapshotDetails(element, settings) {
  const saved = Object.entries(settings.skillDefinitions ?? {});
  if (!saved.length) return [];
  const details = element('details');
  details.append(element('summary', 'Skill 快照'));
  for (const [id, [name, description]] of saved) {
    const revision = settings.skillRevisions?.[id];
    details.append(element('p', name + (revision ? ' · 版本 ' + revision.version + ' · ' +
      skillReviewLabels[revision.reviewStatus] : ' · 舊紀錄未登錄版本')),
    element('p', '來源 · ' + (revision?.source || '未填寫')),
    element('p', description, 'detail-notes'));
  }
  return [details];
}
const dateLabel = value => new Date(value).toLocaleString('zh-TW');

export function setupReceptionAdk(get, request, element, button, onDesk = () => {}) {
  const path = '/api/guild/reception-adk';
  const panel = get('adk');
  const form = get('adk-form');
  const status = get('adk-status');
  const list = get('adk-runs');
  const mode = form.elements.mode;
  const confirmation = form.elements.confirmGemini;
  let stream;
  let revision = 0;
  let gemini;
  let followUpQuestion;
  let roleId;
  let fixtureTitle;
  let settingsVersion;
  let defaultMode = 'offline';
  let controls;
  let knowledgeAvailable = false;
  let approvedKnowledge;
  let knowledgeRevision = 0;
  const knowledgeItem = get('adk-knowledge-item');
  const knowledgePreview = get('adk-knowledge-preview');
  const intake = get('adk-intake');
  const pause = get('adk-pause');

  function renderControls(next) {
    controls = next;
    const intakeLabel = next.accepting ? '停收新任務' : '恢復接收新任務';
    const pauseLabel = next.paused ? '恢復佇列' : '暫停佇列';
    if (intake.textContent !== intakeLabel) intake.textContent = intakeLabel;
    if (pause.textContent !== pauseLabel) pause.textContent = pauseLabel;
    form.hidden = !next.accepting;
  }

  const updateControls = (control, update) => control.addEventListener('click', async () => {
    const current = revision;
    intake.disabled = pause.disabled = true;
    try {
      const next = await change({ action: 'role.set', ...update(controls) });
      if (current === revision) renderControls(next.controls);
    } catch (error) {
      if (current === revision) status.textContent = error.message;
    } finally {
      intake.disabled = pause.disabled = false;
    }
  });
  updateControls(intake, state => ({ accepting: !state.accepting }));
  updateControls(pause, state => ({ paused: !state.paused }));

  async function change(body) {
    return request(path + '?role=' + encodeURIComponent(roleId),
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }

  function render(runs) {
    const old = new Map([...list.children].map(item => [item.dataset.id, item]));
    for (const job of runs.toReversed()) {
      const item = old.get(job.id) ?? element('li');
      if (!old.has(job.id)) {
        item.dataset.id = job.id;
        const title = job.source?.kind === 'desk' ? '櫃檯 · ' + job.source.title : job.prototypeId ? '耐力閃避 · 隔離原型'
          : job.parentId ? '合成展板例會 · 接續追問' : job.handoffId ? '礦山交接 · 離線草稿' : fixtureTitle;
        const heading = element('h3', title);
        item.id = 'adk-run-' + job.id;
        if (job.parentId) {
          const parent = element('a', '查看上則會議摘要');
          parent.href = '#adk-run-' + job.parentId;
          item.append(heading, parent);
        } else item.append(heading);
        if (job.handoffId) {
          const origin = element('a', '查看礦山來源');
          origin.href = '/?view=mine&tab=simulation#adk-run-' + job.handoffId;
          item.append(origin);
        }
        if (job.prototypeId) {
          const origin = element('a', '查看已審查的鐵匠草稿');
          origin.href = '/?view=forge&tab=production#adk-run-' + job.prototypeId;
          item.append(origin);
        }
        const state = element('p');
        state.dataset.state = '';
        const source = element('p', '', 'muted');
        source.dataset.source = '';
        const history = element('p', '', 'muted');
        history.dataset.history = '';
        const output = element('p', '', 'detail-notes');
        output.dataset.output = '';
        const start = button('開始執行', async () => {
          start.disabled = true;
          try {
            await change({ action: 'start', id: job.id });
          } catch (error) {
            status.textContent = error.message;
            start.disabled = false;
          }
        });
        start.dataset.start = '';
        const cancel = button('取消任務', async () => {
          cancel.disabled = true;
          try {
            await change({ action: 'cancel', id: job.id });
            status.textContent = '已取消任務。';
            status.focus();
          } catch (error) {
            status.textContent = error.message;
            cancel.disabled = false;
          }
        });
        cancel.dataset.cancel = '';
        const review = button('確認審查並保留草稿', async () => {
          review.disabled = true;
          try {
            await change({ action: 'review', id: job.id, expectedDigest: review.dataset.review });
            status.textContent = '已確認，草稿保留在這筆任務。';
            status.focus();
          } catch (error) {
            status.textContent = error.message;
            review.disabled = false;
          }
        });
        review.dataset.review = '';
        const handoff = button('交給鐵匠（本機離線）', async () => {
          handoff.disabled = true;
          try {
            await change({ action: 'handoff', id: job.id });
            status.textContent = '已交接至鐵匠的 ADK 角色任務，等待啟動。';
            status.focus();
          } catch (error) {
            status.textContent = error.message;
            handoff.disabled = false;
          }
        });
        handoff.dataset.handoff = '';
        const prototype = element('details');
        prototype.dataset.prototype = '';
        const prepare = button('安排隔離原型驗證', async () => {
          prepare.disabled = true;
          try {
            await change({ action: 'prototype.prepare', id: job.id, expectedDigest: prepare.dataset.digest });
            status.textContent = '已安排耐力閃避原型，請在新任務按「開始執行」。';
            status.focus();
          } catch (error) {
            status.textContent = error.message;
          } finally {
            prepare.disabled = false;
          }
        });
        prototype.append(element('summary', '隔離程式操作'),
          element('p', '在新建暫存專案驗證合成耐力規則：正好 3 點可閃避。比較固定修補前後的測試，保留差異與結果。', 'muted'),
          prepare);
        const followUp = element('details');
        followUp.dataset.followUp = '';
        const followSettings = element('p', '', 'detail-notes');
        followSettings.dataset.followSettings = '';
        const submit = button(job.mode === 'gemini' ? '確認並送出 Gemini 追問' : '開始離線追問', async () => {
          submit.disabled = true;
          try {
            await change({ action: 'follow-up', id: job.id,
              ...(job.mode === 'gemini' ? { confirmGemini: true, expectedDigest: submit.dataset.digest } : {}) });
          } catch (error) {
            status.textContent = error.message;
            submit.disabled = false;
          }
        });
        followUp.append(element('summary', '追問待確認事項'), element('p', followUpQuestion),
          ...(job.mode === 'gemini' ? [element('p', '將原合成會議、參考摘錄、排序偏好、當時的角色指令、上則摘要及追問送至 Google Gemini。', 'muted')] : []),
          followSettings,
          submit);
        const files = element('div');
        files.dataset.files = '';
        item.append(state, history, source, output, files, start, cancel, review, handoff, prototype, followUp);
        if (job.agentSettings) {
          const saved = job.agentSettings;
          const details = element('details');
          details.append(element('summary', '委託設定 · 版本 ' + saved.version),
            element('p', '語氣 · ' + (saved.tone === 'formal' ? '正式禮貌' : '專業精簡') +
              '｜Skills · ' + (saved.skillIds.map(id => (saved.skillDefinitions?.[id] ?? skills[id])[0]).join('、') || '無')),
            element('p', saved.prompt || '使用內建會議指令', 'detail-notes'), ...skillSnapshotDetails(element, saved));
          item.append(details);
        }
      }
      const state = item.querySelector('[data-state]');
      const source = item.querySelector('[data-source]');
      const history = item.querySelector('[data-history]');
      const output = item.querySelector('[data-output]');
      const start = item.querySelector('[data-start]');
      const cancel = item.querySelector('[data-cancel]');
      const review = item.querySelector('[data-review]');
      const followUp = item.querySelector('[data-follow-up]');
      const engine = job.source?.label ?? (job.prototypeId ? '本機隔離測試' : job.mode === 'gemini' ? 'Gemini' : '離線替身');
      const text = labels[job.status] + ' · ' + engine + ' · ' + dateLabel(job.dueAt ?? job.createdAt) +
        (job.status === 'done' ? (job.reviewedAt ? ' · 已審查' : ' · 待人工審查') : '');
      if (state.textContent !== text) state.textContent = text;
      const timeline = [
        job.startedAt && '開始 ' + dateLabel(job.startedAt),
        job.finishedAt && '結束 ' + dateLabel(job.finishedAt),
        job.reviewedAt && '審查 ' + dateLabel(job.reviewedAt),
        job.model && '指定模型 ' + job.model,
        job.mode !== 'offline' && job.startedAt && 'Token 用量 ' + (job.usage ?? '未回報')
      ].filter(Boolean).join(' · ');
      if (history.textContent !== timeline) history.textContent = timeline;
      const result = resultText(job);
      if (output.textContent !== result) output.textContent = result;
      output.hidden = !job.result;
      start.hidden = !['ready', 'scheduled', 'held'].includes(job.status);
      start.textContent = job.status === 'held' ? '繼續執行' : '開始執行';
      cancel.hidden = !['ready', 'scheduled', 'queued', 'running', 'held'].includes(job.status);
      review.dataset.review = job.reviewDigest ?? '';
      review.hidden = !job.reviewDigest;
      item.querySelector('[data-handoff]').hidden = !job.canHandoff;
      const prototype = item.querySelector('[data-prototype]');
      prototype.hidden = !job.prototypeDigest;
      prototype.querySelector('button').dataset.digest = job.prototypeDigest ?? '';
      const citation = job.source?.kind === 'desk' ? job.source.objective
        : job.source ? `本機檢索來源 · ${job.source.title}（${job.source.id}）｜${job.source.excerpt}` : '';
      if (job.source?.kind === 'desk') renderAttachments(item.querySelector('[data-files]'), job);
      if (source.textContent !== citation) source.textContent = citation;
      source.hidden = !citation;
      if (job.canFollow && followUp.hidden) followUp.querySelector('button').disabled = false;
      followUp.querySelector('button').dataset.digest = job.followUpSettingsDigest ?? '';
      followUp.hidden = !job.canFollow;
      const followSettings = followUp.querySelector('[data-follow-settings]');
      followSettings.textContent = job.followUpInstructions ?? '';
      followSettings.hidden = !job.followUpInstructions;
      if (!item.parentElement) list.insertBefore(item, list.firstChild);
      old.delete(job.id);
    }
    for (const item of old.values()) item.remove();
  }

  function renderMode() {
    const cloud = mode.value === 'gemini';
    get('adk-cloud').hidden = !cloud;
    confirmation.required = cloud;
    confirmation.checked = false;
    get('adk-knowledge').hidden = cloud || !knowledgeAvailable;
    if (cloud) {
      knowledgeRevision++;
      approvedKnowledge = undefined;
      knowledgeItem.value = '';
      knowledgePreview.textContent = '';
    }
  }

  function renderCloud(profile) {
    gemini = profile?.digest ? profile : null;
    const option = mode.querySelector('[value=gemini]');
    option.disabled = !gemini;
    option.textContent = gemini ? '真實 Gemini · ' + gemini.model : '真實 Gemini（本機金鑰未設定）';
    get('adk-cloud-document').textContent = gemini?.document ?? '';
    get('adk-cloud-reference').textContent = gemini?.reference
      ? '合成參考 · ' + gemini.reference.title + '｜' + gemini.reference.excerpt : '';
    const instructions = get('adk-cloud-instructions');
    instructions.textContent = gemini?.instructions ?? '';
    instructions.hidden = !gemini?.instructions;
    if (!gemini && mode.value === 'gemini') mode.value = 'offline';
    renderMode();
  }
  mode.addEventListener('change', renderMode);
  knowledgeItem.addEventListener('change', async () => {
    const attempt = ++knowledgeRevision;
    const id = knowledgeItem.value;
    approvedKnowledge = undefined;
    knowledgePreview.textContent = id ? '正在核對館藏版本…' : '';
    if (!id) return;
    try {
      const entry = await request(path + '/knowledge?' + new URLSearchParams({ id }));
      if (attempt !== knowledgeRevision) return;
      approvedKnowledge = entry;
      knowledgePreview.textContent = entry.title + ' · 版本 ' + dateLabel(entry.version) + '\n' + entry.excerpt +
        '\n安排後只在本機產生館藏摘錄。';
    } catch (error) {
      if (attempt === knowledgeRevision) knowledgePreview.textContent = error.message;
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    event.submitter.disabled = true;
    try {
      const date = form.elements.dueAt.value;
      const usingKnowledge = mode.value === 'offline' && knowledgeItem.value;
      if (usingKnowledge && (!approvedKnowledge || approvedKnowledge.id !== usingKnowledge)) {
        throw new Error('請先核對館藏預覽。');
      }
      await change({ action: 'schedule', roleId, dueAt: date ? new Date(date).toISOString() : null, mode: mode.value,
        settingsVersion,
        ...(usingKnowledge ? { knowledgeId: usingKnowledge, expectedDigest: approvedKnowledge.digest } : {}),
        ...(mode.value === 'gemini' ? { confirmGemini: confirmation.checked, expectedDigest: gemini?.digest } : {}) });
      form.reset();
      mode.value = defaultMode;
      approvedKnowledge = undefined;
      knowledgePreview.textContent = '';
      renderMode();
      status.textContent = '已安排任務。';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      event.submitter.disabled = false;
    }
  });

  return async (nextRole, chatOnly = false) => {
    const attempt = ++revision;
    knowledgeRevision++;
    approvedKnowledge = undefined;
    stream?.close();
    panel.hidden = true;
    onDesk(null);
    if (!nextRole) return;
    const focusId = location.hash.startsWith('#adk-run-') ? location.hash.slice('#adk-run-'.length) : '';
    const query = '?' + new URLSearchParams({ role: nextRole, ...(chatOnly && { chat: '1' }), ...(focusId ? { run: focusId } : {}) });
    try {
      const data = await request(path + query);
      if (attempt !== revision) return;
      if (chatOnly) onDesk(data);
      if (!data.enabled) return;
      const reception = nextRole === 'reception';
      const profile = data.gemini;
      roleId = nextRole;
      if (!chatOnly) {
        knowledgeAvailable = Boolean(data.canReadKnowledge);
        knowledgeItem.replaceChildren(new Option('使用內建合成參考', ''));
        knowledgePreview.textContent = '';
        if (knowledgeAvailable) {
          void request('/api/library').then(entries => {
            if (attempt === revision) knowledgeItem.append(...entries.map(entry => new Option(entry.title, entry.id)));
          }).catch(error => {
            if (attempt === revision) knowledgePreview.textContent = error.message;
          });
        }
        fixtureTitle = reception ? '合成展板例會' : data.fixtureTitle;
        panel.hidden = false;
        renderControls(data.controls);
        status.textContent = '';
        settingsVersion = data.agentSettings?.version ?? 0;
        defaultMode = profile?.digest && data.agentSettings?.version ? data.agentSettings.mode : 'offline';
        followUpQuestion = reception ? data.followUpQuestion : '';
        get('adk-title').textContent = reception ? '櫃檯任務紀錄與合成演練' : 'ADK 角色任務';
        get('adk-scope').textContent = reception
          ? '自訂工作請從「與櫃檯小姐對話」送出。在此審查紀錄或執行合成演練。'
          : fixtureTitle + '。兩種模式共用同一份內建合成資料。';
        get('adk-consent').textContent = reception
          ? '允許任務在啟動或到期時將合成文書、參考、會議指引、排序偏好，以及上列角色語氣、補充提示詞與 Skills 送至 Google Gemini。'
          : '允許任務在啟動或到期時將合成文書、固定角色規則，以及上列語氣、補充提示詞與 Skills 送至 Google Gemini。';
        form.reset();
        renderCloud(profile);
        mode.value = defaultMode;
        renderMode();
        render(data.runs);
        if (location.hash.startsWith('#adk-run-')) document.getElementById(location.hash.slice(1))?.scrollIntoView();
      }
      stream = new EventSource(path + '/events' + query);
      stream.onmessage = event => {
        if (attempt !== revision) return;
        const next = JSON.parse(event.data);
        if (chatOnly) return onDesk(next);
        if (settingsVersion !== (next.agentSettings?.version ?? 0) || gemini?.digest !== next.gemini?.digest) {
          settingsVersion = next.agentSettings?.version ?? 0;
          defaultMode = next.gemini && next.agentSettings?.version ? next.agentSettings.mode : 'offline';
          renderCloud(next.gemini);
          status.textContent = '角色設定已變更，請重新核對送出範圍。';
        }
        renderControls(next.controls);
        render(next.runs);
      };
      stream.onerror = () => {
        if (attempt === revision && chatOnly) onDesk({ disconnected: true });
        if (attempt === revision) status.textContent = '直播連線中斷，正在重新連線。';
      };
      stream.onopen = () => {
        if (attempt === revision && status.textContent === '直播連線中斷，正在重新連線。') status.textContent = '';
      };
    } catch (error) {
      if (attempt === revision && chatOnly) onDesk({ enabled: false });
      if (attempt === revision && !panel.hidden) status.textContent = error.message;
    }
  };
}
