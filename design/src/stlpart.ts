// An STL made into a SnorbCAD part that can be edited: shapes on the views,
// not a mesh. The STL is split into its separate bodies, and each becomes:
//
// - a revolve, when it's round about a line along X, Y or Z (a knob, a ball
//   stud, a spacer): its outline, half the cut through the middle, drawn as
//   true arcs and straights and spun round that line;
// - otherwise layers along the axis most of its walls run straight down
//   (a plate, a bracket): the cut through each layer, as line-and-arc
//   outlines pushed to the layer's depth, holes cut. Layers that are the
//   same are one shape. Walls that slope across the layers (a chamfer, a
//   ramp) are stepped, 0.5 mm a step: the summary says how many.
//
// Tiny bodies (specks, hollows under 1 mm³ left by modelling) are dropped.

import { type Feature, type P2, type Project, type ViewName, newId, newProject } from './model.js';
import { VIEWS } from './views.js';
import { nesting, area } from './svgimport.js';
import { fitOutline } from './curvefit.js';

type V3 = [number, number, number];
type Tri = [V3, V3, V3];

/** How far a fitted arc or line may stray from the mesh (mm). */
const FIT_TOL = 0.01;
/** An arc only stands for mesh edges this close to it (mm): a long straight edge is never read as a big flat arc. */
const CHORD_SAG = 0.06;
/** Sloped walls are stepped this fine (mm). */
const STEP = 0.5;
/** Bodies smaller than this (mm³) are dropped. */
const SPECK = 1;
/** Layers thinner than this merge into the next (mm). */
const MIN_LAYER = 0.02;

/** The triangles of an STL file, binary or text. */
export function parseStl(buf: ArrayBuffer): Tri[] {
  const bytes = new Uint8Array(buf);
  const dv = new DataView(buf);
  if (bytes.length >= 84) {
    const n = dv.getUint32(80, true);
    if (84 + 50 * n === bytes.length) {
      const out: Tri[] = [];
      for (let i = 0; i < n; i++) {
        const o = 84 + 50 * i + 12;
        const v = (k: number): V3 => [dv.getFloat32(o + k * 12, true), dv.getFloat32(o + k * 12 + 4, true), dv.getFloat32(o + k * 12 + 8, true)];
        out.push([v(0), v(1), v(2)]);
      }
      return out;
    }
  }
  const text = new TextDecoder().decode(bytes);
  const nums = [...text.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].map((m) => [+m[1], +m[2], +m[3]] as V3);
  if (!nums.length || nums.length % 3) throw new Error('not an STL file');
  const out: Tri[] = [];
  for (let i = 0; i < nums.length; i += 3) out.push([nums[i], nums[i + 1], nums[i + 2]]);
  return out;
}

