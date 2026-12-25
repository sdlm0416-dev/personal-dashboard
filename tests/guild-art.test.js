import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { artFiles, cast } from '../public/guild-art-index.js';
import { applyGuildTheme, artUrl, artworkRoot, objectGroups, roomThemes, themeArt } from '../public/guild-art.js';
import { pageScenes, scenes, viewHref } from '../public/guild-scenes.js';
import { surfaces } from '../public/guild-work.js';

test('任務面板只在大廳，大廳保留單一圖書館入口', () => {
  assert.equal(pageScenes.pending, 'hall');
  assert.equal(scenes.hall.entries.filter(item => item.view === 'pending').length, 1);
  assert.equal(scenes.office.entries.some(item => item.view === 'pending'), false);
  assert.deepEqual(scenes.hall.entries.filter(item => item.scene === 'library').map(item => item.layoutId), ['library-arch']);
});

test('八個場景的美術對應含標題、熱區、按鈕和清單', () => {
  assert.deepEqual(Object.keys(roomThemes).sort(), Object.keys(scenes).sort());
  assert.deepEqual(roomThemes, {
    hall: 'a', office: 'a', library: 'a', church: 'a',
    forge: 'b', mine: 'b', warehouse: 'b', expedition: 'c'
  });
  for (const [room, theme] of Object.entries(roomThemes)) {
    for (const part of ['title', 'label', 'action', 'row']) {
      assert.equal(themeArt(room, part), theme + '/' + room + '-' + part);
    }
    for (const part of ['hud', 'panel', 'tab', 'book', 'paper', 'map', 'notice', 'input', 'system', 'status1', 'status2', 'status3']) {
      assert.ok(artUrl(themeArt(room, part)), room + ' ' + part);
    }
  }
  assert.equal(themeArt('forge', 'board'), 'a/board');
  assert.equal(artUrl(themeArt('hall', 'nonexistent')), null);
});

test('同一功能依入口使用指定彈窗背景，切換到其他功能會清除背景', () => {
  const style = new Map();
  const work = { dataset: {}, style: { setProperty: style.set.bind(style), removeProperty: style.delete.bind(style) } };
  const groups = {
    bounty: ['bounty/hall'],
    notice: ['warehouse', 'memo', 'pending', 'bounty/office', 'church'],
    book: ['recurring', 'schedules', 'history/office', 'library'],
    scroll: ['today', 'history/library', 'mine', 'forge', 'expedition'],
    calendar: ['calendar']
  };
  for (const [art, routes] of Object.entries(groups)) {
    for (const route of routes) {
      const [view, room = pageScenes[view] ?? 'hall'] = route.split('/');
      applyGuildTheme(work, room, view);
      assert.equal(work.dataset.dialogArt, art, route);
      const file = art + (art === 'scroll' ? '.webp' : '.png');
      assert.equal(style.get('--art-dialog'), 'url("' + artworkRoot + 'dialog/' + file + '")', route);
    }
  }
  for (const view of ['tarot', 'katago-go', 'settings', 'search', 'reception', 'ai-dashboard', undefined]) {
    applyGuildTheme(work, pageScenes[view] ?? 'hall', view);
    assert.equal(work.dataset.dialogArt, undefined);
    assert.equal(style.get('--art-dialog'), 'none');
  }
});

test('實物彈窗完整覆蓋主功能、對話及所有次級彈窗，館藏沿用專用書冊', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const nested = [...html.matchAll(/<dialog id="([^"]+)"/g)].map(match => match[1])
    .filter(id => id !== 'guild-work' && id !== 'scene-dialog');
  assert.equal(nested.length, 17);
  const work = Object.keys(surfaces).filter(id => id !== 'library');
  assert.deepEqual(Object.values(objectGroups).flat().sort(), [...work, ...nested, 'archive', 'conversation'].sort());
  assert.equal(Object.keys(objectGroups).length, 10);
  assert.deepEqual(objectGroups.table, ['katago-go', 'tarot']);
  assert.deepEqual(objectGroups.book, ['history']);
  for (const key of Object.keys(objectGroups)) {
    const id = key === 'book' ? 'dialog/library-book' : 'dialog/guild-' + key;
    assert.deepEqual(artFiles[id].size, [1536, 1024], id);
  }
});

test('七名角色各有獨立素材，場景入口通往既有功能', () => {
  const characters = Object.values(scenes).flatMap(scene => scene.entries).filter(entry => entry.character);
  assert.deepEqual(characters.map(entry => entry.character).sort(), Object.keys(cast).sort());
  for (const entry of characters) {
    const character = cast[entry.character];
    assert.ok(entry.actions.length);
    assert.equal(entry.label, character.role);
    const ids = [character.sprite, character.portrait, character.avatar,
      ...Object.values(character.expressions), ...Object.values(character.animations)];
    assert.equal(new Set(ids).size, 8);
    for (const id of ids) assert.ok(artUrl(id), id);
  }
});

