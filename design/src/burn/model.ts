// SnorbBurn: the design (what is on the bed), the engraver it is for, and the G-code.
// No browser here: the page draws and rasterises, this does the sums, and the node tests run it.
//
// Lengths are mm. A design is drawn the way you see the bed from above with its front edge
// at the bottom of the screen: x to the right, y DOWN from the bed's rear-left corner.
// The engraver counts from its own zero corner (Machine settings); toMachine() turns one into the other.

export type P2 = [number, number];
export type Kind = 'rect' | 'ellipse' | 'polygon' | 'path' | 'svg' | 'text' | 'image' | 'template';
export type Origin = 'front-left' | 'front-right' | 'rear-left' | 'rear-right';
export type Mode = 'line' | 'fill' | 'image';
export type Shade = 'dots' | 'gray' | 'threshold';

export interface Outline { pts: P2[]; closed: boolean }

export interface Obj {
  id: string;
  kind: Kind;
  x: number; y: number;      // its centre on the bed
  w: number; h: number;      // its size before it is turned
  rot: number;               // degrees, clockwise as seen
  layer: string;
  lock?: boolean;            // keep proportions when resized
  radius?: number;           // rect: corner radius
  sides?: number;            // polygon
  loops?: Outline[];         // path / svg: points in a 0..1 box, stretched over w x h
  text?: string; font?: string; bold?: boolean; italic?: boolean; align?: 'left' | 'center' | 'right';
  asset?: string;            // image: key into Design.assets
  group?: string;            // objects sharing this are one group: picked and lined up as one
  tpl?: string;              // template: the name of the template on the Templates shelf it is a linked copy of
  name?: string;
}

/** A colour, and how everything in that colour is burnt. */
export interface Layer {
  id: string; name: string; color: string;
  mode: Mode;
  power: number;             // percent of the engraver's top power
  speed: number;             // mm per minute
  passes: number;
  interval: number;          // fill / image: mm between scan lines
  shade: Shade;              // image: how greys are made
  on: boolean;               // burn it, or leave it out
  guide?: boolean;           // the Guide layer: frames and marks that are never engraved
}

export interface Design {
  v: 1;
  name: string;
  objs: Obj[];
  layers: Layer[];
  assets: Record<string, string>;   // pictures (data URLs), kept apart so undo steps stay small
  bed?: { w: number; h: number };   // the bed it was laid out on
  thumb?: string;
}

export interface Machine {
  id: string; name: string; color: string;
  width: number; height: number;
  origin: Origin;
  maxS: number; maxFeed: number; jogFeed: number; firePct: number;
  homing: number; port: string; baud: number;
  edgeX: number; edgeY: number;   // how close the head may come to the zero corner (some engravers' zero is on the switches)
}

export const DEFAULT_MACHINE: Machine = { id: '', name: 'No engraver', color: '#d9a3d8', width: 400, height: 400, origin: 'front-left',
  maxS: 1000, maxFeed: 6000, jogFeed: 3000, firePct: 1, homing: 0, port: '', baud: 115200, edgeX: 0, edgeY: 0 };

export const LAYER_COLORS = ['#1f1f1f', '#2f6fde', '#d6392e', '#2e9a4f', '#c9861a', '#8a45c7', '#12a3a8', '#d1458c'];

let seq = 0;
export const newId = (p = 'o') => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

/** The engravers to show in this browser: Settings can hide some here (kept per browser, so each engraver's computer can
 *  show just its own). The engraver attached to this computer always shows, and the list is never emptied. */
export function shownEngravers<T extends { id: string; here?: boolean }>(list: T[], hidden: string[]): T[] {
  const out = list.filter((m) => m.here || !hidden.includes(m.id));
  return out.length ? out : list;
}

export function newLayer(n: number, mode: Mode = 'line'): Layer {
  return { id: newId('l'), name: `Layer ${n + 1}`, color: LAYER_COLORS[n % LAYER_COLORS.length], mode,
    power: mode === 'line' ? 80 : 60, speed: mode === 'line' ? 600 : 3000, passes: 1, interval: 0.1, shade: 'dots', on: true };
}

