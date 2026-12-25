import { gameDnaCategory, researchTextFields, researchUrlError, validResearchUrl } from './research-fields.js';
import { researchTransferDraft } from './research-transfer.js';

const endpoint = '/api/mine/research';
const listEndpoint = endpoint + '?sources=1';
const labCategory = 'AI 遊戲創意實驗室';
const labBatchFormat = /^\d{4}-\d{2}-\d{2}-\d{2}$/u;
const statuses = { pending: '待探索', researching: '研究中', organized: '已整理' };
const timeFormat = new Intl.DateTimeFormat('zh-TW', {
  dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Taipei'
});
const searchText = value => value.normalize('NFKC').toLowerCase();

function validIndexDate(value) {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function validLabBatch(value) {
  return labBatchFormat.test(value) && validIndexDate(value.slice(0, 10));
}

function researchTextError(key, value, label = researchTextFields[key][1]) {
  const [max] = researchTextFields[key];
  if (value.length > max) return label + '最多 ' + max + ' 字元。';
  if (key === 'url' && !validResearchUrl(value.trim())) return researchUrlError;
}

export function parseGameDna(index, body = '', url = '') {
  index = index.trim();
  const parts = index.split(/[｜|]/u).map(part => part.trim());
  if (!index || /[\r\n\u2028\u2029]/u.test(index) || parts.length !== 5) {
    return { field: 'index', message: '期末索引請貼上一行，並以「｜」或「|」分隔五個欄位。' };
  }
  const missing = parts.indexOf('');
  if (missing !== -1) {
    const labels = ['日期', '機制名稱', '核心規則', '取材偏好', '待驗證問題'];
    return { field: 'index', message: '期末索引缺少「' + labels[missing] + '」。' };
  }
  const [date, mechanism, summary, preference, question] = parts;
  if (!validIndexDate(date)) {
    return { field: 'index', message: '期末索引的日期須為有效的 YYYY-MM-DD。' };
  }
  const preferenceNote = '取材偏好：' + preference;
  const fields = {
    name: date + '｜' + mechanism, question,
    observations: preferenceNote + (body ? '\n\n' + body : ''),
    summary, source: '每週 Game DNA 機制研究｜' + date, url, category: gameDnaCategory
  };
  for (const [key, value] of Object.entries(fields)) {
    const message = researchTextError(key, value);
    if (!message) continue;
    const field = key === 'url' ? 'url' : key === 'observations' && preferenceNote.length <= researchTextFields.observations[0]
      ? 'body' : 'index';
    return { field, message: field === 'body' ? '取材偏好與正文合計超長。' + message : message };
  }
  return { fields: { ...fields, url: url.trim() } };
}

export function parseLabIdea({ name = '', summary = '', batch = '', observations = '', url = '' }) {
  if (!name.trim()) return { field: 'name', message: '請填寫構想名稱。' };
  if (!summary.trim()) return { field: 'summary', message: '請填寫核心機制。' };
  batch = batch.trim();
  if (batch && !validLabBatch(batch)) {
    return { field: 'batch', message: '批次編號須採 YYYY-MM-DD-NN，並使用有效日期。' };
  }
  const labels = { name: '構想名稱', summary: '核心機制', observations: '構想正文', url: 'Notion 來源網址' };
  for (const [field, value] of Object.entries({ name, summary, observations, url })) {
    const message = researchTextError(field, value, labels[field]);
    if (message) return { field, message };
  }
  return {
    fields: {
      name: name.trim(), summary, observations, url: url.trim(), question: '', category: labCategory,
      source: labCategory + (batch ? '｜' + batch : '')
    }
  };
}

function labBatch(source) {
  const [label, batch = '', ...extra] = source.normalize('NFKC').split('|').map(part => part.trim());
  return label === labCategory && !extra.length && validLabBatch(batch) ? batch : '';
}

export function findIntakeDuplicates(entries, draft, mode) {
  const category = searchText(mode);
  const sameCategory = searchText(draft.category.trim()) === category;
  const name = searchText(draft.name.trim());
  const batch = mode === labCategory ? labBatch(draft.source) : '';
  const url = mode === labCategory ? URL.parse(draft.url.trim())?.href : undefined;
  return entries.filter(entry => searchText(entry.category) === category
    && ((sameCategory && name === searchText(entry.name)) || (batch && batch === labBatch(entry.source))
      || (url && url === URL.parse(entry.url)?.href)));
}

export function filterResearch(entries, { query = '', status = '', category = '', tag = '', featured = false } = {}) {
  const name = searchText(query.trim());
  return entries.filter(entry => searchText(entry.name).includes(name)
    && (!status || entry.status === status) && (!category || entry.category === category)
    && (!tag || entry.tags.includes(tag)) && (!featured || entry.featured));
}

export function setupResearch({ byId, request, element, button, setError, library, resources, startHandoff }) {
  const find = name => byId('research-' + name);
  const dialog = find('dialog');
  const heading = find('dialog-title');
  const close = find('close');
  const add = find('add');
  const intakes = [
    {
      open: find('game-dna'), form: find('intake'), category: gameDnaCategory,
      parse: ({ index, body, url }) => parseGameDna(index, body, url)
    },
    { open: find('lab-idea'), form: find('lab-intake'), category: labCategory, parse: parseLabIdea }
  ];
  const backPreview = find('back-preview');
  const edit = find('edit');
  const duplicates = find('duplicates');
  const duplicateList = find('duplicate-list');
  const list = find('list');
  const result = find('result');
  const query = find('query');
  const statusFilter = find('status-filter');
  const categoryFilter = find('category-filter');
  const tagFilter = find('tag-filter');
  const featuredFilter = find('featured-filter');
  const clear = find('clear');
  const detail = find('detail');
  const dialogStatus = find('dialog-status');
  const form = find('form');
  const fields = find('fields');
  const status = find('status');
  const summary = find('summary');
  const name = find('name');
  const url = find('url');
  const tags = find('tags');
  const dialogError = message => setError(message, 'research-dialog-error');
  let entries = [];
  let selected;
  let triggerId;
  let trigger = add;
  let sourceTrigger;
  let preview;
  let shownDuplicates = [];
  let listRequest = 0;
  let detailRequest = 0;
  let saving = false;

  for (const [value, label] of Object.entries(statuses)) {
    status.add(new Option(label, value));
    statusFilter.add(new Option(label, value));
  }

  const entryButton = id => list.querySelector('[data-research-id="' + id + '"]');
  function hideIntakes() {
    for (const intake of intakes) intake.form.hidden = true;
  }

  function renderList() {
    const filters = {
      query: query.value, status: statusFilter.value, category: categoryFilter.value,
      tag: tagFilter.value, featured: featuredFilter.checked
    };
    const matches = filterResearch(entries, filters);
    const activeId = document.activeElement?.dataset.researchId;
    clear.disabled = !Object.values(filters).some(Boolean);
    const rows = document.createDocumentFragment();
    for (const entry of matches) {
      const row = element('li', undefined, 'item');
      const body = element('div', undefined, 'item-body');
      const title = button(entry.name, () => openDetail(entry.id), 'quiet library-title');
      title.dataset.researchId = entry.id;
      const labels = [statuses[entry.status], entry.category || '未分類', ...entry.tags];
      if (entry.featured) labels.push('精選');
      body.append(title, element('p', labels.join(' · '), 'muted item-note'));
      row.append(body);
      rows.append(row);
    }
    list.replaceChildren(rows);
    result.textContent = matches.length ? '找到 ' + matches.length + ' 筆研究紀錄。'
      : entries.length ? '找不到符合條件的研究紀錄。' : '目前沒有研究紀錄。按「新增主題」建立第一筆。';
    if (activeId) (entryButton(activeId) ?? query).focus();
  }

  function updateFilter(select, label, values) {
    const previous = select.value;
    select.replaceChildren(new Option(label, ''), ...values.map(value => new Option(value)));
    select.value = values.includes(previous) ? previous : '';
  }

  async function refresh() {
    const generation = ++listRequest;
    setError('', 'research-error');
    try {
      const next = await request(listEndpoint);
      if (generation !== listRequest) return;
      entries = next;
      const uniqueSorted = values => [...new Set(values)].sort((a, b) => a.localeCompare(b, 'zh-TW'));
      const categories = uniqueSorted(entries.map(entry => entry.category).filter(Boolean));
      updateFilter(categoryFilter, '全部分類', categories);
      updateFilter(tagFilter, '全部標籤', uniqueSorted(entries.flatMap(entry => entry.tags)));
      find('categories').replaceChildren(...categories.map(value => new Option(value)));
      add.disabled = false;
      for (const intake of intakes) intake.open.disabled = false;
      renderList();
    } catch (error) {
      if (generation !== listRequest) return;
      setError(error.message, 'research-error');
      if (add.disabled) result.textContent = '請重新開啟研究紀錄再試。';
    }
  }

  function showDetail(entry, message = '') {
    selected = entry;
    heading.textContent = entry.name;
    dialogStatus.textContent = message;
    form.hidden = true;
    detail.hidden = false;
    edit.hidden = Boolean(sourceTrigger) || !backPreview.hidden;
    find('to-forge').hidden = !backPreview.hidden;
    find('transfer-actions').hidden = Boolean(sourceTrigger) || entry.status !== 'organized';
    find('transfer-hint').hidden = Boolean(sourceTrigger) || entry.status === 'organized';
    const meta = find('meta');
    meta.replaceChildren();
    const addMeta = (label, value) => meta.append(element('dt', label), element('dd', value));
    addMeta('狀態', statuses[entry.status]);
    addMeta('分類', entry.category || '未分類');
    addMeta('標籤', entry.tags.join('、') || '未設定');
    addMeta('精選', entry.featured ? '是' : '否');
    addMeta('來源說明', entry.source || '未記錄');
    if (entry.url) {
      const link = element('a', entry.url);
      link.href = entry.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const cell = element('dd');
      cell.append(link);
      meta.append(element('dt', '來源網址（另開分頁）'), cell);
    }
    addMeta('建立時間', timeFormat.format(new Date(entry.createdAt)));
    addMeta('更新時間', timeFormat.format(new Date(entry.updatedAt)));
    for (const key of ['question', 'observations', 'summary']) {
      find('detail-' + key).textContent = entry[key] || '未記錄';
    }
  }

  async function openDetail(id, fromPreview = false, sourceControl, returnLabel = '返回研究交接') {
    const generation = ++detailRequest;
    sourceTrigger = sourceControl;
    close.textContent = sourceControl ? returnLabel : '關閉';
    if (!fromPreview && !sourceControl) triggerId = id;
    backPreview.hidden = !fromPreview;
    edit.hidden = fromPreview;
    heading.textContent = '研究紀錄詳情';
    dialogStatus.textContent = '讀取研究紀錄中…';
    detail.hidden = form.hidden = true;
    hideIntakes();
    dialogError('');
    if (!dialog.open) dialog.showModal();
    heading.focus();
    try {
      const entry = await request(endpoint + '/item?id=' + encodeURIComponent(id));
      if (dialog.open && generation === detailRequest) showDetail(entry);
    } catch (error) {
      if (!dialog.open || generation !== detailRequest) return;
      dialogStatus.textContent = '';
      dialogError(sourceControl ? '目前無法讀取原研究。' + error.message : error.message);
      find('dialog-error').focus();
      if (error.status === 404) void refresh();
    }
  }

  function syncSummaryRequirement() {
    const lab = preview?.category === labCategory;
    find('summary-label').textContent = lab ? '成果摘要（核心機制必填）' : '成果摘要（標為已整理時必填）';
    summary.required = lab || status.value === 'organized';
    if (!summary.required) summary.removeAttribute('aria-invalid');
  }

  const previewTitle = () => '預覽 ' + preview.category + ' 研究紀錄';

  function showForm(entry, draft, intake) {
    selected = entry;
    preview = intake;
    heading.textContent = entry ? '編輯研究紀錄' : preview ? previewTitle() : '新增主題';
    hideIntakes();
    dialogStatus.textContent = '';
    dialogError('');
    form.reset();
    for (const field of form.querySelectorAll('[aria-invalid]')) field.removeAttribute('aria-invalid');
    for (const [key, [max]] of Object.entries(researchTextFields)) {
      const field = form.elements[key];
      if (preview) {
        field.removeAttribute('maxlength');
        field.value = draft[key];
      } else field.maxLength = max;
    }
    if (entry) {
      for (const field of form.querySelectorAll('[name]')) {
        if (field.name === 'featured') field.checked = entry.featured;
        else field.value = field.name === 'tags' ? entry.tags.join(', ') : entry[field.name];
      }
    }
    find('status-field').hidden = status.disabled = !entry;
    syncSummaryRequirement();
    detail.hidden = true;
    backPreview.hidden = true;
    edit.hidden = false;
    form.hidden = false;
    renderDuplicates(entries);
    if (!dialog.open) dialog.showModal();
    name.focus();
  }

  function fieldError(field, message) {
    for (const invalid of dialog.querySelectorAll('[aria-invalid]')) invalid.removeAttribute('aria-invalid');
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-errormessage', 'research-dialog-error');
    dialogError(message);
    field.focus();
  }

  function renderDuplicates(source) {
    const matches = preview ? findIntakeDuplicates(source, {
      category: form.elements.category.value, name: name.value, source: form.elements.source.value, url: url.value
    }, preview.category) : [];
    const newMatch = matches.some(entry => !shownDuplicates.includes(entry.id));
    shownDuplicates = matches.map(entry => entry.id);
    duplicates.hidden = !matches.length;
    find('duplicate-status').textContent = matches.length ? '可能重複。可查看既有研究紀錄，再決定是否另存一筆。' : '';
    duplicateList.replaceChildren(...matches.map(entry => {
      const row = element('li');
      const label = '查看既有紀錄：' + entry.name + '（' + timeFormat.format(new Date(entry.updatedAt)) + '）';
      row.append(button(label, () => openDetail(entry.id, true), 'quiet library-title'));
      return row;
    }));
    return newMatch;
  }

  const intakeFields = intakes.flatMap(intake => [...intake.form.querySelectorAll('[name]')]);
  for (const field of [...Object.keys(researchTextFields).map(key => form.elements[key]), tags, ...intakeFields]) {
    field.addEventListener('input', () => {
      if (field.hasAttribute('aria-invalid')) dialogError('');
      field.removeAttribute('aria-invalid');
    });
  }
  for (const field of [name, form.elements.category, form.elements.source, url]) {
    field.addEventListener('input', () => { if (preview) renderDuplicates(entries); });
  }
  status.addEventListener('change', syncSummaryRequirement);
  add.addEventListener('click', () => {
    triggerId = undefined;
    trigger = add;
    ++detailRequest;
    showForm();
  });
  for (const intake of intakes) {
    intake.open.addEventListener('click', () => {
      triggerId = undefined;
      trigger = intake.open;
      ++detailRequest;
      heading.textContent = intake.open.textContent;
      dialogStatus.textContent = '';
      dialogError('');
      intake.form.reset();
      for (const field of intakeFields) field.removeAttribute('aria-invalid');
      form.hidden = detail.hidden = backPreview.hidden = true;
      for (const choice of intakes) choice.form.hidden = choice !== intake;
      dialog.showModal();
      intake.form.querySelector('[name]').focus();
    });
    intake.form.addEventListener('submit', event => {
      event.preventDefault();
      const result = intake.parse(Object.fromEntries(new FormData(intake.form)));
      if (result.field) return fieldError(intake.form.elements[result.field], result.message);
      showForm(undefined, result.fields, intake);
    });
  }
  backPreview.addEventListener('click', () => {
    ++detailRequest;
    selected = undefined;
    heading.textContent = previewTitle();
    dialogStatus.textContent = '';
    dialogError('');
    detail.hidden = backPreview.hidden = true;
    edit.hidden = form.hidden = false;
    name.focus();
  });
  edit.addEventListener('click', () => showForm(selected));
  find('to-forge').addEventListener('click', () => {
    if (selected?.status === 'organized') startHandoff(selected);
  });
  for (const [destination, target] of [['library', library], ['warehouse', resources]]) {
    const transfer = find('to-' + destination);
    transfer.addEventListener('click', () => {
      if (selected?.status !== 'organized') return;
      const draft = researchTransferDraft(selected, destination);
      if (!draft) {
        dialogError('存入倉庫需要有效的來源網址。可編輯研究紀錄補上連結，或改存圖書館。');
        find('dialog-error').focus();
        return;
      }
      dialogError('');
      target.openTransfer(draft, selected.name, transfer);
    });
  }
  function closeDetail() {
    dialog.close();
    if (sourceTrigger?.closest('dialog')?.open) sourceTrigger.focus();
  }

  close.addEventListener('click', closeDetail);
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !sourceTrigger) return;
    event.preventDefault();
    closeDetail();
  });
  dialog.addEventListener('cancel', event => {
    if (saving || sourceTrigger) event.preventDefault();
    if (!saving && sourceTrigger) closeDetail();
  });
  dialog.addEventListener('close', () => {
    if (!dialog.open) {
      if (!sourceTrigger?.closest('dialog')) {
        (sourceTrigger ?? (triggerId ? entryButton(triggerId) ?? query : trigger)).focus();
      }
      sourceTrigger = undefined;
      close.textContent = '關閉';
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving) return;
    if (!name.value.trim()) return fieldError(name, '請填寫主題名稱。');
    if (summary.required && !summary.value.trim()) {
      return fieldError(summary, preview?.category === labCategory ? '請填寫核心機制（成果摘要）。' : '標為「已整理」前，請填寫成果摘要。');
    }
    const input = Object.fromEntries(new FormData(form));
    if (preview) {
      for (const key of Object.keys(researchTextFields)) {
        const message = researchTextError(key, input[key]);
        if (message) return fieldError(form.elements[key], message);
      }
    }
    input.tags = input.tags.split(/[,，]/).map(value => value.trim()).filter(Boolean);
    input.featured = form.elements.featured.checked;
    const previous = selected;
    const action = previous
      ? { action: 'update', id: previous.id, expectedRevision: previous.revision }
      : { action: 'create' };
    saving = close.disabled = fields.disabled = true;
    dialogError('');
    try {
      if (preview) {
        const latest = await request(listEndpoint);
        if (renderDuplicates(latest)) {
          fields.disabled = false;
          duplicateList.querySelector('button').focus();
          return;
        }
      }
      const saved = await request(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...action, ...input })
      });
      await refresh();
      showDetail(saved, previous?.revision === saved.revision ? '研究紀錄沒有變更。' : '已儲存研究紀錄。');
      heading.focus();
    } catch (error) {
      fields.disabled = false;
      if (error.status === 400 && error.message.startsWith('來源網址')) fieldError(url, error.message);
      else if (error.status === 400 && /標籤/.test(error.message)) fieldError(tags, error.message);
      else {
        dialogError(error.message);
        find('dialog-error').focus();
        if (error.status === 404 || error.status === 409) void refresh();
      }
    } finally {
      saving = close.disabled = fields.disabled = false;
    }
  });

  query.addEventListener('input', renderList);
  for (const filter of [statusFilter, categoryFilter, tagFilter, featuredFilter]) {
    filter.addEventListener('change', renderList);
  }
  clear.addEventListener('click', () => {
    query.value = statusFilter.value = categoryFilter.value = tagFilter.value = '';
    featuredFilter.checked = false;
    renderList();
    query.focus();
  });
  return { refresh, openSource: (id, control, returnLabel) => openDetail(id, false, control, returnLabel) };
}