test('正式引用素材均可讀取，保留 PNG 原比例與透明留白中繼資料', async () => {
  const names = new Set();
  for (const [id, asset] of Object.entries(artFiles)) {
    assert.match(asset.file, /^[a-z0-9/-]+\.(png|webp)$/);
    assert.ok(!names.has(asset.file));
    names.add(asset.file);
    const bytes = await readFile(new URL('../public' + artworkRoot + asset.file, import.meta.url));
    if (asset.file.endsWith('.png')) {
      const [width, height] = asset.size;
      assert.equal(bytes.readUInt32BE(16), width, id);
      assert.equal(bytes.readUInt32BE(20), height, id);
      const [originalWidth, originalHeight] = asset.original;
      const [left, top, cropWidth, cropHeight] = asset.crop ?? [0, 0, originalWidth, originalHeight];
      assert.ok(left + cropWidth <= originalWidth && top + cropHeight <= originalHeight, id);
      assert.ok(Math.abs(height - width * cropHeight / cropWidth) <= 1.5, id);
    } else {
      assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', id);
    }
  }
});

test('所有房間入口與對話行動沿用同一個功能彈窗路由', () => {
  for (const [room, scene] of Object.entries(scenes)) {
    for (const item of scene.entries) {
      for (const entry of [item, ...(item.actions ?? [])]) {
        if (entry.scene) assert.ok(Object.hasOwn(scenes, entry.scene), room + '/' + entry.scene);
        if (entry.view) assert.ok(Object.hasOwn(surfaces, entry.view), room + '/' + entry.view);
      }
    }
  }
  assert.equal(surfaces.bounty, 'board');
  assert.equal(surfaces.calendar, 'calendar');
  assert.equal(surfaces.library, 'book');
  assert.equal(surfaces.expedition, 'map');
});

test('塔羅牌桌只由教會心靈導師的對話開啟，保留心靈茶館及原牌桌彈窗', () => {
  const mentor = scenes.church.entries.find(item => item.character === 'lyssewey');
  assert.equal(mentor.label, '心靈導師');
  assert.ok(mentor.actions.some(action => action.view === 'church' && action.label === '前往心靈茶館'));
  const tarot = mentor.actions.find(action => action.view === 'tarot');
  assert.equal(tarot?.label, '開啟塔羅牌桌');
  const entries = Object.values(scenes).flatMap(scene => scene.entries);
  const routes = entries.flatMap(item => [item, ...(item.actions ?? [])]);
  assert.deepEqual(routes.filter(item => item.view === 'tarot'), [tarot]);
  assert.ok(!scenes.library.entries.some(item => item.layoutId === 'tarot-table'));
  assert.equal(viewHref(tarot.view, { ...tarot, from: 'church' }), '/?view=tarot&from=church');
  assert.equal(pageScenes.tarot, 'church');
  assert.equal(surfaces.tarot, 'tarot');
});

test('場景熱區與獨立人物使用相同百分比座標系', () => {
  const isPercent = value => Number.isFinite(value) && value >= 0 && value <= 100;
  const sprites = [];
  for (const scene of Object.values(scenes)) {
    for (const item of scene.entries) {
      assert.ok([item.x, item.y].every(isPercent), item.label);
      if (item.area) {
        const { left, top, right, bottom } = item.area;
        assert.ok([left, top, right, bottom].every(isPercent) && left < right && top < bottom, item.label);
      }
      if (!item.placement) continue;
      const { x, foot, width } = item.placement;
      assert.ok([x - width / 2, x + width / 2, foot - width * 1.5, foot].every(isPercent), item.label);
      sprites.push(item.character);
    }
  }
  assert.deepEqual(sprites.sort(), Object.keys(cast).sort());
});

test('六個樓梯使用獨立的返回熱區，茶館門另有入口', () => {
  const rooms = Object.entries(scenes).filter(([, room]) => room.entries.some(entry => entry.quiet));
  assert.deepEqual(rooms.map(([id]) => id).sort(), ['church', 'expedition', 'forge', 'library', 'mine', 'warehouse']);
  for (const [, room] of rooms) {
    const returns = room.entries.filter(entry => entry.quiet);
    assert.equal(returns.length, 1);
    assert.equal(returns[0].scene, 'hall');
    assert.ok(returns[0].area);
  }
  const tea = scenes.church.entries.find(entry => entry.view === 'church' && !entry.character);
  const stairs = scenes.church.entries.find(entry => entry.quiet);
  assert.ok(tea.area.bottom < stairs.area.top);
});

test('V1.2 八張底圖與歷史原畫分開且維持原比例', async () => {
  for (const [id, room] of Object.entries(scenes)) {
    assert.equal(room.art, 'v1.2/' + id + '.png');
    const jpeg = await readFile(new URL('../public/scene-art/' + id + '.jpg', import.meta.url));
    const png = await readFile(new URL('../public/scene-art/' + room.art, import.meta.url));
    assert.equal(jpeg.readUInt16BE(0), 0xffd8, id);
    assert.equal(png.toString('ascii', 12, 16), 'IHDR', id);
    assert.equal(png.readUInt32BE(16), 1536, id);
    assert.equal(png.readUInt32BE(20), 1024, id);
    if (room.foreground) assert.ok(room.entries.some(item => item.placement), id);
  }
});