/** Every design has one Guide layer, first in the list: what is on it shows on the sheet and is never engraved (owner's rule). */
export const GUIDE = 'guide';
export function guideLayer(): Layer {
  return { id: GUIDE, name: 'Guide', color: '#00a3c7', mode: 'line', power: 0, speed: 1000, passes: 1, interval: 0.1, shade: 'dots', on: false, guide: true };
}
/** The layer new work goes on when nothing says otherwise: the first that is not the Guide. */
export const mainLayer = (d: Design): Layer => d.layers.find((l) => !l.guide) || d.layers[0];

export function newDesign(name = 'Untitled'): Design {
  return { v: 1, name, objs: [], layers: [guideLayer(), newLayer(0)], assets: {} };
}

/** A saved design, made safe to use (old or hand-edited files included). */
export function readDesign(raw: unknown): Design {
  const d = raw as Partial<Design>;
  if (!d || typeof d !== 'object' || !Array.isArray(d.objs)) throw new Error('not a SnorbBurn design');
  const out = newDesign(typeof d.name === 'string' ? d.name : 'Untitled');
  const num = (v: unknown, def: number, lo = -1e6, hi = 1e6) => (typeof v === 'number' && isFinite(v) ? Math.max(lo, Math.min(hi, v)) : def);
  if (Array.isArray(d.layers) && d.layers.length) {
    out.layers = d.layers.map((l, i) => ({ ...newLayer(i), ...l, power: num(l.power, 50, 0, 100), speed: num(l.speed, 1000, 10, 60000),
      passes: Math.round(num(l.passes, 1, 1, 50)), interval: num(l.interval, 0.1, 0.03, 5), on: l.on !== false }));
  }
  const old = out.layers.find((l) => l.id === GUIDE);
  out.layers = [{ ...guideLayer(), ...(old && typeof old.color === 'string' ? { color: old.color } : {}) }, ...out.layers.filter((l) => l.id !== GUIDE).map((l) => ({ ...l, guide: undefined }))];
  if (out.layers.length < 2) out.layers.push(newLayer(0));
  const ids = new Set(out.layers.map((l) => l.id));
  out.objs = d.objs.filter((o) => o && typeof o === 'object' && typeof o.kind === 'string').map((o) => ({ ...o,
    id: typeof o.id === 'string' ? o.id : newId(), x: num(o.x, 0), y: num(o.y, 0), w: num(o.w, 10, 0.01), h: num(o.h, 10, 0.01), rot: num(o.rot, 0),
    layer: ids.has(o.layer) ? o.layer : out.layers[1].id })).filter((o) => o.kind !== 'template' || (typeof o.tpl === 'string' && !!o.tpl));
  out.assets = d.assets && typeof d.assets === 'object' ? { ...d.assets } : {};
  if (d.bed && d.bed.w > 0 && d.bed.h > 0) out.bed = { w: d.bed.w, h: d.bed.h };
  if (typeof d.thumb === 'string') out.thumb = d.thumb;
  return out;
}

// ------------------------------------------------------------------ geometry

const rad = (d: number) => d * Math.PI / 180;

/** A point given from the object's centre, before turning -> on the bed. */
export function place(o: Obj, u: number, v: number): P2 {
  const c = Math.cos(rad(o.rot)), s = Math.sin(rad(o.rot));
  return [o.x + u * c - v * s, o.y + u * s + v * c];
}
/** A bed point -> from the object's centre, as if it were not turned. */
export function unplace(o: Obj, p: P2): P2 {
  const c = Math.cos(rad(o.rot)), s = Math.sin(rad(o.rot)), dx = p[0] - o.x, dy = p[1] - o.y;
  return [dx * c + dy * s, -dx * s + dy * c];
}
export function corners(o: Obj): P2[] {
  const a = o.w / 2, b = o.h / 2;
  return [place(o, -a, -b), place(o, a, -b), place(o, a, b), place(o, -a, b)];
}
/** [x0, y0, x1, y1] on the bed, turned and all. */
export function box(o: Obj): [number, number, number, number] {
  const c = corners(o);
  return [Math.min(...c.map((p) => p[0])), Math.min(...c.map((p) => p[1])), Math.max(...c.map((p) => p[0])), Math.max(...c.map((p) => p[1]))];
}
export function boxOf(objs: Obj[]): [number, number, number, number] | null {
  if (!objs.length) return null;
  const b = objs.map(box);
  return [Math.min(...b.map((v) => v[0])), Math.min(...b.map((v) => v[1])), Math.max(...b.map((v) => v[2])), Math.max(...b.map((v) => v[3]))];
}
/** The selection as units: each group counts as one, everything else by itself. In first-seen order. */
export function unitsOf(objs: Obj[]): Obj[][] {
  const out: Obj[][] = [], byGroup = new Map<string, Obj[]>();
  for (const o of objs) {
    if (!o.group) { out.push([o]); continue; }
    let u = byGroup.get(o.group);
    if (!u) { u = []; byGroup.set(o.group, u); out.push(u); }
    u.push(o);
  }
  return out;
}
/** A point of a box: ref [0..1, 0..1] from its left/top. */
export function refPoint(b: number[], ref: P2): P2 { return [b[0] + (b[2] - b[0]) * ref[0], b[1] + (b[3] - b[1]) * ref[1]]; }
/**
 * Space things out along one axis. `spans` are each thing's [low, high]; the answer is how far to
 * move each (same order). By centres or by the gaps between them; evenly between the outermost two,
 * or `step` mm apart starting from the lowest one.
 */
