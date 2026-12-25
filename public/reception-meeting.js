export function setupReceptionMeeting(get, request, element) {
  const path = '/api/guild/reception-meeting';
  const panel = get('meeting');
  const form = get('meeting-form');
  const choice = form.elements.meeting;
  const organize = form.querySelector('button[type=submit]');
  const preferences = get('meeting-preference');
  const pendingLast = preferences.elements.pendingLast;
  const save = preferences.querySelector('button');
  const result = get('meeting-result');
  const followUp = get('meeting-follow-up');
  const answer = get('meeting-answer');
  const status = get('meeting-status');
  let active;
  let revision = 0;
  let loading = false;

  function reset() {
    revision++;
    active = undefined;
    result.replaceChildren();
    answer.textContent = '';
    status.textContent = '';
    followUp.disabled = true;
    choice.value = '';
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!choice.value || loading) return;
    const attempt = ++revision;
    status.textContent = '整理中…';
    try {
      const meeting = await request(path + '?id=' + encodeURIComponent(choice.value));
      if (attempt !== revision) return;
      active = meeting;
      result.replaceChildren(element('h3', meeting.title), ...meeting.sections.map(({ heading, items }) => {
        const section = element('section');
        const list = element('ul');
        list.append(...(items.length ? items : ['無']).map(item => element('li', item)));
        section.append(element('h4', heading), list);
        if (heading === '本機參考' && meeting.reference) {
          section.append(element('p', '來源編號 · ' + meeting.reference.id, 'muted'));
        }
        return section;
      }));
      status.textContent = '已整理會議紀錄。';
      answer.textContent = '';
      followUp.disabled = false;
    } catch (error) {
      if (attempt === revision) status.textContent = error.message;
    }
  });
  followUp.addEventListener('click', () => {
    if (!active) return;
    const { items } = active.sections.find(section => section.heading === '待確認事項');
    answer.textContent = active.title + ' · 待確認事項 · ' + (items.join(' ') || '無');
  });
  get('meeting-reset').addEventListener('click', () => {
    if (choice.disabled) return;
    reset();
    status.textContent = '已開啟新對話。';
    choice.focus();
  });
  preferences.addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled) return;
    save.disabled = pendingLast.disabled = true;
    try {
      await request('/api/guild', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'meeting.preference', pendingLast: pendingLast.checked }) });
      if (!panel.hidden) status.textContent = '已儲存會議偏好，下次整理時套用。';
    } catch (error) {
      if (!panel.hidden) status.textContent = error.message;
    } finally {
      if (!panel.hidden && !loading) save.disabled = pendingLast.disabled = false;
    }
  });

  return async visible => {
    if (visible === !panel.hidden) return;
    panel.hidden = !visible;
    reset();
    if (!visible) return;
    const attempt = revision;
    loading = choice.disabled = organize.disabled = pendingLast.disabled = save.disabled = true;
    try {
      const config = await request(path);
      if (attempt !== revision) return;
      choice.replaceChildren(new Option('請選擇合成會議', ''), ...config.choices.map(([id, title]) => new Option(title, id)));
      pendingLast.checked = config.pendingLast;
      get('meeting-preference-label').textContent = config.preference;
      choice.disabled = organize.disabled = pendingLast.disabled = save.disabled = false;
    } catch (error) {
      if (attempt === revision) status.textContent = error.message;
    } finally {
      if (attempt === revision) loading = false;
    }
  };
}
