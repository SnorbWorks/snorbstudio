// The project: a body (stock block) plus an ordered list of features. Every
// view, the 3D preview and the STL are made from this and nothing else.

import ClipperLib from 'clipper-lib';
import { VIEWS } from './views.js';
import type { Section } from './section.js';
import { type GearSpec, gearOutline, rackOutline, outerRadius, pitchRadius, place } from './gears.js';
import { type HoleSpec, holeOuterD, shaftPoints } from './holes.js';

export type ViewName = 'top' | 'front' | 'right' | 'left' | 'back' | 'bottom';
export type Vec3 = [number, number, number];
export type P2 = [number, number];

export interface Stock {
  min: Vec3;          // mm, world coordinates (X right, Y back, Z up)
  max: Vec3;
  off?: boolean;      // no body: the shapes stand on their own (e.g. a gear)
  shape?: 'block' | 'cylinder';   // the starting shape (block when unset); a cylinder stands upright, as wide as min..max in X (and Y)
}

/** The shape the part starts from: a block, an upright cylinder, or none. */
export type BodyShape = 'block' | 'cylinder' | 'none';
export const BODY_NAMES: Record<BodyShape, string> = { block: 'Block', cylinder: 'Cylinder', none: 'None' };

export function bodyShape(p: Project): BodyShape {
  return p.stock.off ? 'none' : p.stock.shape || 'block';
}

/**
 * Start from another shape (or none). A cylinder takes the block's narrower
 * side as its width, centred where the block was; a hollow cylinder opens
 * at its top or bottom only.
 */
export function setBodyShape(p: Project, to: BodyShape): void {
  const s = p.stock;
  if (to === 'none') { s.off = true; delete p.shell; return; }
  s.off = false;
  if (to === 'cylinder') {
    const d = Math.min(s.max[0] - s.min[0], s.max[1] - s.min[1]);
    for (const i of [0, 1]) { const c = (s.min[i] + s.max[i]) / 2; s.min[i] = c - d / 2; s.max[i] = c + d / 2; }
    s.shape = 'cylinder';
    if (p.exprs) { delete p.exprs['stock.x']; delete p.exprs['stock.y']; }
    if (p.shell && p.shell.open !== 'top' && p.shell.open !== 'bottom' && p.shell.open !== 'none') p.shell.open = 'top';
  } else {
    delete s.shape;
    if (p.exprs) delete p.exprs['stock.dia'];
  }
}

/** The body's outline seen from above (world X, Y): its rectangle, or its circle. */
export function bodyOutline(p: Project, n = 64): P2[] {
  const s = p.stock;
  if (s.shape === 'cylinder') {
    const cx = (s.min[0] + s.max[0]) / 2, cy = (s.min[1] + s.max[1]) / 2, r = (s.max[0] - s.min[0]) / 2;
    return Array.from({ length: n }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)] as P2);
  }
  return [[s.min[0], s.min[1]], [s.max[0], s.min[1]], [s.max[0], s.max[1]], [s.min[0], s.max[1]]];
}

export type ShapeType = 'rect' | 'circle' | 'polygon' | 'poly' | 'gear' | 'text' | 'hole' | 'slot' | 'path';

export interface TextSpec { s: string; size: number; bold: boolean }
/**
 * Which edge a fillet means, so it can follow the edge when shapes change:
 * the shape (or body) whose box the edge lies on, which copy of it, and where
 * in that box (0..1 along each world axis).
 */
export interface EdgeRef { owner: string; inst: number; rel: Vec3 }
export interface FilletSpec { mode: 'fillet' | 'chamfer'; size: number; edges: Vec3[]; refs?: (EdgeRef | null)[] }

/** Repeat a feature: in a row (step each time) or round a centre. World coordinates. */
export interface Pattern {
  kind: 'linear' | 'circular';
  count: number;
  step: Vec3;         // linear
  center: Vec3;       // circular
  axis: Vec3;         // circular: turn about this direction
  angle: number;      // circular: degrees from the first copy to the last (360 = all the way round)
}

/** A mirrored copy across the plane where world axis `axis` = `at`. */
export interface Mirror { axis: 0 | 1 | 2; at: number }

export interface Feature {
  id: string;
  type: ShapeType | 'fillet';
  view: ViewName;     // the view it was drawn in: its profile lives in that view's (u, v)
  cu: number;         // centre, in the view's u/v (mm)
  cv: number;
  w: number;          // rect width/height (u/v); text: its measured size
  h: number;
  r: number;          // circle radius; polygon: centre to corner
  corner: number;     // corner radius for every corner (rect, polygon, poly)
  corners?: number[]; // per corner, overriding corner (rect: 0 (-u,-v) 1 (+u,-v) 2 (+u,+v) 3 (-u,+v))
  sides?: number;     // polygon
  rot?: number;       // polygon / gear / text / slot: turned this many degrees
  pts?: P2[];         // poly: corners relative to (cu, cv); path: its points, start to end
  stroke?: number;    // path (an open line): how wide it is made (printed), mm. A router follows its centre line.
  caps?: [Cap, Cap];  // path: how its start and end are finished (default round, round). Printing only.
  dash?: Dash;        // path: printed as dashes or dots (default solid). Printing only.
  bulges?: number[];  // poly: side k (corner k to k+1) bowed into an arc; how far its middle sits right of the straight side, going corner k to k+1 (mm)
  curves?: (Ctrl | null)[];   // poly: side k a Bézier curve: its two handles (relative to cu, cv), going corner k to k+1 (the pen tool)
  smooth?: boolean[];         // poly: corner k is a smooth point (its two handles move as one)
  gear?: GearSpec;
  hole?: HoleSpec;    // hole: its screw, kind and sizes (r is the bore radius)
  fit?: boolean;      // grow by the part's printer fit (default: on for holes and cut slots)
  text?: TextSpec;
  fillet?: FilletSpec;
  d0: number;         // start: the face it was drawn on, as depth toward the viewer
  d1: number;         // finish: the other end
  op: 'add' | 'cut';
  through: boolean;   // cut: run right through the part
  far?: boolean;      // drawn on the far face, seen through the part (the hidden-line tool)
  pattern?: Pattern;
  mirror?: Mirror;
  exprs?: Record<string, string>;   // boxes typed as a formula of named sizes (see sizes.ts BINDS)
  teardrop?: boolean; // circle / hole drawn sideways to the bed: a 45° point on top so it prints without support
  revolve?: Revolve;  // spun round a centre line in its view instead of pushed straight in
  group?: string;     // grouped (⌘G): clicking one picks the whole group; double-click picks just this one
  comp?: { name: string; inst: string; k: number };   // part of a copy of a component (components.ts): which, which copy, which of its shapes
  layer?: string;     // the object layer it's on (layers.ts); none: the first object layer
}

/** Shapes grouped with any of these (the ids plus every other member of their groups). */
export function withGroups(features: Feature[], ids: string[]): string[] {
  const groups = new Set(ids.map((id) => features.find((f) => f.id === id)?.group).filter(Boolean));
  if (!groups.size) return ids;
  return [...new Set([...ids, ...features.filter((f) => f.group && groups.has(f.group)).map((f) => f.id)])];
}

/**
 * A shape spun round a centre line lying in its view (a knob, spacer, pulley):
 * the line goes through (cu, cv) + at in the direction dir, on the shape's
 * face (d0). angle: how far round, 360 for all the way.
 */
export interface Revolve { at: P2; dir: P2; angle: number; prev?: [number, number] }

/** A hollow body: walls this thick, one face left open (or none: a closed box). */
export interface Shell { wall: number; open: ViewName | 'none' }

/** A drafting dimension on a view: the size of a shape along one of the view's axes. */
export interface Dim {
  id: string;
  target: string;     // feature id or 'stock'
  view: ViewName;
  axis: 'u' | 'v' | 'dia';
  off: number;        // how far from the shape the dimension line sits (mm, outward)
}

/** A measure guide: a measurement dropped on the sheet (the measure tool, click then click). Not part of the solid. */
export interface MeasureGuide {
  id: string;
  view: ViewName;
  a: [number, number];
  b: [number, number];
}

/** A ruler guide: a line dragged out of a ruler, at one value along a world axis (0 X, 1 Y, 2 Z); shown in every view that has that axis. */
export interface RulerGuide {
  id: string;
  axis: number;
  value: number;      // mm
}