export function spread(spans: [number, number][], by: 'centre' | 'gap', step?: number): number[] {
  const n = spans.length, out = new Array(n).fill(0);
  if (n < 2 || (step == null && n < 3)) return out;
  const mid = (a: [number, number]) => (a[0] + a[1]) / 2;
  const order = spans.map((_, i) => i).sort((a, b) => mid(spans[a]) - mid(spans[b]));
  const first = spans[order[0]], last = spans[order[n - 1]];
  if (by === 'centre') {
    const d = step ?? (mid(last) - mid(first)) / (n - 1);
    order.forEach((i, k) => { out[i] = mid(first) + d * k - mid(spans[i]); });
  } else {
    const sizes = order.reduce((a, i) => a + spans[i][1] - spans[i][0], 0);
    const gap = step ?? (last[1] - first[0] - sizes) / (n - 1);
    let at = first[0];
    for (const i of order) { out[i] = at - spans[i][0]; at += spans[i][1] - spans[i][0] + gap; }
  }
  return out;
}
export function hit(o: Obj, p: P2, slack = 0): boolean {
  const [u, v] = unplace(o, p);
  return Math.abs(u) <= o.w / 2 + slack && Math.abs(v) <= o.h / 2 + slack;
}

const arc = (cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, n: number): P2[] => {
  const out: P2[] = [];
  for (let i = 0; i <= n; i++) { const a = a0 + (a1 - a0) * i / n; out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]); }
  return out;
};
const steps = (r: number, sweep: number) => Math.max(4, Math.ceil(sweep / Math.acos(Math.max(-1, 1 - 0.02 / Math.max(r, 0.02)))));

/** The object's own outlines, from its centre, not turned. Text and pictures have none (they are scanned). */
export function localOutlines(o: Obj): Outline[] {
  const a = o.w / 2, b = o.h / 2;
  switch (o.kind) {
    case 'rect': {
      const r = Math.max(0, Math.min(o.radius || 0, a, b));
      if (r < 0.005) return [{ pts: [[-a, -b], [a, -b], [a, b], [-a, b]], closed: true }];
      const n = steps(r, Math.PI / 2), q = Math.PI / 2;
      return [{ closed: true, pts: [...arc(a - r, -b + r, r, r, -q, 0, n), ...arc(a - r, b - r, r, r, 0, q, n), ...arc(-a + r, b - r, r, r, q, 2 * q, n), ...arc(-a + r, -b + r, r, r, 2 * q, 3 * q, n)] }];
    }
    case 'ellipse': { const pts = arc(0, 0, a, b, 0, 2 * Math.PI, steps(Math.max(a, b), 2 * Math.PI)); pts.pop(); return [{ pts, closed: true }]; }
    case 'polygon': {
      const n = Math.max(3, Math.min(60, Math.round(o.sides || 6))), pts: P2[] = [];
      for (let i = 0; i < n; i++) { const t = -Math.PI / 2 + i * 2 * Math.PI / n; pts.push([a * Math.cos(t), b * Math.sin(t)]); }
      return [{ pts, closed: true }];
    }
    case 'path': case 'svg':
      return (o.loops || []).map((l) => ({ closed: l.closed, pts: l.pts.map(([u, v]) => [(u - 0.5) * o.w, (v - 0.5) * o.h] as P2) }));
    default: return [];
  }
}
/** The outlines on the bed. */
export function outlines(o: Obj): Outline[] {
  return localOutlines(o).map((l) => ({ closed: l.closed, pts: l.pts.map(([u, v]) => place(o, u, v)) }));
}

