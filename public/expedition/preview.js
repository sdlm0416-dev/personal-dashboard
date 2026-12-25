import { mountBattle } from './battle.js';

const get = id => document.getElementById(id);
const input = get('minutesInput');
const start = get('startBtn');
const pause = get('pauseBtn');
const seek = get('seek');
let totalSec = 40;
let elapsedSec = 0;
let anchor = 0;
let running = false;
let started = false;
let id = 0;

function controls() {
  const finished = elapsedSec >= totalSec;
  start.disabled = started && !finished;
  input.disabled = start.disabled;
  pause.disabled = !started || finished;
  pause.textContent = running || pause.disabled ? '暫停' : '繼續';
  seek.max = totalSec;
}

function update(now) {
  if (!running) return;
  elapsedSec = Math.min(totalSec, Math.max(0, (now - anchor) / 1000));
  if (elapsedSec === totalSec) {
    running = false;
    controls();
  }
}

const sync = mountBattle(document.querySelector('.expedition-map'), now => {
  update(now);
  const remaining = Math.ceil(totalSec - elapsedSec);
  const time = [Math.floor(remaining / 60), remaining % 60].map(n => String(n).padStart(2, '0')).join(':');
  if (get('timerText').textContent !== time) get('timerText').textContent = time;
  seek.value = elapsedSec;
  get('elapsed').value = elapsedSec.toFixed(2) + ' / ' + totalSec + ' 秒';
  return { id, elapsedSec, totalSec, running, started };
});

function reset(run) {
  totalSec = Math.min(7200, Math.max(10, Math.round(input.valueAsNumber || 40)));
  input.value = totalSec;
  elapsedSec = 0;
  anchor = performance.now();
  id++;
  started = running = run;
  controls();
  sync();
}

function jump(seconds) {
  elapsedSec = Math.min(totalSec, Math.max(0, seconds));
  started = true;
  if (elapsedSec === totalSec) running = false;
  anchor = performance.now() - elapsedSec * 1000;
  controls();
  sync();
}

start.addEventListener('click', () => reset(true));
get('resetBtn').addEventListener('click', () => reset(false));
input.addEventListener('change', () => reset(false));
pause.addEventListener('click', () => {
  const now = performance.now();
  update(now);
  if (elapsedSec < totalSec) running = !running;
  anchor = now - elapsedSec * 1000;
  controls();
  sync();
});
seek.addEventListener('input', () => jump(seek.valueAsNumber));
get('skip').addEventListener('click', () => {
  update(performance.now());
  jump(elapsedSec + 5);
});
for (const button of document.querySelectorAll('[data-jump]')) {
  button.addEventListener('click', () => jump(Number(button.dataset.jump) * totalSec));
}
