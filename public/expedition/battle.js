const H = 180;
const floor = 147;
const clamp = n => Math.max(0, Math.min(1, n));
const mix = (a, b, f) => a + (b - a) * f;
const stages = { camp: '營地', forest: '森林小怪', mountain: '山道守衛', boss: '魔王城', done: '遠征完成' };

// Both clocks supply absolute seconds. An idle clock has no active expedition.
export function battleState(elapsedSec, totalSec, started = true) {
  const progress = started && totalSec > 0 ? clamp(elapsedSec / totalSec) : 0;
  const stage = !started ? 'camp' : progress >= 1 ? 'done' : progress + 1e-12 >= .75 ? 'boss'
    : progress + 1e-12 >= .35 ? 'mountain' : 'forest';
  const hp = stage === 'boss' ? clamp((totalSec - elapsedSec) / (totalSec * .25)) : 0;
  return { stage, progress, hp };
}

// Grid, optional crop and foot anchor are relative to the actual sheet, never the CSS size.
export function spriteRect(frame, sheet, width, height) {
  const { columns, rows } = sheet;
  const { col, row } = frame;
  if (![columns, rows, col, row].every(Number.isInteger) || columns < 1 || rows < 1 ||
      col < 0 || row < 0 || col >= columns || row >= rows) return null;
  const w = width / columns, h = height / rows;
  const [dx, dy, sw, sh] = frame.crop ?? [0, 0, w, h];
  const sx = col * w + dx, sy = row * h + dy;
  if (![sx, sy, sw, sh].every(Number.isInteger) || sw <= 0 || sh <= 0 ||
      sx < 0 || sy < 0 || sx + sw > width || sy + sh > height) return null;
  return { sx, sy, sw, sh };
}

async function loadImage(file) {
  const image = new Image();
  image.src = new URL(file, import.meta.url);
  await image.decode();
  return image;
}

function prepareSprite(frame, sheet, image) {
  if (!image) return frame;
  const rect = spriteRect(frame, sheet, image.naturalWidth, image.naturalHeight);
  if (!rect) return frame;
  const { sx, sy, sw, sh } = rect;
  const mask = document.createElement('canvas');
  mask.width = sw;
  mask.height = sh;
  const context = mask.getContext('2d');
  context.imageSmoothingEnabled = false;
  context.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
  context.globalCompositeOperation = 'source-in';
  context.fillStyle = 'white';
  context.fillRect(0, 0, sw, sh);
  return { ...frame, ...rect, image, mask };
}

async function loadSprites() {
  const response = await fetch(new URL('spriteConfig.json', import.meta.url));
  if (!response.ok) throw new Error('無法讀取遠征精靈設定');
  const config = await response.json();
  const sheets = Object.entries(config.sheets);
  const images = new Map(await Promise.all(sheets.map(async ([key, sheet]) =>
    [key, await loadImage(sheet.file).catch(() => null)])));
  const prepare = frame => prepareSprite(frame, config.sheets[frame.sheet], images.get(frame.sheet));
  return { hero: prepare(config.hero), boss: prepare(config.boss),
    forest: config.forest.map(prepare), mountain: config.mountain.map(prepare) };
}

function sprite(ctx, frame, x, y, flash, color, scale = 1) {
  ctx.save();
  ctx.translate(Math.round(x), Math.round(y));
  ctx.scale(frame?.flip ? -1 : 1, 1);
  if (frame?.image) {
    const { image, mask, sx, sy, sw, sh, foot = [sw / 2, sh] } = frame;
    const size = scale * frame.scale;
    const dest = [-Math.round(foot[0] * size), -Math.round(foot[1] * size),
      Math.round(sw * size), Math.round(sh * size)];
    ctx.drawImage(image, sx, sy, sw, sh, ...dest);
    if (flash) ctx.drawImage(mask, ...dest);
  } else {
    const size = Math.round((frame?.scale ?? 2) * scale * 10);
    ctx.fillStyle = flash ? 'white' : frame?.color ?? color;
    ctx.fillRect(-size, -size * 2, size * 2, size * 2);
    ctx.fillStyle = '#2c1c20';
    ctx.fillRect(-size * .65, -size * 1.5, size * .45, 4);
  }
  ctx.restore();
}

