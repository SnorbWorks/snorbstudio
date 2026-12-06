// Align and distribute: the sums behind the buttons.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distributeDeltas, alignDelta } from './build/arrange.mjs';

const apply = (spans, d) => spans.map((s, i) => [s[0] + d[i], s[1] + d[i]]);
const close = (a, b) => a.flat().forEach((v, i) => assert.ok(Math.abs(v - b.flat()[i]) < 1e-9, `${a} vs ${b}`));

test('centres evenly: outermost stay, middle ones spread (any order given)', () => {
  const s = [[90, 110], [0, 10], [20, 40]];          // centres 100, 5, 30
  close(apply(s, distributeDeltas(s, 'centre')), [[90, 110], [0, 10], [42.5, 62.5]]);
});

test('gaps evenly: equal space between different widths', () => {
  const s = [[0, 10], [12, 42], [100, 110]];         // widths 10, 30, 10; room 110 - 50 = 60 → gap 30
  close(apply(s, distributeDeltas(s, 'gap')), [[0, 10], [40, 70], [100, 110]]);
});

test('set centre spacing works with two, lowest stays put', () => {
  const s = [[50, 60], [0, 10]];
  close(apply(s, distributeDeltas(s, 'centre', 25.4)), [[25.4, 35.4], [0, 10]]);
});

test('set gap: each one starts that far after the last ends', () => {
  const s = [[0, 10], [11, 31], [33, 38]];
  close(apply(s, distributeDeltas(s, 'gap', 5)), [[0, 10], [15, 35], [40, 45]]);
});

test('evenly needs three; nothing moves with fewer', () => {
  assert.deepEqual(distributeDeltas([[0, 1], [5, 6]], 'centre'), [0, 0]);
  assert.deepEqual(distributeDeltas([[0, 1]], 'gap', 3), [0]);
});

test('align deltas', () => {
  assert.equal(alignDelta([5, 15], 'left', 0, 100), -5);
  assert.equal(alignDelta([5, 15], 'right', 0, 100), 85);
  assert.equal(alignDelta([5, 15], 'hcenter', 0, 100), 40);
  assert.equal(alignDelta([5, 15], 'top', 0, 100), 85);
});
