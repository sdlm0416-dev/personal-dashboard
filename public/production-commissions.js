import { commissionStatus } from './guild.js';
import { recordedTime } from './production-verification.js';

const productionPath = '/api/forge/production';
const endpoint = productionPath + '/commissions';

export function setupProductionCommissions({
  byId, element, button, request, setError, trigger, historyTrigger, currentItem, onSaved, openSpecification
}) {
  const find = name => byId('production-commission-' + name);
  const dialog = find('dialog');
  const title = find('title');
  const close = find('close');
  const confirm = find('confirm');
  const reload = find('reload');
  const list = find('list');
  const status = find('status');
  const use = find('use');
  const report = message => setError(message, 'production-commission-error');
  let item;
  let previewId;
  let openedFrom;
  let view;
  let jobId;
  let jobs = [];
  let paused = false;
  let rendered = '';
  let generation = 0;
  let timer;
  let busy = false;

  function announce(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  function setBusy(loading) {
    busy = close.disabled = confirm.disabled = reload.disabled = use.disabled = loading;
  }

  function showInput(input) {
    find('name').textContent = input.name;
    find('description').textContent = input.description || '未填寫';
    find('reference').textContent = input.gameDnaName ?? input.gameDna?.name ?? '未選擇';
    const spec = input.specification;
    find('specification').textContent = spec
      ? [
          '規格名稱 ' + spec.name,
          '玩家目標\n' + (spec.goal || '未填寫'),
          '核心規則\n' + spec.rules,
          '待驗證條件\n' + (spec.verification || '未填寫')
        ].join('\n\n')
      : '尚未建立規格';
  }

  function navigate(next) {
    generation++;
    window.clearTimeout(timer);
    view = next;
    rendered = '';
    title.textContent = { preview: '委託鐵匠整理規格', history: '鐵匠委託紀錄', detail: '鐵匠委託詳情' }[next];
    close.textContent = { preview: '取消', history: '返回製作項目', detail: '返回委託紀錄' }[next];
    find('input').hidden = next === 'history';
    find('jobs').hidden = next !== 'history';
    find('result').hidden = next !== 'detail';
    confirm.hidden = next !== 'preview';
    reload.hidden = true;
    announce('');
    report('');
    if (next === 'preview') showInput(item);
    else {
      renderJobs();
      void refreshJobs();
    }
    title.focus();
  }

  function stateOf(job) {
    const waiting = job.status === 'queued' && paused;
    return commissionStatus(job) + (waiting ? '（可從鐵匠鋪繼續模擬佇列）' : '');
  }

  function renderJobs() {
    if (view === 'detail') {
      const job = jobs.find(entry => entry.id === jobId);
      find('input').hidden = !job;
      find('result').hidden = !job;
      if (!job) return;
      const signature = JSON.stringify([job.id, stateOf(job), job.error, job.result, Boolean(item.specification)]);
      if (signature === rendered) return;
      rendered = signature;
      find('input-title').textContent = '送出時使用的內容';
      showInput(job.productionInput);
      find('job-state').textContent = stateOf(job);
      find('job-error').textContent = job.error;
      find('job-error').hidden = !job.error;
      find('draft').hidden = job.status !== 'done';
      find('draft-text').textContent = job.result?.text ?? '';
      use.textContent = item.specification ? '開啟現有規格' : '帶入規格表單';
      return;
    }
    if (view !== 'history') return;
    find('empty').hidden = jobs.length > 0;
    const signature = JSON.stringify([paused, jobs.map(job => [job.id, job.status, job.log.at(-1)?.event])]);
    if (signature === rendered) return;
    rendered = signature;
    const focused = document.activeElement?.dataset.commissionId;
    list.replaceChildren(...jobs.slice().reverse().map(job => {
      const row = element('li', undefined, 'item');
      const body = element('div', undefined, 'item-body');
      const entry = button(job.objective, () => {
        jobId = job.id;
        navigate('detail');
      }, 'quiet library-title');
      entry.dataset.commissionId = job.id;
      body.append(entry, element('p', stateOf(job) + ' · ' + recordedTime(job.log[0].at), 'item-note'));
      row.append(body);
      return row;
    }));
    if (focused) list.querySelector('[data-commission-id="' + focused + '"]')?.focus();
  }

  async function refreshJobs() {
    const activeGeneration = generation;
    try {
      const result = await request(endpoint + '?researchId=' + encodeURIComponent(item.researchId));
      if (!dialog.open || generation !== activeGeneration) return;
      jobs = result.commissions;
      paused = result.paused;
      report('');
      renderJobs();
      if (view === 'detail') announce(jobs.some(entry => entry.id === jobId) ? '' : '目前找不到此委託。');
    } catch (error) {
      if (dialog.open && generation === activeGeneration) report(error.message);
    } finally {
      const selected = jobs.find(entry => entry.id === jobId);
      const settled = view === 'detail' && ['done', 'failed'].includes(selected?.status);
      if (dialog.open && generation === activeGeneration && !settled) {
        timer = window.setTimeout(() => { void refreshJobs(); }, 800);
      }
    }
  }

  function open(next, origin) {
    item = currentItem();
    jobs = [];
    rendered = '';
    paused = false;
    jobId = undefined;
    openedFrom = origin;
    previewId = next === 'preview' ? crypto.randomUUID() : undefined;
    find('input-title').textContent = '本次使用的內容';
    dialog.showModal();
    navigate(next);
  }

  trigger.addEventListener('click', () => open('preview', trigger));
  historyTrigger.addEventListener('click', () => open('history', historyTrigger));
  function dismiss() {
    if (busy) return;
    if (view === 'detail') {
      navigate('history');
      list.querySelector('[data-commission-id="' + jobId + '"]')?.focus();
    } else {
      generation++;
      window.clearTimeout(timer);
      dialog.close();
      openedFrom.focus();
    }
  }
  close.addEventListener('click', dismiss);
  function cancelFromKeyboard(event) {
    event.preventDefault();
    dismiss();
  }
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') cancelFromKeyboard(event);
  });
  dialog.addEventListener('cancel', cancelFromKeyboard);

  const fetchItem = async () => {
    const record = await request(productionPath + '?researchId=' + encodeURIComponent(item.researchId));
    if (!record) throw new Error('找不到此製作項目，請返回清單。');
    item = record;
    onSaved(record);
  };
  reload.addEventListener('click', async () => {
    if (busy || view !== 'preview') return;
    setBusy(true);
    report('');
    announce('重新載入項目中…');
    try {
      await fetchItem();
      previewId = crypto.randomUUID();
      showInput(item);
      reload.hidden = true;
      announce('已更新預覽，請核對本次委託內容。');
      title.focus();
    } catch (error) {
      announce('');
      report(error.message);
      find('error').focus();
    } finally {
      setBusy(false);
    }
  });
  confirm.addEventListener('click', async () => {
    if (busy || view !== 'preview') return;
    setBusy(true);
    report('');
    announce('送出離線模擬委託中…');
    try {
      const result = await request(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ researchId: item.researchId, expectedRevision: item.revision, previewId })
      });
      jobId = result.id;
      navigate('detail');
      announce('已送出離線模擬委託，正在查詢狀態。');
    } catch (error) {
      announce('');
      report(error.message);
      if (error.status === 409) reload.hidden = false;
      find('error').focus();
    } finally {
      setBusy(false);
    }
  });
  use.addEventListener('click', async () => {
    const job = jobs.find(entry => entry.id === jobId);
    if (busy || !job?.result) return;
    setBusy(true);
    report('');
    try {
      await fetchItem();
      generation++;
      window.clearTimeout(timer);
      dialog.close();
      openSpecification({ name: item.name, rules: job.result.text });
    } catch (error) {
      report(error.message);
      find('error').focus();
    } finally {
      setBusy(false);
    }
  });
}