export interface Project {
  version: 1;
  base?: { model: string };   // the body is a model from the library (an STL) instead of a block
  name: string;
  units: 'mm' | 'in';
  fit?: number;       // printer fit: holes print this much small, so they're made this much bigger across (mm)
  precision: number;  // decimals shown
  grid: number;       // snap increment, mm
  stock: Stock;
  views: ViewName[];  // shown views
  features: Feature[];
  dims?: Dim[];
  shell?: Shell;                       // the body is hollowed out
  sizes?: { name: string; expr: string }[];   // named sizes: wall = 2
  exprs?: Record<string, string>;      // the body's boxes typed as formulas
  sections?: Section[];                // section views (SECTION A–A): see section.ts
  area?: Area;                         // the drawing area (printer bed, sheet of stock): framed on every view
  measures?: MeasureGuide[];           // measure guides dropped on the sheet
  rulerGuides?: RulerGuide[];          // guides dragged out of the rulers (shapes snap to them)
  components?: Record<string, import('./components.js').CompDef>;   // the components this part has copies of, as last seen
  layers?: import('./layers.js').Layer[];   // object and sketch layers, bottom first (layers.ts); none: one object layer
  layer?: string;                      // the object layer new shapes go on
  images?: Record<string, string>;     // sketch layers' pictures (data URLs), by key: kept out of undo and the autosave
}

/** The drawing area: width (X) × depth (Y) × height (Z) in mm, centred on X/Y, standing on Z = 0. */
export interface Area { w: number; d: number; h: number }

export const AREA_PRESETS: { id: string; name: string; area: Area | null }[] = [
  { id: 'ender3', name: 'Ender 3 bed (220 × 220 × 250 mm)', area: { w: 220, d: 220, h: 250 } },
  { id: 'small', name: 'Small (100 × 100 × 100 mm)', area: { w: 100, d: 100, h: 100 } },
  { id: 'shopbot', name: 'ShopBot sheet (4 × 8 ft, 3/4 in)', area: { w: 2438.4, d: 1219.2, h: 19.05 } },
  { id: 'none', name: 'No drawing area', area: null },
];

/** The drawing area as a world box, or null. */
export function areaBox(p: Project): [Vec3, Vec3] | null {
  const a = p.area;
  if (!a || !(a.w > 0) || !(a.d > 0) || !(a.h > 0)) return null;
  return [[-a.w / 2, -a.d / 2, 0], [a.w / 2, a.d / 2, a.h]];
}

export function newProject(): Project {
  return {
    version: 1,
    name: 'part',
    units: 'mm',
    precision: 2,
    grid: 1,
    stock: { min: [-10, -10, 0], max: [10, 10, 20] },
    views: ['top'],
    features: [],
    dims: [],
  };
}

let seq = 0;
export function newId(): string {
  seq += 1;
  return `f${Date.now().toString(36)}${seq}`;
}

export const isShape = (f: Feature) => f.type !== 'fillet';

/** The default printer fit for new parts (mm on a hole's diameter). */
export const DEFAULT_FIT = 0.2;

/** Does this feature take the part's printer fit? Holes and cut slots do unless told not to; other cuts only when asked. */
export function takesFit(f: Feature): boolean {
  if (f.type === 'hole') return f.hole?.kind !== 'drill' && f.fit !== false;   // a drilled hole is the bit's size
  if (f.op !== 'cut') return false;
  if (f.fit !== undefined) return f.fit;
  return f.type === 'slot';
}

/** How much bigger across this feature is made for the printer (mm), 0 when it doesn't take fit. */
export function fitOf(f: Feature, p: Project): number {
  return takesFit(f) ? Math.max(0, p.fit ?? 0) : 0;
}

/** Which way is "into the material" for a feature, in its depth: -1 from the near face, +1 from the far face. */
export const into = (f: Feature) => (f.far ? 1 : -1);

/** The feature's extruded depth range [lo, hi] (depth toward its viewer). */
export function depthRange(f: Feature, p: Project): [number, number] {
  if (f.op === 'cut' && f.through) {
    if (f.far) return [Math.min(f.d0, f.d1), Math.max(nearDepth(f.view, p) + 1, f.d0)];
    return [Math.min(farDepth(f.view, p) - 1, f.d0), Math.max(f.d0, f.d1)];
  }
  return [Math.min(f.d0, f.d1), Math.max(f.d0, f.d1)];
}

/** The depth (toward the viewer) of the far side of everything in the project. */
export function farDepth(view: ViewName, p: Project): number {
  return depthSpan(view, p)[0];
}

/** The depth of the near side of everything in the project. */
export function nearDepth(view: ViewName, p: Project): number {
  return depthSpan(view, p)[1];
}

function depthSpan(view: ViewName, p: Project): [number, number] {
  const v = VIEWS[view];
  let lo = Infinity, hi = -Infinity;
  const take = (c: Vec3) => { const d = dot(c, v.eye); lo = Math.min(lo, d); hi = Math.max(hi, d); };
  if (!p.stock.off) for (const c of boxCorners(p.stock.min, p.stock.max)) take(c);
  for (const f of p.features) {
    if (f.op !== 'add' || !isShape(f)) continue;
    for (const c of featureCorners(f)) take(c);
  }
  if (lo === Infinity) return [0, 0];
  return [lo, hi];
}

export function dot(a: Vec3, b: Vec3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

export function boxCorners(a: Vec3, b: Vec3): Vec3[] {
  const out: Vec3[] = [];
  for (const x of [a[0], b[0]]) for (const y of [a[1], b[1]]) for (const z of [a[2], b[2]]) out.push([x, y, z]);
  return out;
}

// ------------------------------------------------------------ outlines

/** The corners of a straight-sided shape, in its view's (u, v), going round anticlockwise. */
export function verts(f: Feature): P2[] | null {
  if (f.type === 'rect') {
    const hw = f.w / 2, hh = f.h / 2;
    return [[f.cu - hw, f.cv - hh], [f.cu + hw, f.cv - hh], [f.cu + hw, f.cv + hh], [f.cu - hw, f.cv + hh]];
  }
  if (f.type === 'polygon') {
    const n = Math.max(3, Math.round(f.sides || 6));
    // a flat side at the bottom, then turned by rot
    const a0 = -Math.PI / 2 + Math.PI / n + ((f.rot || 0) * Math.PI) / 180;
    return Array.from({ length: n }, (_, k) => [f.cu + f.r * Math.cos(a0 + (2 * Math.PI * k) / n), f.cv + f.r * Math.sin(a0 + (2 * Math.PI * k) / n)] as P2);
  }
  if (f.type === 'poly' && f.pts && f.pts.length >= 3) return polyPath(f).pts;
  return null;
}

/**
 * An outline's corners going round anticlockwise, with each side's bulge
 * (side k runs from corner k to k+1; + bows it out to the right of travel,
 * which is outward for an anticlockwise outline).
 */
export function polyPath(f: Feature): { pts: P2[]; bulge: number[]; curve: (Ctrl | null)[] } {
  const pts = (f.pts || []).map(([u, v]) => [f.cu + u, f.cv + v] as P2);
  const n = pts.length;
  const b = Array.from({ length: n }, (_, k) => f.bulges?.[k] || 0);
  const c = Array.from({ length: n }, (_, k) => {
    const q = f.curves?.[k];
    return q ? [[f.cu + q[0][0], f.cv + q[0][1]], [f.cu + q[1][0], f.cv + q[1][1]]] as Ctrl : null;
  });
  if (signedArea(pts) >= 0) return { pts, bulge: b, curve: c };
  // reversed: new side k joins old corners n-1-k and n-2-k, i.e. old side n-2-k run backwards
  const old = (k: number) => ((n - 2 - k) % n + n) % n;
  return {
    pts: pts.reverse(),
    bulge: Array.from({ length: n }, (_, k) => -b[old(k)]),
    curve: Array.from({ length: n }, (_, k) => { const q = c[old(k)]; return q ? [q[1], q[0]] as Ctrl : null; }),
  };
}

/** A Bézier side's two handles (going corner k to k+1). */
export type Ctrl = [P2, P2];

/** Does an outline have any bowed or curved sides? */
export const hasArcs = (f: Feature) => f.type === 'poly' && (!!f.bulges?.some((x) => Math.abs(x) > 1e-9) || !!f.curves?.some((c) => !!c));

/** A point on a cubic Bézier, t from 0 to 1. */
export function bezierAt(a: P2, c1: P2, c2: P2, b: P2, t: number): P2 {
  const s = 1 - t;
  return [s * s * s * a[0] + 3 * s * s * t * c1[0] + 3 * s * t * t * c2[0] + t * t * t * b[0],
    s * s * s * a[1] + 3 * s * s * t * c1[1] + 3 * s * t * t * c2[1] + t * t * t * b[1]];
}

/** The middle of a bowed side: the chord's middle moved off it by the bulge (+ to the right of travel: outward on an anticlockwise outline). */
export function bulgeMid(a: P2, b: P2, s: number): P2 {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
  return [(a[0] + b[0]) / 2 + (dy / L) * s, (a[1] + b[1]) / 2 - (dx / L) * s];
}

/** A slot's outline as two straights and two half circles: [start, (line to) p1, (arc via m1 to) p2, (line to) p3, (arc via m3 back to) start]. */
export function slotPath(f: Feature, grow = 0): { a: P2; b: P2; c: P2; d: P2; m1: P2; m2: P2 } | null {
  let L = f.w + grow, W = f.h + grow, rot = f.rot || 0;
  if (L <= 1e-6 || W <= 1e-6) return null;
  if (W > L) { [L, W] = [W, L]; rot += 90; }
  const r = W / 2, k = L / 2 - r;
  const pts = rotatePts([[-k, -r], [k, -r], [k, r], [-k, r], [k + r, 0], [-k - r, 0]], 0, 0, rot).map(([x, y]) => [f.cu + x, f.cv + y] as P2);
  return { a: pts[0], b: pts[1], c: pts[2], d: pts[3], m1: pts[4], m2: pts[5] };
}

export function signedArea(pts: P2[]): number {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1]);
  return a / 2;
}