/** Loose outlines (any coordinates) -> an object that holds them in a 0..1 box, centred where they were. */
export function fromOutlines(kind: 'path' | 'svg', lines: Outline[], layer: string): Obj | null {
  const all = lines.flatMap((l) => l.pts);
  if (all.length < 2) return null;
  const x0 = Math.min(...all.map((p) => p[0])), y0 = Math.min(...all.map((p) => p[1]));
  const x1 = Math.max(...all.map((p) => p[0])), y1 = Math.max(...all.map((p) => p[1]));
  const w = Math.max(x1 - x0, 0.01), h = Math.max(y1 - y0, 0.01);
  return { id: newId(), kind, x: (x0 + x1) / 2, y: (y0 + y1) / 2, w, h, rot: 0, layer, lock: kind === 'svg',
    loops: lines.map((l) => ({ closed: l.closed, pts: l.pts.map(([x, y]) => [(x - x0) / w, (y - y0) / h] as P2) })) };
}

// ------------------------------------------------------------------ the engraver's own coordinates

export function toMachine(m: Pick<Machine, 'width' | 'height' | 'origin'>, [x, y]: P2): P2 {
  return [m.origin.endsWith('right') ? m.width - x : x, m.origin.startsWith('front') ? m.height - y : y];
}
export const fromMachine = toMachine;   // the same flip both ways

/** What does not fit the bed, in words; '' when all is well. */
export function fits(d: Design, m: Pick<Machine, 'width' | 'height' | 'name'> & Partial<Pick<Machine, 'origin' | 'edgeX' | 'edgeY'>>): string {
  const burnt = d.objs.filter((o) => layerOf(d, o).on);
  const b = boxOf(burnt);
  if (!b) return '';
  const over = burnt.filter((o) => { const [x0, y0, x1, y1] = box(o); return x0 < -0.01 || y0 < -0.01 || x1 > m.width + 0.01 || y1 > m.height + 0.01; });
  if (over.length) return `${over.length === 1 ? 'One object reaches' : `${over.length} objects reach`} past the edge of ${m.name}'s bed (${fmt(m.width)} × ${fmt(m.height)} mm).`;
  const ex = m.edgeX || 0, ey = m.edgeY || 0;
  if (!ex && !ey) return '';
  const mm = { width: m.width, height: m.height, origin: m.origin || 'front-left' } as Machine;
  const near = burnt.filter((o) => { const [x0, y0, x1, y1] = box(o), a = toMachine(mm, [x0, y0]), c = toMachine(mm, [x1, y1]); return Math.min(a[0], c[0]) < ex - 0.01 || Math.min(a[1], c[1]) < ey - 0.01; });
  return near.length ? `${near.length === 1 ? 'One object is' : `${near.length} objects are`} too close to ${m.name}'s zero corner: keep ${fmt(ex)} mm clear in X and ${fmt(ey)} mm in Y (the shaded strips).` : '';
}
export const layerOf = (d: Design, o: Obj): Layer => d.layers.find((l) => l.id === o.layer) || mainLayer(d);

// ------------------------------------------------------------------ templates
// A template is a design on the Templates shelf. Placed on a sheet it is ONE object (kind 'template', `tpl` = its
// name) that stays linked: it holds no copy of the contents, so changing the template changes every placed copy.
// The copy can be moved and turned, not stretched. For burning, checking and tracing, the sheet is flattened first.

/** The box a template takes up: everything in it, its Guide frames included. */
export function templateBox(t: Design): [number, number, number, number] | null { return boxOf(t.objs.filter((o) => o.kind !== 'template')); }

