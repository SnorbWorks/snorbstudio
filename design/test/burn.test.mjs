// SnorbBurn: the design on the bed, the engraver's own coordinates, and the G-code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shownEngravers, DEFAULT_MACHINE, GUIDE, expand, instanceObjs, layerOf, mainLayer, templateBox, templatesIn, box, buildJob, clock, corners, dots, fits, fromMachine, fromOutlines, hit, newDesign, newLayer, outlines, place, readDesign, refPoint, spread, toMachine, unitsOf, unplace } from './build/burn/model.mjs';

const M = { ...DEFAULT_MACHINE, name: 'Test', width: 300, height: 200, maxS: 1000, maxFeed: 6000 };
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);
const obj = (o) => ({ id: 'a', kind: 'rect', x: 50, y: 40, w: 20, h: 10, rot: 0, layer: 'L', ...o });
const words = (line) => Object.fromEntries([...line.matchAll(/([A-Z])(-?[\d.]+)/g)].map((m) => [m[1], +m[2]]));

test('the zero corner: a point drawn on the bed becomes the engraver\'s own numbers', () => {
  // drawn: x right, y down from the rear-left corner. Bed 300 x 200.
  assert.deepEqual(toMachine({ ...M, origin: 'front-left' }, [10, 30]), [10, 170]);
  assert.deepEqual(toMachine({ ...M, origin: 'rear-left' }, [10, 30]), [10, 30]);
  assert.deepEqual(toMachine({ ...M, origin: 'front-right' }, [10, 30]), [290, 170]);
  assert.deepEqual(toMachine({ ...M, origin: 'rear-right' }, [10, 30]), [290, 30]);
  for (const origin of ['front-left', 'front-right', 'rear-left', 'rear-right']) {
    assert.deepEqual(fromMachine({ ...M, origin }, toMachine({ ...M, origin }, [12.5, 77])), [12.5, 77]);
  }
});

test('turning: corners, box and hit test follow the angle', () => {
  const o = obj({ rot: 90 });
  const c = corners(o);
  near(c[0][0], 55); near(c[0][1], 30);            // the top-left corner swings to the top-right
  const b = box(o);
  near(b[0], 45); near(b[1], 30); near(b[2], 55); near(b[3], 50);
  assert.ok(hit(o, [50, 49]));                      // inside the turned shape
  assert.ok(!hit(obj({}), [50, 49]));               // outside the same shape unturned
  const p = place(o, 3, -2), back = unplace(o, p);
  near(back[0], 3); near(back[1], -2);
});

test('outlines: rectangle, rounded rectangle, ellipse, polygon, imported paths', () => {
  const r = outlines(obj({}))[0];
  assert.deepEqual(r.pts, [[40, 35], [60, 35], [60, 45], [40, 45]]);
  assert.ok(r.closed);
  const rr = outlines(obj({ radius: 3 }))[0].pts;
  assert.ok(rr.length > 12);
  for (const [x, y] of rr) assert.ok(x >= 40 - 1e-9 && x <= 60 + 1e-9 && y >= 35 - 1e-9 && y <= 45 + 1e-9);
  const e = outlines(obj({ kind: 'ellipse' }))[0].pts;
  for (const [x, y] of e) near(((x - 50) / 10) ** 2 + ((y - 40) / 5) ** 2, 1, 1e-9);
  assert.equal(outlines(obj({ kind: 'polygon', sides: 5 }))[0].pts.length, 5);
  // an imported drawing keeps its place and shape through the 0..1 box
  const tri = [{ closed: true, pts: [[100, 100], [140, 100], [120, 160]] }];
  const o = fromOutlines('svg', tri, 'L');
  assert.equal(o.w, 40); assert.equal(o.h, 60); assert.equal(o.x, 120); assert.equal(o.y, 130);
  const back = outlines(o)[0].pts;
  tri[0].pts.forEach(([x, y], i) => { near(back[i][0], x); near(back[i][1], y); });
  assert.deepEqual(outlines(obj({ kind: 'text', text: 'hi' })), []);   // text is scanned, not traced
});