/** Corner radius at each corner, each limited so neighbouring rounds fit on their side. */
export function cornerRadii(f: Feature): number[] {
  const v = verts(f);
  if (!v) return [];
  const n = v.length;
  const pp = f.type === 'poly' ? polyPath(f) : null;
  const bent = (k: number) => !!pp && (Math.abs(pp.bulge[k]) > 1e-9 || !!pp.curve[k]);
  const want = Array.from({ length: n }, (_, i) => {
    if (bent(i) || bent((i + n - 1) % n)) return 0;   // a corner next to an arc or curve stays sharp
    return Math.max(0, (f.corners && f.corners[i] !== undefined ? f.corners[i] : f.corner) || 0);
  });
  return want.map((r, i) => {
    if (r <= 0) return 0;
    const P = v[i], A = v[(i + n - 1) % n], B = v[(i + 1) % n];
    const la = Math.hypot(A[0] - P[0], A[1] - P[1]), lb = Math.hypot(B[0] - P[0], B[1] - P[1]);
    const th = angleAt(A, P, B);
    if (th < 1e-6 || th > Math.PI - 1e-6) return 0;
    // the round may use at most half of each side next to it
    const tmax = Math.min(la, lb) / 2;
    return Math.min(r, tmax * Math.tan(th / 2));
  });
}

function angleAt(A: P2, P: P2, B: P2): number {
  const ux = A[0] - P[0], uy = A[1] - P[1], vx = B[0] - P[0], vy = B[1] - P[1];
  const c = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy));
  return Math.acos(Math.max(-1, Math.min(1, c)));
}

/**
 * A rounded corner at P (coming from A, going to B): where the round starts
 * and ends on the two sides, and a point half way round it.
 */
export function roundCorner(A: P2, P: P2, B: P2, r: number): { t1: P2; t2: P2; mid: P2 } | null {
  if (r <= 1e-9) return null;
  const th = angleAt(A, P, B);
  if (th < 1e-6 || th > Math.PI - 1e-6) return null;
  const ua = norm([A[0] - P[0], A[1] - P[1]]), ub = norm([B[0] - P[0], B[1] - P[1]]);
  const t = r / Math.tan(th / 2);
  const bis = norm([ua[0] + ub[0], ua[1] + ub[1]]);
  const dc = r / Math.sin(th / 2);
  const C: P2 = [P[0] + bis[0] * dc, P[1] + bis[1] * dc];
  return { t1: [P[0] + ua[0] * t, P[1] + ua[1] * t], t2: [P[0] + ub[0] * t, P[1] + ub[1] * t], mid: [C[0] - bis[0] * r, C[1] - bis[1] * r] };
}

const norm = (v: P2): P2 => { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; };

/** The straight part of each side (side k runs from corner k to corner k+1). */
export function sideSegs(f: Feature): P2[][] {
  const v = verts(f);
  if (!v) return [];
  const r = cornerRadii(f), n = v.length;
  return v.map((P, k) => {
    const Q = v[(k + 1) % n];
    const rc0 = roundCorner(v[(k + n - 1) % n], P, Q, r[k]);
    const rc1 = roundCorner(P, Q, v[(k + 2) % n], r[(k + 1) % n]);
    return [rc0 ? rc0.t2 : P, rc1 ? rc1.t1 : Q];
  });
}

/** The corner two sides share, or -1 (side k joins corners k and k+1). */
export function sharedCorner(a: number, b: number, n = 4): number {
  if ((a + 1) % n === b) return b;
  if ((b + 1) % n === a) return a;
  return -1;
}

/** The outline in the feature's own view (u, v), closed. Rings and text use their outside. */
/** Which way is up (world +Z) in a view, as a unit (u, v); null when the view looks straight up or down. */
export function upIn(view: ViewName): P2 | null {
  const V = VIEWS[view], u = V.uDir[2], v = V.vDir[2], l = Math.hypot(u, v);
  return l < 1e-9 ? null : [u / l, v / l];
}

/** Can this shape be spun round (revolved)? Plain outlines: rectangles, line outlines, circles, slots, polygons. */
export const canRevolve = (f: Feature) => ['rect', 'poly', 'circle', 'slot', 'polygon'].includes(f.type);

export type RevolveSide = 'left' | 'right' | 'bottom' | 'top';

/** A centre line along one side of the shape's box (where half a profile is usually drawn against it). */
export function revolveAxis(f: Feature, side: RevolveSide): Pick<Revolve, 'at' | 'dir'> {
  const pts = profile({ ...f, revolve: undefined }, 48).map(([u, v]) => [u - f.cu, v - f.cv] as P2);
  const us = pts.map((q) => q[0]), vs = pts.map((q) => q[1]);
  const r = (x: number) => +x.toFixed(9);
  if (side === 'left') return { at: [r(Math.min(...us)), 0], dir: [0, 1] };
  if (side === 'right') return { at: [r(Math.max(...us)), 0], dir: [0, 1] };
  if (side === 'bottom') return { at: [0, r(Math.min(...vs))], dir: [1, 0] };
  return { at: [0, r(Math.max(...vs))], dir: [1, 0] };
}

/** Does the shape cross its centre line (which makes a solid that folds through itself)? */
export function revolveCrosses(f: Feature): boolean {
  if (!f.revolve) return false;
  const { at, dir } = f.revolve;
  const side = profile({ ...f, revolve: undefined }, 48).map(([u, v]) => (u - f.cu - at[0]) * dir[1] - (v - f.cv - at[1]) * dir[0]);
  const tol = 1e-6;
  return side.some((s) => s > tol) && side.some((s) => s < -tol);
}

/**
 * A sphere of radius r centred at (cu, cv) on the view, depth d: a half circle
 * (two quarter arcs) spun round its straight side. Resize it like any shape.
 */
export function sphereFeature(view: ViewName, cu: number, cv: number, d: number, r: number): Feature {
  const sag = +(r * (1 - Math.SQRT1_2)).toFixed(6);
  return {
    id: newId(), type: 'poly', view, cu: cu + r / 2, cv, w: 0, h: 0, r: 0, corner: 0,
    pts: [[-r / 2, -r], [r / 2, 0], [-r / 2, r]],
    bulges: [sag, sag, 0],
    d0: d, d1: d, op: 'add', through: false,
    revolve: { at: [-r / 2, 0], dir: [0, 1], angle: 360 },
  };
}

/** Can this shape be a teardrop? A round hole or circle drawn on a side view. */
export const canTeardrop = (f: Feature) => (f.type === 'circle' || f.type === 'hole') && upIn(f.view) !== null;

