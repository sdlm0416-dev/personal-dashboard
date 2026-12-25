const locked = new WeakSet();

export function taskStatus({ type, completed = false, current, target, unit }) {
  return { type, completed, current, target, unit };
}

// Only the affected row is optimistically presented; the authoritative state comes from the API.
export async function taskAction(row, operation, { hide = false, completed } = {}) {
  if (!row || locked.has(row)) return false;
  locked.add(row);
  const hidden = row.hidden;
  const controls = [...row.querySelectorAll('button,input,select,textarea')].map(control => [control, control.disabled]);
  row.setAttribute('aria-busy', 'true');
  row.classList.add('task-writing');
  if (hide) row.hidden = true;
  if (completed !== undefined) row.dataset.optimisticComplete = String(completed);
  for (const [control] of controls) control.disabled = true;
  let ok = false;
  try {
    ok = await operation();
    return ok;
  } finally {
    locked.delete(row);
    if (row.isConnected) {
      row.removeAttribute('aria-busy');
      row.classList.remove('task-writing');
      delete row.dataset.optimisticComplete;
      if (!ok || !hide) row.hidden = hidden;
      for (const [control, disabled] of controls) control.disabled = disabled;
    }
  }
}
