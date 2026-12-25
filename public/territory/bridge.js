// Runs only inside the V0.26 frame. This adapter has no access to dashboard APIs.
(() => {
  const api = window.__GUILD_WORLD__;
  const notify = (type, detail = {}) => parent.postMessage({ type, ...detail }, '*');
  if (!api) { notify('error'); return; }
  const { dashboard: engine } = api;
  const { Mesh, MeshBasicMaterial, BoxGeometry, PlaneGeometry, CanvasTexture, Vector, camera } = engine;
  const menu = document.createElement('details');
  menu.className = 'guild-actions';
  const caption = document.createElement('summary');
  const choices = document.createElement('div');
  menu.append(caption, choices);
  const markers = document.createElement('div');
  markers.className = 'guild-markers';
  document.body.append(markers, menu);
  const sites = new Map();
  const town = 'town';
  let target, current, knownWorld, paused = false, navigating = false, lastPaint = 0;
  function button(label, click) {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = label;
    el.onclick = () => { menu.open = false; click(); };
    return el;
  }
  function fail() {
    notify('error');
    api.pause();
  }
  const go = async id => {
    if (navigating) return;
    navigating = true;
    try {
      if (!await api.loadScene(id)) fail();
    } catch { fail(); }
    finally { navigating = false; }
  };
  function enter() {
    const state = api.state();
    if (!state.ready || state.switching || !engine.scene || !target) return;
    if (state.sceneId !== target) { void go(target); return; }
    current = state.sceneId;
    knownWorld = engine.world;
    target = undefined;
    sites.clear();
    markers.replaceChildren();
    choices.replaceChildren();
    caption.textContent = current === town ? '領地導覽' : '本區互動';
    menu.open = false;
    if (current !== town) choices.append(button('返回領地', () => visit(town)));
    for (const door of state.world.entrances) {
      if (door.id === town) continue;
      choices.append(button(door.label, () => visit(door.id)));
    }
    notify('entered', { id: current });
  }
  function visit(destination) {
    target = destination;
    if (current === target && knownWorld === engine.world && !api.state().switching) {
      target = undefined;
      notify('entered', { id: current });
    }
  }
  function box(x, y, z, width, height, depth, color) {
    const mesh = new Mesh(new BoxGeometry(width, height, depth), new MeshBasicMaterial({ color }));
    mesh.position.set(x, y, z);
    engine.scene.add(mesh);
    return mesh;
  }
  function addSpot(item) {
    const use = () => notify('use', { id: current, key: item.key });
    if (!item.destination || !engine.world.entrances.some(door => door.id === item.destination)) {
      choices.append(button(item.label, use));
    }
    if (!item.point) return;
    const [x, y, z, kind] = item.point;
    const label = button(item.label, use);
    label.className = 'guild-pin';
    label.classList.toggle('guild-person', item.person);
    label.hidden = true;
    label.tabIndex = -1;
    label.setAttribute('aria-label', item.label);
    markers.append(label);
    // The original room dispose traversal also owns these meshes and maps.
    const site = { label, item, anchor: new Vector(x, y, z), kind };
    sites.set(item.key, site);
    if (kind === 'actor') {
      // A small reagent set marks the second workstation in the mine.
      for (const [offset, tint] of [[-.31,0x40978c],[0,0x93568e],[.3,0xc97931]]) {
        const x0 = 3.05 + offset;
        box(x0, 1.04, .58, .19, .24, .19, tint);
        box(x0, 1.21, .58, .095, .14, .095, 0xffde92);
        box(x0, 1.29, .58, .13, .04, .13, 0x5e341c);
      }
    } else if (kind === 'door') {
      // Small brass wayfinding plaques on the jamb, including the guild shortcuts.
      box(x, y, z, .79, .78, .095, 0x61351f);
      for (const offset of [-.38,.38]) box(x, y + offset, z, .85, .05, .14, 0xdca75a);
      for (const offset of [-.37,.37]) box(x + offset, y, z, .045, .76, .14, 0xdca75a);
    } else if (kind === 'calendar') {
      box(x, y, z, .94, 1.15, .09, 0x672f1f);
      box(x, y, z + .06, .85, 1.03, .05, 0xedd9a1);
      box(x, y + .41, z + .1, .85, .16, .025, 0x862b26);
      for (let line=0; line<5; line++) box(x, y + .16 - line*.14, z+.1, .71,.016,.02,0x9b6b46);
      for (let col=-2; col<=2; col++) box(x + col*.14, y-.13, z+.1, .014,.58,.02,0x9b6b46);
    } else if (kind === 'book') {
      box(x, y-.09, z, .89,.17,.56,0x5c301b);
      for (const dx of [-.21,.21]) {
        box(x+dx,y,z,.39,.08,.47,0xefd5a4).rotation.z = Math.sign(dx)*.08;
        for (let i=-2;i<=2;i++) box(x+dx,y+.047,z+i*.07,.25,.008,.008,0x915737);
      }
      box(x+.11,y+.052,z+.24,.065,.012,.32,0x9c3322);
    } else if (kind === 'hourglass') {
      for (const dy of [-.17,.43]) box(x,y+dy,z,.42,.065,.42,0x87451a);
      for (const dx of [-.16,.16]) box(x+dx,y+.13,z,.034,.58,.034,0xe8b555);
      for (const dir of [-1,1]) for (let i=0;i<6;i++) {
        const size = .045+i*.04;
        box(x,y+.13+dir*(i+.5)*.044,z,size,.045,size,dir<0?0xf3bd59:0x9acec4);
      }
    } else if (kind === 'board') {
      box(x, y - .16, z, 1.35, .17, 1.35, 0x734429);
      for (const dx of [-.5, .5]) for (const dz of [-.5, .5]) {
        box(x + dx, .32, z + dz, .11, .64, .11, 0x48281d);
      }
    } else if (!item.person) {
      // Bronze-rimmed tabletop tokens make missing stationery part of the scene.
      box(x, y - .04, z, .61, .07, .48, 0xa46c37);
    }
  }
  function addArt({ key, bitmap }) {
    const site = sites.get(key);
    if (!site || site.mesh || knownWorld !== engine.world) return bitmap.close();
    const canvas = document.createElement('canvas');
    const size = site.kind === 'actor' ? 768 : 256;
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    if (site.kind === 'board') {
      ctx.fillStyle = '#d7a359';
      ctx.fillRect(0, 0, size, size);
      ctx.strokeStyle = '#3f291b';
      for (let n = 0; n < 19; n++) {
        const p = 11 + n * 13;
        ctx.beginPath();
        ctx.moveTo(11, p); ctx.lineTo(245, p);
        ctx.moveTo(p, 11); ctx.lineTo(p, 245); ctx.stroke();
      }
      for (const [x, z, color] of [[4,5,'#241917'],[15,3,'#fff4dd'],[14,14,'#241917'],[5,15,'#fff4dd']]) {
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(11 + 13*x, 11 + 13*z, 6, 0, Math.PI * 2); ctx.fill();
      }
    } else {
      const ratio = size / Math.max(bitmap.width, bitmap.height);
      const w = bitmap.width * ratio, h = bitmap.height * ratio;
      ctx.drawImage(bitmap, (size - w) / 2, size - h, w, h);
    }
    bitmap.close();
    const map = new CanvasTexture(canvas);
    map.colorSpace = 'srgb';
    const width = site.kind === 'actor' ? site.anchor.y : site.kind === 'board' ? 1.28 : .64;
    const mesh = new Mesh(new PlaneGeometry(width, width),
      new MeshBasicMaterial({ map, alphaTest: .22, side: 2, toneMapped: false }));
    mesh.position.copy(site.anchor);
    if (site.kind === 'door') mesh.position.z += .095;
    else if (site.kind === 'calendar') { mesh.position.y += .28; mesh.position.z += .135; }
    else if (site.kind === 'board') mesh.rotation.x = -Math.PI / 2;
    else if (site.kind === 'actor') mesh.position.y = width / 2;
    else mesh.position.y += .28;
    site.mesh = mesh;
    engine.scene.add(mesh);
  }
  window.addEventListener('message', ({ source, data }) => {
    if (source !== parent || !data) return;
    if (data.type === 'pause') {
      paused = data.paused;
      if (paused) { window.dispatchEvent(new Event('blur')); api.pause(); }
      else api.resume();
    }
    if (data.type === 'visit') visit(data.target);
    if (data.id !== current || !current || engine.world !== knownWorld) return;
    if (data.type === 'entries' && !sites.size) data.spots.forEach(addSpot);
    if (data.type === 'art') addArt(data);
  });
  document.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target)) menu.open = false;
  });
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') menu.open = false;
  });
  const point = new Vector();
  const foot = new Vector();
  function draw(now) {
    if (window.__GUILD_ERROR__) return fail();
    requestAnimationFrame(draw);
    if (paused || document.hidden || now - lastPaint < 32) return;
    lastPaint = now;
    if (target || knownWorld !== engine.world) {
      if (!target) target = api.state().sceneId;
      enter();
      return;
    }
    if (!current || !sites.size) return;
    const state = api.state();
    if (state.switching || !state.player) return;
    const occupied = [];
    for (const { anchor, label, item, mesh, kind } of sites.values()) {
      if (mesh && !['board','calendar','door'].includes(kind)) mesh.quaternion.copy(camera.quaternion);
      point.copy(anchor).project(camera);
      const x = (1 + point.x) * innerWidth / 2, y = (1 - point.y) * innerHeight / 2;
      const distance = Math.hypot(anchor.x - state.player.x, anchor.z - state.player.z);
      const visible = point.z > -1 && point.z < 1 && x > 30 && x < innerWidth - 30 &&
        y > 67 && y < innerHeight - 48 && (distance < 9 || state.overview) &&
        !document.body.classList.contains('scenic');
      if (!visible) { label.hidden = true; continue; }
      foot.set(anchor.x, item.person ? 0 : anchor.y - .64, anchor.z).project(camera);
      const size = Math.max(24, Math.min(140, Math.abs(foot.y - point.y) * innerHeight / 2));
      label.hidden = false;
      label.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0) translateX(-50%)';
      label.style.height = size + 'px';
      const clash = occupied.some(p => Math.abs(p.x - x) < 111 && Math.abs(p.y - y) < 31);
      label.classList.toggle('pin-compact', clash || innerWidth < 650 && distance > 4.5);
      if (!clash) occupied.push({ x, y });
    }
  }
  document.getElementById('scene').addEventListener('webglcontextlost', fail);
  // The engine steps only when a room is ready. Remove stale triggers while changing rooms.
  const loading = document.getElementById('loading');
  new MutationObserver(() => {
    markers.hidden = menu.hidden = !loading.hidden;
  }).observe(loading, { attributes: true, attributeFilter: ['hidden'] });
  notify('ready');
  requestAnimationFrame(draw);
})();