/**
 * A teardrop: the circle of radius R round (cu, cv), with its top replaced by
 * two 45° sides meeting in a point straight above (the printer can build that
 * without support). up is world +Z in the view.
 */
export function teardropPoints(cu: number, cv: number, R: number, up: P2, segs = 48): P2[] {
  const a0 = Math.atan2(up[1], up[0]);
  const out: P2[] = [];
  // the round part: from 45° past the top, round the bottom, to 45° before it
  const n = Math.max(8, Math.round((segs * 3) / 4));
  for (let i = 0; i <= n; i++) {
    const a = a0 + Math.PI / 4 + (i / n) * (Math.PI * 3 / 2);
    out.push([cu + R * Math.cos(a), cv + R * Math.sin(a)]);
  }
  out.push([cu + up[0] * R * Math.SQRT2, cv + up[1] * R * Math.SQRT2]);
  return out;
}

/** How an open line's end is finished: round (half a circle past the point), flat (stops at the point), square (stops half the width past it), arrow. */
export type Cap = 'round' | 'flat' | 'square' | 'arrow';
/** An open line printed broken up: dashes len long with gaps between, or dots (the line's width across) gap apart. */
export interface Dash { kind: 'dash' | 'dot'; len: number; gap: number }
/** An arrow head, in line widths: how long, and how wide across its base. */
export const ARROW_LEN = 4, ARROW_WIDE = 3;

/** The default width of a new open line (mm). */
export const DEFAULT_STROKE = 1;

/** An open line's centre line, start to end, curves as short straights, in its view's (u, v). */
export function centreLine(f: Feature): P2[] {
  const pts = (f.pts || []).map(([u, v]) => [f.cu + u, f.cv + v] as P2);
  const out: P2[] = [];
  pts.forEach((P, k) => {
    out.push(P);
    const Q = pts[k + 1], q = f.curves?.[k];
    if (Q && q) {
      const c1: P2 = [f.cu + q[0][0], f.cv + q[0][1]], c2: P2 = [f.cu + q[1][0], f.cv + q[1][1]];
      for (let i = 1; i < 16; i++) out.push(bezierAt(P, c1, c2, Q, i / 16));
    }
  });
  return out;
}

/**
 * An open line made its width: round ends and round bends, as one outline
 * (anticlockwise). A line that crosses itself keeps its outside only.
 */
export function strokeOutline(line: P2[], width: number): P2[] {
  if (line.length < 2 || !(width > 0)) return [];
  const S = 1e4;
  const co = new ClipperLib.ClipperOffset(2, 0.002 * S);
  co.AddPath(line.map(([x, y]) => ({ X: Math.round(x * S), Y: Math.round(y * S) })), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etOpenRound);
  const out: { X: number; Y: number }[][] = [];
  co.Execute(out, (width / 2) * S);
  if (!out.length) return [];
  const pts = out.map((p) => p.map((q) => [q.X / S, q.Y / S] as P2));
  pts.sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)));
  const best = pts[0];
  return signedArea(best) >= 0 ? best : best.reverse();
}

const SC = 1e4;
type IP = { X: number; Y: number }[];
const toIP = (pts: P2[]): IP => pts.map(([x, y]) => ({ X: Math.round(x * SC), Y: Math.round(y * SC) }));
const fromIP = (p: IP): P2[] => p.map((q) => [q.X / SC, q.Y / SC] as P2);
const lenOf = (pts: P2[]) => pts.reduce((a, q, i) => (i ? a + Math.hypot(q[0] - pts[i - 1][0], q[1] - pts[i - 1][1]) : 0), 0);

/** The stretch of a polyline from distance a to b along it. */
function between(pts: P2[], a: number, b: number): P2[] {
  const out: P2[] = [];
  let run = 0;
  const at = (i: number, s: number): P2 => {
    const P = pts[i], Q = pts[i + 1], L = Math.hypot(Q[0] - P[0], Q[1] - P[1]) || 1;
    return [P[0] + ((Q[0] - P[0]) * s) / L, P[1] + ((Q[1] - P[1]) * s) / L];
  };
  for (let i = 0; i + 1 < pts.length; i++) {
    const L = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    const s0 = Math.max(a, run), s1 = Math.min(b, run + L);
    if (s1 >= s0 - 1e-9 && L > 0) {
      if (!out.length) out.push(at(i, s0 - run));
      out.push(at(i, s1 - run));
    }
    run += L;
    if (run >= b) break;
  }
  return out;
}

function circlePts(c: P2, r: number, n = 40): P2[] {
  return Array.from({ length: n }, (_, k) => [c[0] + r * Math.cos((2 * Math.PI * k) / n), c[1] + r * Math.sin((2 * Math.PI * k) / n)] as P2);
}

/**
 * An open line made its width, as printed: its caps (round, flat, square,
 * arrow) at the two ends, round bends, broken into dashes or dots if set.
 * One or more outlines, anticlockwise (a line crossing itself keeps its outside).
 */
