import { setupTerritory } from './guild-territory.js';
import { chatAgents } from './chat-agents.js';
import { cast, imageAsset, roomIcons, artUrl } from './guild-art.js';
import { defaultLabelWidth, setupSceneLayout } from './guild-layout.js';

const entryIcons = {
  today: 'shared/check', bounty: 'shared/notice', calendar: 'shared/calendar', memo: 'shared/scroll',
  recurring: 'shared/book', pending: 'shared/notice', history: 'shared/book', library: 'shared/books',
  schedules: '◴', expedition: 'c/icon-compass', church: 'shared/church'
};

const exit = (label, scene, x, y) => ({ label, scene, x, y });
const entry = (label, view, x, y, tab) => ({ label, view, x, y, tab });
const caption = (item, shortLabel) => ({ ...item, shortLabel });
const person = (character, view, x, y, actions, tab) => ({
  ...entry(cast[character].role, view, x, y, tab), character, actions
});
const placed = (item, x, foot, width) => ({ ...item, layoutId: item.character, placement: { x, foot, width } });
// The rectangle is measured in percentages of the artwork, independently of the label.
const artArea = (item, left, top, right, bottom) => ({ ...item, area: { left, top, right, bottom } });
const sceneObject = (layoutId, item, art, width = 4.8, y = item.y - 4) => ({
  ...item, layoutId, object: { art, width, x: item.x, y }
});
const roomDoor = (id, item) => sceneObject(id, item, roomIcons[item.scene], 4.3);
const hallStairs = (x, y, ...bounds) =>
  roomDoor('hall-stairs', artArea({ ...exit('返回公會大廳', 'hall', x, y), quiet: true }, ...bounds));
const shortcuts = (leftArch, rightArch, steps) => [
  roomDoor('library-arch', artArea(caption(exit('‹ 前往圖書館', 'library', 8, 51), '‹ 圖書館'), ...leftArch)),
  roomDoor('mine-arch', artArea(caption(exit('前往礦山 ›', 'mine', 91, 51), '礦山 ›'), ...rightArch)),
  roomDoor('forge-stairs', artArea(caption(exit('↓ 前往鐵匠鋪', 'forge', 52, 92), '↓ 鐵匠鋪'), ...steps))
];

