// SnorbCAM: a file brought in as one part splits into its pieces, each staying where it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newJob, newOp, pieces, splitPlaced, placer } from './build/cam/job.mjs';

const sq = (x, y, s) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
const C = (id, pts, closed = true, kind = 'outside') => ({ id, pts, closed, op: newOp(kind, 18) });
function job(rot = 0) {
  const j = newJob();
  j.parts = [{ id: 'p', name: 'Shelf', source: 'svg', contours: [
    C('a', sq(0, 0, 100)), C('ah', sq(20, 20, 60), true, 'inside'), C('isl', sq(40, 40, 20)),   // a frame, with a little piece in its hole
    C('b', sq(200, 0, 50)), C('bl', [[210, 10], [240, 40]], false, 'on'),                        // a square with a line on it
    C('free', [[300, 0], [350, 50]], false, 'on'),                                              // a line on its own
  ] }];
  j.placed = [{ id: 'pl', part: 'p', x: 25, y: 30, rot }];
  j.seq = [{ cut: 'pl:ah' }, { step: { id: 's', kind: 'pause', name: 'Pause' } }, { cut: 'pl:a' }];
  j.groups = [{ id: 'g', name: 'G', cuts: ['pl:bl', 'pl:b'] }];
  j.loose = ['pl:free'];
  return j;
}
const where = (j) => {
  const out = {};
  for (const pl of j.placed) { const part = j.parts.find((p) => p.id === pl.part), T = placer(part, pl); for (const c of part.contours) out[c.id] = c.pts.map(T).map(([x, y]) => [+x.toFixed(6), +y.toFixed(6)]); }
  return out;
};

test('pieces: a frame with its hole, the island in the hole, a square with its line, a loose line', () => {
  const ids = (j) => pieces(j.parts[0].contours).map((g) => g.map((i) => j.parts[0].contours[i].id));
  assert.deepEqual(ids(job()), [['a', 'ah'], ['isl'], ['b', 'bl'], ['free']]);
});

for (const rot of [0, 90, 270]) test(`split keeps every outline exactly where it was (turned ${rot}°)`, () => {
  const j = job(rot), before = where(j);
  const made = splitPlaced(j, 'pl');
  assert.equal(made.length, 4);
  assert.equal(j.placed.length, 4);
  assert.ok(!j.parts.some((p) => p.id === 'p'), 'the old part is gone');
  assert.deepEqual(where(j), before);
  const plOf = (cid) => j.placed.find((q) => j.parts.find((p) => p.id === q.part).contours.some((c) => c.id === cid)).id;
  assert.deepEqual(j.seq.map((s) => s.cut || s.step.id), [`${plOf('ah')}:ah`, 's', `${plOf('a')}:a`]);
  assert.deepEqual(j.groups[0].cuts, [`${plOf('bl')}:bl`, `${plOf('b')}:b`]);
  assert.deepEqual(j.loose, [`${plOf('free')}:free`]);
});

test('one piece: nothing changes; copies of the part elsewhere keep it', () => {
  const j = newJob();
  j.parts = [{ id: 'p', name: 'Box', source: 'svg', contours: [C('a', sq(0, 0, 50)), C('h', sq(10, 10, 5), true, 'inside')] }];
  j.placed = [{ id: 'x', part: 'p', x: 0, y: 0, rot: 0 }];
  assert.deepEqual(splitPlaced(j, 'x'), []);
  const k = job(); k.placed.push({ id: 'copy', part: 'p', x: 500, y: 500, rot: 0 });
  splitPlaced(k, 'pl');
  assert.ok(k.parts.some((p) => p.id === 'p') && k.placed.some((q) => q.id === 'copy'));
});

test('a through cut inside a pocket stays with its piece (a SnorbCAD part)', () => {
  const j = newJob();
  j.parts = [{ id: 'p', name: 'Panel', source: 'cad', contours: [
    C('body', sq(0, 0, 200)), C('pk', sq(20, 20, 80), true, 'pocket'), C('thru', sq(40, 40, 20), true, 'inside'),
    C('ring1', sq(120, 20, 60), true, 'inside'), C('ring2', sq(130, 30, 40), true, 'inside'),
    C('body2', sq(300, 0, 50)),
  ] }];
  j.placed = [{ id: 'pl', part: 'p', x: 0, y: 0, rot: 0 }];
  const ids = pieces(j.parts[0].contours).map((g) => g.map((i) => j.parts[0].contours[i].id));
  assert.deepEqual(ids, [['body', 'pk', 'thru', 'ring1', 'ring2'], ['body2']]);
});