export function strokeRegions(f: Feature, plain = false): P2[][] {
  let line = centreLine(f);
  const w = f.stroke ?? DEFAULT_STROKE;
  if (line.length < 2 || !(w > 0)) return [];
  const caps: [Cap, Cap] = f.caps ?? ['round', 'round'];
  const total = lenOf(line);
  if (total < 1e-9) return [];
  const extra: P2[][] = [];
  const dirAt = (P: P2, Q: P2): P2 => { const L = Math.hypot(Q[0] - P[0], Q[1] - P[1]) || 1; return [(Q[0] - P[0]) / L, (Q[1] - P[1]) / L]; };
  // arrow heads: the line stops at the head's base, the head's tip on the end point
  let a0 = 0, a1 = total;
  const head = (tip: P2, back: P2) => {
    const d = dirAt(back, tip), L = Math.min(ARROW_LEN * w, room), H = (ARROW_WIDE * w) / 2;
    const base: P2 = [tip[0] - d[0] * L, tip[1] - d[1] * L];
    extra.push([tip, [base[0] - d[1] * H, base[1] + d[0] * H], [base[0] + d[1] * H, base[1] - d[0] * H]]);
  };
  const room = total / 2;
  // the head points the way the line runs at its end
  if (caps[0] === 'arrow') { a0 = Math.min(ARROW_LEN * w, room) * 0.98; head(line[0], line[1]); }
  if (caps[1] === 'arrow') { a1 = total - Math.min(ARROW_LEN * w, room) * 0.98; head(line[line.length - 1], line[line.length - 2]); }
  if (a0 > 0 || a1 < total) line = between(line, a0, a1);
  const dotted = !plain && f.dash?.kind === 'dot';     // dots are round already: only arrows go on their ends
  // square ends stick out half the width past the point
  const S = line.length;
  if (caps[0] === 'square' && !dotted) { const d = dirAt(line[1], line[0]); line[0] = [line[0][0] + d[0] * w / 2, line[0][1] + d[1] * w / 2]; }
  if (caps[1] === 'square' && !dotted) { const d = dirAt(line[S - 2], line[S - 1]); line[S - 1] = [line[S - 1][0] + d[0] * w / 2, line[S - 1][1] + d[1] * w / 2]; }
  if (caps[0] === 'round' && !dotted) extra.push(circlePts(line[0], w / 2));
  if (caps[1] === 'round' && !dotted) extra.push(circlePts(line[S - 1], w / 2));
  // the pieces: the whole line, or its dashes, or its dots
  const L = lenOf(line), dash = plain ? undefined : f.dash;
  const pieces: P2[][] = [];
  if (dash?.kind === 'dot') {
    const step = Math.max(w + Math.max(0, dash.gap), w * 0.5);
    const n = Math.max(1, Math.floor(L / step + 1e-9));
    const off = (L - n * step) / 2;                     // centred along the line, the same space left at each end
    for (let k = 0; k <= n; k++) { const at = between(line, 0, Math.min(L, off + k * step)).at(-1)!; extra.push(circlePts(at, w / 2, 24)); }
  } else if (dash?.kind === 'dash' && dash.len > 1e-6) {
    const g = Math.max(0, dash.gap);
    for (let s = 0; s < L - 1e-9; s += dash.len + g) pieces.push(between(line, s, Math.min(L, s + dash.len)));
  } else pieces.push(line);
  const co = new ClipperLib.ClipperOffset(2, 0.002 * SC);
  for (const pc of pieces) if (pc.length >= 2) co.AddPath(toIP(pc), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etOpenButt);
  const body: IP[] = [];
  co.Execute(body, (w / 2) * SC);
  const c = new ClipperLib.Clipper();
  c.AddPaths(body, ClipperLib.PolyType.ptSubject, true);
  c.AddPaths(extra.map((e) => toIP(signedArea(e) >= 0 ? e : [...e].reverse())), ClipperLib.PolyType.ptClip, true);
  const out: IP[] = [];
  c.Execute(ClipperLib.ClipType.ctUnion, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return out.map(fromIP).filter((q) => q.length >= 3 && signedArea(q) > 1e-9);
}

export function profile(f: Feature, segs = 48): P2[] {
  // an open line's outline as one piece (no dashes): for picking it and its box
  if (f.type === 'path') return strokeRegions(f, true).sort((a, b) => signedArea(b) - signedArea(a))[0] ?? [];
  if (f.teardrop && canTeardrop(f) && !(f.type === 'hole' && f.hole?.kind === 'shaft')) {
    const R = f.type === 'hole' && f.hole ? f.hole.d / 2 : f.r;
    return teardropPoints(f.cu, f.cv, R, upIn(f.view)!, segs);
  }
  if (f.type === 'circle') {
    return Array.from({ length: segs }, (_, i) => [f.cu + f.r * Math.cos((i / segs) * 2 * Math.PI), f.cv + f.r * Math.sin((i / segs) * 2 * Math.PI)] as P2);
  }
  if (f.type === 'gear' && f.gear) return gearProfile(f).outer;
  if (f.type === 'hole' && f.hole) {
    if (f.hole.kind === 'shaft') return shaftPoints(f.cu, f.cv, f.hole, 0, segs);
    const R = f.hole.d / 2;
    return Array.from({ length: segs }, (_, i) => [f.cu + R * Math.cos((i / segs) * 2 * Math.PI), f.cv + R * Math.sin((i / segs) * 2 * Math.PI)] as P2);
  }
  if (f.type === 'slot') {
    const s = slotPath(f);
    if (!s) return [];
    return [...arcPoints(s.b, s.m1, s.c, 12), ...arcPoints(s.d, s.m2, s.a, 12)];
  }
  if (hasArcs(f)) {
    const { pts, bulge, curve } = polyPath(f), n = pts.length, out: P2[] = [];
    pts.forEach((P, k) => {
      const Q = pts[(k + 1) % n], c = curve[k];
      if (c) for (let i = 0; i < 16; i++) out.push(bezierAt(P, c[0], c[1], Q, i / 16));
      else if (Math.abs(bulge[k]) > 1e-9) out.push(...arcPoints(P, bulgeMid(P, Q, bulge[k]), Q, 16).slice(0, -1));
      else out.push(P);
    });
    return out;
  }
  if (f.type === 'text') {
    const hw = f.w / 2, hh = f.h / 2;
    return rotatePts([[f.cu - hw, f.cv - hh], [f.cu + hw, f.cv - hh], [f.cu + hw, f.cv + hh], [f.cu - hw, f.cv + hh]], f.cu, f.cv, f.rot || 0);
  }
  const v = verts(f);
  if (!v) return [];
  const r = cornerRadii(f), n = v.length;
  const out: P2[] = [];
  v.forEach((P, i) => {
    const rc = roundCorner(v[(i + n - 1) % n], P, v[(i + 1) % n], r[i]);
    if (!rc) { out.push(P); return; }
    // the round, as a few points from t1 to t2 through mid
    const arc = arcPoints(rc.t1, rc.mid, rc.t2, 8);
    out.push(...arc);
  });
  return out;
}

/** Points on the circle through a, m, b, from a to b. */
export function arcPoints(a: P2, m: P2, b: P2, n: number): P2[] {
  const [cx, cy, R] = circle3(a, m, b);
  if (!Number.isFinite(R)) return [a, b];
  const a0 = Math.atan2(a[1] - cy, a[0] - cx), am = Math.atan2(m[1] - cy, m[0] - cx), a1 = Math.atan2(b[1] - cy, b[0] - cx);
  // go the way that passes through m
  const norm2 = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const span = norm2(am - a0) < norm2(a1 - a0) ? norm2(a1 - a0) : -norm2(a0 - a1);
  const out: P2[] = [];
  for (let i = 0; i <= n; i++) { const t = a0 + (span * i) / n; out.push([cx + R * Math.cos(t), cy + R * Math.sin(t)]); }
  return out;
}

function circle3(a: P2, b: P2, c: P2): [number, number, number] {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12) return [0, 0, Infinity];
  const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
  const x = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const y = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  return [x, y, Math.hypot(a[0] - x, a[1] - y)];
}

export function rotatePts(pts: P2[], cu: number, cv: number, deg: number): P2[] {
  if (!deg) return pts;
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  return pts.map(([x, y]) => [cu + (x - cu) * c - (y - cv) * s, cv + (x - cu) * s + (y - cv) * c]);
}

/** A gear's outline: outside, and for a ring the toothed hole. */
export function gearProfile(f: Feature): { outer: P2[]; hole?: P2[] } {
  const g = f.gear!;
  const rot = f.rot || 0;
  if (g.kind === 'rack') return { outer: place(rackOutline(g.module, g.teeth, g.pa, g.rim, g.backlash), f.cu, f.cv, rot) };
  if (g.kind === 'ring') {
    const R = outerRadius(g);
    const outer = Array.from({ length: 96 }, (_, i) => [f.cu + R * Math.cos((i / 96) * 2 * Math.PI), f.cv + R * Math.sin((i / 96) * 2 * Math.PI)] as P2);
    // the tooth spaces are the shape of an external gear's teeth, with the clearance the other way
    return { outer, hole: place(gearOutline(g.module, g.teeth, g.pa, 1.25, 1, -g.backlash), f.cu, f.cv, rot) };
  }
  return { outer: place(gearOutline(g.module, g.teeth, g.pa, 1, 1.25, g.backlash), f.cu, f.cv, rot) };
}

/** The feature's extent in its own view: [u0, v0, u1, v1]. */
export function bounds2d(f: Feature): [number, number, number, number] {
  if (f.type === 'circle') return [f.cu - f.r, f.cv - f.r, f.cu + f.r, f.cv + f.r];
  if (f.type === 'hole' && f.hole) { const R = holeOuterD(f.hole) / 2; return [f.cu - R, f.cv - R, f.cu + R, f.cv + R]; }
  if (f.type === 'gear' && f.gear && f.gear.kind !== 'rack') {
    const R = Math.max(outerRadius(f.gear), f.gear.hubD / 2);
    return [f.cu - R, f.cv - R, f.cu + R, f.cv + R];
  }
  const pts = f.type === 'rect' || f.type === 'polygon' || (f.type === 'poly' && !hasArcs(f)) ? verts(f) || [] : profile(f);
  if (!pts.length) return [f.cu, f.cv, f.cu, f.cv];
  const us = pts.map((p) => p[0]), vs = pts.map((p) => p[1]);
  return [Math.min(...us), Math.min(...vs), Math.max(...us), Math.max(...vs)];
}

/** The feature's depth extent including a gear's hub (which sits on the start side). */
export function depthExtent(f: Feature, p: Project): [number, number] {
  const [lo, hi] = depthRange(f, p);
  if (f.type === 'gear' && f.gear && f.gear.hubLen > 0 && f.gear.hubD > 0) {
    const out = f.d1 >= f.d0 ? -1 : 1;     // the hub sticks out the other way from the teeth
    const end = f.d0 + out * f.gear.hubLen;
    return [Math.min(lo, end), Math.max(hi, end)];
  }
  return [lo, hi];
}

/** The 8 corners of the feature's bounding prism, in world coordinates (through cuts: just their drawn depth). */
export function featureCorners(f: Feature, p?: Project): Vec3[] {
  const v = VIEWS[f.view];
  if (f.revolve && canRevolve(f)) {
    // the box round the spun shape: its length along the centre line, its radius every way across
    const { at, dir } = f.revolve;
    const ou = f.cu + at[0], ov = f.cv + at[1];
    let s0 = Infinity, s1 = -Infinity, R = 0;
    for (const [u, w] of profile({ ...f, revolve: undefined }, 48)) {
      const du = u - ou, dv = w - ov, s = du * dir[0] + dv * dir[1];
      s0 = Math.min(s0, s); s1 = Math.max(s1, s); R = Math.max(R, Math.abs(du * dir[1] - dv * dir[0]));
    }
    const out: Vec3[] = [];
    for (const s of [s0, s1]) for (const a of [-R, R]) for (const d of [-R, R])
      out.push(v.toWorld(ou + dir[0] * s - dir[1] * a, ov + dir[1] * s + dir[0] * a, f.d0 + d));
    return out;
  }
  const [lo, hi] = p ? depthExtent(f, p) : [Math.min(f.d0, f.d1), Math.max(f.d0, f.d1)];
  const [u0, v0, u1, v1] = bounds2d(f);
  const out: Vec3[] = [];
  for (const u of [u0, u1]) for (const vv of [v0, v1]) for (const d of [lo, hi]) out.push(v.toWorld(u, vv, d));
  return out;
}

