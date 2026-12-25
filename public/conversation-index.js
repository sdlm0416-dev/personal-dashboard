import { conversationKey, MAX_INDEX_IMPORT, MAX_INDEX_REQUEST_BYTES, readExportConversations } from './chatgpt-export.js';

const PAGE_SIZE = 25;
const dateFormat = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium' });
const showDate = date => date ? dateFormat.format(new Date(date)) : '日期未提供';
const fold = text => text.normalize('NFKC').trim().toLocaleLowerCase();

export function setupConversationIndex({ root, element, external, save }) {
  const get = selector => root.querySelector('[data-' + selector + ']');
  const fileInput = get('index-file');
  const previewForm = get('index-preview');
  const importButton = get('import-submit');
  const indexFilter = get('index-project');
  let projects = [];
  let stored = [];
  let preview = [];
  let excluded = 0;
  const selected = new Map();
  const pages = { preview: 0, index: 0 };

  function report(message = '') {
    const error = get('index-error');
    error.textContent = message;
    error.hidden = !message;
  }

  function projectOptions(select, active, all = false) {
    const options = [new Option('未歸類', ''), ...projects.map(project => new Option(project.name, project.id))];
    if (all) options.unshift(new Option('全部專案', 'all'));
    select.replaceChildren(...options);
    select.value = options.some(option => option.value === active) ? active : options[0].value;
  }

  function pageOf(type, items) {
    const lastPage = Math.max(0, Math.ceil(items.length / PAGE_SIZE) - 1);
    const page = pages[type] = Math.max(0, Math.min(pages[type], lastPage));
    get(type + '-back').disabled = page === 0;
    get(type + '-next').disabled = page === lastPage;
    const start = page * PAGE_SIZE;
    get(type + '-range').textContent = items.length
      ? (start + 1) + '–' + Math.min(start + PAGE_SIZE, items.length) + ' / ' + items.length + ' 則'
      : '沒有符合條件的對話';
    return items.slice(start, start + PAGE_SIZE);
  }

  function renderCount() {
    get('preview-count').textContent = '已勾選 ' + selected.size + ' 則，每批最多 ' + MAX_INDEX_IMPORT + ' 則'
      + (excluded ? ' · 略過 ' + excluded + ' 筆不完整或重複紀錄' : '');
    importButton.disabled = selected.size === 0;
  }

  function renderPreview() {
    if (previewForm.hidden) return;
    const query = fold(get('preview-search').value);
    const saved = new Set(stored.map(conversationKey));
    const filtered = preview.filter(entry => fold(entry.title).includes(query));
    get('preview-rows').replaceChildren(...pageOf('preview', filtered).map(entry => {
      const key = conversationKey(entry);
      const row = element('li');
      const label = element('label');
      const input = element('input');
      input.type = 'checkbox';
      input.checked = selected.has(key);
      input.disabled = saved.has(key);
      input.addEventListener('change', () => {
        if (input.checked && selected.size >= MAX_INDEX_IMPORT) {
          input.checked = false;
          report('已達每批匯入上限，請先匯入這一批。');
          return;
        }
        report();
        if (input.checked) selected.set(key, entry);
        else selected.delete(key);
        renderCount();
      });
      const detail = element('span', showDate(entry.date) + (saved.has(key) ? ' · 已匯入' : entry.link ? '' : ' · 無原始連結'), 'ai-muted');
      label.append(input, element('span', entry.title), detail);
      row.append(label);
      return row;
    }));
    renderCount();
  }

  function entryRow(entry) {
    const row = element('li', undefined, 'ai-index-entry');
    const details = element('div');
    details.append(element('strong', entry.title), element('p', showDate(entry.date), 'ai-muted'));
    const controls = element('div', undefined, 'ai-actions');
    if (entry.link) controls.append(external('開啟原對話', entry.link));
    else controls.append(element('span', '無原始連結', 'ai-muted'));
    const select = element('select');
    select.setAttribute('aria-label', '歸類「' + entry.title + '」');
    projectOptions(select, entry.project);
    select.addEventListener('change', async () => {
      report();
      const done = await save({ action: 'conversation.project', id: entry.id, project: select.value }, () => {
        get('index-status').textContent = '已更新對話專案。';
      }, report);
      if (!done) select.value = entry.project;
    });
    const remove = element('button', '移除索引');
    remove.type = 'button';
    remove.setAttribute('aria-label', '移除索引「' + entry.title + '」');
    remove.addEventListener('click', () => {
      if (!window.confirm('從本機索引移除這則對話？')) return;
      report();
      void save({ action: 'conversation.remove', id: entry.id }, () => {
        get('index-status').textContent = '已移除本機索引。';
      }, report);
    });
    controls.append(select, remove);
    row.append(details, controls);
    return row;
  }

  function renderIndex() {
    const query = fold(get('index-search').value);
    const scope = indexFilter.value;
    const matches = stored.filter(entry => (scope === 'all' || entry.project === scope) && fold(entry.title).includes(query))
      .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || a.title.localeCompare(b.title, 'zh-TW'));
    get('index-rows').replaceChildren(...pageOf('index', matches).map(entryRow));
  }

  function clearPreview() {
    preview = [];
    excluded = 0;
    selected.clear();
    pages.preview = 0;
    get('preview-search').value = '';
    get('preview-rows').replaceChildren();
    previewForm.hidden = true;
  }

  fileInput.addEventListener('change', async () => {
    const files = [...fileInput.files];
    fileInput.value = '';
    if (!files.length) return;
    clearPreview();
    report();
    const status = get('index-status');
    status.textContent = '正在本機讀取對話 JSON…';
    fileInput.disabled = true;
    try {
      ({ records: preview, excluded } = await readExportConversations(files));
      if (!preview.length) throw new Error('沒有可預覽的對話，請確認選取的是 ChatGPT 對話 JSON。');
      status.textContent = '已讀取 ' + preview.length + ' 則，請勾選要匯入的對話。';
      previewForm.hidden = false;
      renderPreview();
    } catch (error) {
      status.textContent = '';
      report(error.message);
    } finally {
      fileInput.disabled = false;
    }
  });

  get('preview-clear').addEventListener('click', () => {
    clearPreview();
    report();
    get('index-status').textContent = '已清除預覽。';
    fileInput.focus();
  });
  previewForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!selected.size || previewForm.inert) return;
    report();
    const body = { action: 'conversation.import', project: get('import-project').value, entries: [...selected.values()] };
    if (new TextEncoder().encode(JSON.stringify(body)).length > MAX_INDEX_REQUEST_BYTES) {
      report('勾選的索引資料超過單批容量，請減少本次勾選數量。');
      return;
    }
    importButton.disabled = true;
    fileInput.disabled = true;
    previewForm.inert = true;
    const done = await save(body, ({ imported, skipped }) => {
      get('index-status').textContent = '已匯入 ' + imported + ' 則' + (skipped ? '，略過 ' + skipped + ' 則重複對話' : '') + '。';
      get('index-search').value = '';
      indexFilter.value = 'all';
      pages.index = 0;
      clearPreview();
    }, report);
    fileInput.disabled = false;
    previewForm.inert = false;
    if (done) get('index-search').focus();
    else renderCount();
  });

  for (const [type, render] of [['preview', renderPreview], ['index', renderIndex]]) {
    get(type + '-search').addEventListener('input', () => { pages[type] = 0; render(); });
    for (const [suffix, step] of [['back', -1], ['next', 1]]) {
      get(type + '-' + suffix).addEventListener('click', () => { pages[type] += step; render(); });
    }
  }
  indexFilter.addEventListener('change', () => { pages.index = 0; renderIndex(); });

  return {
    render(dashboard) {
      projects = dashboard.projects;
      stored = dashboard.conversations ?? [];
      projectOptions(indexFilter, indexFilter.value || (indexFilter.options.length ? '' : 'all'), true);
      projectOptions(get('import-project'), get('import-project').value);
      for (const entry of stored) selected.delete(conversationKey(entry));
      renderPreview();
      renderIndex();
    }
  };
}
