import { artFiles, cast } from './guild-art-index.js';

export { cast };
export const artworkRoot = '/guild-art/sample2-v1/';
export const roomThemes = Object.freeze({
  hall: 'a', office: 'a', library: 'a', church: 'a',
  forge: 'b', mine: 'b', warehouse: 'b', expedition: 'c'
});

const roomParts = ['title', 'label', 'action', 'row'];
const themeParts = ['hud', 'panel', 'tab', 'tab-alt', 'book', 'paper', 'map', 'notice',
  'input', 'system', 'status1', 'status2', 'status3', 'paper-card', 'board-grain'];
const sharedParts = { board: 'a/board', 'board-blank': 'a/board-blank',
  calendar: 'a/calendar', 'calendar-medallion': 'a/calendar-medallion',
  'calendar-paper': 'a/calendar-paper', refresh: 'shared/refresh' };
export const roomIcons = Object.freeze({
  hall: 'shared/guild', office: 'shared/office', library: 'shared/books',
  church: 'shared/church', forge: 'shared/forge', mine: 'shared/mine',
  warehouse: 'shared/warehouse', expedition: 'c/icon-compass'
});

export function artUrl(id) {
  const art = artFiles[id];
  return art ? artworkRoot + art.file : null;
}

export function themeArt(room, part) {
  const theme = roomThemes[room] ?? 'a';
  const roomPart = roomParts.includes(part);
  const candidate = theme + '/' + (roomPart ? room + '-' + part : part);
  const fallback = sharedParts[part] ?? 'a/' + (roomPart ? 'hall-' + part : part);
  return [candidate, fallback].find(id => artFiles[id]);
}

function setArt(target, part, id) {
  const art = artFiles[id];
  target.style.setProperty('--art-' + part, art ? `url("${artUrl(id)}")` : 'none');
  if (art?.size) {
    target.style.setProperty('--art-' + part + '-ratio', art.size.join(' / '));
  } else {
    target.style.removeProperty('--art-' + part + '-ratio');
  }
  if (art?.textSafe) {
    const [left, , right] = art.textSafe;
    target.style.setProperty('--art-' + part + '-start', left + '%');
    target.style.setProperty('--art-' + part + '-end', right + '%');
  } else {
    target.style.removeProperty('--art-' + part + '-start');
    target.style.removeProperty('--art-' + part + '-end');
  }
}

const dialogBackgrounds = new Map([
  ['warehouse', 'notice'], ['memo', 'notice'], ['pending', 'notice'], ['church', 'notice'],
  ['recurring', 'book'], ['schedules', 'book'], ['library', 'book'],
  ['today', 'scroll'], ['mine', 'scroll'], ['forge', 'scroll'], ['expedition', 'scroll'],
  ['calendar', 'calendar']
]);

export function dialogBackground(view, room) {
  if (view === 'history') return room === 'library' ? 'scroll' : 'book';
  if (view === 'bounty') return room === 'office' ? 'notice' : 'bounty';
  return dialogBackgrounds.get(view);
}

export function applyGuildTheme(target, room, view) {
  target.dataset.guildTheme = roomThemes[room];
  target.dataset.guildRoom = room;
  setArt(target, 'room-emblem', roomIcons[room]);
  for (const part of [...roomParts, ...themeParts, ...Object.keys(sharedParts)]) {
    setArt(target, part, themeArt(room, part));
  }
  const background = dialogBackground(view, room);
  if (background) {
    target.dataset.dialogArt = background;
    setArt(target, 'dialog', 'dialog/' + background);
  } else {
    delete target.dataset.dialogArt;
    setArt(target, 'dialog', undefined);
  }
}

export function imageAsset(img, id) {
  const url = artUrl(id);
  if (url) img.src = url;
  else img.removeAttribute('src');
  img.hidden = !url;
}

// Shared by the work routes, scene conversations and nested native dialogs.
// The existing library reader owns its own book, selection and page switching.
export const objectGroups = {
  book: ['history'],
  scroll: ['today', 'recurring', 'pending', 'warehouse-categories'],
  board: ['bounty', 'memo'],
  calendar: ['calendar'],
  map: ['expedition'],
  bench: ['mine', 'forge', 'warehouse', 'reception', 'guild-master', 'search', 'ai-dashboard',
    'production-dialog', 'game-dna-picker'],
  seal: ['church', 'archive', 'planner-detail', 'guild-commission-preview', 'handoff-dialog',
    'production-commission-dialog'],
  folio: ['schedules', 'settings', 'editor', 'event-editor', 'library-dialog', 'research-dialog',
    'resource-dialog', 'warehouse-editor', 'specification-dialog', 'outcome-dialog',
    'verification-dialog', 'versions-dialog'],
  table: ['katago-go', 'tarot'],
  talk: ['conversation']
};
const objectFor = new Map(Object.entries(objectGroups).flatMap(([name, ids]) => ids.map(id => [id, name])));

export function setupDialogObjects(work) {
  // An older running server may not have registered the new stylesheet yet.
  if (!document.getElementById('guild-objects')?.sheet) return () => {};
  const requested = new WeakMap();
  const images = new Map();

  function paint(dialog, id) {
    const object = objectFor.get(id);
    requested.set(dialog, object);
    delete dialog.dataset.object;
    dialog.style.removeProperty('--object-image');
    if (!object) return;
    const url = artUrl(object === 'book' ? 'dialog/library-book' : 'dialog/guild-' + object);
    if (!images.has(object)) {
      const image = new Image();
      image.src = url;
      images.set(object, image.decode().then(() => image, () => {
        images.delete(object);
        return false;
      }));
    }
    // Keep legacy art if loading fails. Ignore a late response after navigation.
    images.get(object).then(ready => {
      if (!ready || requested.get(dialog) !== object) return;
      dialog.style.setProperty('--object-image', 'url("' + url + '")');
      delete dialog.dataset.dialogArt;
      dialog.dataset.object = object;
    });
  }

  for (const dialog of document.querySelectorAll('body > dialog')) {
    if (!objectFor.has(dialog.id)) continue;
    // Keep the original controls, event listeners and form ownership intact.
    const head = dialog.querySelector('.section-heading');
    const body = document.createElement('div');
    body.className = 'object-scroll';
    while (head.nextSibling) body.append(head.nextSibling);
    head.after(body);
    dialog.addEventListener('beforetoggle', event => {
      if (event.newState !== 'open') return;
      body.scrollTop = 0;
      paint(dialog, dialog.id);
    });
  }
  const scene = document.getElementById('scene-dialog');
  scene.addEventListener('beforetoggle', event => {
    if (event.newState !== 'open') return;
    scene.querySelector('.scene-dialog-copy').scrollTop = 0;
    paint(scene, scene.hasAttribute('data-character') ? 'conversation' : 'archive');
  });
  return view => paint(work, view);
}