export { pitchRadius, outerRadius };

// ------------------------------------------------------------ copies (pattern, mirror)

/** A rigid move of a copy: applied in order. */
export type Op =
  | { t: Vec3 }
  | { rot: number; c: Vec3; ax: Vec3 }
  | { mir: 0 | 1 | 2; at: number };

/** Every copy of a feature as a list of moves; the first is the feature itself (no moves). */
export function instances(f: Feature): Op[][] {
  let list: Op[][] = [[]];
  const pt = f.pattern;
  if (pt && pt.count > 1) {
    list = [];
    for (let k = 0; k < pt.count; k++) {
      if (pt.kind === 'linear') list.push(k ? [{ t: [pt.step[0] * k, pt.step[1] * k, pt.step[2] * k] }] : []);
      else {
        const full = Math.abs(Math.abs(pt.angle) - 360) < 1e-9;
        const each = pt.angle / (full ? pt.count : Math.max(1, pt.count - 1));
        list.push(k ? [{ rot: each * k, c: pt.center, ax: pt.axis }] : []);
      }
    }
  }
  if (f.mirror) list = [...list, ...list.map((ops) => [...ops, { mir: f.mirror!.axis, at: f.mirror!.at } as Op])];
  return list;
}

export function applyOps(p: Vec3, ops: Op[]): Vec3 {
  let q: Vec3 = [...p] as Vec3;
  for (const o of ops) {
    if ('t' in o) q = [q[0] + o.t[0], q[1] + o.t[1], q[2] + o.t[2]];
    else if ('mir' in o) q[o.mir] = 2 * o.at - q[o.mir];
    else q = rotateAbout(q, o.c, o.ax, o.rot);
  }
  return q;
}

export function rotateAbout(p: Vec3, c: Vec3, ax: Vec3, deg: number): Vec3 {
  const l = Math.hypot(ax[0], ax[1], ax[2]) || 1;
  const k: Vec3 = [ax[0] / l, ax[1] / l, ax[2] / l];
  const a = (deg * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
  const v: Vec3 = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
  const kd = dot(k, v);
  const kx: Vec3 = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]];
  return [0, 1, 2].map((i) => c[i] + v[i] * cs + kx[i] * sn + k[i] * kd * (1 - cs)) as Vec3;
}

// ------------------------------------------------------------ boxes and edge references

/** A feature's box in world coordinates (a through cut stops at the part's far side). */
export function featureExtents(f: Feature, p: Project): [Vec3, Vec3] {
  const [u0, v0, u1, v1] = bounds2d(f);
  const dr = depthExtent(f, p);
  if (f.op === 'cut' && f.through) {
    if (f.far) dr[1] = Math.max(nearDepth(f.view, p), dr[0]);
    else dr[0] = Math.min(farDepth(f.view, p), dr[1]);
  }
  const V = VIEWS[f.view];
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const u of [u0, u1]) for (const v of [v0, v1]) for (const d of dr) {
    const w = V.toWorld(u, v, d);
    for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], w[i]); max[i] = Math.max(max[i], w[i]); }
  }
  return [min, max];
}

/** The box of the body or a shape. */
export function ownerExtents(id: string, p: Project): [Vec3, Vec3] | null {
  if (id === 'stock') return p.stock.off && !p.base ? null : [p.stock.min, p.stock.max];
  const f = p.features.find((q) => q.id === id);
  return f && isShape(f) ? featureExtents(f, p) : null;
}

/** Undo a copy's moves (for finding where on the original a point of a copy is). */
export function invertOps(ops: Op[]): Op[] {
  return [...ops].reverse().map((o) => ('t' in o ? { t: [-o.t[0], -o.t[1], -o.t[2]] as Vec3 } : 'mir' in o ? o : { ...o, rot: -o.rot }));
}

const ON = 0.01;   // mm: how close counts as on a box face

/** The best reference for a point on an edge: the shape whose box it sits on in the most directions (later shapes win ties). */
export function findRef(pt: Vec3, p: Project, before = p.features.length): EdgeRef | null {
  let best: EdgeRef | null = null, bestScore = -1;
  const consider = (owner: string, inst: number, q: Vec3, ext: [Vec3, Vec3], order: number) => {
    const [mn, mx] = ext;
    let faces = 0;
    for (let i = 0; i < 3; i++) {
      if (q[i] < mn[i] - ON || q[i] > mx[i] + ON) return;
      if (Math.abs(q[i] - mn[i]) < ON || Math.abs(q[i] - mx[i]) < ON) faces++;
    }
    if (!faces) return;
    const score = faces * 1e4 + order;
    if (score <= bestScore) return;
    bestScore = score;
    best = { owner, inst, rel: [0, 1, 2].map((i) => (mx[i] - mn[i] > 1e-9 ? (q[i] - mn[i]) / (mx[i] - mn[i]) : 0)) as Vec3 };
  };
  const se = ownerExtents('stock', p);
  if (se) consider('stock', 0, pt, se, 0);
  p.features.slice(0, before).forEach((f, idx) => {
    if (!isShape(f)) return;
    const ext = featureExtents(f, p);
    instances(f).forEach((ops, k) => consider(f.id, k, k ? applyOps(pt, invertOps(ops)) : pt, ext, idx + 1));
  });
  return best;
}

/** Where a reference says its edge is now. */
export function fromRef(ref: EdgeRef, p: Project): Vec3 | null {
  const ext = ownerExtents(ref.owner, p);
  if (!ext) return null;
  const [mn, mx] = ext;
  const q = [0, 1, 2].map((i) => mn[i] + ref.rel[i] * (mx[i] - mn[i])) as Vec3;
  if (ref.owner === 'stock' || !ref.inst) return q;
  const f = p.features.find((x) => x.id === ref.owner)!;
  const ops = instances(f)[ref.inst];
  return ops ? applyOps(q, ops) : null;
}

// ------------------------------------------------------------ turning shapes

/**
 * Turn a feature deg degrees about a line through `pivot` (world) running
 * along `axis` (a view's eye: anticlockwise as that view sees it). Only
 * shapes drawn square to that axis can turn; others are left alone (false).
 * A rectangle turned to an odd angle becomes an outline with the same corners.
 */
export function rotateFeature(f: Feature, pivot: Vec3, axis: Vec3, deg: number): boolean {
  if (!isShape(f)) return false;
  const V = VIEWS[f.view];
  const sign = dot(V.eye, axis);
  if (Math.abs(Math.abs(sign) - 1) > 1e-9) return false;
  const a = deg * sign;
  if (Math.abs(a % 360) < 1e-9) return true;
  const norm = (x: number) => { const r = ((x % 360) + 360) % 360; return Math.abs(r - 360) < 1e-9 ? 0 : +r.toFixed(9); };
  const pu = dot(pivot, V.uDir), pv = dot(pivot, V.vDir);
  [[f.cu, f.cv]] = rotatePts([[f.cu, f.cv]], pu, pv, a);
  f.cu = +f.cu.toFixed(9); f.cv = +f.cv.toFixed(9);
  const quarter = Math.round(norm(a) / 90);
  const square = Math.abs(norm(a) - quarter * 90) < 1e-9;
  if (f.type === 'rect') {
    if (square) {
      const q = quarter % 4;
      if (q % 2) [f.w, f.h] = [f.h, f.w];
      if (f.corners) { const old = f.corners; f.corners = old.map((_, i) => old[(i - q + 4) % 4]); }
    } else {
      const hw = f.w / 2, hh = f.h / 2;
      f.type = 'poly';
      f.pts = rotatePts([[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]], 0, 0, a);
      f.w = 0; f.h = 0;
    }
  } else if ((f.type === 'poly' || f.type === 'path') && f.pts) {
    f.pts = rotatePts(f.pts, 0, 0, a).map(([u, v]) => [+u.toFixed(9), +v.toFixed(9)] as P2);
    if (f.curves) f.curves = f.curves.map((c) => c && rotatePts(c, 0, 0, a).map(([u, v]) => [+u.toFixed(9), +v.toFixed(9)] as P2) as Ctrl);
  } else if (f.type === 'polygon' || f.type === 'gear' || f.type === 'text' || f.type === 'slot') {
    f.rot = norm((f.rot || 0) + a);
  } else if (f.type === 'hole' && f.hole) {
    f.hole.nutRot = norm((f.hole.nutRot || 0) + a);
  }
  if (f.revolve) {
    const r = f.revolve;
    const fix = ([u, v]: P2): P2 => [+u.toFixed(9), +v.toFixed(9)];
    r.at = fix(rotatePts([r.at], 0, 0, a)[0]);
    r.dir = fix(rotatePts([r.dir], 0, 0, a)[0]);
  }
  if (f.pattern) {
    const pt = f.pattern;
    if (pt.kind === 'linear') pt.step = rotateAbout(pt.step, [0, 0, 0], axis, deg);
    else pt.center = rotateAbout(pt.center, pivot, axis, deg);
  }
  return true;
}