export const scenes = {
  hall: {
    title: '公會大廳',
    art: 'v1.2/hall.png',
    foreground: 'polygon(44% 41.8%, 57% 41.8%, 59% 50%, 43% 50%)',
    entries: [
      placed(artArea(person('seraphina', 'reception', 50, 47, [
        { label: '新增今日任務', view: 'today', action: 'task' },
        { label: '查看待處理事項', view: 'pending' },
        { label: '任務紀錄與管理', view: 'reception', action: 'history' }
      ]), 45, 30, 55, 49), 50, 44, 8.7),
      sceneObject('bounty-board', artArea(entry('懸賞告示欄', 'bounty', 76, 25), 71, 14, 90, 30), 'shared/notice'),
      roomDoor('office-door', artArea(exit('會長室門', 'office', 49, 17), 45, 10, 55, 25)),
      sceneObject('task-table', artArea(caption(entry('討論桌 · 今日任務', 'today', 23, 56), '今日任務'), 13, 40, 34, 61), 'shared/check'),
      sceneObject('calendar', artArea(entry('行事曆掛板', 'calendar', 19, 79), 11, 66, 28, 84), 'shared/calendar'),
      sceneObject('memo-scroll', artArea(entry('卷軸 · 備忘錄', 'memo', 40, 79), 31, 69, 48, 85), 'shared/scroll'),
      sceneObject('duty-book', artArea(entry('值勤簿', 'recurring', 61, 79), 54, 69, 70, 85), 'shared/book'),
      sceneObject('schedule', artArea(entry('沙漏 · 排程', 'schedules', 80, 79), 72, 68, 90, 85), 'shared/calendar'),
      roomDoor('warehouse-shelf', artArea(exit('貨架 · 倉庫', 'warehouse', 19, 25), 7, 5, 33, 28)),
      roomDoor('church-door', artArea(exit('教會門', 'church', 14, 89), 4, 85, 26, 96)),
      roomDoor('expedition-entry', artArea(caption(exit('遠征營地入口', 'expedition', 85, 89), '遠征營地'), 76, 85, 96, 96)),
      sceneObject('pending-board', artArea(entry('任務面板', 'pending', 78, 53), 67, 38, 90, 61), 'shared/notice'),
      ...shortcuts([1, 33, 8, 59], [92, 33, 99, 59], [41, 84, 59, 96])
    ]
  },
  office: {
    title: '會長室',
    art: 'v1.2/office.png',
    foreground: 'polygon(43% 32.5%, 58% 32.5%, 60% 45%, 41% 45%)',
    entries: [
      placed(artArea(person('seravia', 'guild-master', 51, 39, [
        { label: '檢視專案規劃', view: 'bounty' },
        { label: '前往模擬委託表單', view: 'guild-master', action: 'commission' },
        { label: '查看模擬委託紀錄', view: 'guild-master', action: 'history' }
      ]), 45, 18, 56, 41), 50, 35.5, 9.3),
      sceneObject('strategy-table', artArea(caption(entry('戰略桌 · 專案規劃', 'bounty', 48, 71), '專案規劃'), 28, 54, 68, 73), 'c/icon-map'),
      sceneObject('archive', artArea({ label: '公會檔案櫃', x: 18, y: 37, actions: [
        { label: '歷史紀錄', view: 'history' },
        { label: '前往圖書館', scene: 'library' }
      ] }, 10, 15, 29, 46), 'shared/books'),
      ...shortcuts([1, 16, 8, 49], [92, 15, 99, 49], [31, 88, 68, 99])
    ]
  },
  mine: {
    title: '礦山',
    art: 'v1.2/mine.png',
    entries: [
      placed(artArea(person('grik', 'mine', 34, 61, [
        { label: '前往模擬委託表單', view: 'mine', tab: 'simulation', action: 'commission' },
        { label: '查看模擬委託紀錄', view: 'mine', tab: 'simulation', action: 'history' },
        { label: '查閱研究紀錄', view: 'mine', tab: 'research' }
      ], 'simulation'), 27, 44, 41, 64), 34, 59, 8.8),
      sceneObject('research-desk', artArea(entry('研究桌', 'mine', 72, 55, 'research'), 58, 36, 90, 63), 'shared/scroll'),
      placed(artArea(person('wilhelmina', 'mine', 69, 76, [
        { label: '查看研究紀錄', view: 'mine', tab: 'research' }
      ], 'research'), 65, 63, 74, 77), 69, 74, 8),
      roomDoor('forge-arch', artArea(exit('前往鐵匠鋪 ›', 'forge', 87, 30), 80, 9, 95, 34)),
      hallStairs(14, 94, 4, 84, 23, 100)
    ]
  },
  forge: {
    title: '鐵匠鋪',
    art: 'v1.2/forge.png',
    foreground: 'polygon(28% 54%, 32% 52%, 38% 52%, 40% 54.2%, 38% 57%, 38% 63%, 30% 63%, 30% 56.5%)',
    entries: [
      placed(artArea(person('brandr', 'forge', 27, 65, [
        { label: '前往模擬委託表單', view: 'forge', action: 'commission' },
        { label: '查看研究交接', view: 'forge', tab: 'handoffs' },
        { label: '查看製作清單', view: 'forge', tab: 'production' }
      ]), 19, 45, 35, 68), 26.8, 63.5, 10),
      sceneObject('workbench', artArea(caption(entry('工作檯 · 製作清單', 'forge', 69, 58, 'production'), '製作清單'), 48, 40, 94, 68), 'shared/anvil'),
      sceneObject('handoff', artArea(entry('交接卷宗', 'forge', 73, 35, 'handoffs'), 64, 25, 85, 40), 'shared/scroll'),
      roomDoor('mine-door', artArea(exit('前往礦山 ›', 'mine', 86, 85), 80, 75, 96, 94)),
      hallStairs(13, 92, 1, 73, 20, 100)
    ]
  },
  library: {
    title: '圖書館',
    art: 'v1.2/library.png',
    entries: [
      sceneObject('collection-shelf', artArea(caption(entry('書架 · 館藏條目', 'library', 17, 59), '館藏條目'), 7, 21, 26, 74), 'shared/books'),
      sceneObject('chronicle', artArea(entry('歷史紀錄', 'history', 55, 65), 33, 53, 72, 82), 'shared/book'),
      hallStairs(13, 93, 1, 77, 19, 100)
    ]
  },
  warehouse: {
    title: '倉庫',
    art: 'v1.2/warehouse.png',
    entries: [
      sceneObject('resource-shelf', artArea(caption(entry('貨架 · 資源索引', 'warehouse', 44, 47, 'resources'), '資源索引'), 25, 29, 68, 63), 'shared/warehouse'),
      sceneObject('review-book', artArea(entry('評價簿', 'warehouse', 73, 62, 'reviews'), 69, 52, 81, 73), 'shared/book'),
      placed(artArea(person('velka', 'warehouse', 35, 80, [
        { label: '查詢資源索引', view: 'warehouse', tab: 'resources' },
        { label: '查看評價簿', view: 'warehouse', tab: 'reviews' }
      ], 'resources'), 30, 68, 42, 84), 35, 81, 8.8),
      hallStairs(14, 92, 2, 79, 22, 100)
    ]
  },
  church: {
    title: '教會',
    art: 'v1.2/church.png',
    entries: [
      sceneObject('teahouse-door', artArea(caption(entry('茶館門 · 教會入口', 'church', 14, 79), '茶館入口'), 1, 70, 10, 90), 'shared/church', 4.3),
      placed(artArea(person('lyssewey', 'church', 50, 85, [
        { label: '前往心靈茶館', view: 'church' },
        { label: '開啟塔羅牌桌', view: 'tarot' }
      ]), 45, 68, 55, 86), 50, 82, 8),
      hallStairs(16, 94, 2, 91, 20, 100)
    ]
  },
  expedition: { title: '遠征營地', art: 'v1.2/expedition.png', entries: [
    sceneObject('expedition-campfire', artArea(entry('營火 · 遠征', 'expedition', 53, 52), 34, 32, 66, 67), 'c/icon-compass'),
    sceneObject('expedition-plan', artArea({ ...entry('遠征規劃', 'expedition', 50, 30), action: 'plan' }, 44, 18, 56, 34), 'c/icon-map', 8, 24),
    sceneObject('expedition-go-board', artArea(entry('圍棋棋盤', 'katago-go', 76, 77), 68, 60, 85, 79), 'c/go-board', 12, 68),
    hallStairs(16, 92, 4, 72, 25, 100)
  ] }
};