function shadow(ctx, x, radius) {
  ctx.fillStyle = '#180f21a8';
  ctx.beginPath();
  ctx.ellipse(x, floor, radius, 5, 0, 0, 2 * Math.PI);
  ctx.fill();
}

// Each strip includes a distant vista, the road and a close rocky ledge.
// Mirror every other tile so a long expedition never exposes a hard seam.
function landscape(ctx, atlas, stage, distance) {
  const width = ctx.canvas.width;
  const [top, road, ledge, bottom, fallback] = {
    forest: [1, 259, 297, 338, '#235046'],
    mountain: [342, 610, 650, 681, '#5a576c'],
    boss: [685, 951, 994, 1023, '#532540']
  }[stage];
  if (!atlas) {
    ctx.fillStyle = fallback;
    ctx.fillRect(0, 0, width, H);
    ctx.fillStyle = '#513c32';
    ctx.fillRect(0, 136, width, 44);
    return;
  }
  const tile = stage === 'boss' ? Math.max(width, 590) : 810;
  function layer(start, end, y, h, speed) {
    const offset = Math.floor((tile - width) / 2 + distance * speed);
    const first = Math.floor(offset / tile);
    for (let i = first; i * tile - offset < width; i++) {
      const x = i * tile - offset;
      ctx.save();
      ctx.translate(x + (i % 2 ? tile : 0), y);
      if (i % 2) ctx.scale(-1, 1);
      ctx.drawImage(atlas, 0, start, atlas.width, end - start, 0, 0, tile, h);
      ctx.restore();
    }
  }
  layer(top, road, 0, 136, .18);
  layer(road, ledge, 136, 21, 1);
  layer(ledge, bottom, 157, 23, 1.32);
}

function light(ctx, time, boss) {
  const width = ctx.canvas.width;
  ctx.fillStyle = boss ? '#ffa139cb' : '#ffe9a4c2';
  for (let i = 0; i < 24; i++) {
    const x = (i * 97 + time * (5 + i % 5)) % width;
    const y = 144 - (i * 29 + time * (boss ? 17 : 6)) % 131;
    ctx.fillRect(Math.floor(x), Math.floor(y), i % 3 ? 1 : 2, 2);
  }
}

// Enemy cycles are a pure visual sample of the current stage time, not a clock.
export function encounter(stage, seconds, totalSec) {
  const boss = stage === 'boss';
  const mountain = stage === 'mountain';
  const local = Math.max(0, seconds - totalSec * (boss ? .75 : mountain ? .35 : 0));
  const period = boss ? 1.15 : mountain ? 3.9 : 3.4;
  const cycle = Math.floor(local / period);
  const t = local - period * cycle;
  const hits = boss ? [.57] : mountain ? [1.15, 1.98, 2.82] : [1.2, 2.12];
  const impact = hits.filter(at => at <= t).at(-1);
  const last = hits.at(-1);
  return { cycle, approach: boss ? 1 : clamp(t / 1.08), hitAge: impact === undefined ? Infinity : t - impact,
    defeat: boss ? 0 : clamp((t - last) / .48), damage: 18 + (cycle * 13 + hits.indexOf(impact) * 7) % 22 };
}

