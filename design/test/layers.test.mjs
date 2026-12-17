// Layers: what shows, what prints, where new shapes go, pictures kept out of undo.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
const { State } = await import('./build/state.mjs');
const { forView, forPrint, forSave, ensureLayers } = await import('./build/layers.mjs');

const shape = (id, extra = {}) => ({ id, type: 'rect', view: 'top', cu: 0, cv: 0, w: 4, h: 4, r: 0, corner: 0, d0: 20, d1: 25, op: 'add', through: false, ...extra });
function fresh() {
  mem.clear();
  const st = new State();
  st.p.stock = { min: [-10, -10, 0], max: [10, 10, 20] };
  return st;
}

test('no layers: everything shows and prints, nothing stamped', () => {
  const st = fresh();
  st.change((p) => { p.features.push(shape('a')); });
  assert.equal(st.p.features[0].layer, undefined);
  assert.equal(forView(st.p).features.length, 1);
  assert.equal(forPrint(st.p).features.length, 1);
});

test('hidden layers leave the view; non-printing ones leave the print', () => {
  const st = fresh();
  st.change((p) => {
    const ls = ensureLayers(p);
    ls.push({ id: 'b', name: 'Layer 2', kind: 'object', show: false, print: true, opacity: 1 });
    ls.push({ id: 'c', name: 'Layer 3', kind: 'object', show: true, print: false, opacity: 1 });
    ls.push({ id: 's', name: 'Sketch 1', kind: 'sketch', show: true, opacity: 0.5, images: { top: { img: 'k1', cu: 0, cv: 0, w: 10, h: 10 } } });
    p.features.push(shape('a'), shape('b1', { layer: 'b' }), shape('c1', { layer: 'c' }));
    p.dims = [{ id: 'd', target: 'b1', view: 'top', axis: 'u', off: 5 }];
  });
  assert.deepEqual(forView(st.p).features.map((f) => f.id), ['a', 'c1']);
  assert.deepEqual(forView(st.p).dims, []);
  assert.deepEqual(forPrint(st.p).features.map((f) => f.id), ['a', 'b1']);
  assert.equal(forPrint(st.p).layers, undefined);
});

test('new shapes go on the drawing layer; pasted ones too, a duplicate stays put', () => {
  const st = fresh();
  st.change((p) => { ensureLayers(p).push({ id: 'b', name: 'Layer 2', kind: 'object', show: true, opacity: 1 }); p.layer = 'b'; });
  st.change((p) => { p.features.push(shape('n')); });
  assert.equal(st.feature('n').layer, 'b');
  st.change((p) => { p.features.push(shape('o', { layer: 'layer1' })); });
  assert.equal(st.feature('o').layer, 'layer1');      // put on a layer on purpose: stays there
  st.select(['o']); st.activeView = 'top';
  st.duplicate('top');
  assert.equal(st.p.features.at(-1).layer, 'layer1');
  st.select(['o']); st.copy(); st.paste('top');
  assert.equal(st.p.features.at(-1).layer, 'b');
});

test('pictures stay out of undo and the autosave, and survive undo', () => {
  const st = fresh();
  st.p.images = { k1: 'data:image/png;base64,AAAA' };
  st.change((p) => { ensureLayers(p).push({ id: 's', name: 'Sketch 1', kind: 'sketch', show: true, opacity: 0.5, images: { top: { img: 'k1', cu: 0, cv: 0, w: 10, h: 10 } } }); });
  assert.ok(!mem.get('studio.design.project').includes('base64'));
  st.change((p) => { p.features.push(shape('x')); });
  st.undo();
  assert.equal(st.p.images.k1, 'data:image/png;base64,AAAA');
  st.p.images.old = 'data:image/png;base64,BBBB';
  assert.deepEqual(Object.keys(forSave(st.p).images), ['k1']);   // only the pictures in use are saved
});

test('drawing on a hidden layer shows it again', () => {
  const st = fresh();
  st.change((p) => { ensureLayers(p).push({ id: 'b', name: 'Layer 2', kind: 'object', show: false, opacity: 1 }); p.layer = 'b'; });
  st.change((p) => { p.features.push(shape('n')); });
  assert.equal(st.p.layers.find((l) => l.id === 'b').show, true);
});
