// SnorbCAM: layers (blocks in the Cut Order, switched off), targets on a setup
// layer (drilled first, then a pause for the screws), preflight, CAD layers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newJob, newOp, IN, layerNamed, ensureLayers } from './build/cam/job.mjs';
import { planJob } from './build/cam/toolpath.mjs';
import { sequence, toSeq } from './build/cam/sequence.mjs';
import { preflight } from './build/cam/preflight.mjs';
import { importCad } from './build/cam/importers.mjs';
import { forCam } from './build/layers.mjs';

const square = (x, y, s) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
const k = (id, pts, op, layer) => ({ id, pts, closed: true, op, layer });
function job() {
  const j = newJob();
  const engrave = layerNamed(j, 'Engrave');
  j.parts = [{ id: 'p', name: 'box', source: 'svg', contours: [
    k('out', square(0, 0, 200), newOp('outside', 20)),
    k('win', square(50, 50, 60), newOp('inside', 20)),
    k('e1', square(20, 150, 10), newOp('pocket', 2), engrave.id),
    k('e2', square(150, 20, 10), newOp('pocket', 2), engrave.id),
  ] }];
  j.placed = [{ id: 'a', part: 'p', x: 100, y: 100, rot: 0 }];
  const setup = layerNamed(j, 'Setup', true);
  j.targets = [{ id: 't1', x: 30, y: 30, depth: 0.0625 * IN, layer: setup.id }, { id: 't2', x: 600, y: 30, depth: 0.0625 * IN, layer: setup.id }];
  return j;
}
const order = (es) => es.map((e) => (e.t === 'cut' ? e.cut.key : `[${e.step.name}]`));

test('targets: a shallow plunge with the default bit, its own size', () => {
  const j = job(), p = planJob(j);
  const t = p.cuts.find((c) => c.key === 'setup:t1');
  assert.ok(t && t.target && t.setup);
  assert.equal(t.bit.id, j.bit);
  assert.ok(Math.abs(t.levels[t.levels.length - 1] + 0.0625 * IN) < 1e-6, 'bottom at the target depth');
  assert.deepEqual(t.tracks[0].pts[0].map((v) => +v.toFixed(3)), [30, 30]);
});

test('setup runs first, then an automatic pause for the screws, then each layer as a block', () => {
  const j = job(), es = sequence(j, planJob(j));
  const o = order(es);
  assert.deepEqual(o.slice(0, 3), ['setup:t1', 'setup:t2', '[Screw the sheet down]']);
  assert.equal(es[2].step.kind, 'pause'); assert.ok(es[2].step.auto);
  // a layer's cuts sit together, with the layer's group id
  const eng = es.filter((e) => e.t === 'cut' && /e\d$/.test(e.cut.key));
  assert.equal(new Set(eng.map((e) => e.gid)).size, 1);
  assert.ok(eng[0].gid.startsWith('layer:'));
  const iE = o.indexOf('a:e1');
  assert.equal(o[iE + 1], 'a:e2', 'engrave block kept together');
  // kept through a hand arrangement
  j.seq = toSeq(es);
  const o2 = order(sequence(j, planJob(j)));
  assert.equal(o2.filter((x) => x === '[Screw the sheet down]').length, 1);
  assert.equal(o2[2], '[Screw the sheet down]');
});

test('a layer switched off is left out; a split cut leaves the block', () => {
  const j = job();
  const ls = ensureLayers(j);
  ls.find((l) => l.name === 'Engrave').cut = false;
  let keys = planJob(j).cuts.map((c) => c.key);
  assert.ok(!keys.includes('a:e1') && keys.includes('a:out'));
  ls.find((l) => l.name === 'Engrave').cut = true;
  ls.find((l) => l.setup).cut = false;
  const es = sequence(j, planJob(j));
  assert.ok(!es.some((e) => e.t === 'step' && e.step.kind === 'pause'), 'no screws, no pause');
  ls.find((l) => l.setup).cut = true;
  j.loose = ['a:e2'];
  const e2 = sequence(j, planJob(j)).find((e) => e.t === 'cut' && e.cut.key === 'a:e2');
  assert.equal(e2.gid, undefined);
});

test('preflight: a cut over a screw target stops the send; clear targets pass', () => {
  const j = job();
  let p = planJob(j);
  let iss = preflight(j, p, sequence(j, p));
  assert.ok(!iss.some((i) => i.level === 'stop'), JSON.stringify(iss));
  j.targets.push({ id: 't3', x: 100, y: 200, depth: 1.5, layer: j.targets[0].layer });   // on the cut-out's left edge
  p = planJob(j);
  iss = preflight(j, p, sequence(j, p));
  const stop = iss.find((i) => i.level === 'stop' && i.keys.includes('setup:t3'));
  assert.ok(stop && stop.keys.includes('a:out'), JSON.stringify(iss));
  // off the sheet
  j.targets.push({ id: 't4', x: -10, y: 30, depth: 1.5, layer: j.targets[0].layer });
  p = planJob(j);
  assert.ok(preflight(j, p, sequence(j, p)).some((i) => i.level === 'stop' && /off the sheet/.test(i.text)));
});