/**
 * The quarter turn that carries one view onto another: what faced you in
 * `from` faces you in `to`, the same way up. Turns about the world's origin.
 */
export function viewTurn(from: ViewName, to: ViewName): (p: Vec3) => Vec3 {
  const A = VIEWS[from], B = VIEWS[to];
  return (p) => {
    const u = dot(p, A.uDir), v = dot(p, A.vDir), d = dot(p, A.eye);
    return [0, 1, 2].map((i) => +(u * B.uDir[i] + v * B.vDir[i] + d * B.eye[i]).toFixed(9)) as Vec3;
  };
}

/** The view looking along this direction. */
export function viewFacing(eye: Vec3): ViewName {
  return (Object.keys(VIEWS) as ViewName[]).find((n) => dot(VIEWS[n].eye, eye) > 0.5) || 'top';
}

/**
 * Turn a feature as part of a solid turned by R (a quarter turn about the
 * origin, from viewTurn). A shape moves onto the view now facing the way
 * its own did, its outline turned to match; roundings' edges turn too
 * (their references need finding again afterwards).
 */
export function turnFeature(f: Feature, R: (p: Vec3) => Vec3): void {
  if (!isShape(f)) {
    if (f.fillet) f.fillet.edges = f.fillet.edges.map(R);
    return;
  }
  const V = VIEWS[f.view];
  const to = viewFacing(R(V.eye)), W = VIEWS[to];
  const [cu, cv] = W.toView(R(V.toWorld(f.cu, f.cv, 0)));
  const ru = R(V.uDir);
  const deg = Math.round(Math.atan2(dot(ru, W.vDir), dot(ru, W.uDir)) * 180 / Math.PI);
  const { pattern, mirror } = f;
  delete f.pattern; delete f.mirror;
  f.view = to; f.cu = +cu.toFixed(9); f.cv = +cv.toFixed(9);
  // depths go along the eye, which the turn carries with it: d0 and d1 stay
  rotateFeature(f, W.toWorld(f.cu, f.cv, 0), W.eye, deg);
  if (pattern) {
    f.pattern = pattern.kind === 'linear'
      ? { ...pattern, step: R(pattern.step) }
      : { ...pattern, center: R(pattern.center), axis: R(pattern.axis) };
  }
  if (mirror) {
    const e: Vec3 = [0, 0, 0]; e[mirror.axis] = 1;
    const r = R(e), ax = r.findIndex((x) => Math.abs(x) > 0.5) as 0 | 1 | 2;
    f.mirror = { axis: ax, at: mirror.at * Math.sign(r[ax]) };
  }
}

/**
 * Scale a shape about a point, across and up as seen from a view (`from`;
 * sx along its u, sy along its v). Only the outline changes size: depths stay.
 * 'scaled': it grew or shrank. 'moved': a hole or gear (standard sizes) only
 * had its centre moved. 'skipped': drawn on a face this view doesn't look at
 * square on, or text stretched unevenly.
 */
export function scaleFeature(f: Feature, pivot: Vec3, from: ViewName, sx: number, sy: number): 'scaled' | 'moved' | 'skipped' {
  if (!isShape(f) || !(sx > 0) || !(sy > 0)) return 'skipped';
  const A = VIEWS[from], V = VIEWS[f.view];
  if (Math.abs(Math.abs(dot(V.eye, A.eye)) - 1) > 1e-9) return 'skipped';
  // the shape's own u/v may be the view's v/u (a side view turned) or point the other way: sizes don't care
  const swap = Math.abs(dot(V.uDir, A.uDir)) < 0.5;
  const [su, sv] = swap ? [sy, sx] : [sx, sy];
  const even = Math.abs(su - sv) < 1e-12;
  const k = Math.min(su, sv);
  const fix = (x: number) => +x.toFixed(9);
  const pu = dot(pivot, V.uDir), pv = dot(pivot, V.vDir);
  const textUneven = f.type === 'text' && !even;
  if (textUneven) return 'skipped';
  f.cu = fix(pu + (f.cu - pu) * su); f.cv = fix(pv + (f.cv - pv) * sv);
  const S = ([u, v]: P2): P2 => [fix(u * su), fix(v * sv)];
  let result: 'scaled' | 'moved' = 'scaled';
  const toPoly = (abs: P2[]) => {
    f.type = 'poly';
    f.pts = abs.map(([u, v]) => S([u - f0u, v - f0v]));
    f.w = 0; f.h = 0; f.r = 0; delete f.rot; delete f.sides; delete f.bulges; delete f.curves; delete f.smooth; delete f.corners;
  };
  // the outline before the move, about its own centre (f0u/f0v: its old centre)
  const f0u = pu + (f.cu - pu) / su, f0v = pv + (f.cv - pv) / sv;
  if (f.type === 'rect') {
    f.w = fix(f.w * su); f.h = fix(f.h * sv);
    f.corner = fix(f.corner * k); if (f.corners) f.corners = f.corners.map((c) => fix(c * k));
  } else if (f.type === 'circle') {
    if (even) f.r = fix(f.r * su);
    else { const g = { ...f, cu: f0u, cv: f0v }; toPoly(profile(g, 96)); f.corner = 0; }
  } else if (f.type === 'polygon') {
    if (even) { f.r = fix(f.r * su); f.corner = fix(f.corner * su); }
    else { const c = f.corner; toPoly(verts({ ...f, cu: f0u, cv: f0v })!); f.corner = fix(c * k); }
  } else if (f.type === 'slot') {
    const rot = (((f.rot || 0) % 180) + 180) % 180;
    if (even) { f.w = fix(f.w * su); f.h = fix(f.h * su); }
    else if (Math.abs(rot) < 1e-9) { f.w = fix(f.w * su); f.h = fix(f.h * sv); }
    else if (Math.abs(rot - 90) < 1e-9) { f.w = fix(f.w * sv); f.h = fix(f.h * su); }
    else { toPoly(profile({ ...f, cu: f0u, cv: f0v })); f.corner = 0; }
  } else if (f.type === 'path' && f.pts) {
    // its points move; its width stays (like a bit or a nozzle)
    f.pts = f.pts.map(S);
    if (f.curves) f.curves = f.curves.map((c) => c && (c.map(S) as Ctrl));
  } else if (f.type === 'poly' && f.pts) {
    const arcs = (f.bulges || []).some((b) => Math.abs(b) > 1e-12);
    if (arcs && !even) {
      // a round side stretched one way is no longer round: keep it as many short sides
      const c = f.corner; toPoly(profile({ ...f, cu: f0u, cv: f0v })); f.corner = fix(c * k);
    } else {
      f.pts = f.pts.map(S);
      if (f.curves) f.curves = f.curves.map((c) => c && (c.map(S) as Ctrl));
      if (f.bulges) f.bulges = f.bulges.map((b) => fix(b * su));
      f.corner = fix(f.corner * k); if (f.corners) f.corners = f.corners.map((c) => fix(c * k));
    }
  } else if (f.type === 'text' && f.text) {
    f.text.size = fix(f.text.size * su); f.w = fix(f.w * su); f.h = fix(f.h * su);
  } else result = 'moved';             // holes and gears: real sizes, just moved
  if (f.revolve && result === 'scaled') {
    const r = f.revolve;
    r.at = S(r.at);
    const d = [r.dir[0] * su, r.dir[1] * sv], L = Math.hypot(d[0], d[1]) || 1;
    r.dir = [fix(d[0] / L), fix(d[1] / L)];
  }
  if (f.exprs) for (const key of ['w', 'h', 'r', 'corner', 'size']) delete f.exprs[key];
  // repeats and mirrors (world coordinates) stretch the same way, in the view's plane
  const sw = (p: Vec3, c: Vec3): Vec3 => {
    const du = dot([p[0] - c[0], p[1] - c[1], p[2] - c[2]], A.uDir) * (sx - 1), dv = dot([p[0] - c[0], p[1] - c[1], p[2] - c[2]], A.vDir) * (sy - 1);
    return [0, 1, 2].map((i) => fix(p[i] + A.uDir[i] * du + A.vDir[i] * dv)) as Vec3;
  };
  if (f.pattern) {
    if (f.pattern.kind === 'linear') f.pattern.step = sw(f.pattern.step, [0, 0, 0]);
    else f.pattern.center = sw(f.pattern.center, pivot);
  }
  if (f.mirror) {
    const ax = f.mirror.axis, s = Math.abs(A.uDir[ax]) > 0.5 ? sx : Math.abs(A.vDir[ax]) > 0.5 ? sy : 1;
    f.mirror.at = fix(pivot[ax] + (f.mirror.at - pivot[ax]) * s);
  }
  return result;
}

