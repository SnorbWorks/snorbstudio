// An STL made into an editable part (stlpart.ts), and Insert › Sphere.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import opencascade from 'replicad-opencascadejs';
import { setOC } from 'replicad';
import { build } from './build/geometry.mjs';
import { newProject, sphereFeature } from './build/model.mjs';
import { stlToPart, parseStl, fitLoop } from './build/stlpart.mjs';

before(async () => {
  const OC = await opencascade({ locateFile: () => new URL('../node_modules/replicad-opencascadejs/dist/replicad_single.wasm', import.meta.url).pathname });
  setOC(OC);
});

/** Triangles as a binary STL. */
function binary(tris) {
  const buf = new ArrayBuffer(84 + 50 * tris.length);
  const dv = new DataView(buf);
  dv.setUint32(80, tris.length, true);
  tris.forEach((t, i) => t.forEach((p, k) => p.forEach((x, j) => dv.setFloat32(84 + 50 * i + 12 + k * 12 + j * 4, x, true))));
  return buf;
}

/** A closed prism: outline (x, y, anticlockwise, holes clockwise) from z0 to z1. */
function prism(loops, z0, z1) {
  const tris = [];
  for (const l of loops) {
    for (let i = 0; i < l.length; i++) {
      const a = l[i], b = l[(i + 1) % l.length];
      tris.push([[a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1]], [[a[0], a[1], z0], [b[0], b[1], z1], [a[0], a[1], z1]]);
    }
  }
  return tris;
}

/** A 20 x 10 x 5 block with a square 4 x 4 hole through it (caps fanned by hand). */
function blockWithHole() {
  const o = [[0, 0], [20, 0], [20, 10], [0, 10]], h = [[8, 3], [8, 7], [12, 7], [12, 3]];
  const tris = prism([o, h], 0, 5);
  // caps: the ring between the outline and the hole, as four quads, bottom (down) and top (up)
  const ring = [[0, 1, 3, 2], [1, 2, 0, 3], [2, 3, 1, 0], [3, 0, 2, 1]];
  const O = (i, z) => [...o[i], z], H = (i, z) => [...[[8, 3], [12, 3], [12, 7], [8, 7]][i], z];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    tris.push([O(i, 5), O(j, 5), H(j, 5)], [O(i, 5), H(j, 5), H(i, 5)]);
    tris.push([O(i, 0), H(j, 0), O(j, 0)], [O(i, 0), H(i, 0), H(j, 0)]);
  }
  void ring;
  return tris;
}

/** A UV sphere of radius r at c. */
function sphere(r, c = [0, 0, 0], rings = 24, segs = 32) {
  const pt = (i, j) => {
    const t = (Math.PI * i) / rings, f = (2 * Math.PI * j) / segs;
    return [c[0] + r * Math.sin(t) * Math.cos(f), c[1] + r * Math.cos(t), c[2] + r * Math.sin(t) * Math.sin(f)];
  };
  const tris = [];
  for (let i = 0; i < rings; i++) for (let j = 0; j < segs; j++) {
    const a = pt(i, j), b = pt(i, j + 1), c2 = pt(i + 1, j + 1), d = pt(i + 1, j);
    if (i > 0) tris.push([a, b, c2]);
    if (i < rings - 1) tris.push([a, c2, d]);
  }
  return tris;
}

const volumeOf = (p) => build(p, [], false, false);

test('a block with a hole becomes its outline and a cut, the same volume', () => {
  const { project, summary } = stlToPart(binary(blockWithHole()), 'block');
  const adds = project.features.filter((f) => f.op === 'add'), cuts = project.features.filter((f) => f.op === 'cut');
  assert.equal(adds.length, 1, summary);
  assert.equal(cuts.length, 1);
  assert.equal(adds[0].view, 'top');                 // the walls run along Z
  assert.equal(adds[0].pts.length, 4);                // four corners, not a mesh
  const r = volumeOf(project);
  assert.ok(!Object.keys(r.errors).length, JSON.stringify(r.errors));
  assert.ok(Math.abs(r.volume - (20 * 10 - 16) * 5) < 0.5, String(r.volume));
});

test('a ball becomes one revolve of true arcs', () => {
  const { project, summary } = stlToPart(binary(sphere(10, [5, 5, 5])), 'ball');
  assert.equal(project.features.length, 1, summary);
  const f = project.features[0];
  assert.ok(f.revolve, 'spun round a line');
  assert.match(summary, /round shape along [XYZ]/);
  assert.ok(f.pts.length <= 4, `${f.pts.length} corners`);
  const r = volumeOf(project);
  assert.ok(!Object.keys(r.errors).length, JSON.stringify(r.errors));
  // the mesh is a little inside the true sphere: within 2 % of it
  assert.ok(Math.abs(r.volume - (4 / 3) * Math.PI * 1000) / ((4 / 3) * Math.PI * 1000) < 0.02, String(r.volume));
});

test('separate bodies each come in; specks are left out', () => {
  const tiny = sphere(0.3, [50, 0, 0], 6, 8);
  const { project, summary } = stlToPart(binary([...blockWithHole(), ...sphere(3, [10, 20, 2.5]), ...tiny]), 'two');
  assert.equal(project.features.filter((f) => f.revolve).length, 1);
  assert.match(summary, /1 speck left out/);
});

test('text STLs read too', () => {
  const t = [[[0, 0, 0], [1, 0, 0], [0, 1, 0]]];
  const txt = `solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid x\n`;
  assert.deepEqual(parseStl(new TextEncoder().encode(txt).buffer), t);
});

test('a long straight edge between corners is never read as a flat arc', () => {
  // a rounded rectangle traced like a mesh: few points on the long sides, many on the corners
  const loop = [];
  const corner = (cx, cy, a0) => { for (let k = 0; k <= 8; k++) { const a = a0 + (Math.PI / 2) * (k / 8); loop.push([cx + 4 * Math.cos(a), cy + 4 * Math.sin(a)]); } };
  corner(36, 4, -Math.PI / 2); loop.push([40, 20]); corner(36, 36, 0); loop.push([20, 40.0]); corner(4, 36, Math.PI / 2); corner(4, 4, Math.PI);
  const fit = fitLoop(loop);
  // four straights and four corner arcs, each corner an arc of about 4 - 4/√2 sag over its quarter
  const arcs = fit.bulges.filter((b) => Math.abs(b) > 1e-6);
  assert.equal(arcs.length, 4, JSON.stringify(fit.bulges));
  for (const b of arcs) assert.ok(Math.abs(Math.abs(b) - 4 * (1 - Math.SQRT1_2)) < 0.01, String(b));
});

test('Insert › Sphere makes a ball the size asked', () => {
  const p = newProject();
  p.stock.off = true;
  p.features.push(sphereFeature('front', 3, 4, -2, 6));
  const r = volumeOf(p);
  assert.ok(!Object.keys(r.errors).length, JSON.stringify(r.errors));
  assert.ok(Math.abs(r.volume - (4 / 3) * Math.PI * 216) < 1, String(r.volume));
});
