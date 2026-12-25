// Anchors use the prototype's room-local metres (Y up, +Z towards the door).
// The canonical 2D catalogue owns names, actions, routes, tabs and permissions.
const locations = {
  hall: {
    "office-door": [0,2.85,-4.12,"door"],
    "warehouse-shelf": [-5.71,2.08,-3.27,"door"],
    "church-door": [-6.9,1.95,2.38,"door"],
    "expedition-entry": [6.72,1.97,3.08,"door"],
    "library-arch": [-6.74,1.69,-2.08,"door"],
    "mine-arch": [6.79,2.12,-2.86,"door"],
    "forge-stairs": [0,1.05,4.22,"door"],
    "seraphina": [0.13,1.8,-0.94],
    "bounty-board": [4.65,2.12,-4],
    "task-table": [-4.35,1.18,2.7],
    "calendar": [-4.79,2.06,-3.64,"calendar"],
    "memo-scroll": [-1.3,1.21,-0.08],
    "duty-book": [1.42,1.22,-0.08,"book"],
    "schedule": [4.45,1.15,2.7,"hourglass"],
    "pending-board": [6.48,2.05,0.21]
  },
  office: {
    "library-arch": [-6.5,1.6,-2.53,"door"],
    "mine-arch": [6.5,1.6,-2.53,"door"],
    "forge-stairs": [0,1.05,4.22,"door"],
    "seravia": [0,1.92,-3.37],
    "strategy-table": [0,1.03,0.93],
    "archive": [-4.9,1.8,-3.58]
  },
  mine: {
    "forge-arch": [4.63,2.39,-3.5,"door"],
    "hall-stairs": [0,1.05,4.22,"door"],
    "grik": [-2.8,1.75,0.2],
    "research-desk": [2.75,1.2,0.2],
    "wilhelmina": [5.1,1.95,-1.75,"actor"]
  },
  forge: {
    "mine-door": [-5.94,1.86,-3.52,"door"],
    "hall-stairs": [0,1.05,4.22,"door"],
    "brandr": [-2.1,1.82,-0.5],
    "workbench": [3.7,1.2,-0.15],
    "handoff": [4.24,2.17,-3.72]
  },
  library: {
    "hall-stairs": [0,1.05,4.22,"door"],
    "collection-shelf": [-4.95,1.95,-3.55],
    "chronicle": [0,1.07,0.7,"book"]
  },
  warehouse: {
    "hall-stairs": [0,1.05,4.22,"door"],
    "resource-shelf": [0,2.34,-3.51],
    "review-book": [3.7,1.12,2.65,"book"],
    "velka": [5.1,1.84,2.5]
  },
  church: {
    "hall-stairs": [0,1.05,4.22,"door"],
    "teahouse-door": [-5.8,1.55,-3.6,"door"],
    "lyssewey": [2.93,1.92,-2]
  },
  expedition: {
    "hall-stairs": [0,1.05,4.22,"door"],
    "expedition-campfire": [0,1.14,0.5],
    "expedition-plan": [0,1.6,-3.12],
    "expedition-go-board": [2.85,0.81,3.41,"board"]
  }
};