function strike(ctx, x, y, age, damage, final) {
  const f = clamp(age / (final ? .79 : .52));
  if (f >= 1) return;
  ctx.save();
  ctx.globalAlpha = 1 - f * f;
  if (f < .46) {
    ctx.strokeStyle = final ? '#fff4bd' : '#ffe291';
    ctx.lineWidth = (final ? 8 : 4) * (1 - f * 2);
    ctx.beginPath();
    ctx.moveTo(x - 33, y + 19);
    ctx.quadraticCurveTo(x, y - 1, x + 21, y - (final ? 52 : 29));
    ctx.stroke();
  }
  for (let i = 0; i < (final ? 23 : 8); i++) {
    const angle = 2.4 * i;
    const range = (final ? 105 : 54) * Math.sqrt(f) * (.5 + (i % 4) * .16);
    ctx.fillStyle = ['#ffe392', '#fff9dc', '#f28832'][i % 3];
    ctx.fillRect(Math.round(x + Math.cos(angle) * range), Math.round(y + Math.sin(angle) * range + 18 * f * f), 3, 2);
  }
  ctx.font = 'bold ' + (final ? 22 : 17) + 'px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#341324';
  ctx.fillStyle = final ? '#ffd475' : '#fff6cc';
  const ty = Math.round(y - 21 - 29 * f);
  ctx.strokeText(damage, x + 12, ty);
  ctx.fillText(damage, x + 12, ty);
  ctx.restore();
}

function paint(ctx, assets, clock, state, finaleAge, reduced) {
  const { stage } = state;
  const { atlas, sprites } = assets;
  const width = ctx.canvas.width;
  const camp = stage === 'camp', done = stage === 'done', boss = stage === 'boss' || done;
  const seconds = clock.elapsedSec;
  const move = !reduced && !camp;
  const time = move ? seconds : 0;
  const distance = boss ? 0 : time * 39;
  landscape(ctx, atlas, boss ? 'boss' : camp ? 'forest' : stage, distance);
  // Keep the terrain unambiguous even when seeking straight to the boundary.
  const twilight = 1 - clamp(Math.abs(seconds - .35 * clock.totalSec) / .62);
  if (move && !boss && twilight > 0) {
    ctx.globalAlpha = .34 * twilight;
    ctx.fillStyle = '#ffbd79';
    ctx.fillRect(0, 0, width, H);
    ctx.globalAlpha = 1;
  }
  light(ctx, time, boss);

  const beat = encounter(boss ? 'boss' : stage, seconds, clock.totalSec);
  const age = move ? (done ? finaleAge : beat.hitAge) : Infinity;
  const pool = sprites[stage];
  const enemy = boss ? sprites.boss : pool?.[beat.cycle % pool.length];
  const base = Math.round(width * (camp ? .29 : boss ? .41 : .36));
  const reach = boss ? 95 : 74;
  const approach = move ? beat.approach : 1;
  const defeat = done ? clamp(age / .44) : move ? beat.defeat : 0;
  const recoil = age < .26 ? Math.sin(Math.PI * age / .26) : 0;
  const lunge = age < .29 ? (1 - age / .29) * (done ? 52 : 29) : 0;
  const stride = move && !boss && (approach < 1 || defeat === 1);
  const heroX = base + lunge;
  const enemyX = Math.round(mix(width + 42, base + reach, approach) + recoil * 9 + defeat * 23);
  const enemyY = floor - (enemy?.lift ?? 0) - (move ? Math.round(Math.sin(time * 5) * (boss ? 4 : 2)) : 0);
  shadow(ctx, heroX, 23);
  sprite(ctx, sprites.hero, heroX, floor - (stride ? Math.abs(Math.sin(time * 12)) * 5 : 0), false, '#77bbf3');
  if (!camp && defeat < 1) {
    ctx.globalAlpha = 1 - defeat;
    shadow(ctx, enemyX, boss ? 37 : 21);
    sprite(ctx, enemy, enemyX, enemyY + defeat * 13, (clock.running || done) && age < .105, boss ? '#cc314a' : '#80af58');
    ctx.globalAlpha = 1;
  }
  if (age < .8) {
    strike(ctx, base + reach - 9, enemyY - (boss ? 44 : 25), age, done ? 'FINISH' : beat.damage, done);
  }
  // The completion banner persists after the single final impact.
  if (done && (reduced || age > .45)) {
    ctx.fillStyle = '#20121cda';
    ctx.fillRect(width / 2 - 75, 27, 150, 33);
    ctx.fillStyle = '#f3c177';
    ctx.fillRect(width / 2 - 75, 26, 150, 1);
    ctx.fillRect(width / 2 - 75, 60, 150, 1);
    ctx.font = 'bold 17px serif';
    ctx.textAlign = 'center';
    ctx.fillText('◆  遠征完成  ◆', width / 2, 50);
  }
  const shake = (clock.running || done) && age < (done ? .28 : .12) ? Math.cos(age * 97) * (done ? 4 : 2) : 0;
  return shake ? 'translate(' + Math.round(shake) + 'px,' + Math.round(shake * .48) + 'px)' : '';
}