/** One placed copy as ordinary objects on the bed. `key` goes in front of its layer and picture names. */
export function instanceObjs(o: Obj, t: Design, key: string): Obj[] {
  const b = templateBox(t);
  if (!b) return [];
  const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  return t.objs.filter((c) => c.kind !== 'template').map((c) => {
    const [x, y] = place(o, c.x - cx, c.y - cy);
    return { ...c, id: `${o.id}~${c.id}`, x, y, rot: c.rot + o.rot, group: o.id,
      layer: layerOf(t, c).guide ? GUIDE : `${key}~${layerOf(t, c).id}`, ...(c.asset ? { asset: `${key}~${c.asset}` } : {}) };
  });
}

/** The sheet with every placed template turned into its objects (its own layers and settings come along).
 *  A copy whose template is not in `lib` is left out; `missing()` names those. */
export function expand(d: Design, lib: Record<string, Design | undefined>): Design {
  if (!d.objs.some((o) => o.kind === 'template')) return d;
  const out: Design = { ...d, objs: [], layers: [...d.layers], assets: { ...d.assets } };
  const have = new Set(out.layers.map((l) => l.id));
  for (const o of d.objs) {
    if (o.kind !== 'template') { out.objs.push(o); continue; }
    const t = o.tpl ? lib[o.tpl] : undefined;
    if (!t) continue;
    for (const l of t.layers) {
      const id = `${o.tpl}~${l.id}`;
      if (!l.guide && !have.has(id)) { have.add(id); out.layers.push({ ...l, id, name: `${o.tpl}: ${l.name}` }); }
    }
    for (const [k, v] of Object.entries(t.assets)) out.assets[`${o.tpl}~${k}`] = v;
    out.objs.push(...instanceObjs(o, t, o.tpl!));
  }
  return out;
}
/** Names of the templates a sheet uses. */
export const templatesIn = (d: Design): string[] => [...new Set(d.objs.filter((o) => o.kind === 'template' && o.tpl).map((o) => o.tpl!))];

// ------------------------------------------------------------------ G-code

export const fmt = (v: number) => { const s = v.toFixed(3).replace(/\.?0+$/, ''); return s === '-0' ? '0' : s; };
const dist = (a: P2, b: P2) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** Darkness per pixel, 0 (leave) .. 255 (full), row 0 at the top (smallest y). */
export interface Raster { x0: number; y0: number; px: number; w: number; h: number; data: Uint8Array }

export interface Chunk { layer: Layer; lines?: Outline[]; raster?: Raster }
export interface Job { gcode: string; seconds: number; box: [number, number, number, number] | null; lines: number; burnMm: number }

/** Floyd–Steinberg dots: every pixel ends 0 or 255, the greys kept as dot density. */
export function dots(src: Uint8Array, w: number, h: number): Uint8Array {
  const f = Float32Array.from(src), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, v = f[i] >= 128 ? 255 : 0, e = f[i] - v;
    out[i] = v;
    if (x + 1 < w) f[i + 1] += e * 7 / 16;
    if (y + 1 < h) { if (x > 0) f[i + w - 1] += e * 3 / 16; f[i + w] += e * 5 / 16; if (x + 1 < w) f[i + w + 1] += e / 16; }
  }
  return out;
}

class Writer {
  out: string[] = []; at: P2 = [0, 0]; secs = 0; burn = 0; feed = 0;
  box: [number, number, number, number] | null = null;
  constructor(public m: Machine) {}
  see(p: P2) { const b = this.box; this.box = b ? [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])] : [p[0], p[1], p[0], p[1]]; }
  /** bed point -> a rapid move there, laser off */
  go(bed: P2) {
    const p = toMachine(this.m, bed);
    if (dist(p, this.at) < 0.0005) return;
    this.secs += dist(p, this.at) / this.m.maxFeed * 60; this.at = p; this.see(p);
    this.out.push(`G0 X${fmt(p[0])} Y${fmt(p[1])}`);
  }
  /** bed point -> a burning (or s = 0: dark) move there */
  cut(bed: P2, s: number, feed: number) {
    const p = toMachine(this.m, bed), d = dist(p, this.at);
    if (d < 0.0005) return;
    this.secs += d / feed * 60; if (s > 0) this.burn += d; this.at = p; this.see(p);
    this.out.push(`G1 X${fmt(p[0])} Y${fmt(p[1])} S${Math.round(s)}${this.feed === feed ? '' : ` F${fmt(feed)}`}`);
    this.feed = feed;
  }
}

