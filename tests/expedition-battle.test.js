import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { battleState, encounter, spriteRect } from '../public/expedition/battle.js';

test('遠征路線依秒數跳轉，魔王血量只取決於最後四分之一的剩餘時間', () => {
  assert.deepEqual(battleState(0, 0, false), { stage: 'camp', progress: 0, hp: 0 });
  for (const total of [10, 13, 40, 60, 7200]) {
    for (const [ratio, stage, hp] of [
      [-1, 'forest', 0], [0, 'forest', 0], [.34999, 'forest', 0], [.35, 'mountain', 0],
      [.74999, 'mountain', 0], [.75, 'boss', 1], [.875, 'boss', .5], [.99, 'boss', .04],
      [.99999, 'boss', .00004], [1, 'done', 0], [2, 'done', 0], [.5, 'mountain', 0]
    ]) {
      const state = battleState(total * ratio, total);
      assert.equal(state.stage, stage);
      assert.ok(Math.abs(state.hp - hp) < 1e-10);
      assert.ok(Math.abs(state.progress - Math.max(0, Math.min(1, ratio))) < 1e-10);
    }
  }
});

test('循環遇敵可直接依時間恢復，魔王普攻不會讓魔王提前消失', () => {
  const first = encounter('forest', 1.2, 40);
  assert.equal(first.hitAge, 0);
  assert.equal(encounter('forest', 3, 40).defeat, 1);
  assert.equal(encounter('forest', 3.5, 40).cycle, 1);
  assert.equal(encounter('mountain', 14, 40).cycle, 0);
  assert.equal(encounter('mountain', 26, 40).cycle, 3);
  assert.equal(encounter('boss', 39.99, 40).defeat, 0);
  assert.deepEqual(encounter('forest', 1.2, 40), first);
});

test('精靈格線套用圖片尺寸、腳底錨點和局部裁切，越界時使用備援', async () => {
  const config = JSON.parse(await readFile(new URL('../public/expedition/spriteConfig.json', import.meta.url)));
  const dimensions = { rogues: [224, 224], monsters: [384, 416] };
  for (const pose of [config.hero, ...config.forest, ...config.mountain, config.boss]) {
    const rect = spriteRect(pose, config.sheets[pose.sheet], ...dimensions[pose.sheet]);
    assert.ok(rect);
    assert.ok(pose.foot[0] <= rect.sw && pose.foot[1] <= rect.sh);
  }
  const sheet = { columns: 3, rows: 2 };
  const pose = { col: 1, row: 1 };
  assert.deepEqual(spriteRect(pose, sheet, 90, 50), { sx: 30, sy: 25, sw: 30, sh: 25 });
  assert.deepEqual(spriteRect({ ...pose, crop: [2, 3, 15, 18] }, sheet, 90, 50),
    { sx: 32, sy: 28, sw: 15, sh: 18 });
  assert.equal(spriteRect({ ...pose, row: 2 }, sheet, 90, 50), null);
  assert.equal(spriteRect({ ...pose, crop: [0, 4, 30, 25] }, sheet, 90, 50), null);
});