const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const keyOf = (p: V3) => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)},${Math.round(p[2] * 1e4)}`;

interface Body { tris: Tri[]; volume: number; min: V3; max: V3 }

/** Split into the separate closed bodies (triangles sharing corners). */
export function bodies(tris: Tri[]): Body[] {
  const parent = tris.map((_, i) => i);
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const seen = new Map<string, number>();
  tris.forEach((t, i) => {
    for (const p of t) {
      const k = keyOf(p), j = seen.get(k);
      if (j === undefined) seen.set(k, i); else parent[find(i)] = find(j);
    }
  });
  const groups = new Map<number, Tri[]>();
  tris.forEach((t, i) => { const r = find(i); (groups.get(r) || groups.set(r, []).get(r)!).push(t); });
  return [...groups.values()].map((ts) => {
    let vol = 0;
    const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
    for (const [a, b, c] of ts) {
      const n = cross(b, c);
      vol += (a[0] * n[0] + a[1] * n[1] + a[2] * n[2]) / 6;
      for (const p of [a, b, c]) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
    }
    return { tris: ts, volume: vol, min, max };
  });
}

// ------------------------------------------------------------------ fitting outlines with arcs and straights

interface Fit { pts: P2[]; bulges: number[] }

/** The circle through three points, or null when they're in a line. */
function circle3(a: P2, b: P2, c: P2): { c: P2; r: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12) return null;
  const s = (p: P2) => p[0] * p[0] + p[1] * p[1];
  const x = (s(a) * (b[1] - c[1]) + s(b) * (c[1] - a[1]) + s(c) * (a[1] - b[1])) / d;
  const y = (s(a) * (c[0] - b[0]) + s(b) * (a[0] - c[0]) + s(c) * (b[0] - a[0])) / d;
  return { c: [x, y], r: Math.hypot(a[0] - x, a[1] - y) };
}

/** Which side of the line a→b point p is on: + right, - left. */
const side = (a: P2, b: P2, p: P2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) < 0 ? 1 : -1;

/** Points run[i..j] as one straight (bulge 0) or one arc (its bulge), or null if they're neither. */
function piece(run: P2[], i: number, j: number, tol: number): number | null {
  const a = run[i], b = run[j];
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (L < 1e-9) return null;
  let straight = true;
  for (let k = i + 1; k < j && straight; k++) {
    const p = run[k];
    const d = Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / L;
    if (d > tol) straight = false;
  }
  if (straight) return 0;
  if (j - i < 2) return null;
  const m = run[(i + j) >> 1];
  const c = circle3(a, m, b);
  if (!c || c.r > 1e5) return null;
  const s = side(a, b, m);
  for (let k = i + 1; k < j; k++) {
    const p = run[k];
    if (Math.abs(Math.hypot(p[0] - c.c[0], p[1] - c.c[1]) - c.r) > tol) return null;
    if (side(a, b, p) !== s) return null;
  }
  for (let k = i; k < j; k++) {
    const e = Math.hypot(run[k + 1][0] - run[k][0], run[k + 1][1] - run[k][1]) / 2;
    if (c.r - Math.sqrt(Math.max(0, c.r * c.r - e * e)) > CHORD_SAG) return null;
  }
  // no more than half a circle, and the points must go round one way
  const centreSide = side(a, b, c.c);
  if (centreSide === s) return null;
  const mid: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const sag = c.r - Math.hypot(mid[0] - c.c[0], mid[1] - c.c[1]);
  return s * sag;
}

/** An open run of points as straights and arcs: the corners kept and each side's bulge. */
function fitRun(run: P2[], tol: number): { pts: P2[]; bulges: number[] } {
  const pts: P2[] = [], bulges: number[] = [];
  let i = 0;
  while (i < run.length - 1) {
    let best = i + 1, bulge = 0;
    // grow while it fits; a fit over more points beats any over fewer
    let lo = i + 1, j = i + 1;
    for (; j < run.length; j++) {
      const b = piece(run, i, j, tol);
      if (b === null) { if (j - lo > 3) break; continue; }
      best = j; bulge = b; lo = j;
    }
    pts.push(run[i]); bulges.push(+bulge.toFixed(5));
    i = best;
  }
  pts.push(run[run.length - 1]);
  return { pts, bulges };
}

/** A closed outline as straights and arcs, starting at its sharpest corner. */
export function fitLoop(loop: P2[], tol = FIT_TOL): Fit {
  const n = loop.length;
  if (n < 4) return { pts: loop, bulges: loop.map(() => 0) };
  // start at a true corner; with none, where the longest straight ends (an arc starts there)
  let start = 0, sharpest = 2, longest = 0, after = 0;
  for (let i = 0; i < n; i++) {
    const a = loop[(i + n - 1) % n], b = loop[i], c = loop[(i + 1) % n];
    const u: P2 = [b[0] - a[0], b[1] - a[1]], v: P2 = [c[0] - b[0], c[1] - b[1]];
    const cos = (u[0] * v[0] + u[1] * v[1]) / ((Math.hypot(...u) * Math.hypot(...v)) || 1);
    if (cos < sharpest) { sharpest = cos; start = i; }
    if (Math.hypot(...u) > longest) { longest = Math.hypot(...u); after = i; }
  }
  if (sharpest > Math.cos((30 * Math.PI) / 180)) start = after;
  const run = [...loop.slice(start), ...loop.slice(0, start), loop[start]];
  const f = fitRun(run, tol);
  f.pts.pop();          // back at the start
  return f;
}

// ------------------------------------------------------------------ round bodies

interface Round { axis: number; centre: [number, number]; profile: [number, number][] }

/** The body as a shape spun round a line along X, Y or Z, if it is one: (radius, height) start to end. */
export function roundBody(b: Body): Round | null {
  for (let axis = 0; axis < 3; axis++) {
    const [i, j] = [0, 1, 2].filter((k) => k !== axis);
    const ci = (b.min[i] + b.max[i]) / 2, cj = (b.min[j] + b.max[j]) / 2;
    const rings = new Map<number, number[]>();
    for (const t of b.tris) for (const p of t) {
      const h = Math.round(p[axis] * 1000);
      const r = Math.hypot(p[i] - ci, p[j] - cj);
      (rings.get(h) || rings.set(h, []).get(h)!).push(r);
    }
    if (rings.size < 6) continue;
    let ok = true;
    const profile: [number, number][] = [];
    for (const [h, rs] of [...rings.entries()].sort((x, y) => x[0] - y[0])) {
      const max = Math.max(...rs);
      // every point of a ring the same way out (the centre of an end face aside)
      if (rs.some((r) => r > 1e-3 && Math.abs(r - max) > Math.max(0.02, max * 0.01))) { ok = false; break; }
      profile.push([max, h / 1000]);
    }
    if (!ok) continue;
    // a ring per height, with enough points to be round
    const sizes = [...rings.values()].map((rs) => rs.length);
    if (sizes.filter((n) => n >= 8).length < sizes.length / 2) continue;
    return { axis, centre: [ci, cj], profile };
  }
  return null;
}

/** The revolve that makes a round body. */
function roundFeature(r: Round): Feature {
  // drawn on a view with the centre line on it: X or Y lines on Top, Z on Front
  const view: ViewName = r.axis === 2 ? 'front' : 'top';
  const V = VIEWS[view];
  const world = (rad: number, h: number): V3 => {
    const p: V3 = [0, 0, 0];
    const [i, j] = [0, 1, 2].filter((k) => k !== r.axis);
    p[r.axis] = h;
    // the outline lies in the plane through the centre line and the view's other axis
    const out = [0, 1, 2].find((k) => k !== r.axis && V.uDir[k] + V.vDir[k] !== 0)!;
    p[i] = r.centre[0]; p[j] = r.centre[1];
    p[out] += rad;
    return p;
  };
  const prof = r.profile;
  const outline: P2[] = [];
  const first = prof[0], last = prof[prof.length - 1];
  outline.push([0, first[1]]);
  for (const q of prof) outline.push([q[0], q[1]]);
  outline.push([0, last[1]]);
  // into the view: (u, v) of each (radius, height)
  const uv = outline.map(([rad, h]) => { const t = V.toView(world(rad, h)); return [t[0], t[1]] as P2; });
  const clean = uv.filter((p, k) => k === 0 || Math.hypot(p[0] - uv[k - 1][0], p[1] - uv[k - 1][1]) > 1e-6);
  if (Math.hypot(clean[0][0] - clean[clean.length - 1][0], clean[0][1] - clean[clean.length - 1][1]) < 1e-6) clean.pop();
  // the side along the centre line stays one straight: fit the rest
  const fit = fitRun(clean.slice(0, clean.length), FIT_TOL);
  const pts = fit.pts, bulges = [...fit.bulges, 0];
  const d0 = V.toView(world(0, first[1]))[2];
  const axisPt = V.toView(world(0, first[1]));
  const dir: P2 = view === 'top' && r.axis === 0 ? [1, 0] : [0, 1];
  return placed({ view, pts, bulges, d0, d1: d0, op: 'add' }, (cu, cv) => ({ revolve: { at: [+(axisPt[0] - cu).toFixed(5), +(axisPt[1] - cv).toFixed(5)], dir, angle: 360 } }));
}

/** A poly feature from absolute outline points, centred on its box. */
function placed(o: { view: ViewName; pts: P2[]; bulges: number[]; d0: number; d1: number; op: 'add' | 'cut' }, extra?: (cu: number, cv: number) => Partial<Feature>): Feature {
  const us = o.pts.map((p) => p[0]), vs = o.pts.map((p) => p[1]);
  const cu = +((Math.min(...us) + Math.max(...us)) / 2).toFixed(4), cv = +((Math.min(...vs) + Math.max(...vs)) / 2).toFixed(4);
  const f: Feature = {
    id: newId(), type: 'poly', view: o.view, cu, cv, w: 0, h: 0, r: 0, corner: 0,
    pts: o.pts.map(([u, v]) => [+(u - cu).toFixed(4), +(v - cv).toFixed(4)] as P2),
    d0: +o.d0.toFixed(4), d1: +o.d1.toFixed(4), op: o.op, through: false,
  };
  if (o.bulges.some((b) => Math.abs(b) > 1e-6)) f.bulges = o.bulges;
  return Object.assign(f, extra?.(cu, cv) || {});
}

// ------------------------------------------------------------------ layered bodies

const LAYER_VIEW: Record<number, ViewName> = { 0: 'right', 1: 'front', 2: 'top' };

/** The cut through the body at height h along axis: closed outlines in the view's (u, v). */
export function section(tris: Tri[], axis: number, h: number, view: ViewName): P2[][] {
  const V = VIEWS[view];
  const segs: [V3, V3][] = [];
  for (const t of tris) {
    const ds = t.map((p) => p[axis] - h);
    const pts: V3[] = [];
    for (let k = 0; k < 3; k++) {
      const a = t[k], b = t[(k + 1) % 3], da = ds[k], db = ds[(k + 1) % 3];
      if ((da < 0) !== (db < 0)) {
        const s = da / (da - db);
        pts.push([a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s]);
      }
    }
    if (pts.length === 2) segs.push([pts[0], pts[1]]);
  }
  // chain the pieces end to end
  const k2 = (p: V3) => keyOf(p);
  const ends = new Map<string, number[]>();
  segs.forEach(([a, b], i) => { for (const p of [a, b]) (ends.get(k2(p)) || ends.set(k2(p), []).get(k2(p))!).push(i); });
  const used = new Uint8Array(segs.length);
  const loops: P2[][] = [];
  for (let s = 0; s < segs.length; s++) {
    if (used[s]) continue;
    used[s] = 1;
    const loop: V3[] = [segs[s][0]];
    let cur = segs[s][1];
    const startKey = k2(segs[s][0]);
    for (let guard = 0; guard < segs.length; guard++) {
      if (k2(cur) === startKey) break;
      loop.push(cur);
      const next = (ends.get(k2(cur)) || []).find((i) => !used[i]);
      if (next === undefined) break;
      used[next] = 1;
      cur = k2(segs[next][0]) === k2(cur) ? segs[next][1] : segs[next][0];
    }
    if (loop.length >= 3) loops.push(loop.map((p) => { const v = V.toView(p); return [v[0], v[1]] as P2; }));
  }
  return loops;
}

interface Run { loop: P2[]; level: number; h0: number; h1: number; area: number; box: number[] }

const boxOf = (l: P2[]) => [Math.min(...l.map((p) => p[0])), Math.min(...l.map((p) => p[1])), Math.max(...l.map((p) => p[0])), Math.max(...l.map((p) => p[1]))];
const sameLoop = (a: Run, l: P2[], ar: number, box: number[]) =>
  Math.abs(a.area - ar) <= Math.max(0.02, Math.abs(ar) * 1e-3) && a.box.every((x, k) => Math.abs(x - box[k]) < 0.01);

/** Which axis to layer the body along: the one with the least sloped wall, then the fewest layers. */
function wallAxis(b: Body): number {
  let total = 0;
  const sloped = [0, 0, 0], levels = [new Set<number>(), new Set<number>(), new Set<number>()];
  for (const [a, p, c] of b.tris) {
    const n = cross(sub3(p, a), sub3(c, a));
    const L = Math.hypot(...n) || 1;
    total += L / 2;
    for (let k = 0; k < 3; k++) {
      const x = Math.abs(n[k]) / L;
      if (x > 1 - 1e-3) levels[k].add(Math.round(a[k] * 100));
      else if (x >= 1e-3) sloped[k] += L / 2;
    }
  }
  const rank = (k: number) => [Math.round((sloped[k] / (total || 1)) * 100), levels[k].size];
  return [0, 1, 2].sort((x, y) => { const [a1, b1] = rank(x), [a2, b2] = rank(y); return a1 - a2 || b1 - b2; })[0];
}

/** A body as layers of outlines along its wall axis. steps: how many layers were stepped (sloped walls). */
function layeredFeatures(b: Body): { features: Feature[]; stepped: number } {
  const axis = wallAxis(b), view = LAYER_VIEW[axis], V = VIEWS[view];
  // where the layers change: flat faces across the axis, and the ends of sloped faces
  const cuts = new Set<number>([Math.round(b.min[axis] * 1e4), Math.round(b.max[axis] * 1e4)]);
  const sloped: [number, number][] = [];
  for (const t of b.tris) {
    const n = cross(sub3(t[1], t[0]), sub3(t[2], t[0]));
    const x = Math.abs(n[axis]) / (Math.hypot(...n) || 1);
    const hs = t.map((p) => p[axis]);
    if (x > 1 - 1e-3) cuts.add(Math.round(hs[0] * 1e4));
    else if (x >= 1e-3) { sloped.push([Math.min(...hs), Math.max(...hs)]); for (const h of hs) cuts.add(Math.round(h * 1e4)); }
  }
  let levels = [...cuts].sort((x, y) => x - y).map((x) => x / 1e4);
  // a curved body has endless levels: even steps instead
  if (levels.length > 400) {
    const n = Math.ceil((b.max[axis] - b.min[axis]) / STEP);
    levels = Array.from({ length: n + 1 }, (_, k) => b.min[axis] + ((b.max[axis] - b.min[axis]) * k) / n);
  }
  const merged: number[] = [];
  for (const h of levels) if (!merged.length || h - merged[merged.length - 1] >= MIN_LAYER) merged.push(h); else merged[merged.length - 1] = h;
  // sloped layers thicker than a step are stepped
  const slabs: [number, number][] = [];
  let stepped = 0;
  for (let k = 0; k < merged.length - 1; k++) {
    const a = merged[k], c = merged[k + 1];
    const slopes = sloped.some(([lo, hi]) => hi > a + 1e-6 && lo < c - 1e-6);
    const n = slopes ? Math.max(1, Math.round((c - a) / STEP)) : 1;
    if (slopes) stepped += n;
    for (let s = 0; s < n; s++) slabs.push([a + ((c - a) * s) / n, a + ((c - a) * (s + 1)) / n]);
  }
  // each layer's outlines; the same outline in the next layer makes one longer shape
  const open: Run[] = [], done: Run[] = [];
  for (const [a, c] of slabs) {
    const loops = section(b.tris, axis, (a + c) / 2, view).filter((l) => Math.abs(area(l)) > 0.01);
    const lv = nesting(loops);
    const still: Run[] = [];
    loops.forEach((l, i) => {
      const ar = Math.abs(area(l)), box = boxOf(l);
      const k = open.findIndex((r) => r.level === lv[i] && Math.abs(r.h1 - a) < 1e-6 && sameLoop(r, l, ar, box));
      if (k >= 0) { const r = open.splice(k, 1)[0]; r.h1 = c; still.push(r); }
      else still.push({ loop: l, level: lv[i], h0: a, h1: c, area: ar, box });
    });
    done.push(...open);
    open.length = 0;
    open.push(...still);
  }
  done.push(...open);
  // outside outlines first, then holes, then islands in holes...
  done.sort((x, y) => x.level - y.level || x.h0 - y.h0);
  const sign = V.eye[axis];
  const features = done.map((r) => {
    const da = r.h0 * sign, dc = r.h1 * sign;
    const o = { view, d0: Math.max(da, dc), d1: Math.min(da, dc), op: (r.level % 2 ? 'cut' : 'add') as 'add' | 'cut' };
    const fit = fitLoop(r.loop);
    // corners that aren't true arcs (splines in the original): smooth curves, if that takes fewer points
    const bez = fit.pts.length > 12 ? fitOutline(r.loop, 0.02) : null;
    if (bez && bez.pts.length < fit.pts.length) {
      const f = placed({ ...o, pts: bez.pts, bulges: [] });
      const cu = f.cu, cv = f.cv;
      f.curves = bez.curves.map((c) => (c ? [[+(c[0][0] - cu).toFixed(4), +(c[0][1] - cv).toFixed(4)], [+(c[1][0] - cu).toFixed(4), +(c[1][1] - cv).toFixed(4)]] : null)) as Feature['curves'];
      f.smooth = bez.smooth;
      return f;
    }
    return placed({ ...o, pts: fit.pts, bulges: fit.bulges });
  });
  return { features, stepped };
}

// ------------------------------------------------------------------ the part

export interface StlPart { project: Project; summary: string }

/** An STL file made into a SnorbCAD part. */
export function stlToPart(buf: ArrayBuffer, name: string): StlPart {
  const all = bodies(parseStl(buf));
  const kept = all.filter((b) => Math.abs(b.volume) >= SPECK);
  if (!kept.length) throw new Error('nothing solid in it');
  const p = newProject();
  p.name = name;
  p.stock.off = true;
  p.views = ['top', 'front', 'right'];
  const said: string[] = [];
  let stepped = 0;
  // the biggest first, so smaller bodies add onto it
  for (const b of kept.sort((x, y) => Math.abs(y.volume) - Math.abs(x.volume))) {
    if (b.volume < 0) {
      // a hollow inside another body is left out; one on its own is just wound inside out
      const within = kept.some((o) => o !== b && o.volume > 0 && [0, 1, 2].every((k) => o.min[k] <= b.min[k] && o.max[k] >= b.max[k]));
      if (within) { said.push('a hollow inside was left out'); continue; }
      b.volume = -b.volume;
    }
    const round = roundBody(b);
    if (round) {
      p.features.push(roundFeature(round));
      said.push(`a round shape along ${'XYZ'[round.axis]} (one revolve)`);
    } else {
      const l = layeredFeatures(b);
      p.features.push(...l.features);
      stepped += l.stepped;
      said.push(`a body in ${l.features.length} shape${l.features.length === 1 ? '' : 's'}`);
    }
  }
  // the part's box for the views; no body of its own
  const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
  for (const b of kept) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], b.min[k]); max[k] = Math.max(max[k], b.max[k]); }
  p.stock.min = min.map((x) => +x.toFixed(4)) as V3;
  p.stock.max = max.map((x) => +x.toFixed(4)) as V3;
  const dropped = all.length - kept.length;
  let summary = `Made from ${said.join(', ')}.`;
  if (stepped) summary += ` Sloped walls were stepped in ${STEP} mm layers (${stepped}).`;
  if (dropped) summary += ` ${dropped} speck${dropped === 1 ? '' : 's'} left out.`;
  return { project: p, summary };
}
