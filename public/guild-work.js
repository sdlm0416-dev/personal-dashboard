export const surfaces = Object.freeze({
  today: 'document', bounty: 'board', calendar: 'calendar', memo: 'memo',
  library: 'book', history: 'book', recurring: 'book', warehouse: 'book',
  forge: 'workbook', mine: 'workbook', expedition: 'map',
  reception: 'document', 'guild-master': 'document', schedules: 'document',
  pending: 'document', church: 'document', search: 'document',
  settings: 'document', 'ai-dashboard': 'cockpit', 'katago-go': 'go', tarot: 'tarot'
});

const editable = 'input:not([type="button"], [type="submit"], [type="reset"], [type="search"]), textarea, select';
const workForms = '#quick-add, #resource-type-form, #guild-project-form, #guild-role-form, #guild-commission-form, #schedule-form, #expedition-goal-form, #restore-form, #review-form, .quantity-form, [data-agent-settings], [data-agent-budget-form], [data-agent-create], [data-agent-edit], [data-skill-create], [data-skill-edit]';
const closeControl = '[data-close-dialog], button[id*="close"], button[id*="cancel"], form[method="dialog"] button';

function fieldValue(field) {
  if (field.matches('[type=checkbox], [type=radio]')) return field.checked;
  if (field.type === 'file') return field.files[0] ?? null;
  return field.value;
}

export function setupDraftGuard(work, confirmDiscard) {
  const drafts = new Map();
  function remember(event) {
    const field = event.target;
    if (!field.matches?.(editable) || field.disabled || field.readOnly) return;
    const form = field.form;
    const layer = field.closest('dialog[open]');
    if (!form || !layer || layer.id === 'scene-dialog') return;
    if (layer === work && !form.matches(workForms) && field.id !== 'guild-chat-input') return;
    if (!drafts.has(layer)) drafts.set(layer, new Map());
    const values = drafts.get(layer);
    if (!values.has(field)) values.set(field, fieldValue(field));
  }

  function changed(layer) {
    return [...(drafts.get(layer) ?? [])].some(([field, initial]) =>
      field.isConnected && field.getClientRects().length && fieldValue(field) !== initial);
  }

  function clear(layer) {
    drafts.delete(layer);
  }

  function discard(layer) {
    for (const [field, initial] of drafts.get(layer) ?? []) {
      if (field.matches('[type=checkbox], [type=radio]')) field.checked = initial;
      else if (field.type === 'file') field.value = '';
      else field.value = initial;
    }
    clear(layer);
  }

  function mayLeave(layer) {
    return !changed(layer) || confirmDiscard();
  }

  for (const event of ['focusin', 'pointerdown', 'beforeinput']) document.addEventListener(event, remember, true);
  document.addEventListener('close', event => clear(event.target), true);
  document.addEventListener('guild-draft-saved', event => {
    const fields = drafts.get(event.target.closest('dialog'));
    if (!fields) return;
    for (const field of fields.keys()) {
      if (field.form === event.target) fields.delete(field);
    }
  });
  document.addEventListener('cancel', event => {
    if (event.target !== work && !mayLeave(event.target)) event.preventDefault();
  }, true);
  document.addEventListener('click', event => {
    const control = event.target.closest?.(closeControl);
    const layer = control?.closest('dialog[open]');
    if (!layer || layer === work || mayLeave(layer)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  window.addEventListener('beforeunload', event => {
    if (![...drafts.keys()].some(layer => layer.open && changed(layer))) return;
    event.preventDefault();
    event.returnValue = '';
  });
  return { mayLeave, discard };
}