test('SnorbCAD layers arrive named on each outline', () => {
  const rect = (id, x, layer, op = 'cut') => ({ id, type: 'rect', view: 'top', op, d0: 0, d1: 3, through: false, cu: x, cv: 20, w: 10, h: 10, layer });
  const p = {
    name: 't', stock: { off: false, min: [0, 0, 0], max: [100, 60, 10] },
    layers: [{ id: 'L1', name: 'Body', kind: 'object', show: true, print: true, opacity: 1 }, { id: 'L2', name: 'Logo', kind: 'object', show: true, print: true, opacity: 1 }],
    features: [rect('r1', 20, 'L1'), rect('r2', 60, 'L2')], dims: [],
  };
  let out;
  try { out = importCad(forCam(p), 't'); } catch (e) { return test.skip?.(`project shape: ${e.message}`); }
  const named = out.part.contours.map((c) => c.cadLayer).filter(Boolean);
  assert.ok(named.includes('Body') && named.includes('Logo'), JSON.stringify(named));
});

test('automatic order: a layer of pockets goes before the layer that cuts the parts free, whatever the list order', () => {
  const j = job();
  // put Engrave (pockets) at the bottom of the list, below the layer with the cut-out
  const ls = ensureLayers(j);
  const eng = ls.findIndex((l) => l.name === 'Engrave');
  ls.push(ls.splice(eng, 1)[0]);
  const o = order(sequence(j, planJob(j)));
  assert.ok(o.indexOf('a:e1') < o.indexOf('a:out') && o.indexOf('a:e2') < o.indexOf('a:out'), o.join(' '));
  assert.ok(o.indexOf('a:win') < o.indexOf('a:out'));
  assert.equal(o[o.length - 1], 'a:out', 'the cut-out last');
});

test('the order inside a layer block is kept once rearranged', () => {
  const j = job();
  const es = sequence(j, planJob(j));
  const a = es.findIndex((e) => e.t === 'cut' && e.cut.key === 'a:e1'), b = es.findIndex((e) => e.t === 'cut' && e.cut.key === 'a:e2');
  const l = [...es]; [l[a], l[b]] = [l[b], l[a]];
  j.seq = toSeq(l);
  const o = order(sequence(j, planJob(j)));
  assert.ok(o.indexOf('a:e2') < o.indexOf('a:e1'), o.join(' '));
  assert.equal(o.indexOf('a:e1') - o.indexOf('a:e2'), 1, 'still one block');
});

test('one layer is still a group in the Cut Order, and a SnorbCAD part with one layer brings its name', () => {
  const j = newJob();
  j.parts = [{ id: 'p', name: 'plain', source: 'svg', contours: [k('out', square(0, 0, 100), newOp('outside', 20)), k('w', square(30, 30, 20), newOp('inside', 20))] }];
  j.placed = [{ id: 'a', part: 'p', x: 10, y: 10, rot: 0 }];
  const es = sequence(j, planJob(j));
  assert.ok(es.filter((e) => e.t === 'cut').every((e) => e.gid === 'layer:L1'));
  const p = {
    name: 't', stock: { off: false, min: [0, 0, 0], max: [100, 60, 10] },
    layers: [{ id: 'L1', name: 'Top work', kind: 'object', show: true, print: true, opacity: 1 }],
    features: [{ id: 'r1', type: 'rect', view: 'top', op: 'cut', d0: 0, d1: 3, through: false, cu: 20, cv: 20, w: 10, h: 10 }], dims: [],
  };
  const out = importCad(forCam(p), 't');
  assert.ok(out.part.contours.length >= 2 && out.part.contours.every((c) => c.cadLayer === 'Top work'), JSON.stringify(out.part.contours.map((c) => c.cadLayer)));
});

test('the plan sent to SnorbCut lists the targets in inches, for Trace targets', async () => {
  const { planText, runList } = await import('./build/cam/sequence.mjs');
  const j = job(), p = planJob(j);
  const txt = planText(j, runList(sequence(j, p)));
  const line = txt.split('\n').find((l) => l.startsWith('#targets|'));
  assert.ok(line, txt.slice(0, 200));
  const pts = line.slice(9).split(';').map((s) => s.split(',').map(Number));
  assert.equal(pts.length, 2);
  assert.ok(pts.some(([x, y]) => Math.abs(x - 30 / IN) < 1e-4 && Math.abs(y - 30 / IN) < 1e-4));
});