test('line work: rapid there, burn round, close the shape, power and speed from the layer', () => {
  const l = { ...newLayer(0), id: 'L', power: 50, speed: 600, passes: 1 };
  const job = buildJob([{ layer: l, lines: outlines(obj({})) }], M, 'plate');
  const g = job.gcode.split('\n').filter((x) => x && !x.startsWith(';'));
  assert.deepEqual(g.slice(0, 3), ['G21', 'G90', 'M4 S0']);
  assert.equal(g[g.length - 1], 'M5');
  assert.equal(g[3], 'G0 X40 Y165');                       // front-left zero: y is counted up from the front
  assert.equal(g[4], 'G1 X60 Y165 S500 F600');             // 50% of S1000
  assert.equal(g[5], 'G1 X60 Y155 S500');                  // the speed is only said once
  assert.equal(g[7], 'G1 X40 Y165 S500');                  // back to the start: closed
  near(job.burnMm, 60);
  assert.deepEqual(job.box, [40, 155, 60, 165]);
  near(job.seconds, Math.hypot(40, 165) / 6000 * 60 + 60 / 600 * 60, 1e-6);
  // every line is something the bridge lets through
  for (const line of g) assert.match(line, /^[GMXYSF0-9.\- ]+$/);
});

test('passes repeat a shape; a layer that is off burns nothing; speed is capped at the engraver\'s top', () => {
  const l = { ...newLayer(0), id: 'L', power: 100, speed: 99999, passes: 3 };
  const job = buildJob([{ layer: l, lines: outlines(obj({})) }], M);
  near(job.burnMm, 180);
  assert.ok(job.gcode.includes('F6000') && !job.gcode.includes('F99999'));
  const off = buildJob([{ layer: { ...l, on: false }, lines: outlines(obj({})) }], M);
  assert.equal(off.lines, 0); assert.equal(off.box, null);
});

test('open lines start from the nearer end', () => {
  const l = { ...newLayer(0), id: 'L' };
  const far = { closed: false, pts: [[200, 190], [10, 190]] };   // its second point is near the front-left zero
  const g = buildJob([{ layer: l, lines: [far] }], M).gcode.split('\n');
  assert.equal(g.find((x) => x.startsWith('G0')), 'G0 X10 Y10');
});

test('scanning: runs of dark pixels, back and forth, rapid across wide gaps, power follows the darkness', () => {
  const l = { ...newLayer(0, 'fill'), id: 'L', power: 100, speed: 3000, interval: 1 };
  // 3 rows x 100 px of 1 mm, at x 10..110, y 20..23 (drawn). Row 0: two blocks far apart. Row 1: empty. Row 2: half power block.
  const data = new Uint8Array(300);
  for (let i = 5; i < 15; i++) data[i] = 255;
  for (let i = 85; i < 95; i++) data[i] = 255;
  for (let i = 40; i < 60; i++) data[200 + i] = 128;
  const job = buildJob([{ layer: l, raster: { x0: 10, y0: 20, px: 1, w: 100, h: 3, data } }], M);
  const g = job.gcode.split('\n').filter((x) => /^G[01] /.test(x)).map(words);
  // row 0 at drawn y 20.5 -> machine y 179.5, left to right
  assert.deepEqual(g[0], { G: 0, X: 15, Y: 179.5 });
  assert.deepEqual(g[1], { G: 1, X: 25, Y: 179.5, S: 1000, F: 3000 });
  assert.deepEqual(g[2], { G: 0, X: 95, Y: 179.5 });        // 70 mm of nothing: crossed with a rapid
  assert.deepEqual(g[3], { G: 1, X: 105, Y: 179.5, S: 1000 });
  // row 1 is empty and skipped; row 2 (y 22.5 -> 177.5) runs the other way, at half power
  assert.deepEqual(g[4], { G: 0, X: 70, Y: 177.5 });
  assert.deepEqual(g[5], { G: 1, X: 50, Y: 177.5, S: 502 });
  assert.equal(g.length, 6);
  near(job.burnMm, 40);
});

test('scanning: a short gap is crossed dark, without lifting into a rapid', () => {
  const l = { ...newLayer(0, 'fill'), id: 'L', power: 100, interval: 1 };
  const data = new Uint8Array(20); data.fill(255, 2, 6); data.fill(255, 8, 12);
  const g = buildJob([{ layer: l, raster: { x0: 0, y0: 0, px: 1, w: 20, h: 1, data } }], M).gcode.split('\n').filter((x) => /^G[01] /.test(x)).map(words);
  assert.equal(g.length, 4);
  assert.equal(g[2].G, 1); assert.equal(g[2].S, 0); assert.equal(g[2].X, 8);
});