function layoutDefaults(item) {
  const { object, placement } = item;
  return {
    label: (item.shortLabel ?? item.label).replace(/^[‹↓]\s*|\s*›$/g, ''),
    description: item.label,
    x: placement?.x ?? object.x,
    y: placement?.foot ?? object.y,
    minX: placement ? 10 : Math.max(5, .7 * object.width + 1),
    minY: placement ? 25 : 8,
    bottom: item.layoutId === 'expedition-plan' ? 16 : placement ? 10 : 6,
    scale: 1, opacity: 1, labelVisible: true, labelOffset: 0,
    labelOnly: false, labelDirection: 'horizontal', labelWidth: defaultLabelWidth, labelWrap: true, layer: 0,
    fontId: 'system',
    labelImageId: '', labelImageVisible: true, labelTextOpacity: 1, labelImageOpacity: 1,
    object: Boolean(object), objectVisible: object ? true : undefined,
    labelY: item.y, areaBottom: item.area.bottom
  };
}

const roomLayouts = Object.fromEntries(Object.entries(scenes).map(([room, scene]) => [
  room, Object.fromEntries(scene.entries.map(item => [item.layoutId, layoutDefaults(item)]))
]));

export const pageScenes = {
  'guild-master': 'office', pending: 'hall', history: 'office',
  mine: 'mine', forge: 'forge', library: 'library', warehouse: 'warehouse', church: 'church',
  expedition: 'expedition', 'katago-go': 'expedition', tarot: 'church'
};

export function sceneHref(scene) {
  return scene === 'hall' ? '/' : '/?scene=' + scene;
}

export function viewHref(view, { from, tab, action } = {}) {
  const params = new URLSearchParams({ view });
  if (from) params.set('from', from);
  if (tab) params.set('tab', tab);
  if (action) params.set('action', action);
  return '/?' + params;
}