/** The empty space inside a hollow body (world min, max), or null when it's solid. */
export function shellCavity(p: Project): [Vec3, Vec3] | null {
  const sh = p.shell;
  if (!sh || p.stock.off || p.base || !(sh.wall > 0)) return null;
  const min = p.stock.min.map((v) => v + sh.wall) as Vec3, max = p.stock.max.map((v) => v - sh.wall) as Vec3;
  if (sh.open !== 'none') {
    const eye = VIEWS[sh.open].eye;
    for (let i = 0; i < 3; i++) {
      if (eye[i] > 0) max[i] = p.stock.max[i] + 1;
      if (eye[i] < 0) min[i] = p.stock.min[i] - 1;
    }
  }
  for (let i = 0; i < 3; i++) if (max[i] - min[i] <= 0.01) return null;
  return [min, max];
}

/**
 * A lid for a hollow body's open face: a plate as big as the face and a wall
 * thick, with a lip underneath that slips inside the opening (the printer fit
 * plus a little play all round). Drawn lying flat, lip down.
 */
export function makeLid(p: Project): Project | null {
  const sh = p.shell, cav = shellCavity(p);
  if (!sh || sh.open === 'none' || !cav) return null;
  const V = VIEWS[sh.open];
  const [ua] = [V.uDir.findIndex((x) => x !== 0)], [va] = [V.vDir.findIndex((x) => x !== 0)];
  const W = p.stock.max[ua] - p.stock.min[ua], H = p.stock.max[va] - p.stock.min[va];
  const iw = cav[1][ua] - cav[0][ua], ih = cav[1][va] - cav[0][va];
  const play = Math.max(0, p.fit ?? DEFAULT_FIT) / 2 + 0.1;
  const lipW = Math.max(1.2, sh.wall), deep = (() => { const ax = V.eye.findIndex((x) => x !== 0); return p.stock.max[ax] - p.stock.min[ax] - sh.wall; })();
  const lipH = Math.max(2, Math.min(5, deep / 3));
  const ow = iw - 2 * play, oh = ih - 2 * play;
  const lid = newProject();
  lid.name = `${p.name || 'part'} lid`;
  lid.units = p.units; lid.precision = p.precision; lid.grid = p.grid; lid.fit = p.fit;
  lid.stock = { min: [-W / 2, -H / 2, 0], max: [W / 2, H / 2, sh.wall] };
  lid.views = ['top', 'front', 'right'];
  const base = { view: 'bottom' as ViewName, cu: 0, cv: 0, r: 0, corner: 0, d0: 0, d1: lipH, through: false };
  if (p.stock.shape === 'cylinder') {
    // a round lid: a disc with a ring underneath
    lid.stock.shape = 'cylinder';
    lid.features = [
      { ...base, id: newId(), type: 'circle', w: 0, h: 0, r: ow / 2, op: 'add' },
      ...(ow - 2 * lipW > 1 ? [{ ...base, id: newId(), type: 'circle' as const, w: 0, h: 0, r: ow / 2 - lipW, op: 'cut' as const }] : []),
    ];
    return lid;
  }
  lid.features = [
    { ...base, id: newId(), type: 'rect', w: ow, h: oh, op: 'add' },
    ...(ow - 2 * lipW > 1 && oh - 2 * lipW > 1 ? [{ ...base, id: newId(), type: 'rect' as const, w: ow - 2 * lipW, h: oh - 2 * lipW, op: 'cut' as const }] : []),
  ];
  return lid;
}

// ------------------------------------------------------------ fit test plate

/** The fits the test plate tries (mm added across an M3's 3 mm). */
export const FIT_STEPS = [0, 0.1, 0.2, 0.3, 0.4];

/**
 * A small plate with five M3 holes made 3.0, 3.1 … 3.4 mm, each labelled
 * with how much was added. Print it, push an M3 screw through each: the one
 * it slides through snugly is the printer's fit.
 */
export function fitPlate(): Project {
  const p = newProject();
  p.name = 'M3 fit test';
  p.fit = 0;
  const pitch = 11, n = FIT_STEPS.length, w = pitch * n + 4, d = 17, t = 3;
  p.stock = { min: [-w / 2, -d / 2, 0], max: [w / 2, d / 2, t] };
  p.views = ['top', 'front'];
  FIT_STEPS.forEach((fit, i) => {
    const x = +(-((n - 1) * pitch) / 2 + i * pitch).toFixed(6);
    p.features.push({ id: newId(), type: 'circle', view: 'top', cu: x, cv: 3, w: 0, h: 0, r: (3 + fit) / 2, corner: 0, d0: t, d1: 0, op: 'cut', through: true, fit: false });
    const label = fit === 0 ? '0' : `.${Math.round(fit * 10)}`;
    p.features.push({ id: newId(), type: 'text', view: 'top', cu: x, cv: -4.5, w: 0, h: 0, r: 0, corner: 0, d0: t, d1: t - 0.6, op: 'cut', through: false, rot: 0, text: { s: label, size: 5, bold: true } });
  });
  return p;
}


/** A shape with no depth yet (drawn, not given a height): it has no solid. */
export function isSketch(f: Feature): boolean {
  return isShape(f) && Math.abs(f.d0 - f.d1) < 1e-9 && !(f.op === 'cut' && f.through) && !f.revolve;
}

/** The sketches' outlines in the world (every copy), for the 3D preview to draw flat. */
export function sketchLoops(p: Project): { pts: Vec3[]; cut: boolean }[] {
  const out: { pts: Vec3[]; cut: boolean }[] = [];
  for (const f of p.features) {
    if (!isSketch(f)) continue;
    const V = VIEWS[f.view];
    const base = profile(f).map(([u, v]) => V.toWorld(u, v, f.d0));
    for (const ops of instances(f)) out.push({ pts: base.map((q) => applyOps(q, ops)), cut: f.op === 'cut' });
  }
  return out;
}

/**
 * The point b kept square to a: on the nearest of the level, plumb and 45°
 * lines through a, as far along as b is (to the grid, when there is one).
 */
export function squareTo(a: P2, b: P2, grid = 0): P2 {
  const du = b[0] - a[0], dv = b[1] - a[1];
  const step = Math.PI / 4;
  const ang = Math.round(Math.atan2(dv, du) / step) * step;
  const cu = Math.round(Math.cos(ang) * 1e12) / 1e12, cv = Math.round(Math.sin(ang) * 1e12) / 1e12;
  let along = du * cu + dv * cv;
  // a diagonal: the grid on each axis, so its ends land on grid points
  const diag = cu !== 0 && cv !== 0;
  if (grid > 0) along = diag ? Math.round((along * Math.SQRT1_2) / grid) * grid * Math.SQRT2 : Math.round(along / grid) * grid;
  return [a[0] + cu * along, a[1] + cv * along];
}