test('dots: every pixel ends black or white and the average grey is kept', () => {
  const w = 40, h = 40, src = new Uint8Array(w * h).fill(64);
  const d = dots(src, w, h);
  assert.ok(d.every((v) => v === 0 || v === 255));
  const avg = d.reduce((a, b) => a + b, 0) / d.length;
  assert.ok(Math.abs(avg - 64) < 4, `average ${avg}`);
});

test('fits: says when something reaches past the bed, ignores layers that are off', () => {
  const d = newDesign('t'); const L = d.layers[1].id;
  d.objs.push(obj({ layer: L }));
  assert.equal(fits(d, M), '');
  d.objs.push(obj({ id: 'b', layer: L, x: 295 }));
  assert.match(fits(d, M), /One object reaches past the edge of Test's bed \(300 × 200 mm\)/);
  d.layers[1].on = false;
  assert.equal(fits(d, M), '');
  // an engraver whose zero is on its switches: keep clear of that corner (object box x 40..60, y 35..45 drawn)
  const e = newDesign('e'); e.objs.push(obj({ layer: e.layers[1].id }));
  assert.equal(fits(e, { ...M, origin: 'rear-left', edgeX: 6, edgeY: 6 }), '');
  assert.match(fits(e, { ...M, origin: 'rear-left', edgeX: 6, edgeY: 36 }), /too close to Test's zero corner/);
  assert.equal(fits(e, { ...M, origin: 'front-left', edgeX: 6, edgeY: 36 }), '');     // from the front it is 155 mm away
});

test('a saved design is made safe when read back', () => {
  const d = readDesign({ name: 'x', objs: [{ kind: 'rect', x: 'no', w: -5, layer: 'gone' }, null, 5], layers: [{ id: 'k', power: 900, speed: 1, passes: 0.2 }] });
  assert.equal(d.objs.length, 1);
  assert.equal(d.objs[0].x, 0); assert.ok(d.objs[0].w > 0); assert.equal(d.objs[0].layer, 'k');
  assert.equal(d.layers[1].power, 100); assert.equal(d.layers[1].speed, 10); assert.equal(d.layers[1].passes, 1);
  assert.throws(() => readDesign({ nope: 1 }));
  assert.equal(clock(3725), '1 h 02 min'); assert.equal(clock(75), '1 min 15 s'); assert.equal(clock(9), '9 s');
});

test('groups count as one; a reference point of a box', () => {
  const a = obj({ id: 'a', group: 'g' }), b = obj({ id: 'b' }), c = obj({ id: 'c', group: 'g' });
  assert.deepEqual(unitsOf([a, b, c]).map((u) => u.map((o) => o.id)), [['a', 'c'], ['b']]);
  assert.deepEqual(refPoint([10, 20, 50, 40], [0, 0]), [10, 20]);
  assert.deepEqual(refPoint([10, 20, 50, 40], [0.5, 1]), [30, 40]);
  // a saved group survives being read back
  const d = readDesign({ objs: [a, c], layers: [{ id: 'L' }] });
  assert.equal(d.objs[0].group, 'g');
});

test('spreading out: by centres or by gaps, evenly or a set distance apart', () => {
  // three things 10, 20 and 10 wide; the outer two stay, the middle one moves
  const spans = [[0, 10], [12, 32], [90, 100]];
  assert.deepEqual(spread(spans, 'centre'), [0, 28, 0]);          // centres 5, 50, 95
  assert.deepEqual(spread(spans, 'gap'), [0, 28, 0]);             // gaps of 30: 0-10, 40-60, 90-100
  assert.deepEqual(spread([[0, 10], [12, 32], [50, 60]], 'gap'), [0, 8, 0]);    // gaps of 10: 0-10, 20-40, 50-60
  // a set distance: starts from the lowest, in order of position whatever the order given
  assert.deepEqual(spread([[50, 60], [0, 10], [12, 32]], 'gap', 5), [-10, 0, 3]);
  assert.deepEqual(spread([[0, 10], [12, 32]], 'centre', 40), [0, 23]);
  assert.deepEqual(spread([[0, 10], [12, 32]], 'centre'), [0, 0]);              // two things: nothing to even out
});

test('every design has a Guide layer that is never engraved; old files get one', () => {
  const d = newDesign();
  assert.equal(d.layers[0].id, GUIDE); assert.equal(d.layers[0].on, false); assert.equal(mainLayer(d).id, d.layers[1].id);
  const old = readDesign({ name: 'old', objs: [{ id: 'a', kind: 'rect', x: 5, y: 5, w: 4, h: 4, rot: 0, layer: 'L' }], layers: [{ id: 'L', name: 'Cut', color: '#000', mode: 'line', power: 50, speed: 500, passes: 1, interval: 0.1, shade: 'dots', on: true }] });
  assert.equal(old.layers[0].id, GUIDE); assert.equal(old.layers.length, 2); assert.equal(layerOf(old, old.objs[0]).id, 'L');
  // a file that tries to switch the Guide layer on does not get its way
  const sly = readDesign({ name: 's', objs: [], layers: [{ ...d.layers[0], on: true }, d.layers[1]] });
  assert.equal(sly.layers[0].on, false); assert.equal(sly.layers[0].guide, true);
});

test('a placed template: its objects land where the copy is, turned with it; the frame is not engraved', () => {
  const t = newDesign('Tag');
  const cut = mainLayer(t);
  t.objs.push({ id: 'frame', kind: 'rect', x: 50, y: 50, w: 100, h: 100, rot: 0, layer: GUIDE },
    { id: 'logo', kind: 'rect', x: 80, y: 50, w: 10, h: 10, rot: 0, layer: cut.id });
  assert.deepEqual(templateBox(t), [0, 0, 100, 100]);
  const sheet = newDesign('Sheet');
  sheet.objs.push({ id: 'i1', kind: 'template', tpl: 'Tag', x: 200, y: 100, w: 100, h: 100, rot: 0, layer: mainLayer(sheet).id },
    { id: 'i2', kind: 'template', tpl: 'Tag', x: 200, y: 300, w: 100, h: 100, rot: 90, layer: mainLayer(sheet).id },
    { id: 'gone', kind: 'template', tpl: 'Lost', x: 0, y: 0, w: 10, h: 10, rot: 0, layer: mainLayer(sheet).id });
  assert.deepEqual(templatesIn(sheet), ['Tag', 'Lost']);
  const flat = expand(sheet, { Tag: t });
  assert.equal(flat.objs.length, 4);                       // two copies of two objects; the lost one is left out
  const logo1 = flat.objs.find((o) => o.id === 'i1~logo'), logo2 = flat.objs.find((o) => o.id === 'i2~logo');
  near(logo1.x, 230); near(logo1.y, 100);                  // 30 to the right of the copy's middle
  near(logo2.x, 200); near(logo2.y, 330); assert.equal(logo2.rot, 90);   // a quarter turn clockwise: right becomes down
  assert.equal(layerOf(flat, logo1).on, true); assert.equal(layerOf(flat, logo1).name, 'Tag: ' + cut.name);
  assert.equal(layerOf(flat, flat.objs.find((o) => o.id === 'i1~frame')).guide, true);
  assert.equal(flat.layers.filter((l) => l.id.startsWith('Tag~')).length, 1);   // the template's layer comes along once
  // changing the template moves every copy
  t.objs[1].x = 60;
  near(expand(sheet, { Tag: t }).objs.find((o) => o.id === 'i1~logo').x, 210);
  assert.equal(expand(newDesign(), {}).objs.length, 0);
  assert.equal(instanceObjs(sheet.objs[0], newDesign(), 'x').length, 0);
});

test('Settings can hide engravers in one browser, but never the one on this computer and never all of them', () => {
  const a = { id: 'a', name: 'A' }, b = { id: 'b', name: 'B', here: true }, c = { id: 'c', name: 'C' };
  assert.deepEqual(shownEngravers([a, b, c], []), [a, b, c]);
  assert.deepEqual(shownEngravers([a, b, c], ['a', 'c']), [b]);          // an engraver's own computer showing just its own
  assert.deepEqual(shownEngravers([a, b, c], ['b']), [a, b, c]);         // its own engraver cannot be hidden
  assert.deepEqual(shownEngravers([a, c], ['a', 'c']), [a, c]);          // away from any engraver: hiding all shows all
  assert.deepEqual(shownEngravers([a, c], ['a', 'gone']), [c]);
});