export function setupScenes({ byId, element, request, showDate, openRoute }) {
  const root = byId('guild-scene');
  const art = byId('scene-image');
  const customArt = byId('scene-custom-background');
  const customAtmosphere = byId('scene-custom-atmosphere');
  const foreground = byId('scene-foreground');
  const toggle = byId('scene-toggle');
  const list = byId('scene-entries');
  const dialog = byId('scene-dialog');
  const work = byId('guild-work');
  const fallback = art.parentElement;
  const stage = fallback.parentElement;
  stage.toggleAttribute('data-debug-hotspots', new URLSearchParams(location.search).get('debug-hotspots') === '1');
  const directory = byId('guild-directory');
  const summary = byId('scene-summary');
  const roomLinks = byId('guild-room-links');
  let shown;
  let sequence = 0;
  let opener;
  let workFontSource;
  let drawnBackground;
  const repaintLayout = new Map();
  const layout = setupSceneLayout({
    byId, plane: fallback, list, toggle,
    repaint: () => { for (const paint of repaintLayout.values()) paint(); },
    repaintBackground: updateArtwork,
    repaintMenus: () => {
      if (dialog.open) applyMenuFont(dialog, opener?.closest('[data-layout-id]')?.dataset.layoutId);
      if (work.open) applyMenuFont(work, workFontSource);
    },
    roomIds: Object.keys(roomLayouts),
    getImportRoom: room => Object.hasOwn(roomLayouts, room) ? { title: scenes[room].title, defaults: roomLayouts[room] } : undefined
  });

  function setExpanded(expanded) {
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.textContent = expanded ? '收合場景入口' : '展開場景入口';
  }

  function updateArtwork() {
    if (!shown) return;
    const background = layout.background();
    if (background !== drawnBackground) {
      if (background) {
        customArt.width = background.width;
        customArt.height = background.height;
        customArt.getContext('2d').drawImage(background, 0, 0);
        const ratio = Math.min(1, 384 / Math.max(background.width, background.height));
        customAtmosphere.width = Math.max(1, Math.round(background.width * ratio));
        customAtmosphere.height = Math.max(1, Math.round(background.height * ratio));
        customAtmosphere.getContext('2d').drawImage(background, 0, 0, customAtmosphere.width, customAtmosphere.height);
      } else {
        customArt.width = customArt.height = 1;
        customAtmosphere.width = customAtmosphere.height = 1;
      }
      drawnBackground = background;
    }
    customArt.hidden = customAtmosphere.hidden = !background;
    art.hidden = Boolean(background);
    foreground.hidden = Boolean(background) || !scenes[shown].foreground;
    if (!background && !art.complete) return;
    const noArt = !background && !art.naturalWidth;
    stage.classList.toggle('scene-no-art', noArt);
    layout.available(true);
    if (noArt && document.activeElement === toggle) list.querySelector('a, button')?.focus();
  }

  art.addEventListener('load', updateArtwork);
  art.addEventListener('error', updateArtwork);
  toggle.addEventListener('click', () => setExpanded(toggle.getAttribute('aria-expanded') === 'false'));
  dialog.addEventListener('close', () => {
    if (!dialog.open && opener?.isConnected && !root.hidden) opener.focus({ preventScroll: true });
  });

  function actionLink(item, from, label = item.label) {
    const link = element('a', label, 'scene-link');
    link.href = item.scene ? sceneHref(item.scene) : viewHref(item.view, { ...item, from });
    link.dataset.guildRoute = '';
    return link;
  }

  function applyMenuFont(menu, id) {
    const family = layout.menuFamily(id);
    menu.toggleAttribute('data-menu-typeface', Boolean(family));
    if (family) menu.style.setProperty('--guild-menu-typeface', family);
    else menu.style.removeProperty('--guild-menu-typeface');
  }

  function iconNode(id) {
    if (!id.includes('/')) return element('span', id, 'scene-icon');
    const img = element('img', undefined, 'scene-icon');
    img.alt = '';
    imageAsset(img, id);
    return img;
  }

  for (const [scene, { title }] of Object.entries(scenes)) {
    const row = element('li');
    const link = actionLink({ label: title, scene });
    link.prepend(iconNode(roomIcons[scene]));
    row.append(link);
    roomLinks.append(row);
  }
  directory.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !directory.open) return;
    directory.open = false;
    directory.querySelector('summary').focus();
  });
  summary.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !summary.open) return;
    summary.open = false;
    summary.querySelector('summary').focus();
  });
  document.addEventListener('pointerdown', event => {
    if (!summary.contains(event.target)) summary.open = false;
  });

  function interaction(item, from, control) {
    opener = control;
    const character = cast[item.character];
    imageAsset(byId('scene-portrait'), character?.portrait);
    dialog.toggleAttribute('data-character', Boolean(character));
    byId('scene-dialog-title').textContent = character?.name ?? item.label;
    const role = byId('scene-role');
    role.hidden = !character;
    role.textContent = character?.role ?? '';
    const note = byId('scene-dialog-note');
    note.hidden = !character;
    note.textContent = character?.greeting ?? '';
    const actions = item.actions.map(action => actionLink(action, from));
    const agent = character && Object.entries(chatAgents).find(([, profile]) => profile.character === item.character);
    if (agent && agent[0] !== 'reception') {
      actions.unshift(actionLink({ view: 'reception', action: 'chat', tab: agent[0] }, from, '與' + agent[1].title + '對話'));
    }
    if (character && ['reception', 'guild-master', 'forge', 'mine'].includes(item.view)
      && item.character !== 'wilhelmina') {
      if (item.view === 'reception') actions.unshift(actionLink(item, from, '與櫃檯小姐對話'));
      else actions.push(actionLink(item, from, '開啟完整介面'));
    }
    for (const link of actions) link.dataset.layoutFontSource = item.layoutId;
    byId('scene-dialog-actions').replaceChildren(...actions);
    applyMenuFont(dialog, item.layoutId);
    dialog.showModal();
    byId('scene-dialog-title').focus({ preventScroll: true });
  }

  const territory = setupTerritory({
    scenes, cast, artUrl, byId,
    navigate: url => openRoute(url, true, { trigger: byId('territory-toggle') }),
    sceneHref,
    activate(item, from, frame) {
      if (item.actions) interaction(item, from, frame);
      else openRoute(actionLink(item, from).href, true, { trigger: frame });
    }
  });

  function hotspot(item, from) {
    const row = element('li', undefined, 'scene-hotspot');
    row.toggleAttribute('data-quiet-exit', Boolean(item.quiet));
    row.dataset.tier = item.character ? 's' : item.scene || item.view === 'schedules' ? 'b' : 'a';
    row.style.setProperty('--x', item.x + '%');
    row.style.setProperty('--y', item.y + '%');
    const control = item.actions ? element('button', item.label, 'scene-link') : actionLink(item, from);
    if (item.actions) {
      control.type = 'button';
      control.setAttribute('aria-haspopup', 'dialog');
      if (item.character) control.classList.add('scene-person');
      control.addEventListener('click', () => interaction(item, from, control));
    }
    function updateArea({ left, top, right, bottom }, x, y) {
      row.classList.add('scene-hotspot-area');
      row.style.setProperty('--area-left', left + '%');
      row.style.setProperty('--area-top', top + '%');
      row.style.setProperty('--area-width', (right - left) + '%');
      row.style.setProperty('--area-height', (bottom - top) + '%');
      row.style.setProperty('--label-x', (x - left) / (right - left) * 100 + '%');
      row.style.setProperty('--label-y', (y - top) / (bottom - top) * 100 + '%');
    }
    if (item.area) updateArea(item.area, item.x, item.y);
    const label = element('span', undefined, 'scene-hotspot-label');
    const short = (item.shortLabel ?? item.label).replace(/^[‹↓]\s*|\s*›$/g, '');
    const icon = item.character ? 'shared/people' : item.scene ? roomIcons[item.scene]
      : (from === 'office' && item.view === 'bounty' ? 'c/icon-map'
        : item.tab === 'handoffs' || item.tab === 'reviews' ? 'shared/scroll'
        : entryIcons[item.view] ?? roomIcons[from]);
    const copy = element('span', short, 'scene-hotspot-copy');
    const nativeIcon = item.object ? undefined : iconNode(icon);
    const labelImage = element('canvas', undefined, 'scene-label-image');
    labelImage.setAttribute('aria-hidden', 'true');
    labelImage.hidden = true;
    let drawnLabelImage;
    if (nativeIcon) label.append(nativeIcon);
    label.append(labelImage);
    label.append(copy);
    if (item.scene) label.append(element('span', item.label.startsWith('↓') ? '↓' : '›', 'scene-direction'));
    control.setAttribute('aria-label', item.label);
    control.replaceChildren(label);
    row.append(control);
    if (item.layoutId) {
      row.dataset.layoutId = item.layoutId;
      row.toggleAttribute('data-scene-object', Boolean(item.object));
      const base = roomLayouts[from][item.layoutId];
      const paint = () => {
        const {
          x, y, scale, labelVisible, labelOffset, objectVisible, labelOnly,
          labelDirection, labelWidth, labelWrap, layer, labelImageId, labelImageVisible,
          labelTextOpacity, labelImageOpacity, label: name
        } = layout.get(item.layoutId);
        const hx = value => x + (value - base.x) * scale;
        const hy = value => y + (value - base.y) * scale;
        let { left, top, right, bottom } = item.area;
        if (item.object) {
          const halfWidth = item.object.width / 2;
          const halfHeight = item.object.width * .95;
          left = Math.min(left, base.x - halfWidth);
          top = Math.min(top, base.y - halfHeight);
          right = Math.max(right, base.x + halfWidth);
          bottom = Math.max(bottom, base.y + halfHeight);
        }
        const labelY = Math.max(2, Math.min(98, hy(item.y) + labelOffset));
        updateArea({ left: hx(left), top: hy(top), right: hx(right), bottom: hy(bottom) }, hx(item.x), labelY);
        row.toggleAttribute('data-label-hidden', !labelVisible);
        row.toggleAttribute('data-object-hidden', objectVisible === false);
        row.toggleAttribute('data-label-only', labelOnly);
        label.dataset.direction = labelDirection;
        label.toggleAttribute('data-no-wrap', !labelWrap);
        label.style.setProperty('--label-width', labelWidth + 'px');
        const family = layout.labelFont(item.layoutId);
        if (family) label.style.setProperty('--entry-typeface', family + ', "Microsoft JhengHei", system-ui, sans-serif');
        else label.style.removeProperty('--entry-typeface');
        row.style.setProperty('--layout-layer', layer);
        copy.textContent = name;
        copy.title = name;
        copy.style.opacity = labelTextOpacity;
        const picture = layout.labelPicture(labelImageId);
        if (nativeIcon) {
          nativeIcon.hidden = !labelImageVisible || Boolean(picture);
          nativeIcon.style.opacity = labelImageOpacity;
        }
        labelImage.hidden = !labelImageVisible || !picture;
        labelImage.style.opacity = labelImageOpacity;
        if (picture !== drawnLabelImage && picture) {
          labelImage.width = picture.width;
          labelImage.height = picture.height;
          labelImage.getContext('2d').drawImage(picture, 0, 0);
        }
        drawnLabelImage = picture;
        control.setAttribute('aria-label', item.character || name === item.label ? name : name + ' · ' + item.label);
      };
      repaintLayout.set('hotspot:' + item.layoutId, paint);
      paint();
    }
    return row;
  }

  function sprite(item) {
    const figure = element('div', undefined, 'scene-figure');
    const image = element('img');
    image.alt = '';
    image.draggable = false;
    imageAsset(image, item.object?.art ?? cast[item.character].sprite);
    const canvas = item.object ? element('canvas') : undefined;
    let drawn;
    figure.toggleAttribute('data-scene-object', Boolean(item.object));
    figure.toggleAttribute('data-quiet-exit', Boolean(item.quiet));
    const paint = () => {
      const { x, y, scale, opacity, objectVisible, layer } = layout.get(item.layoutId);
      figure.style.setProperty('--x', x + '%');
      figure.style.setProperty('--foot', y + '%');
      figure.style.setProperty('--figure-width', (item.object?.width ?? item.placement.width) * scale + '%');
      figure.style.setProperty('--figure-opacity', opacity);
      figure.style.zIndex = layer;
      if (!canvas) return;
      const picture = layout.picture(item.layoutId);
      figure.hidden = objectVisible === false;
      image.hidden = Boolean(picture);
      canvas.hidden = !picture;
      if (picture !== drawn && picture) {
        canvas.width = picture.width;
        canvas.height = picture.height;
        canvas.getContext('2d').drawImage(picture, 0, 0);
      }
      drawn = picture;
    };
    if (item.layoutId) {
      figure.dataset.layoutId = item.layoutId;
      repaintLayout.set('figure:' + item.layoutId, paint);
    }
    paint();
    figure.append(image);
    if (canvas) figure.append(canvas);
    return figure;
  }

  function section(title, content, empty) {
    const block = element('section', undefined, 'scene-summary-block');
    block.append(element('h3', title));
    if (content.length) {
      const rows = element('ul');
      rows.append(...content.map(value => element('li', value)));
      block.append(rows);
    } else {
      block.append(element('p', empty));
    }
    return block;
  }

  async function refresh() {
    if (!shown) return;
    const generation = ++sequence;
    const output = byId('scene-summary-content');
    try {
      const data = await request('/api/scene-summary');
      if (generation !== sequence) return;
      showDate(data.date);
      const { total, completed } = data.reviews[0];
      const pending = data.dueReminders + data.queuedCommissions;
      byId('guild-notice-count').textContent = String(pending);
      byId('hud-task-count').textContent = completed + '/' + total;
      const progress = byId('hud-progress');
      progress.hidden = !total;
      progress.max = total || 1;
      progress.value = completed;
      const today = section('今日任務 · ' + completed + '/' + total,
        data.tasks.map(task => task.name + (task.type === 'quantity' ? ' · ' + task.current + '/' + task.target + ' ' + task.unit : '')),
        total ? '今日任務已完成。' : '尚未安排任務。');
      const week = section('最近七日', data.reviews.map(day => day.date.slice(5).replace('-', '/') + '　'
        + (day.total ? day.completed + ' / ' + day.total : '無任務紀錄')));
      const projects = section('專案總覽 · ' + data.projects.length,
        data.projects.slice(0, 5).map(project => project.name + (project.total
          ? ' · ' + project.done + '/' + project.total + '（' + Math.round(project.done / project.total * 100) + '%）'
          : ' · 尚無待辦')), '目前沒有專案。');
      const reminders = section('通知', pending
        ? ['到期提醒 ' + data.dueReminders + ' 筆', '排隊委託 ' + data.queuedCommissions + ' 筆'] : [], '目前沒有通知。');
      output.replaceChildren(...(shown === 'office' ? [projects, today, reminders] : [today, week, reminders]));
    } catch {
      if (generation !== sequence) return;
      byId('guild-notice-count').textContent = '';
      output.replaceChildren(element('p', '無法讀取摘要。請重新整理。', 'scene-summary-block'));
    }
  }

  return {
    refresh,
    styleWorkMenu(trigger, keepSource) {
      if (!keepSource) workFontSource = trigger?.dataset.layoutFontSource ?? trigger?.closest('[data-layout-id]')?.dataset.layoutId;
      applyMenuFont(work, workFontSource);
    },
    dismiss() {
      summary.open = false;
      if (!dialog.open) return undefined;
      const trigger = opener;
      dialog.close();
      return trigger;
    },
    render(scene) {
      directory.open = false;
      territory.sync(scene);
      if (shown === scene) return;
      layout.available(false);
      repaintLayout.clear();
      layout.configure(scene, scenes[scene]?.title, roomLayouts[scene]);
      sequence++;
      if (dialog.open) dialog.close();
      if (!scene) opener = undefined;
      shown = scene;
      summary.open = false;
      for (const link of roomLinks.querySelectorAll('a')) {
        if (link.getAttribute('href') === sceneHref(scene)) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      }
      root.hidden = !scene;
      byId('guild-notice-count').textContent = '';
      byId('hud-task-count').textContent = '';
      byId('hud-progress').hidden = true;
      if (!scene) return;
      stage.classList.remove('scene-no-art');
      byId('room-name').textContent = scenes[scene].title;
      imageAsset(byId('room-icon'), roomIcons[scene]);
      setExpanded(false);
      const config = scenes[scene];
      const url = '/scene-art/' + (config.art ?? scene + '.jpg');
      const [width, height] = scenes[scene].frame ?? [1536, 1024];
      stage.style.setProperty('--scene-ratio', String(width / height));
      stage.style.setProperty('--scene-atmosphere', 'url("' + url + '")');
      foreground.style.clipPath = config.foreground ?? '';
      art.src = url;
      updateArtwork();
      list.replaceChildren(...scenes[scene].entries.map(item => hotspot(item, scene)));
      byId('scene-characters').replaceChildren(...scenes[scene].entries.filter(item => item.placement || item.object).map(sprite));
      byId('scene-summary-content').replaceChildren(element('p', '讀取摘要中…', 'scene-summary-block'));
      void refresh();
    }
  };
}
