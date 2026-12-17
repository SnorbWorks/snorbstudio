// Copy in one view, paste in another: the whole copy turns as one solid.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
const { State, featureItem } = await import('./build/state.mjs');
const { viewTurn, turnFeature } = await import('./build/model.mjs');

const base = { w: 0, h: 0, r: 0, corner: 0, op: 'add', through: false };
function fresh() {
  mem.clear();
  const st = new State();
  st.p.stock = { min: [-10, -10, 0], max: [10, 10, 20] };
  st.p.views = ['top', 'front', 'right'];
  return st;
}
const box = (st, ids) => {
  const bs = ids.map((id) => featureItem(st.p.features.find((f) => f.id === id), st.p).extents());
  return [0, 1, 2].map((i) => [Math.min(...bs.map((b) => b[0][i])), Math.max(...bs.map((b) => b[1][i]))]);
};
const size = (b) => b.map(([lo, hi]) => +(hi - lo).toFixed(6));

test('a post copied in Top and pasted in Front lies down, round end facing you', () => {
  const st = fresh();
  st.p.features.push({ ...base, id: 'post', type: 'circle', view: 'top', cu: 0, cv: 0, r: 3, d0: 20, d1: 50 });
  st.select(['post']); st.activeView = 'top';
  assert.ok(st.copy());
  st.activeView = 'front';
  assert.equal(st.paste('front'), 1);
  const copy = st.p.features[1];
  assert.equal(copy.view, 'front');
  assert.equal(copy.type, 'circle');
  assert.deepEqual(size(box(st, [copy.id])), [6, 30, 6]);     // 30 long, now along Y (toward the front)
  // stands out of the front face the way it stood out of the top
  const b = box(st, [copy.id]);
  assert.ok(Math.abs(b[1][1] - -10) < 1e-6 && Math.abs(b[1][0] - -40) < 1e-6, JSON.stringify(b));
});

test('a two-view object turns as one: its cross hole goes with it', () => {
  const st = fresh();
  st.p.features.push(
    { ...base, id: 'bar', type: 'rect', view: 'top', cu: 0, cv: 0, w: 40, h: 8, d0: 20, d1: 30, group: 'g' },
    { ...base, id: 'hole', type: 'circle', view: 'front', cu: 15, cv: 25, r: 2, d0: 4, d1: -4, op: 'cut', group: 'g' },
  );
  st.select(['bar', 'hole']); st.activeView = 'top';
  st.copy();
  st.activeView = 'front';
  assert.equal(st.paste('front'), 2);
  const [bar, hole] = st.p.features.slice(2);
  assert.equal(bar.view, 'front');                 // its outline now faces the front
  assert.equal(hole.view, 'bottom');               // the hole drawn from the front now runs up and down
  assert.deepEqual(size(box(st, [bar.id])), [40, 10, 8]);
  // the hole still sits 15 along the bar from its middle, through its thickness
  const bb = box(st, [bar.id]), hb = box(st, [hole.id]);
  const mid = (r) => (r[0] + r[1]) / 2;
  assert.ok(Math.abs(mid(hb[0]) - (mid(bb[0]) + 15)) < 1e-6, JSON.stringify([hb, bb]));
  assert.ok(Math.abs(mid(hb[1]) - mid(bb[1])) < 1e-6, JSON.stringify([hb, bb]));
  assert.equal(bar.group, hole.group);
  assert.notEqual(bar.group, 'g');
});

test('turning keeps a rectangle the same solid (every quarter turn, every view)', () => {
  const views = ['top', 'front', 'right', 'left', 'back', 'bottom'];
  for (const a of views) for (const b of views) {
    const f = { ...base, id: 'r', type: 'rect', view: a, cu: 3, cv: 7, w: 10, h: 4, d0: 2, d1: -5, corners: [1, 0, 0, 0] };
    const st = fresh();
    const before = featureItem(f, st.p).extents();
    const R = viewTurn(a, b);
    const g = JSON.parse(JSON.stringify(f));
    turnFeature(g, R);
    const after = featureItem(g, st.p).extents();
    const c = [R(before[0]), R(before[1])];
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(Math.min(c[0][i], c[1][i]) - after[0][i]) < 1e-6, `${a}→${b} axis ${i}`);
      assert.ok(Math.abs(Math.max(c[0][i], c[1][i]) - after[1][i]) < 1e-6, `${a}→${b} axis ${i}`);
    }
  }
});

test('pasting in the same view still steps down and right', () => {
  const st = fresh();
  st.p.features.push({ ...base, id: 'c', type: 'circle', view: 'top', cu: 0, cv: 0, r: 3, d0: 20, d1: 10 });
  st.select(['c']); st.activeView = 'top';
  st.copy(); st.paste('top');
  const g = st.p.features[1];
  assert.equal(g.view, 'top');
  assert.deepEqual([g.cu, g.cv, g.d0, g.d1], [5, -5, 20, 10]);
});