const sOf = (m: Machine, l: Layer, dark = 255) => Math.round(m.maxS * Math.max(0, Math.min(100, l.power)) / 100 * dark / 255);
const feedOf = (m: Machine, l: Layer) => Math.max(10, Math.min(m.maxFeed, l.speed));

function burnLines(w: Writer, lines: Outline[], l: Layer) {
  const s = sOf(w.m, l), f = feedOf(w.m, l);
  if (s <= 0) return;
  // nearest next: start each outline from where the head already is, more or less
  const left = lines.filter((o) => o.pts.length > 1).map((o) => ({ ...o }));
  let here: P2 = fromMachine(w.m, w.at);
  while (left.length) {
    let best = 0, bd = Infinity, flip = false;
    left.forEach((o, i) => {
      const d0 = dist(here, o.pts[0]); if (d0 < bd) { bd = d0; best = i; flip = false; }
      if (!o.closed) { const d1 = dist(here, o.pts[o.pts.length - 1]); if (d1 < bd) { bd = d1; best = i; flip = true; } }
    });
    const o = left.splice(best, 1)[0], pts = flip ? [...o.pts].reverse() : o.pts;
    for (let pass = 0; pass < l.passes; pass++) {
      w.go(pts[0]);
      for (let i = 1; i < pts.length; i++) w.cut(pts[i], s, f);
      if (o.closed) w.cut(pts[0], s, f);
    }
    here = o.closed ? pts[0] : pts[pts.length - 1];
  }
}

function burnRaster(w: Writer, r: Raster, l: Layer) {
  const f = feedOf(w.m, l), gap = Math.max(3, 60 * r.px);   // a dark stretch longer than this is crossed with a rapid
  for (let pass = 0; pass < l.passes; pass++) {
    let leftToRight = true;
    for (let j = 0; j < r.h; j++) {
      // runs of equal darkness along the row: [x from, x to, darkness]
      const runs: [number, number, number][] = [];
      let i = 0;
      while (i < r.w) {
        const v = r.data[j * r.w + i]; let k = i + 1;
        while (k < r.w && r.data[j * r.w + k] === v) k++;
        if (v > 0) runs.push([i, k, v]);
        i = k;
      }
      if (!runs.length) continue;
      const y = r.y0 + (j + 0.5) * r.px, X = (c: number) => r.x0 + c * r.px;
      const order = leftToRight ? runs : [...runs].reverse();
      let first = true, prevEnd = 0;
      for (const [a, b, v] of order) {
        const from = leftToRight ? X(a) : X(b), to = leftToRight ? X(b) : X(a);
        if (first || Math.abs(from - prevEnd) > gap) w.go([from, y]);
        else if (Math.abs(from - prevEnd) > 0.0005) w.cut([from, y], 0, f);
        w.cut([to, y], sOf(w.m, l, v), f);
        first = false; prevEnd = to;
      }
      leftToRight = !leftToRight;
    }
  }
}

/** The whole job for one engraver: chunks burn in the order given. M4 = the power follows the speed, off when it stops. */
export function buildJob(chunks: Chunk[], m: Machine, name = ''): Job {
  const w = new Writer(m);
  for (const c of chunks) {
    if (!c.layer.on) continue;
    w.feed = 0;
    if (c.raster) burnRaster(w, c.raster, c.layer);
    if (c.lines) burnLines(w, c.lines, c.layer);
  }
  const head = [`; SnorbBurn job${name ? `: ${name.replace(/[^\w .()-]/g, '_')}` : ''}`, `; for ${m.name.replace(/[^\w .()-]/g, '_')} (${fmt(m.width)} x ${fmt(m.height)} mm)`, 'G21', 'G90', 'M4 S0'];
  return { gcode: [...head, ...w.out, 'M5', ''].join('\n'), seconds: w.secs, box: w.box, lines: w.out.length, burnMm: w.burn };
}

export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds)), h = Math.floor(s / 3600), mi = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${String(mi).padStart(2, '0')} min` : mi ? `${mi} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`;
}