// The host owns start, pause, reset and settlement. No accumulated frame deltas.
export function mountBattle(root, sample) {
  const track = root.querySelector('.expedition-track');
  const canvas = root.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  const progress = root.querySelector('progress');
  const status = root.querySelector('.route-status');
  const stops = [...root.querySelectorAll('.expedition-stops li')];
  const hud = root.querySelector('.boss-hud');
  const fill = hud.querySelector('.boss-bar-fill');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const assets = { sprites: {} };
  let frame = 0, lastPaint = -Infinity, lastStage, run, finishedAt = -Infinity;

  function draw(now) {
    const clock = sample(now);
    if (!clock || document.hidden) return;
    const state = battleState(clock.elapsedSec, clock.totalSec, clock.started);
    const { stage, hp } = state;
    if (stage !== 'done' || run !== clock.id || motion.matches) finishedAt = -Infinity;
    if (stage === 'done' && lastStage && lastStage !== 'done' && run === clock.id && !motion.matches) finishedAt = now;
    run = clock.id;
    const age = (now - finishedAt) / 1000;
    if (stage !== lastStage) {
      root.dataset.stage = stage;
      stops.forEach((stop, index) => {
        const current = index === ['camp', 'forest', 'mountain', 'boss'].indexOf(stage);
        if (current) stop.setAttribute('aria-current', 'step');
        else stop.removeAttribute('aria-current');
      });
      lastStage = stage;
    }
    const percent = stage === 'done' ? 100 : Math.min(99, Math.floor(state.progress * 100 + 1e-9));
    const caption = stages[stage] + ' · ' + percent + '%';
    if (status.textContent !== caption) status.textContent = caption;
    progress.value = state.progress;
    progress.setAttribute('aria-valuetext', caption);
    hud.hidden = stage !== 'boss' && !(stage === 'done' && age < .36);
    fill.style.width = hp * 100 + '%';
    hud.setAttribute('aria-valuenow', String(hp > 0 ? Math.max(1, Math.ceil(hp * 100 - 1e-9)) : 0));
    const shift = paint(ctx, assets, clock, state, age, motion.matches);
    if (track.style.transform !== shift) track.style.transform = shift;
    lastPaint = now;
    if ((clock.running && state.progress < 1) || age < .81) frame = requestAnimationFrame(animate);
  }

  function animate(now) {
    if (now - lastPaint < (motion.matches ? 100 : 1000 / 30 - 1)) frame = requestAnimationFrame(animate);
    else draw(now);
  }

  function sync() {
    cancelAnimationFrame(frame);
    draw(performance.now());
  }

  const resize = () => {
    const width = Math.max(340, Math.min(800, Math.round(track.clientWidth * H / (track.clientHeight || 1))));
    if (canvas.width !== width) canvas.width = width;
    ctx.imageSmoothingEnabled = false;
    sync();
  };
  new ResizeObserver(resize).observe(track);
  motion.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  loadImage('scenery.webp').then(image => { assets.atlas = image; sync(); }).catch(() => {});
  loadSprites().then(sprites => { assets.sprites = sprites; sync(); }).catch(() => {});
  resize();
  return sync;
}
