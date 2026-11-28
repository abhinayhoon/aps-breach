import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { transformWithOxc } from 'vite';

// Compile in memory so the same tests run on every supported Node 22+ version.
const source = await readFile(new URL('../src/senses.ts', import.meta.url), 'utf8');
const { code: runtime } = await transformWithOxc(source, 'senses.ts');
const { HandInterpreter } = await import('data:text/javascript;base64,' + Buffer.from(runtime).toString('base64'));

function hand(pose, x = 0.5) {
  const points = Array.from({ length: 21 }, () => ({ x, y: 0.57 }));
  points[0].y = 0.76;
  for (const [i, finger] of [5, 9, 13, 17].entries()) {
    points[finger] = { x: x - 0.075 + 0.05 * i, y: 0.59 };
    points[finger + 1] = { x: points[finger].x, y: 0.48 };
    points[finger + 3] = { x: points[finger].x, y: pose === 'fist' ? 0.57 : 0.37 };
  }
  points[4] = pose === 'pinch' ? { ...points[8] } : { x: x - 0.19, y: 0.55 };
  return points;
}
function instrument() {
  const log = [];
  const callback = name => (...args) => log.push({ name, args });
  const model = new HandInterpreter(Object.fromEntries(['status', 'grab', 'move', 'release', 'fragment', 'hover', 'flick'].map(k => [k, callback(k)])));
  let time = 0;
  const sample = (poses, count) => {
    for (let i = 0; i < count; i++) { model.sample(poses, time, 1); time += 50; }
  };
  const entries = name => log.filter(e => e.name === name);
  return { sample, entries };
}
test('calibration, pinch hysteresis, two-hand separation, and loss recovery', () => {
  const { sample, entries } = instrument();
  sample([hand('pinch')], 18);
  assert.equal(entries('grab').length, 0);
  sample([hand('open')], 9);
  sample([hand('pinch')], 1);
  sample([hand('open')], 4);
  assert.equal(entries('grab').length, 0);
  sample([hand('pinch')], 4);
  assert.equal(entries('grab').length, 1);
  sample([hand('pinch'), hand('pinch', 0.7)], 5);
  sample([hand('pinch', 0.94), hand('pinch')], 6);
  assert.ok(entries('move').at(-1).args[2] > 0.5);
  sample([], 5);
  assert.deepEqual(entries('release').at(-1).args, [0, 0]);
  sample([hand('pinch')], 4);
  assert.equal(entries('grab').length, 2);
});
test('throw velocity survives deliberate release and two fists trigger once per hold', () => {
  const { sample, entries } = instrument();
  sample([hand('open')], 9);
  sample([hand('pinch')], 4);
  sample([hand('pinch', 0.39)], 2);
  sample([hand('open', 0.39)], 4);
  assert.ok(entries('release')[0].args[0] > 0.2);
  sample([hand('fist', 0.35), hand('fist', 0.7)], 8);
  sample([], 1);
  assert.equal(entries('fragment').length, 0);
  sample([hand('fist', 0.35), hand('fist', 0.7)], 50);
  assert.equal(entries('fragment').length, 1);
  sample([hand('open')], 4);
  sample([hand('fist', 0.35), hand('fist', 0.7)], 24);
  assert.equal(entries('fragment').length, 2);
});
test('open palm tracks hover and flicks toward an edge without pinching', () => {
  const { sample, entries } = instrument();
  sample([hand('open', 0.5)], 6);
  sample([hand('open', 0.42)], 1);
  sample([hand('open', 0.30)], 1);
  sample([hand('open', 0.16)], 1);
  assert.ok(entries('hover').length >= 1);
  assert.ok(entries('flick').length >= 1);
  assert.ok(entries('flick')[0].args[0] > 1.25);
});
test('one-hand pinch-move-flick preserves wrist momentum for both left and right hands', () => {
  for (const dir of [1, -1]) {
    const { sample, entries } = instrument();
    sample([hand('open', 0.5)], 5);
    sample([hand('pinch', 0.5)], 3);
    sample([hand('pinch', 0.5 - dir * 0.08)], 1);
    sample([hand('pinch', 0.5 - dir * 0.19)], 1);
    sample([hand('open', 0.5 - dir * 0.19)], 3);
    const rel = entries('release').at(-1);
    assert.ok(rel, 'Expected release event');
    assert.ok(rel.args[0] * dir > 1.0, `Expected directional flick velocity toward ${dir}, got ${rel.args[0]}`);
  }
});