export function setupTerritory({ scenes, cast, artUrl, byId, navigate, sceneHref, activate }) {
  const toggle = byId('territory-toggle');
  const host = byId('territory-stage');
  const status = byId('territory-status');
  const stage = host.parentElement;
  const editor = byId('scene-layout-toggle');
  const heading = byId('room-name');
  const plane = stage.querySelector('.scene-plane');
  const rooms = { ...Object.fromEntries(Object.keys(scenes).map(id => [id, id])), expedition: 'camp' };
  const original = id => Object.keys(rooms).find(key => rooms[key] === id);
  let frame, current, requested, actual, timer, generation = 0, online = false;

  function send(message, transfer = []) {
    frame?.contentWindow?.postMessage(message, '*', transfer);
  }
  function leave(reason = '') {
    clearTimeout(timer);
    generation++;
    frame?.remove();
    frame = actual = requested = undefined;
    online = false;
    stage.classList.remove('in-territory');
    toggle.setAttribute('aria-pressed', 'false');
    plane.inert = false;
    host.hidden = !reason;
    status.hidden = !reason;
    status.textContent = reason;
    if (reason) timer = setTimeout(() => { host.hidden = true; }, 9000);
    if (current) heading.textContent = scenes[current].title;
  }
  function go(target) {
    requested = target;
    if (!online) return;
    send({ type: 'visit', target });
  }
  async function putEntries(id) {
    const room = original(id);
    const stamp = ++generation;
    const entries = scenes[room]?.entries ?? [];
    const spots = entries.map(item => ({
      key: item.layoutId, label: item.shortLabel ?? item.label, person: Boolean(item.character),
      point: locations[room]?.[item.layoutId], destination: item.scene && rooms[item.scene]
    }));
    send({ type: 'entries', id, spots });
    // The sandbox receives decoded public artwork only, never cookies, credentials or task data.
    await Promise.allSettled(entries.map(async (item, index) => {
      if (!item.object && !item.character) return;
      const path = artUrl(item.character ? cast[item.character].sprite : item.object.art);
      if (!path) return;
      const response = await fetch(path);
      if (!response.ok || generation !== stamp) return;
      const bitmap = await createImageBitmap(await response.blob());
      if (generation !== stamp || actual !== id || !frame) return bitmap.close();
      send({ type: 'art', id, key: spots[index].key, bitmap }, [bitmap]);
    }));
  }
  function sync(scene) {
    current = scene;
    toggle.hidden = !scene;
    if (!scene) { leave(); return; }
    if (frame && actual !== rooms[scene] && requested !== rooms[scene] &&
        !(scene === 'hall' && (actual === 'town' || requested === 'town'))) go(rooms[scene]);
    if (frame && actual === 'town') heading.textContent = '公會領地';
  }
  toggle.setAttribute('aria-controls', 'territory-stage');
  toggle.onclick = () => {
    if (frame) return leave();
    if (!current) return;
    if (typeof WebGL2RenderingContext === 'undefined') return leave('此瀏覽器不支援 WebGL 2，請使用 2D 場景。');
    // Entering the editor can have unsaved artwork. Let the editor handle its own exit.
    if (editor.getAttribute('aria-expanded') === 'true') editor.click();
    if (editor.getAttribute('aria-expanded') === 'true') return;
    clearTimeout(timer);
    host.hidden = status.hidden = false;
    status.textContent = '正在載入公會領地…';
    stage.classList.add('in-territory');
    plane.inert = true;
    toggle.setAttribute('aria-pressed', 'true');
    frame = document.createElement('iframe');
    frame.setAttribute('allow', "camera 'none'; microphone 'none'; geolocation 'none'");
    frame.title = '公會領地 3D 地圖';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.src = '/guild-territory.html';
    requested = current === 'hall' ? 'town' : rooms[current];
    host.append(frame);
    timer = setTimeout(() => leave('地圖載入逾時，已回到 2D。'), 60000);
  };
  window.addEventListener('message', event => {
    if (!frame || event.source !== frame.contentWindow || event.origin !== 'null') return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'error') return leave('3D 場景無法載入，已回到 2D。請確認瀏覽器支援 WebGL 2。');
    if (data.type === 'ready') {
      if (online) return;
      online = true;
      go(requested);
      send({ type: 'pause', paused: Boolean(document.querySelector('dialog[open]')) });
    } else if (data.type === 'entered') {
      if (typeof data.id !== 'string' || (data.id !== 'town' && !original(data.id))) return;
      if (requested && requested !== data.id) return go(requested);
      clearTimeout(timer);
      requested = undefined;
      actual = data.id;
      status.hidden = true;
      const room = original(actual);
      if (room && room !== current) navigate(sceneHref(room));
      heading.textContent = room ? scenes[room].title : '公會領地';
      void putEntries(actual);
    } else if (data.type === 'use' && data.id === actual && original(actual) === current) {
      const item = scenes[current].entries.find(entry => entry.layoutId === data.key);
      if (item && !document.querySelector('dialog[open]')) activate(item, current, frame);
    }
  });
  const pause = new MutationObserver(() => {
    const paused = Boolean(document.querySelector('dialog[open]'));
    if (online) send({ type: 'pause', paused });
  });
  pause.observe(document.body, { attributes: true, attributeFilter: ['open'], subtree: true });
  return { sync };
}
