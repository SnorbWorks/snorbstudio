// The drafting sheet: every shown view on one white sheet, drawn as SVG
// from the latest build, plus the tools (select, shapes, line, gear, text,
// edge, dimension, zoom), multi-selection (shift-click, drag a box), side
// picks (Option-click), handles, dimensions, T-square guides and pan/zoom.

import type { Dim, Feature, ViewName, Vec3, P2 } from './model.js';
import { squareTo, newId, profile, bodyOutline, areaBox, boxCorners, sharedCorner, sideSegs as modelSideSegs, verts, instances, applyOps, featureCorners, isShape, bulgeMid, slotPath, rotateFeature, bezierAt, centreLine, strokeRegions, type Ctrl } from './model.js';
import { anchors, canOutline, minPoints, deletePoint, movePoint, moveHandle, recentre, sideAt, splitSide, toggleSmooth, toOutline } from './pathedit.js';
import { SCREWS, SCREW_ORDER, holeFromTable } from './holes.js';
import { defaultGear, outerRadius } from './gears.js';
import { VIEWS, VIEW_ORDER, NEIGHBOURS, axisOf, parallel, layout, type Box2 } from './views.js';
import { State, itemFor, viewRanges, type Item } from './state.js';
import { sectionFor, sectionIn, cuttingLine } from './section.js';
import { layersOf, layerOf, shown, ensureLayers, type SketchImage } from './layers.js';
import { pictureUrl } from './imgstore.js';

const HANDLE_PX = 5;
const PICK_PX = 7;
const SNAP_PX = 8;

/** A point of a view in a sketch picture's own frame: from its middle, turned back by its angle. */
function picLocal(im: SketchImage, u: number, v: number): P2 {
  const a = -(im.rot || 0) * Math.PI / 180, du = u - im.cu, dv = v - im.cv;
  return [du * Math.cos(a) - dv * Math.sin(a), du * Math.sin(a) + dv * Math.cos(a)];
}

type Placed = Record<ViewName, { box: Box2; ou: number; ov: number }>;

interface Guide { axis: number; value: number }

type Drag =
  | { kind: 'pan'; x0: number; y0: number; px: number; py: number }
  | { kind: 'draw'; view: ViewName; type: 'rect' | 'slot' | 'circle' | 'polygon' | 'gear' | 'hole'; u0: number; v0: number; u1: number; v1: number }
  | { kind: 'bulge'; id: string; k: number; view: ViewName; orig: string; started: boolean; sx: number; sy: number }
  | { kind: 'dim'; id: string; view: ViewName; orig: string; started: boolean; sx: number; sy: number }
  | { kind: 'edge'; id: string; view: ViewName; axis: number; side: 0 | 1; orig: string; started: boolean; sx: number; sy: number }
  | { kind: 'move'; ids: string[]; view: ViewName; u0: number; v0: number; orig: string; started: boolean; sx: number; sy: number }
  | { kind: 'zoom'; x0: number; y0: number; x1: number; y1: number; out: boolean; started: boolean; sx: number; sy: number }
  | { kind: 'rotate'; ids: string[]; view: ViewName; pu: number; pv: number; a0: number; deg: number; orig: string; started: boolean; sx: number; sy: number }
  | { kind: 'measure'; view: ViewName; u0: number; v0: number; u1: number; v1: number; sx: number; sy: number }
  | { kind: 'path'; id: string; view: ViewName; i: number; which: 'in' | 'out' | null; orig: string; started: boolean; sx: number; sy: number }
  | { kind: 'rguide'; id: string | null; view: ViewName; axis: number; vertical: boolean; value: number; started: boolean; sx: number; sy: number; overRuler: boolean }
  | { kind: 'mguide'; id: string; dx: number; dy: number; x0: number; y0: number; started: boolean; sx: number; sy: number; overRuler: boolean }
  | { kind: 'section'; view: ViewName; u0: number; v0: number; u1: number; v1: number }
  | { kind: 'calib'; view: ViewName; u0: number; v0: number; u1: number; v1: number }
  | { kind: 'pic'; layer: string; view: ViewName; corner: number; orig: SketchImage; u0: number; v0: number; started: boolean; sx: number; sy: number }
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number; add: boolean; onStock: boolean; view: ViewName | null; started: boolean; sx: number; sy: number };

// Tool cursors: a crosshair with the tool's shape beside it (hotspot at the cross).
const cursorSvg = (shape: string) => `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns='http://www.w3.org/2000/svg' width='28' height='28'><g fill='none' stroke-linecap='round'>`
  + `<path d='M9 1v16M1 9h16' stroke='white' stroke-width='3'/><path d='M9 1v16M1 9h16' stroke='black' stroke-width='1.2'/>`
  + `<g stroke='white' stroke-width='3'>${shape}</g><g stroke='black' stroke-width='1.3'>${shape}</g></g></svg>`)}") 9 9, crosshair`;
// The zoom tool: a magnifier, + to zoom in, - (holding Option) to zoom out; hotspot in the lens.
const magnifier = (minus: boolean) => `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns='http://www.w3.org/2000/svg' width='26' height='26'><g fill='none' stroke-linecap='round'>`
  + `<circle cx='10' cy='10' r='7' fill='white' stroke='black' stroke-width='1.6'/><path d='M15.5 15.5l7 7' stroke='black' stroke-width='3'/>`
  + `<path d='M6.5 10h7${minus ? '' : 'M10 6.5v7'}' stroke='black' stroke-width='1.6'/></g></svg>`)}") 10 10, zoom-${minus ? 'out' : 'in'}`;
const CURSORS: Record<string, string> = {
  zoom: magnifier(false),
  zoomOut: magnifier(true),
  rect: cursorSvg("<rect x='15' y='16' width='11' height='8' rx='0.5'/>"),
  slot: cursorSvg("<rect x='14' y='17' width='13' height='7' rx='3.5'/>"),
  hole: cursorSvg("<circle cx='21' cy='21' r='5.5'/><circle cx='21' cy='21' r='2.5'/>"),
  circle: cursorSvg("<circle cx='21' cy='21' r='5.5'/>"),
  polygon: cursorSvg("<path d='M18 16h6l3 5-3 5h-6l-3-5z'/>"),
  line: cursorSvg("<path d='M16 27l3-9 5-3 3 3-3 5-9 3z'/><path d='M16 27l5-5'/>"),
  // the direct selection tool: a white arrow (hotspot at its tip)
  direct: `url("data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='22' height='22'><path d='M3 2l13 9-6 1-3 6z' fill='white' stroke='black' stroke-width='1.3' stroke-linejoin='round'/></svg>")}") 3 2, default`,
  gear: cursorSvg("<circle cx='21' cy='21' r='3.5'/><path d='M21 14v2.5M21 25.5V28M14 21h2.5M25.5 21H28M16 16l1.8 1.8M24.2 24.2L26 26M26 16l-1.8 1.8M17.8 24.2L16 26'/>"),
  text: cursorSvg("<path d='M15 15h10M20 15v12'/>"),
  edge: cursorSvg("<path d='M15 27v-5a6 6 0 0 1 6-6h6'/>"),
  dim: cursorSvg("<path d='M14 22h13M14 18v8M27 18v8'/>"),
  measure: cursorSvg("<path d='M14 26l12-12M17 23l-2-2M20 20l-2-2M23 17l-2-2'/>"),
  scaleTool: cursorSvg("<rect x='14' y='20' width='7' height='7'/><path d='M18 16h9v9M22 21l5-5'/>"),
  rotateTool: cursorSvg("<path d='M16 24a6 6 0 1 1 9 0'/><path d='M23 25l2-1 1 2'/>"),
  // the turn arrows by a selection's corner (hotspot in the middle)
  rotate: `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24'><g fill='none' stroke-linecap='round' stroke-linejoin='round'>`
    + `<g stroke='white' stroke-width='4'><path d='M5 15a8 8 0 0 1 10-10'/><path d='M3 11l2 4 4-2M12 3l3 2-2 4'/></g>`
    + `<g stroke='black' stroke-width='1.6'><path d='M5 15a8 8 0 0 1 10-10'/><path d='M3 11l2 4 4-2M12 3l3 2-2 4'/></g></g></svg>`)}") 9 9, alias`,
};

/** How thick the rulers are (screen px); the part tabs sit just inside them. */
export const RULER_PX = 18;

export class Sheet {
  svg: SVGSVGElement;
  zoom = 6;                 // px per mm
  panX = 40;
  panY = 40;
  placed!: Placed;
  private drag: Drag | null = null;
  private guides: Guide[] = [];
  private hover: string | null = null;
  private hoverCursor = '';
  private cursor: { view: ViewName; u: number; v: number } | null = null;
  private fitted = false;
  private userView = false;      // the owner zoomed or panned: stop re-fitting on resize
  private spaceDown = false;
  private altDown = false;
  private shiftDown = false;          // Shift held: the line tool keeps to 45° steps (shown while moving, not just on the click)
  onStatus: (text: string) => void = () => {};
  onZoom: () => void = () => {};
  onGear: (id: string) => void = () => {};       // a gear was just drawn: open its dialog
  onHole: (id: string) => void = () => {};       // a hole was just placed: open its box
  onText: (id: string) => void = () => {};       // a text was just placed: type it
  onEdges: () => void = () => {};                // the edge tool's picks changed
  private line: { view: ViewName; pts: P2[]; outs: (P2 | null)[] } | null = null;   // the pen (line) tool, in progress; outs: a smooth point's out handle
  private penDrag: { i: number; sx: number; sy: number; on: boolean } | null = null;   // pulling a handle out of the point just placed
  private pathPick: { id: string; i: number } | null = null;   // the direct selection tool's picked point
  onNote: (text: string) => void = () => {};
  /** Calibrate: measure across something on this sketch picture, then type what it really is; the picture is scaled to match. */
  /** Straighten (mode 'level'): drag along an edge that should be level or upright; the picture turns so it is. */
  calib: { layer: string; view: ViewName; mode: 'scale' | 'level'; a?: P2; b?: P2 } | null = null;
  private calibInput: HTMLElement | null = null;
  private hoverEdge: number | null = null;       // the edge tool: built edge under the pointer
  private dimHits: { id: string; view: ViewName; x: number; y: number; w: number; h: number }[] = [];
  private dimInput: HTMLInputElement | null = null;
  private lastClick: { t: number; x: number; y: number } | null = null;
  onRotate: () => void = () => {};
  onScale: () => void = () => {};                // the scale tool picked shapes: open its box               // the rotate tool picked shapes: open its box
  measure: { view: ViewName; a: P2; b: P2 } | null = null;   // the measure tool's last reading
  private trail: { view: ViewName; a: P2; b: P2 } | null = null;   // the measure tool, clicked once: follows the pointer until the next click drops a guide
  private trailDropped = 0;                                        // when a guide was dropped (the second click of a double-click is not a new start)
  private guideHits: { id: string; x: number; y: number; w: number; h: number; a: [number, number]; b: [number, number] }[] = [];
  private rguideHits: { id: string; view: ViewName; vertical: boolean; at: number }[] = [];   // ruler guides as drawn: a sheet x (vertical) or y
  private rulers: HTMLCanvasElement;
  private ptr: [number, number] | null = null;      // the pointer, in px from the sheet's corner (the rulers mark it)

  constructor(private host: HTMLElement, private st: State) {
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.classList.add('ds-sheet');
    host.appendChild(this.svg);
    this.rulers = document.createElement('canvas');
    this.rulers.className = 'ds-rulers';
    host.appendChild(this.rulers);
    this.relayout();
    this.svg.addEventListener('pointerdown', (e) => this.down(e));
    this.svg.addEventListener('pointermove', (e) => this.moveEvt(e));
    this.svg.addEventListener('pointerup', (e) => this.up(e));
    this.svg.addEventListener('pointercancel', () => { this.drag = null; this.render(); });
    this.svg.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    this.svg.addEventListener('contextmenu', (e) => e.preventDefault());

    this.svg.addEventListener('pointerleave', () => { this.cursor = null; this.ptr = null; this.status(); this.drawRulers(); });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !isTyping() && !this.spaceDown) { this.spaceDown = true; this.setCursor(); }
      if (e.key === 'Alt') { this.altDown = true; this.setCursor(); }
      if (e.key === 'Shift' && !this.shiftDown) { this.shiftDown = true; if (this.line) this.render(); }
      if (this.calib && e.key === 'Escape' && !isTyping()) { e.preventDefault(); e.stopImmediatePropagation(); this.endCalib('Calibrate cancelled: the picture is as it was.'); }
      if (this.trail && e.key === 'Escape' && !isTyping()) { e.preventDefault(); e.stopImmediatePropagation(); this.trail = null; this.render(); this.status(); }
      if (this.line && !isTyping()) {
        if (e.key === 'Enter') { e.preventDefault(); this.finishLine(); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); this.line = null; this.render(); }
        else if (e.key === 'Backspace') { e.preventDefault(); e.stopImmediatePropagation(); this.line.pts.pop(); if (!this.line.pts.length) this.line = null; this.render(); }
      }
    }, true);
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') { this.spaceDown = false; this.setCursor(); }
      if (e.key === 'Alt') { this.altDown = false; this.setCursor(); }
      if (e.key === 'Shift') { this.shiftDown = false; if (this.line) this.render(); }
    });
    window.addEventListener('blur', () => { this.altDown = this.spaceDown = this.shiftDown = false; });
    new ResizeObserver(() => { if (!this.userView && host.clientWidth > 0) this.fit(); else this.render(); }).observe(host);
  }

  // ------------------------------------------------------------ layout

  /** Re-place the views around everything in the model. Not during a drag, so views don't jump. */
  relayout() {
    if (this.drag) return;
    const p = this.st.p;
    const min: Vec3 = p.stock.off ? [Infinity, Infinity, Infinity] : [...p.stock.min] as Vec3;
    const max: Vec3 = p.stock.off ? [-Infinity, -Infinity, -Infinity] : [...p.stock.max] as Vec3;
    const grow = (a: Vec3, b: Vec3) => { for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], a[i]); max[i] = Math.max(max[i], b[i]); } };
    for (const f of p.features) {
      if (f.op === 'cut' && (f.through || f.d0 !== f.d1)) continue;      // cuts never make the part bigger
      const it = itemFor(this.st, f.id);
      if (it) { const [a, b] = it.extents(); grow(a, b); }
    }
    const bb = this.st.built?.bbox;
    if (bb) grow(bb[0] as Vec3, bb[1] as Vec3);
    const ab = areaBox(p);
    if (ab) grow(ab[0], ab[1]);
    // round out to 5 mm so small edits don't shuffle the sheet
    if (min[0] === Infinity) { min.splice(0, 3, ...p.stock.min); max.splice(0, 3, ...p.stock.max); }
    for (let i = 0; i < 3; i++) { min[i] = Math.floor((min[i] + 0.01) / 5) * 5; max[i] = Math.ceil((max[i] - 0.01) / 5) * 5; }
    this.placed = layout(min, max, new Set(p.views), this.dimMargins(min, max));
  }

  toSheet(view: ViewName, u: number, v: number): [number, number] {
    const pl = this.placed[view];
    return [pl.ou + u, pl.ov - v];
  }

  fromSheet(view: ViewName, x: number, y: number): [number, number] {
    const pl = this.placed[view];
    return [x - pl.ou, pl.ov - y];
  }

  private screenToSheet(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.svg.getBoundingClientRect();
    return [(e.clientX - r.left - this.panX) / this.zoom, (e.clientY - r.top - this.panY) / this.zoom];
  }

  private viewAt(x: number, y: number): ViewName | null {
    for (const v of this.st.p.views) {
      const b = this.placed[v].box;
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return v;
    }
    return null;
  }

  private ghosts(): ViewName[] {
    const shown = new Set(this.st.p.views);
    return VIEW_ORDER.filter((v) => !shown.has(v) && NEIGHBOURS[v].some((n) => shown.has(n)));
  }

  fit() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    // twice: dimension numbers are sized in screen pixels, so the room they need depends on the zoom
    for (let pass = 0; pass < 2; pass++) this.fitOnce(w, h);
    this.fitted = true;
    this.userView = false;
    this.render();
    this.onZoom();
  }

  private fitOnce(w: number, h: number) {
    this.relayout();
    const boxes = [...this.st.p.views, ...this.ghosts()].map((v) => this.placed[v].box);
    let x0 = Math.min(...boxes.map((b) => b.x)), y0 = Math.min(...boxes.map((b) => b.y));
    let x1 = Math.max(...boxes.map((b) => b.x + b.w)), y1 = Math.max(...boxes.map((b) => b.y + b.h));
    // dimensions stick out of their views: keep them on screen too
    for (const dm of this.st.p.dims || []) {
      const g = this.dimGeom(dm);
      if (!g) continue;
      for (const q of [g.a, g.b, g.text]) {
        const [x, y] = this.toSheet(dm.view, q[0], q[1]);
        x0 = Math.min(x0, x - 4); x1 = Math.max(x1, x + 4); y0 = Math.min(y0, y - 3); y1 = Math.max(y1, y + 3);
      }
    }
    // the rulers take a strip off the top and left
    const R = this.rulersOn() ? RULER_PX : 0;
    w -= R; h -= R;
    const z = Math.min((w - 40) / (x1 - x0), (h - 46) / (y1 - y0), 60);
    this.zoom = z;
    this.panX = R + (w - (x1 - x0) * z) / 2 - x0 * z;
    this.panY = R + (h - 10 - (y1 - y0) * z) / 2 - y0 * z;
  }

  /** Re-fit after the model changes, unless the owner has zoomed or panned. */
  autoFit() { if (!this.userView && !this.drag) this.fit(); }

  /** Zoom, as a percentage of real size (100% = 1 mm on screen is 1 mm). */
  get zoomPct(): number { return (this.zoom / (96 / 25.4)) * 100; }

  /** Zoom by a factor, keeping the sheet point under (mx, my) (px in the sheet) still. */
  zoomBy(k: number, mx = this.host.clientWidth / 2, my = this.host.clientHeight / 2) {
    this.userView = true;
    const z = Math.max(0.3, Math.min(400, this.zoom * k));
    this.panX = mx - ((mx - this.panX) * z) / this.zoom;
    this.panY = my - ((my - this.panY) * z) / this.zoom;
    this.zoom = z;
    this.render();
    this.onZoom();
  }

  /** Fill the window with a sheet rectangle (mm). */
  zoomToRect(x0: number, y0: number, x1: number, y1: number) {
    this.userView = true;
    const w = this.host.clientWidth, h = this.host.clientHeight;
    const z = Math.max(0.3, Math.min(400, Math.min(w / (x1 - x0), h / (y1 - y0))));
    this.zoom = z;
    this.panX = w / 2 - ((x0 + x1) / 2) * z;
    this.panY = h / 2 - ((y0 + y1) / 2) * z;
    this.render();
    this.onZoom();
  }

  // ------------------------------------------------------------ geometry of items in a view

  /** An item's outline in a view: the profile in its own (or a parallel) view, else its side-on rectangle. */
  outline(view: ViewName, id: string): [number, number][] | null {
    const it = itemFor(this.st, id);
    if (!it || (id === 'stock' && this.st.p.stock.off)) return null;
    const f = id === 'stock' ? undefined : this.st.feature(id);
    if (f && !shown(this.st.p, f)) return null;          // on a hidden layer
    if (f && parallel(f.view, view)) return profile(f).map(([u, v]) => this.featToView(f, view, u, v));
    if (id === 'stock' && this.st.p.stock.shape === 'cylinder' && !this.st.p.base && (view === 'top' || view === 'bottom')) {
      const V = VIEWS[view], z = this.st.p.stock.max[2];
      return bodyOutline(this.st.p).map(([x, y]) => { const q = V.toView([x, y, z]); return [q[0], q[1]] as [number, number]; });
    }
    const [ur, vr] = viewRanges(view, it);
    return [[ur[0], vr[0]], [ur[1], vr[0]], [ur[1], vr[1]], [ur[0], vr[1]]];
  }

  /** Every copy's outline (pattern, mirror): the first is the shape itself. */
  outlines(view: ViewName, id: string): [number, number][][] {
    const first = this.outline(view, id);
    if (!first) return [];
    const f = this.st.feature(id);
    if (!f) return [first];
    const V = VIEWS[view], F = VIEWS[f.view];
    if (f.type === 'path' && parallel(f.view, view)) {
      // an open line as printed: its caps, arrows, dashes or dots
      const rs = strokeRegions(f);
      return instances(f).flatMap((ops) => rs.map((r) => r.map(([u, v]) => { const q = V.toView(applyOps(F.toWorld(u, v, f.d0), ops)); return [q[0], q[1]] as [number, number]; })));
    }
    const out = [first];
    for (const ops of instances(f).slice(1)) {
      if (parallel(f.view, view)) {
        out.push(profile(f).map(([u, v]) => { const q = V.toView(applyOps(F.toWorld(u, v, f.d0), ops)); return [q[0], q[1]] as [number, number]; }));
      } else {
        const cs = featureCorners(f, this.st.p).map((c) => V.toView(applyOps(c, ops)));
        const us = cs.map((c) => c[0]), vs = cs.map((c) => c[1]);
        const u0 = Math.min(...us), u1 = Math.max(...us), v0 = Math.min(...vs), v1 = Math.max(...vs);
        out.push([[u0, v0], [u1, v0], [u1, v1], [u0, v1]]);
      }
    }
    return out;
  }

  /** A point in a feature's own (u, v) seen in another view. */
  private featToView(f: Feature, view: ViewName, u: number, v: number): [number, number] {
    const q = VIEWS[view].toView(VIEWS[f.view].toWorld(u, v, 0));
    return [q[0], q[1]];
  }

  /** The straight part of each side of a straight-sided shape (side k runs from corner k to k+1), in a view. */
  private sideSegs(f: Feature, view: ViewName): [number, number][][] {
    return modelSideSegs(f).map((s) => s.map(([u, v]) => this.featToView(f, view, u, v)));
  }

  /** Handles of a single selected item in a view: edge midpoints, with the world axis and side they move. */
  private handles(view: ViewName, id: string): { u: number; v: number; axis: number; side: 0 | 1; horiz: boolean }[] {
    const it = itemFor(this.st, id);
    if (!it) return [];
    const V = VIEWS[view];
    const [ur, vr] = viewRanges(view, it);
    const [ua, us] = axisOf(V.uDir), [va, vs] = axisOf(V.vDir);
    const um = (ur[0] + ur[1]) / 2, vm = (vr[0] + vr[1]) / 2;
    const out = [
      { u: ur[0], v: vm, axis: ua, side: (us > 0 ? 0 : 1) as 0 | 1, horiz: true },
      { u: ur[1], v: vm, axis: ua, side: (us > 0 ? 1 : 0) as 0 | 1, horiz: true },
      { u: um, v: vr[0], axis: va, side: (vs > 0 ? 0 : 1) as 0 | 1, horiz: false },
      { u: um, v: vr[1], axis: va, side: (vs > 0 ? 1 : 0) as 0 | 1, horiz: false },
    ];
    // a sketch seen edge-on is a line: one handle pulls its depth
    if (Math.abs(ur[1] - ur[0]) < 1e-9) out.splice(0, 1);
    else if (Math.abs(vr[1] - vr[0]) < 1e-9) out.splice(2, 1);
    // only the sides it can be dragged by (a hole's size is set in its box)
    return out.filter((h) => !it.resizable || it.resizable(h.axis));
  }

  private handleAt(view: ViewName, u: number, v: number) {
    const one = this.st.one;
    if (!one || this.st.sides) return null;
    const tol = (HANDLE_PX + 3) / this.zoom;
    return this.handles(view, one).find((h) => Math.abs(h.u - u) <= tol && Math.abs(h.v - v) <= tol) || null;
  }

  /** The box round the selected shapes in a view (u0, v0, u1, v1), or null. */
  selBox(view: ViewName): [number, number, number, number] | null {
    let b: [number, number, number, number] | null = null;
    for (const id of this.st.sels) {
      if (id === 'stock') continue;
      const it = itemFor(this.st, id);
      if (!it) continue;
      const [ur, vr] = viewRanges(view, it);
      b = b ? [Math.min(b[0], ur[0]), Math.min(b[1], vr[0]), Math.max(b[2], ur[1]), Math.max(b[3], vr[1])] : [ur[0], vr[0], ur[1], vr[1]];
    }
    return b;
  }

  /** Just outside a corner of the selection: drag there to turn it. */
  private rotateCornerAt(view: ViewName, u: number, v: number): boolean {
    if (this.st.sides || (this.st.tool !== 'select' && this.st.tool !== 'rotate')) return false;
    const b = this.selBox(view);
    if (!b) return false;
    // only shapes drawn square to this view can turn in it
    if (!this.st.sels.some((id) => { const f = this.st.feature(id); return f && isShape(f) && parallel(f.view, view); })) return false;
    const inside = u > b[0] && u < b[2] && v > b[1] && v < b[3];
    if (inside) return false;
    for (const cu of [b[0], b[2]]) for (const cv of [b[1], b[3]]) {
      const dpx = Math.hypot(u - cu, v - cv) * this.zoom;
      if (dpx >= 2 && dpx <= 22) return true;
    }
    return false;
  }

  /** Corners and centres of everything in a view (the measure tool snaps to them). */
  private keyPoints(view: ViewName): P2[] {
    const out: P2[] = [];
    for (const f of this.st.p.features) {
      if (!isShape(f)) continue;
      for (const poly of this.outlines(view, f.id)) {
        if (poly.length <= 12) out.push(...poly);
        let su = 0, sv = 0;
        for (const [a, b] of poly) { su += a; sv += b; }
        if (poly.length > 12) out.push([su / poly.length, sv / poly.length]);
      }
    }
    const body = this.outline(view, 'stock');
    if (body) out.push(...body);
    return out;
  }

  private measurePoint(view: ViewName, u: number, v: number, free: boolean, from?: P2, ortho = false): P2 {
    if (ortho && from) {
      const du = Math.abs(u - from[0]), dv = Math.abs(v - from[1]);
      if (du > dv) v = from[1]; else u = from[0];
    }
    if (!free) {
      const tol = SNAP_PX / this.zoom;
      let best: P2 | null = null, bd = tol;
      for (const q of this.keyPoints(view)) { const d = Math.hypot(q[0] - u, q[1] - v); if (d < bd) { bd = d; best = q; } }
      if (best) return [best[0], best[1]];
    }
    const [su, sv] = this.snapView(view, u, v, this.snapTargets(new Set()), free);
    return ortho && from ? (Math.abs(su - from[0]) > Math.abs(sv - from[1]) ? [su, from[1]] : [from[0], sv]) : [su, sv];
  }

  /** The feature under a point (outlines first, then the smallest shape), else 'stock', else null. */
  private pick(view: ViewName, u: number, v: number): string | null {
    const tol = PICK_PX / this.zoom;
    let best: string | null = null, bestScore = Infinity;
    for (const f of [...this.st.p.features].reverse()) {
      if (!isShape(f)) continue;
      for (const poly of this.outlines(view, f.id)) {
        const edge = polyDist(poly, u, v);
        const inside = pointInPoly(poly, u, v);
        if (edge > tol && !inside) continue;
        const score = (edge <= tol ? 0 : 1e9) + polyArea(poly);
        if (score < bestScore) { bestScore = score; best = f.id; }
      }
    }
    if (best) return best;
    const sp = this.outline(view, 'stock');
    if (sp && (pointInPoly(sp, u, v) || polyDist(sp, u, v) <= tol)) return 'stock';
    return null;
  }

  /** The side of a rectangle under a point, in a view that sees its face. */
  private pickSide(view: ViewName, u: number, v: number): { id: string; side: number } | null {
    const tol = PICK_PX / this.zoom;
    let best: { id: string; side: number } | null = null, bd = tol;
    for (const f of this.st.p.features) {
      if (!verts(f) || !parallel(f.view, view)) continue;
      this.sideSegs(f, view).forEach((seg, side) => {
        const d = polyDist(seg, u, v, false);
        if (d <= bd) { bd = d; best = { id: f.id, side }; }
      });
    }
    return best;
  }

  // ------------------------------------------------------------ snapping

  /** Values along each world axis worth snapping to: the part's edges and corners, the stock, features. */
  private snapTargets(exclude: Set<string>): Set<number>[] {
    const out = [new Set<number>(), new Set<number>(), new Set<number>()];
    const add = (axis: number, v: number) => out[axis].add(Math.round(v * 1e4) / 1e4);
    const s = this.st.p.stock;
    for (let i = 0; i < 3; i++) { add(i, s.min[i]); add(i, s.max[i]); add(i, (s.min[i] + s.max[i]) / 2); }
    // ruler guides (not the one being dragged)
    const dr = this.drag;
    for (const g of this.st.p.rulerGuides || []) if (!(dr && dr.kind === 'rguide' && dr.id === g.id) && !exclude.has(g.id)) add(g.axis, g.value);
    for (const f of this.st.p.features) {
      if (exclude.has(f.id)) continue;
      const it = itemFor(this.st, f.id);
      if (!it) continue;
      const [a, b] = it.extents();
      for (let i = 0; i < 3; i++) { add(i, a[i]); add(i, b[i]); add(i, (a[i] + b[i]) / 2); }
    }
    const built = this.st.built;
    if (built && !this.drag) {
      const edges = [new Set<number>(), new Set<number>(), new Set<number>()];
      for (const [name, ve] of Object.entries(built.views)) {
        const V = VIEWS[name as ViewName];
        const [ua, us] = axisOf(V.uDir), [va, vs] = axisOf(V.vDir);
        for (const l of ve!.visible) {
          for (const k of [0, l.length - 2]) { edges[ua].add(Math.round(us * l[k] * 1e4) / 1e4); edges[va].add(Math.round(vs * l[k + 1] * 1e4) / 1e4); }
        }
      }
      this.edgeTargets = edges;
    }
    // the part's edges, unless they include the very shapes being dragged
    if (this.edgeTargets && exclude.size === 0) for (let i = 0; i < 3; i++) for (const v of this.edgeTargets[i]) out[i].add(v);
    return out;
  }
  private edgeTargets: Set<number>[] | null = null;

  /** Snap a world value along an axis: to a target (shows a guide) or the grid. */
  private snap(axis: number, raw: number, targets: Set<number>[], free: boolean): { value: number; guide: boolean; dist: number } {
    if (free) return { value: raw, guide: false, dist: Infinity };
    const tol = SNAP_PX / this.zoom;
    let best = raw, bd = Infinity;
    for (const t of targets[axis]) { const d = Math.abs(t - raw); if (d < bd) { bd = d; best = t; } }
    if (bd <= tol) return { value: best, guide: true, dist: bd };
    const g = this.st.p.grid;
    const gv = g > 0 ? Math.round(raw / g) * g : raw;
    return { value: gv, guide: false, dist: Math.abs(gv - raw) };
  }

  private snapView(view: ViewName, u: number, v: number, targets: Set<number>[], free: boolean): [number, number] {
    const V = VIEWS[view];
    const [ua, us] = axisOf(V.uDir), [va, vs] = axisOf(V.vDir);
    const su = this.snap(ua, us * u, targets, free), sv = this.snap(va, vs * v, targets, free);
    this.guides = [];
    if (su.guide) this.guides.push({ axis: ua, value: su.value });
    if (sv.guide) this.guides.push({ axis: va, value: sv.value });
    return [us * su.value, vs * sv.value];
  }

  // ------------------------------------------------------------ surface under a point

  /** Depth (toward the viewer) of the part's nearest surface under (u, v) in a view; far: the furthest. */
  surfaceAt(view: ViewName, u: number, v: number, far = false): number {
    const V = VIEWS[view];
    const m = this.st.built?.mesh;
    const sg = far ? -1 : 1;
    let best = -Infinity;
    if (m) {
      const P = m.vertices, T = m.triangles;
      const q = (i: number) => V.toView([P[3 * i], P[3 * i + 1], P[3 * i + 2]]);
      for (let k = 0; k < T.length; k += 3) {
        const a = q(T[k]), b = q(T[k + 1]), c = q(T[k + 2]);
        const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
        if (Math.abs(d) < 1e-12) continue;
        const l1 = ((b[1] - c[1]) * (u - c[0]) + (c[0] - b[0]) * (v - c[1])) / d;
        const l2 = ((c[1] - a[1]) * (u - c[0]) + (a[0] - c[0]) * (v - c[1])) / d;
        const l3 = 1 - l1 - l2;
        if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
        best = Math.max(best, sg * (l1 * a[2] + l2 * b[2] + l3 * c[2]));
      }
    }
    if (best > -Infinity) return sg * best;
    // off the part: the stock's near (far) face, or the drawing plane when there's no body
    const s = this.st.p.stock;
    if (s.off) return 0;
    let hi = -Infinity;
    for (const x of [s.min[0], s.max[0]]) for (const y of [s.min[1], s.max[1]]) for (const z of [s.min[2], s.max[2]]) hi = Math.max(hi, sg * V.toView([x, y, z])[2]);
    return sg * hi;
  }

  // ------------------------------------------------------------ pointer

  private down(e: PointerEvent) {
    this.svg.setPointerCapture(e.pointerId);
    if (e.button === 1 || e.button === 2 || this.spaceDown) {
      this.drag = { kind: 'pan', x0: e.clientX, y0: e.clientY, px: this.panX, py: this.panY };
      this.userView = true;
      this.setCursor();
      return;
    }
    const [x, y] = this.screenToSheet(e);
    // a ruler: drag a guide out of it (top ruler: a level guide, left ruler: a plumb one)
    if (this.rulersOn() && this.st.tool !== 'zoom') {
      const r = this.svg.getBoundingClientRect(), qx = e.clientX - r.left, qy = e.clientY - r.top;
      const top = qy < RULER_PX && qx >= RULER_PX, left = qx < RULER_PX && qy >= RULER_PX;
      if (top || left) {
        const view = this.st.p.views.includes(this.st.activeView) ? this.st.activeView : this.st.p.views[0];
        const V = VIEWS[view];
        const [axis] = axisOf(left ? V.uDir : V.vDir);
        this.trail = null;
        this.drag = { kind: 'rguide', id: null, view, axis, vertical: left, value: NaN, started: false, sx: e.clientX, sy: e.clientY, overRuler: true };
        this.render();
        return;
      }
      if (qx < RULER_PX && qy < RULER_PX) return;
    }
    // guides: a measure guide (its tag or line) or a ruler guide's line; drag one onto a ruler to delete it
    if (!this.trail && (this.st.tool === 'select' || this.st.tool === 'measure')) {
      const gh = this.guideAt(x, y);
      if (gh) {
        this.st.select([gh.id]);
        this.drag = { kind: 'mguide', id: gh.id, dx: 0, dy: 0, x0: x, y0: y, started: false, sx: e.clientX, sy: e.clientY, overRuler: false };
        this.render();
        return;
      }
      const rh = this.st.tool === 'select' ? this.rguideAt(x, y) : null;
      const rg = rh && this.st.rulerGuide(rh.id);
      if (rh && rg) {
        this.drag = { kind: 'rguide', id: rh.id, view: rh.view, axis: rg.axis, vertical: rh.vertical, value: rg.value, started: false, sx: e.clientX, sy: e.clientY, overRuler: false };
        return;
      }
    }
    // calibrating a sketch picture: drag across something on it whose real size is known
    if (this.calib) {
      const cv = this.viewAt(x, y);
      if (cv !== this.calib.view) { this.endCalib('Calibrate cancelled: the picture is as it was.'); return; }
      this.calibInput?.remove(); this.calibInput = null;
      const [u, v] = this.fromSheet(cv, x, y);
      this.calib.a = undefined; this.calib.b = undefined;
      this.drag = { kind: 'calib', view: cv, u0: u, v0: v, u1: u, v1: v };
      return;
    }
    // a picked sketch layer: drag its pictures, or their corners to size them
    if (this.st.sketchEdit && this.st.tool === 'select') {
      const ph = this.picAt(x, y);
      if (ph) {
        const [u, v] = this.fromSheet(ph.view, x, y);
        if (ph.view !== this.st.activeView) { this.st.activeView = ph.view; this.st.emit('select'); }
        this.drag = { kind: 'pic', layer: this.st.sketchEdit, view: ph.view, corner: ph.corner, orig: { ...ph.img }, u0: u, v0: v, started: false, sx: e.clientX, sy: e.clientY };
        return;
      }
    }
    // double-click, by hand: the sheet is redrawn between clicks, so the browser's dblclick never comes
    const now = performance.now(), lc = this.lastClick;
    this.lastClick = { t: now, x: e.clientX, y: e.clientY };
    if (lc && now - lc.t < 450 && Math.hypot(e.clientX - lc.x, e.clientY - lc.y) < 6) {
      this.lastClick = null;
      if (this.st.tool === 'line' && this.line) { this.finishLine(); return; }
      const dh = this.dimAt(x, y);
      if (dh) { e.preventDefault(); this.editDim(dh.id); return; }
      // double-click a grouped shape: just that one, to change it on its own
      const gv = this.viewAt(x, y);
      if (gv && (this.st.tool === 'select')) {
        const [gu, gw] = this.fromSheet(gv, x, y);
        const gh = this.pick(gv, gu, gw);
        const gf = gh && gh !== 'stock' ? this.st.feature(gh) : undefined;
        if (gf?.group) {
          e.preventDefault();
          this.st.select([gf.id], null, true);
          this.drag = { kind: 'move', ids: [gf.id], view: gv, u0: gu, v0: gw, orig: this.st.text(), started: false, sx: e.clientX, sy: e.clientY };
          this.render();
          return;
        }
      }
    }
    if (this.st.tool === 'zoom') {
      this.drag = { kind: 'zoom', x0: x, y0: y, x1: x, y1: y, out: e.altKey, started: false, sx: e.clientX, sy: e.clientY };
      return;
    }
    // ghost box: add that view
    for (const g of this.ghosts()) {
      const b = this.placed[g].box;
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
        this.st.change((p) => { p.views.push(g); });
        this.st.emit('view');
        return;
      }
    }
    // a view label's hide button
    for (const v of this.st.p.views) {
      const hb = this.hideBox(v);
      if (this.st.p.views.length > 1 && x >= hb.x && x <= hb.x + hb.w && y >= hb.y && y <= hb.y + hb.h) {
        this.st.change((p) => { p.views = p.views.filter((w) => w !== v); });
        this.st.emit('view');
        return;
      }
    }
    const view = this.viewAt(x, y);
    const tool = this.st.tool;
    if (view && view !== this.st.activeView) { this.st.activeView = view; this.st.emit('select'); }
    if (view && (tool === 'rect' || tool === 'slot' || tool === 'circle' || tool === 'polygon' || tool === 'gear' || tool === 'hole')) {
      const [u, v] = this.fromSheet(view, x, y);
      const [su, sv] = this.snapView(view, u, v, this.snapTargets(new Set()), e.altKey);
      this.drag = { kind: 'draw', view, type: tool, u0: su, v0: sv, u1: su, v1: sv };
      this.render();
      return;
    }
    if (view && tool === 'line') { this.lineClick(view, x, y, e); return; }
    if (tool === 'direct') { if (view) this.directDown(view, x, y, e); else { this.pathPick = null; this.st.select([]); } return; }
    if (tool === 'measure' && this.trail) {
      // the second click: drop the trailing measurement as a guide
      const t = this.trail;
      const [u, v] = this.fromSheet(t.view, x, y);
      const b = this.measurePoint(t.view, u, v, e.altKey, t.a, e.shiftKey);
      this.trail = null;
      this.trailDropped = performance.now();
      if (Math.hypot(b[0] - t.a[0], b[1] - t.a[1]) > 1e-9) {
        const g = { id: newId(), view: t.view, a: [t.a[0], t.a[1]] as P2, b };
        this.st.change((p) => { p.measures = [...(p.measures || []), g]; });
        this.st.select([g.id]);
      }
      this.render();
      this.status();
      return;
    }
    if (tool === 'measure' && performance.now() - this.trailDropped < 450) return;   // the double-click that dropped it
    if (view && tool === 'measure') {
      const [u, v] = this.fromSheet(view, x, y);
      const [su, sv] = this.measurePoint(view, u, v, e.altKey);
      this.measure = null;
      this.drag = { kind: 'measure', view, u0: su, v0: sv, u1: su, v1: sv, sx: e.clientX, sy: e.clientY };
      this.render();
      return;
    }
    if (view && tool === 'section') {
      const [u, v] = this.fromSheet(view, x, y);
      const [su, sv] = this.measurePoint(view, u, v, e.altKey);
      this.drag = { kind: 'section', view, u0: su, v0: sv, u1: su, v1: sv };
      this.render();
      return;
    }
    if (view && tool === 'text') {
      const [u, v] = this.fromSheet(view, x, y);
      const [su, sv] = this.snapView(view, u, v, this.snapTargets(new Set()), e.altKey);
      this.guides = [];
      this.placeText(view, su, sv);
      return;
    }
    if (tool === 'edge') {
      const k = view ? this.edgeAt(view, x, y) : null;
      if (k === null) { if (!e.shiftKey) { this.st.edges = []; this.onEdges(); this.render(); } return; }
      const mid = this.edgeMid(k);
      const i = this.st.edges.findIndex((q) => Math.hypot(q[0] - mid[0], q[1] - mid[1], q[2] - mid[2]) < 1e-3);
      if (e.shiftKey) { if (i >= 0) this.st.edges.splice(i, 1); else this.st.edges.push(mid); }
      else this.st.edges = i >= 0 && this.st.edges.length === 1 ? [] : [mid];
      this.onEdges();
      this.render();
      return;
    }
    // a dimension: drag it further out, or (dimension tool) add one to the shape clicked
    const dh = this.dimAt(x, y);
    if (dh && (tool === 'select' || tool === 'dim')) {
      this.st.select([dh.id]);
      this.drag = { kind: 'dim', id: dh.id, view: dh.view, orig: this.st.text(), started: false, sx: e.clientX, sy: e.clientY };
      this.render();
      return;
    }
    if (view && tool === 'dim') {
      const [u, v] = this.fromSheet(view, x, y);
      const hit = this.pick(view, u, v);
      if (hit) this.addDim(view, hit, u, v);
      return;
    }
    const startBox = (onStock: boolean) => {
      this.drag = { kind: 'box', x0: x, y0: y, x1: x, y1: y, add: e.shiftKey, onStock, view, started: false, sx: e.clientX, sy: e.clientY };
    };
    if (!view) { startBox(false); return; }
    const [u, v] = this.fromSheet(view, x, y);
    // Option-click: one side of a rectangle; Option-Shift adds a side of the same one
    if (e.altKey) {
      const ps = this.pickSide(view, u, v);
      if (ps) {
        const cur = this.st.sides;
        if (e.shiftKey && cur && cur.id === ps.id) {
          const has = cur.sides.includes(ps.side);
          const sides = has ? cur.sides.filter((s) => s !== ps.side) : [...cur.sides, ps.side].slice(-2);
          this.st.select([ps.id], sides.length ? { id: ps.id, sides } : null);
        } else this.st.select([ps.id], { id: ps.id, sides: [ps.side] });
        this.render();
        return;
      }
    }
    // an outline side's arc handle: drag it to bow the side
    const bh = this.bulgeAt(view, u, v);
    if (bh) {
      this.drag = { kind: 'bulge', id: bh.id, k: bh.k, view, orig: this.st.text(), started: false, sx: e.clientX, sy: e.clientY };
      return;
    }
    // a handle of the one selected item
    const h = tool === 'select' ? this.handleAt(view, u, v) : null;
    if (!h && this.rotateCornerAt(view, u, v)) {
      const b = this.selBox(view)!;
      const pu = (b[0] + b[2]) / 2, pv = (b[1] + b[3]) / 2;
      this.drag = { kind: 'rotate', ids: this.st.sels.filter((id) => id !== 'stock'), view, pu, pv, a0: Math.atan2(v - pv, u - pu), deg: 0, orig: this.st.text(), started: false, sx: e.clientX, sy: e.clientY };
      return;
    }
    if (h) {
      this.drag = { kind: 'edge', id: this.st.one!, view, axis: h.axis, side: h.side, orig: this.st.text(), started: false, sx: e.clientX, sy: e.clientY };
      return;
    }
    const hit = this.pick(view, u, v);
    if (tool === 'rotate' || tool === 'scale') {
      // the rotate and scale tools pick like the select tool, then ask how far
      if (!hit || hit === 'stock') { startBox(false); return; }
      const s = this.st.sels;
      this.st.select(e.shiftKey ? (s.includes(hit) ? s.filter((id) => id !== hit) : [...s, hit]) : [hit]);
      this.render();
      if (this.st.sels.length) { if (tool === 'scale') this.onScale(); else this.onRotate(); }
      return;
    }
    if (hit === 'stock' && e.shiftKey) {
      // shift-click the body: in or out of the selection, like any shape
      const s = this.st.sels;
      this.st.select(s.includes('stock') ? s.filter((id) => id !== 'stock') : [...s, 'stock']);
      this.render();
      return;
    }
    if (!hit || hit === 'stock') { startBox(hit === 'stock'); return; }
    let sels = [...this.st.sels];
    if (e.shiftKey) {
      // shift-click toggles a shape in or out of the selection
      const g = this.st.feature(hit)?.group;
      const mates = g ? this.st.p.features.filter((f) => f.group === g).map((f) => f.id) : [hit];
      sels = sels.includes(hit) ? sels.filter((id) => !mates.includes(id)) : [...sels, ...mates];
      this.st.select(sels, null, true);
      if (!sels.includes(hit)) { this.render(); return; }
    } else if (!sels.includes(hit) || this.st.sides) {
      this.st.select([hit]);
      sels = [...this.st.sels];          // with the rest of its group
    }
    this.drag = { kind: 'move', ids: sels.filter((id) => id !== 'stock'), view, u0: u, v0: v, orig: this.st.text(), started: false, sx: e.clientX, sy: e.clientY };
    this.render();
  }

  private moveEvt(e: PointerEvent) {
    const d = this.drag;
    const [x, y] = this.screenToSheet(e);
    this.shiftDown = e.shiftKey; this.altDown = e.altKey;
    const cv = d && 'view' in d && d.view ? d.view : this.viewAt(x, y);
    if (cv && d?.kind !== 'box') { const [u, v] = this.fromSheet(cv, x, y); this.cursor = { view: cv, u, v }; } else this.cursor = null;
    { const r = this.svg.getBoundingClientRect(); this.ptr = [e.clientX - r.left, e.clientY - r.top]; }
    if (this.rulersOn()) this.drawRulers();
    if (!d) {
      if (this.penDrag && this.line && (e.buttons & 1)) {
        const pd = this.penDrag;
        if (!pd.on && Math.hypot(e.clientX - pd.sx, e.clientY - pd.sy) < 3) return;
        pd.on = true;
        const [u, v] = this.fromSheet(this.line.view, x, y);
        this.line.outs[pd.i] = [u, v];
        this.render(); this.status(); return;
      }
      if (this.line) { this.render(); this.status(); return; }
      if (this.trail) {
        const t = this.trail;
        const [u, v] = this.fromSheet(t.view, x, y);
        t.b = this.measurePoint(t.view, u, v, e.altKey, t.a, e.shiftKey);
        this.render();
        this.status();
        return;
      }
      if (this.st.tool === 'edge') {
        const k = cv ? this.edgeAt(cv, x, y) : null;
        if (k !== this.hoverEdge) { this.hoverEdge = k; this.render(); }
        this.status();
        return;
      }
      this.hoverAt(x, y, e.altKey); this.status(); return;
    }
    if (d.kind === 'pic') { this.dragPic(d, x, y, e); return; }
    if (d.kind === 'calib') {
      let [u, v] = this.fromSheet(d.view, x, y);
      // ⇧: straight across or straight up
      if (e.shiftKey) { if (Math.abs(u - d.u0) >= Math.abs(v - d.v0)) v = d.v0; else u = d.u0; }
      d.u1 = u; d.v1 = v;
      this.render(); this.status(); return;
    }
    if (d.kind === 'pan') {
      this.panX = d.px + e.clientX - d.x0;
      this.panY = d.py + e.clientY - d.y0;
      this.render();
      return;
    }
    if (d.kind === 'rguide' || d.kind === 'mguide') {
      if (!d.started) { if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return; d.started = true; }
      const r = this.svg.getBoundingClientRect(), qx = e.clientX - r.left, qy = e.clientY - r.top;
      d.overRuler = this.rulersOn() && (qx < RULER_PX || qy < RULER_PX);
      if (d.kind === 'mguide') { d.dx = x - d.x0; d.dy = y - d.y0; }
      else {
        const V = VIEWS[d.view];
        const [u, v] = this.fromSheet(d.view, x, y);
        const [, s] = axisOf(d.vertical ? V.uDir : V.vDir);
        const raw = s * (d.vertical ? u : v);
        d.value = this.snap(d.axis, raw, this.snapTargets(new Set()), e.altKey).value;
      }
      this.render();
      this.status();
      return;
    }
    if (d.kind === 'box' || d.kind === 'zoom') {
      d.x1 = x; d.y1 = y;
      if (!d.started && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) >= 3) d.started = true;
      if (d.started) this.render();
      return;
    }
    if (d.kind === 'dim') {
      if (!d.started) { if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return; d.started = true; this.st.snapshot(); }
      const dm = this.st.dim(d.id);
      const it = dm && itemFor(this.st, dm.target);
      if (!dm || !it) return;
      const [u, v] = this.fromSheet(d.view, x, y);
      const [ur, vr] = viewRanges(d.view, it);
      if (dm.axis === 'u') dm.off = v >= (vr[0] + vr[1]) / 2 ? Math.max(1, v - vr[1]) : Math.min(-1, v - vr[0]);
      else if (dm.axis === 'v') dm.off = u >= (ur[0] + ur[1]) / 2 ? Math.max(1, u - ur[1]) : Math.min(-1, u - ur[0]);
      else dm.off = Math.max(1, Math.hypot(u - (ur[0] + ur[1]) / 2, v - (vr[0] + vr[1]) / 2) - (ur[1] - ur[0]) / 2);
      dm.off = Math.round(dm.off * 2) / 2;
      this.st.save();
      this.render();
      return;
    }
    const [u, v] = this.fromSheet(d.view, x, y);
    const free = e.altKey;
    if (d.kind === 'section') {
      d.u1 = u; d.v1 = v;
      this.render();
      return;
    }
    if (d.kind === 'measure') {
      [d.u1, d.v1] = this.measurePoint(d.view, u, v, free, [d.u0, d.v0], e.shiftKey);
      this.render();
      this.status();
      return;
    }
    if (d.kind === 'rotate') {
      if (!d.started) {
        if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return;
        d.started = true;
        this.st.snapshot();
      }
      const orig = JSON.parse(d.orig);
      let deg = ((Math.atan2(v - d.pv, u - d.pu) - d.a0) * 180) / Math.PI;
      deg = ((deg + 540) % 360) - 180;
      const stepDeg = free ? 0.1 : e.shiftKey ? 15 : 1;
      deg = Math.round(deg / stepDeg) * stepDeg;
      d.deg = deg;
      const V = VIEWS[d.view];
      const pivot = V.toWorld(d.pu, d.pv, 0);
      for (const id of d.ids) {
        const fo = orig.features.find((f: Feature) => f.id === id);
        const fi = this.st.p.features.findIndex((f) => f.id === id);
        if (!fo || fi < 0) continue;
        this.st.p.features[fi] = fo;
        rotateFeature(fo, pivot, V.eye, deg);
      }
      this.st.changed();
      this.status();
      return;
    }
    if (d.kind === 'draw') {
      [d.u1, d.v1] = this.snapView(d.view, u, v, this.snapTargets(new Set()), free);
      this.render();
      this.status();
      return;
    }
    if (!d.started) {
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return;
      d.started = true;
      this.st.snapshot();
    }
    if (d.kind === 'bulge') { this.dragBulge(d, u, v, free); this.st.changed(); this.status(); return; }
    if (d.kind === 'path') {
      const f = this.st.feature(d.id);
      if (!f) return;
      if (f.type !== 'poly') this.convert(f);
      if (d.which) moveHandle(f, d.i, d.which, this.viewToFeat(f, d.view, u, v), e.altKey);
      else {
        const [su, sv] = this.snapView(d.view, u, v, this.snapTargets(new Set([d.id])), free);
        movePoint(f, d.i, this.viewToFeat(f, d.view, su, sv));
      }
      this.st.changed(); this.status(); return;
    }
    // start each step from the state at drag start, so snapping never drifts
    const orig = JSON.parse(d.orig);
    const ids = d.kind === 'move' ? d.ids : [d.id];
    const targets = this.snapTargets(new Set(ids));
    this.st.p.stock = orig.stock;
    for (const id of ids) {
      const fo = orig.features.find((f: Feature) => f.id === id);
      const fi = this.st.p.features.findIndex((f) => f.id === id);
      if (fo && fi >= 0) this.st.p.features[fi] = fo;
    }
    const V = VIEWS[d.view];
    if (d.kind === 'edge') {
      const it = itemFor(this.st, d.id);
      if (!it) return;
      const [ua, us] = axisOf(V.uDir), [, vs] = axisOf(V.vDir);
      const raw = d.axis === ua ? us * u : vs * v;
      const sn = this.snap(d.axis, raw, targets, free);
      this.guides = sn.guide ? [{ axis: d.axis, value: sn.value }] : [];
      it.setEdge(d.axis, d.side, sn.value);
    } else {
      // move them all: snap whichever edge (or centre) of the group is closest to a target
      const items = ids.map((id) => itemFor(this.st, id)).filter((x): x is Item => !!x);
      const delta = V.toWorld(u - d.u0, v - d.v0, 0);
      const mn: Vec3 = [Infinity, Infinity, Infinity], mx: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (const it of items) { const [a, b] = it.extents(); for (let i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], a[i]); mx[i] = Math.max(mx[i], b[i]); } }
      this.guides = [];
      for (const axis of [axisOf(V.uDir)[0], axisOf(V.vDir)[0]]) {
        let best: { off: number; dist: number; guide: boolean; value: number } | null = null;
        for (const base of [mn[axis], mx[axis], (mn[axis] + mx[axis]) / 2]) {
          const sn = this.snap(axis, base + delta[axis], targets, free);
          const cand = { off: sn.value - base, dist: sn.guide ? sn.dist - 1e6 : sn.dist, guide: sn.guide, value: sn.value };
          if (!best || cand.dist < best.dist) best = cand;
        }
        if (best) { delta[axis] = best.off; if (best.guide) this.guides.push({ axis, value: best.value }); }
      }
      for (const it of items) it.move(delta);
    }
    this.st.changed();
    this.status();
  }

  private up(e: PointerEvent) {
    if (this.penDrag) { this.penDrag = null; this.render(); }
    const d = this.drag;
    this.drag = null;
    this.guides = [];
    if (!d) return;
    if (d.kind === 'rguide') {
      if (!d.started) {
        if (d.id) this.st.select([d.id]);          // a click on a ruler guide: select it (⌫ deletes it)
      } else if (d.overRuler || !Number.isFinite(d.value)) {
        // dropped back on a ruler: gone
        if (d.id) { const id = d.id; this.st.change((p) => { p.rulerGuides = (p.rulerGuides || []).filter((g) => g.id !== id); }); }
      } else {
        const g = { id: d.id || newId(), axis: d.axis, value: Math.round(d.value * 1e4) / 1e4 };
        this.st.change((p) => { p.rulerGuides = [...(p.rulerGuides || []).filter((q) => q.id !== g.id), g]; });
      }
      this.render();
      this.status();
      return;
    }
    if (d.kind === 'calib') {
      if (Math.hypot(d.u1 - d.u0, d.v1 - d.v0) * this.zoom < 4) { this.onNote('Calibrate: drag across something on the picture whose real size you know (a hole, an edge).'); this.render(); return; }
      if (this.calib) { this.calib.a = [d.u0, d.v0]; this.calib.b = [d.u1, d.v1]; if (this.calib.mode === 'level') this.askStraighten(); else this.askCalib(); }
      this.render();
      return;
    }
    if (d.kind === 'pic') {
      if (d.started) this.st.changed();
      this.render();
      return;
    }
    if (d.kind === 'mguide') {
      if (d.started && d.overRuler) { const id = d.id; this.st.change((p) => { p.measures = (p.measures || []).filter((m) => m.id !== id); }); this.st.select([]); }
      this.render();
      this.status();
      return;
    }
    if (d.kind === 'draw') this.finishDraw(d);
    else if (d.kind === 'section') {
      // level unless dragged more up than across; one section per view (a new one takes its place)
      const dir = Math.abs(d.v1 - d.v0) > Math.abs(d.u1 - d.u0) ? 'v' : 'u';
      const sec = { id: newId(), ...sectionFor(this.st.p, d.view, dir, d.u0, d.v0) };
      this.st.change((p) => {
        const old = (p.sections || []).find((x) => x.view === sec.view);
        if (old) sec.label = old.label;
        p.sections = [...(p.sections || []).filter((x) => x.view !== sec.view), sec];
        if (!p.views.includes(sec.view)) p.views.push(sec.view);
      });
      this.relayout();
    }
    else if (d.kind === 'measure') {
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) {
        // a click, not a drag: the measurement follows the pointer until the next click drops it as a guide
        this.trail = { view: d.view, a: [d.u0, d.v0], b: [d.u0, d.v0] };
        this.measure = null;
        this.render();
      } else if (Math.hypot(d.u1 - d.u0, d.v1 - d.v0) > 1e-9) this.measure = { view: d.view, a: [d.u0, d.v0], b: [d.u1, d.v1] };
      this.status();
    }
    else if (d.kind === 'rotate') { if (d.started) { this.relayout(); this.st.changed(); } }
    else if (d.kind === 'path') { if (d.started) { const f = this.st.feature(d.id); if (f) recentre(f); this.relayout(); this.st.changed(); } this.showNote(); }
    else if (d.kind === 'box') { this.finishBox(d); if (this.st.sels.some((id) => id !== 'stock')) { if (this.st.tool === 'rotate') this.onRotate(); else if (this.st.tool === 'scale') this.onScale(); } }
    else if (d.kind === 'zoom') {
      const r = this.svg.getBoundingClientRect();
      if (d.started && !d.out) this.zoomToRect(Math.min(d.x0, d.x1), Math.min(d.y0, d.y1), Math.max(d.x0, d.x1), Math.max(d.y0, d.y1));
      else this.zoomBy(d.out || e.altKey ? 0.5 : 2, e.clientX - r.left, e.clientY - r.top);
    }
    else if (d.kind === 'move' && !d.started && !e.shiftKey && this.st.sels.length > 1) {
      // a plain click on one of several selected shapes picks just that one
      const [x, y] = this.screenToSheet(e);
      const [u, v] = this.fromSheet(d.view, x, y);
      const hit = this.pick(d.view, u, v);
      // (a click on a group that's all that's selected keeps the group)
      if (hit && hit !== 'stock' && !this.st.oneGroup) this.st.select([hit]);
    } else if (d.kind !== 'pan' && 'started' in d && d.started) { this.relayout(); this.st.changed(); }
    this.setCursor();
    this.render();
    this.status();
  }

  /**
   * The picked sketch layer's picture under a sheet point: corner 0 top-left,
   * 1 top-right, 2 bottom-right, 3 bottom-left (size it), 4 just outside a
   * corner (turn it), -1 inside (move it). Works on turned pictures too.
   */
  private picAt(x: number, y: number): { view: ViewName; corner: number; img: SketchImage } | null {
    const l = layersOf(this.st.p).find((q) => q.id === this.st.sketchEdit);
    if (!l || !l.show) return null;
    const tol = (HANDLE_PX + 3) / this.zoom, ring = tol * 3.2;
    for (const view of this.st.p.views) {
      const im = l.images?.[view];
      if (!im) continue;
      const [u, v] = this.fromSheet(view, x, y);
      const [lu, lv] = picLocal(im, u, v);
      const hw = im.w / 2, hh = im.h / 2;
      const cs: P2[] = [[-hw, hh], [hw, hh], [hw, -hh], [-hw, -hh]];
      const k = cs.findIndex(([cu, cv]) => Math.abs(lu - cu) <= tol && Math.abs(lv - cv) <= tol);
      if (k >= 0) return { view, corner: k, img: im };
      if (Math.abs(lu) <= hw && Math.abs(lv) <= hh) return { view, corner: -1, img: im };
      if (cs.some(([cu, cv]) => Math.hypot(lu - cu, lv - cv) <= ring)) return { view, corner: 4, img: im };
    }
    return null;
  }

  /** Drag a picture, a corner (the opposite one stays put; ⇧ stretches it freely) or just outside a corner to turn it (⇧: 15° steps, Option: free). Edges snap to ruler guides (Option: not). */
  private dragPic(d: Extract<Drag, { kind: 'pic' }>, x: number, y: number, e: PointerEvent) {
    if (!d.started) {
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return;
      d.started = true;
      this.st.snapshot();
    }
    const l = ensureLayers(this.st.p).find((q) => q.id === d.layer);
    if (!l?.images?.[d.view]) return;
    const V = VIEWS[d.view], [ua, us] = axisOf(V.uDir), [va, vs] = axisOf(V.vDir);
    const gs = e.altKey ? [] : (this.st.p.rulerGuides || []);
    const gu = gs.filter((g) => g.axis === ua).map((g) => us * g.value), gv = gs.filter((g) => g.axis === va).map((g) => vs * g.value);
    const tol = SNAP_PX / this.zoom;
    // the smallest nudge that puts any of these values on a guide
    const nudge = (vals: number[], lines: number[]) => {
      let best = 0, bd = tol;
      for (const a of vals) for (const g of lines) if (Math.abs(g - a) < bd) { bd = Math.abs(g - a); best = g - a; }
      return best;
    };
    const [u, v] = this.fromSheet(d.view, x, y), o = d.orig;
    const im: SketchImage = { ...o };
    const rot = o.rot || 0, a = rot * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
    if (d.corner < 0) {
      im.cu = o.cu + u - d.u0; im.cv = o.cv + v - d.v0;
      // its box as the view sees it (turned: the box round it)
      const bw = (Math.abs(o.w * ca) + Math.abs(o.h * sa)) / 2, bh = (Math.abs(o.w * sa) + Math.abs(o.h * ca)) / 2;
      im.cu += nudge([im.cu - bw, im.cu, im.cu + bw], gu);
      im.cv += nudge([im.cv - bh, im.cv, im.cv + bh], gv);
    } else if (d.corner === 4) {
      const a0 = Math.atan2(d.v0 - o.cv, d.u0 - o.cu), a1 = Math.atan2(v - o.cv, u - o.cu);
      const step = e.altKey ? 0.1 : e.shiftKey ? 15 : 1;
      let deg = Math.round((rot + (a1 - a0) * 180 / Math.PI) / step) * step;
      deg = +((((deg + 180) % 360) + 360) % 360 - 180).toFixed(1);
      im.rot = deg || undefined;
    } else {
      // in the picture's own (unturned) frame: the corner held still, and which way the dragged one lies from it
      const su = d.corner === 1 || d.corner === 2 ? 1 : -1, sv = d.corner < 2 ? 1 : -1;
      const fu = -su * o.w / 2, fv = -sv * o.h / 2;
      // square to the view: the dragged corner snaps to guides
      const [pu, pv] = rot ? [u, v] : [u + nudge([u], gu), v + nudge([v], gv)];
      const [qu, qv] = picLocal(o, pu, pv);
      let w = Math.max(su * (qu - fu), 0.5), h = Math.max(sv * (qv - fv), 0.5);
      if (!e.shiftKey) {
        // keep its shape: go by whichever side moved further
        const r = o.h / o.w;
        if (w * r >= h) h = w * r; else w = h / r;
      }
      im.w = w; im.h = h;
      const mu = fu + su * w / 2, mv = fv + sv * h / 2;      // the new middle, in the old frame
      im.cu = o.cu + mu * ca - mv * sa; im.cv = o.cv + mu * sa + mv * ca;
    }
    l.images[d.view] = im;
    this.st.save();
    this.render();
  }

  /** Start calibrating a sketch layer's picture on a view. */
  startCalib(layer: string, view: ViewName, mode: 'scale' | 'level' = 'scale') {
    this.endCalib();
    this.calib = { layer, view, mode };
    if (this.st.tool !== 'select') this.st.setTool('select');
    this.onNote(mode === 'level'
      ? `Straighten: on the ${VIEWS[view].label} picture, drag along an edge that should be level or upright. Esc cancels.`
      : `Calibrate: on the ${VIEWS[view].label} picture, drag across something whose real size you know (⇧: straight), then type that size. Esc cancels.`);
    this.setCursor();
    this.render();
  }

  /** Stop calibrating (and say why). */
  endCalib(note = '') {
    if (!this.calib && !this.calibInput) return;
    this.calib = null;
    this.calibInput?.remove(); this.calibInput = null;
    if (note) this.onNote(note);
    this.setCursor();
    this.render();
  }

  /**
   * Straighten, after the line is drawn: a box by it asks which way —
   * clockwise or anticlockwise to the next level/upright, or to a typed
   * angle (the line's angle, anticlockwise from level).
   */
  private askStraighten() {
    const c = this.calib;
    if (!c?.a || !c.b) return;
    const a = c.a, b = c.b;
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
    const shown = +((((ang % 180) + 180) % 180)).toFixed(1);          // the line's angle, 0–180
    this.calibInput?.remove();
    const box = document.createElement('div');
    box.className = 'ds-straight-pop';
    box.innerHTML = `<span>Line at ${shown}°. Turn the picture:</span>
      <button type="button" data-w="cw" title="Clockwise, until the line is level or upright">↻ Clockwise</button>
      <button type="button" data-w="ccw" title="Anticlockwise, until the line is level or upright">↺ Counterclockwise</button>
      <label title="Turn until the line is at this angle (degrees, anticlockwise from level), then press Return">To <input type="text" inputmode="decimal" value="${Math.round(shown / 90) * 90 % 180}">°</label>`;
    const [mx, my] = this.toSheet(c.view, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    const r = this.host.getBoundingClientRect(), sr = this.svg.getBoundingClientRect();
    box.style.left = `${sr.left - r.left + this.panX + mx * this.zoom}px`;
    box.style.top = `${sr.top - r.top + this.panY + my * this.zoom + 30}px`;
    this.host.appendChild(box);
    this.calibInput = box;
    this.onNote('Straighten: pick which way to turn the picture, or type the angle the line should be at (Esc cancels).');
    const inp = box.querySelector('input')!;
    // the least turn (either way) that puts the line at `want` degrees (or pointing the other way along it)
    const toAngle = (want: number) => { let t = ((want - ang) % 180 + 180) % 180; if (t > 90) t -= 180; return t; };
    const go = (turn: number) => {
      if (Math.abs(turn) < 0.005) { this.endCalib('Straighten: the line is already there, so the picture is unchanged.'); return; }
      this.turnPic(c, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], turn);
    };
    box.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
      btn.onpointerdown = (e) => e.preventDefault();          // keep the box from losing focus first
      btn.onclick = () => {
        const eps = 0.005;
        // to the next multiple of 90° that way (a full quarter turn if it's already square)
        const turn = btn.dataset.w === 'cw' ? Math.floor((ang - eps) / 90) * 90 - ang : Math.ceil((ang + eps) / 90) * 90 - ang;
        go(turn);
      };
    });
    inp.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape') { this.endCalib('Straighten cancelled: the picture is as it was.'); return; }
      if (ev.key !== 'Enter') return;
      const want = parseFloat(inp.value.replace(',', '.'));
      if (!Number.isFinite(want)) { inp.select(); return; }
      go(toAngle(want));
    });
    setTimeout(() => { inp.focus(); inp.select(); }, 0);
  }

  /** Turn a sketch picture by `turn` degrees (anticlockwise) about a point of its view. */
  private turnPic(c: NonNullable<Sheet['calib']>, m: P2, turn: number) {
    const l = ensureLayers(this.st.p).find((q) => q.id === c.layer), im = l?.images?.[c.view];
    if (!im) { this.endCalib(); return; }
    const t = turn * Math.PI / 180, du = im.cu - m[0], dv = im.cv - m[1];
    let rot = (im.rot || 0) + turn;
    rot = +((((rot + 180) % 360) + 360) % 360 - 180).toFixed(3);
    this.st.change(() => {
      l!.images![c.view] = { ...im, rot: rot || undefined, cu: m[0] + du * Math.cos(t) - dv * Math.sin(t), cv: m[1] + du * Math.sin(t) + dv * Math.cos(t) };
    });
    this.endCalib(`Picture turned ${+Math.abs(turn).toFixed(2)}° ${turn > 0 ? 'counterclockwise' : 'clockwise'}. Undo puts it back.`);
  }

  /** After the drag: a box by the measurement for the real size; Return scales the picture about where the drag began. */
  private askCalib() {
    const c = this.calib;
    if (!c?.a || !c.b) return;
    const a = c.a, b = c.b, len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const unit = this.st.p.units === 'in' ? 25.4 : 1, uname = this.st.p.units === 'in' ? 'in' : 'mm';
    this.calibInput?.remove();
    const inp = document.createElement('input');
    inp.className = 'ds-dim-input ds-calib-input';
    inp.type = 'text'; inp.inputMode = 'decimal';
    inp.value = String(+(len / unit).toFixed(this.st.p.precision + 1));
    inp.title = `Measures ${+(len / unit).toFixed(this.st.p.precision + 1)} ${uname} on the picture now: type what it really is (${uname}) and press Return`;
    const [mx, my] = this.toSheet(c.view, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    const r = this.host.getBoundingClientRect(), sr = this.svg.getBoundingClientRect();
    inp.style.left = `${sr.left - r.left + this.panX + mx * this.zoom}px`;
    inp.style.top = `${sr.top - r.top + this.panY + my * this.zoom + 26}px`;
    this.host.appendChild(inp);
    this.calibInput = inp;
    this.onNote(`That measures ${inp.value} ${uname} on the picture. Type what it really is and press Return (Esc cancels).`);
    setTimeout(() => { inp.focus(); inp.select(); }, 0);
    let done = false;
    const finish = (apply: boolean) => {
      if (done) return;
      done = true;
      const want = parseFloat(inp.value.replace(',', '.')) * unit;
      if (!apply) { this.endCalib('Calibrate cancelled: the picture is as it was.'); return; }
      if (!(want > 0) || !Number.isFinite(want)) { this.endCalib('Calibrate: that isn\u2019t a size. The picture is as it was.'); return; }
      const k = want / len;
      const l = ensureLayers(this.st.p).find((q) => q.id === c.layer), im = l?.images?.[c.view];
      if (!im) { this.endCalib(); return; }
      // grown or shrunk about where the measurement began, so that point stays put
      this.st.change(() => {
        l!.images![c.view] = { ...im, w: im.w * k, h: im.h * k, cu: a[0] + (im.cu - a[0]) * k, cv: a[1] + (im.cv - a[1]) * k };
      });
      this.endCalib(`Picture scaled ${k >= 1 ? 'up' : 'down'} ×${+k.toFixed(4)}: that measurement is now ${+(want / unit).toFixed(this.st.p.precision + 1)} ${uname}. Undo puts it back.`);
    };
    inp.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') finish(true);
      else if (ev.key === 'Escape') finish(false);
    });
    // clicked away: drop this measurement, keep calibrating (drag again, or Esc)
    inp.addEventListener('blur', () => {
      if (done || this.calibInput !== inp) return;
      done = true;
      inp.remove(); this.calibInput = null;
      if (this.calib) { this.calib.a = undefined; this.calib.b = undefined; }
      this.render();
    });
  }

  /** The grid on a view: faint lines at the snap spacing (coarser when zoomed out), every 10th darker. */
  private gridLines(view: ViewName, b: Box2): string {
    let step = this.st.p.grid > 0 ? this.st.p.grid : (this.st.p.units === 'in' ? 2.54 : 1);
    let major = 10;
    while (step * this.zoom < 7) { step *= 10; }
    const [ua, va] = this.fromSheet(view, b.x, b.y + b.h), [ub, vb] = this.fromSheet(view, b.x + b.w, b.y);
    const u0 = Math.min(ua, ub), u1 = Math.max(ua, ub), v0 = Math.min(va, vb), v1 = Math.max(va, vb);
    let minor = '', big = '';
    const k0 = Math.ceil(u0 / step - 1e-9), k1 = Math.floor(u1 / step + 1e-9);
    for (let k = k0; k <= k1 && k - k0 < 2000; k++) {
      const [gx] = this.toSheet(view, k * step, 0);
      const seg = `M${gx.toFixed(3)} ${b.y}V${b.y + b.h}`;
      if (k % major === 0) big += seg; else minor += seg;
    }
    const j0 = Math.ceil(v0 / step - 1e-9), j1 = Math.floor(v1 / step + 1e-9);
    for (let j = j0; j <= j1 && j - j0 < 2000; j++) {
      const [, gy] = this.toSheet(view, 0, j * step);
      const seg = `M${b.x} ${gy.toFixed(3)}H${b.x + b.w}`;
      if (j % major === 0) big += seg; else minor += seg;
    }
    return `<path class="ds-grid" d="${minor}"/><path class="ds-grid ds-grid-major" d="${big}"/>`;
  }

  private finishBox(d: Extract<Drag, { kind: 'box' }>) {
    if (!d.started) {
      // just a click: on the part it selects the stock block, off it clears
      if (d.add) return;
      this.st.select(d.onStock ? ['stock'] : []);
      return;
    }
    const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1), y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
    const hits = new Set<string>();
    for (const view of this.st.p.views) {
      // the box in this view's coordinates
      const [ua, va] = this.fromSheet(view, x0, y1), [ub, vb] = this.fromSheet(view, x1, y0);
      const rect: [number, number][] = [[ua, va], [ub, va], [ub, vb], [ua, vb]];
      for (const f of this.st.p.features) {
        const poly = this.outline(view, f.id);
        if (poly && touches(poly, rect)) hits.add(f.id);
      }
      // the body only when the box takes in all of it (it's under everything else)
      const body = this.outline(view, 'stock');
      if (body && body.every(([u, v]) => u >= ua && u <= ub && v >= va && v <= vb)) hits.add('stock');
    }
    const base = d.add ? this.st.sels : [];
    this.st.select([...base, ...hits]);
  }

  private finishDraw(d: Extract<Drag, { kind: 'draw' }>) {
    const w = Math.abs(d.u1 - d.u0), h = Math.abs(d.v1 - d.v0);
    let r = Math.hypot(d.u1 - d.u0, d.v1 - d.v0);
    const boxy = d.type === 'rect' || d.type === 'slot';
    if (d.type === 'hole') { this.placeHole(d.view, d.u0, d.v0, 2 * r); return; }
    if ((boxy && (w < 1e-6 || h < 1e-6)) || (!boxy && r < 1e-6)) return;
    const f: Feature = {
      id: newId(), type: d.type, view: d.view,
      cu: boxy ? (d.u0 + d.u1) / 2 : d.u0,
      cv: boxy ? (d.v0 + d.v1) / 2 : d.v0,
      w, h, r, corner: 0, d0: 0, d1: 0, op: 'add', through: false,
    };
    if (d.type === 'slot') f.rot = 0;
    if (d.type === 'polygon') { f.sides = this.st.polygonSides; f.rot = 0; }
    if (d.type === 'gear') {
      // as many teeth as fit the circle drawn, at the module of the gears already here (so they mesh)
      const g = defaultGear();
      const other = this.st.p.features.find((q) => q.type === 'gear' && q.gear);
      if (other) { g.module = other.gear!.module; g.pitch = other.gear!.pitch; g.pa = other.gear!.pa; }
      g.teeth = Math.max(6, Math.round((2 * r) / g.module));
      f.gear = g; f.rot = 0;
      r = outerRadius(g);
      f.r = r;
    }
    this.newShape(f, d.view);
    if (d.type === 'gear') this.onGear(f.id);
  }

  /** Put a new shape on the surface under it: as a sketch on the near face, or (hidden-line tool) a pocket from the far face. */
  private newShape(f: Feature, view: ViewName) {
    const far = this.st.farFace;
    const d0 = round4(this.surfaceAt(view, f.cu, f.cv, far));
    f.d0 = f.d1 = d0;
    if (far) {
      // seen through the part, it only makes sense as a pocket in the far face
      f.far = true;
      const thick = Math.abs(this.surfaceAt(view, f.cu, f.cv, false) - d0);
      f.op = 'cut';
      f.d1 = round4(d0 + Math.min(5, Math.max(0.5, thick / 2)));
    } else if (f.type === 'gear' && Math.abs(f.d0 - f.d1) < 1e-9) {
      // a gear stands up out of the face it's drawn on
      f.d1 = round4(d0 + 5);
    }
    this.st.change((p) => { p.features.push(f); });
    this.st.select([f.id]);
  }

  /**
   * A hole where it was clicked: last hole's kind; dragged out, the screw
   * whose clearance is nearest the size drawn. Cut right through; the box
   * opens to set it up.
   */
  private placeHole(view: ViewName, u: number, v: number, dragged: number) {
    let spec = { ...this.st.lastHole };
    if (dragged > 1 && spec.kind === 'shaft') {
      // a shaft hole dragged out: that size across, the flat in proportion
      const d = Math.round(dragged * 10) / 10, k = d / spec.d;
      spec = { ...spec, size: 'custom', d, flatAF: +((spec.flatAF ?? spec.d * 0.9) * k).toFixed(2) };
    } else if (dragged > 1) {
      let best = spec.size, err = Infinity;
      for (const k of SCREW_ORDER) { const e = Math.abs(SCREWS[k].clear[1] - dragged); if (e < err) { err = e; best = k; } }
      spec = holeFromTable(best, spec.kind, spec.fit, spec);
    }
    const f: Feature = {
      id: newId(), type: 'hole', view, cu: u, cv: v, w: 0, h: 0, r: spec.d / 2, corner: 0,
      d0: 0, d1: 0, op: 'cut', through: true, hole: spec,
    };
    this.newShape(f, view);
    this.onHole(f.id);
  }

  // ------------------------------------------------------------ bowing an outline's sides into arcs

  /** Where each side's arc handle sits, in a view (the one selected outline, in a view facing it). */
  private bulgeHandles(view: ViewName): { id: string; k: number; u: number; v: number; a: P2; b: P2 }[] {
    const one = this.st.one;
    const f = one ? this.st.feature(one) : undefined;
    if (!f || f.type !== 'poly' || !f.pts || this.st.sides || this.st.tool === 'direct' || !parallel(f.view, view)) return [];
    const pts = f.pts.map(([u, v]) => [f.cu + u, f.cv + v] as P2), n = pts.length;
    // (a curved side has its own handles: the Direct Selection tool)
    return pts.flatMap((P, k) => {
      if (f.curves?.[k]) return [];
      const Q = pts[(k + 1) % n];
      const m = bulgeMid(P, Q, f.bulges?.[k] || 0);
      const [u, v] = this.featToView(f, view, m[0], m[1]);
      return [{ id: f.id, k, u, v, a: P, b: Q }];
    });
  }

  private bulgeAt(view: ViewName, u: number, v: number) {
    const tol = (HANDLE_PX + 3) / this.zoom;
    return this.bulgeHandles(view).find((h) => Math.abs(h.u - u) <= tol && Math.abs(h.v - v) <= tol) || null;
  }

  /** Bow side k so its middle follows the pointer; it snaps straight, and to a half circle. */
  private dragBulge(d: Extract<Drag, { kind: 'bulge' }>, u: number, v: number, free: boolean) {
    const f = this.st.feature(d.id);
    if (!f || !f.pts) return;
    const n = f.pts.length;
    const P: P2 = [f.cu + f.pts[d.k][0], f.cv + f.pts[d.k][1]], Q: P2 = [f.cu + f.pts[(d.k + 1) % n][0], f.cv + f.pts[(d.k + 1) % n][1]];
    // the pointer in the outline's own view
    const w = VIEWS[d.view].toWorld(u, v, 0);
    const q = VIEWS[f.view].toView(w);
    const dx = Q[0] - P[0], dy = Q[1] - P[1], L = Math.hypot(dx, dy) || 1;
    let s = (q[0] - (P[0] + Q[0]) / 2) * (dy / L) + (q[1] - (P[1] + Q[1]) / 2) * (-dx / L);
    s = Math.max(-L, Math.min(L, s));
    if (!free) {
      const snapMm = 6 / this.zoom;
      if (Math.abs(s) < snapMm) s = 0;
      else if (Math.abs(Math.abs(s) - L / 2) < snapMm) s = Math.sign(s) * L / 2;
      else s = Math.round(s / (this.st.p.grid / 2 || 0.5)) * (this.st.p.grid / 2 || 0.5);
    }
    const b = Array.from({ length: n }, (_, i) => f.bulges?.[i] || 0);
    b[d.k] = Math.round(s * 1e4) / 1e4;
    f.bulges = b.some((x) => x !== 0) ? b : undefined;
  }

  private placeText(view: ViewName, u: number, v: number) {
    const size = 10;
    const f: Feature = {
      id: newId(), type: 'text', view, cu: u, cv: v, w: size * 0.6 * 4, h: size * 0.75, r: 0, corner: 0,
      d0: 0, d1: 0, op: 'add', through: false, rot: 0, text: { s: 'Text', size, bold: false },
    };
    this.newShape(f, view);
    this.onText(f.id);
  }

  // ------------------------------------------------------------ the direct selection tool (A): points, handles, sides

  /** The one selected shape whose points can be edited, and its outline (a converted copy until it's changed). */
  private directTarget(): { f: Feature; o: Feature } | null {
    const id = this.st.one;
    const f = id ? this.st.feature(id) : undefined;
    if (!f || !canOutline(f)) return null;
    if (f.type === 'poly') return f.pts && f.pts.length >= 3 ? { f, o: f } : null;
    if (f.type === 'path') return f.pts && f.pts.length >= 2 ? { f, o: f } : null;
    const o: Feature = JSON.parse(JSON.stringify(f));
    return toOutline(o) ? { f, o } : null;
  }

  /** A point in a view, in a shape's own (u, v). */
  private viewToFeat(f: Feature, view: ViewName, u: number, v: number): P2 {
    const q = VIEWS[f.view].toView(VIEWS[view].toWorld(u, v, 0));
    return [q[0], q[1]];
  }

  /** A rectangle, circle, slot or polygon becomes an outline the first time its points change. */
  private convert(f: Feature) {
    if (f.type === 'poly' || f.type === 'path') return;
    const was = f.type;
    if (toOutline(f)) this.pendingNote = (`The ${was === 'rect' ? 'rectangle' : was} is an outline now, so its points can move (its size boxes are gone; Undo brings them back).`);
    if (!this.drag) this.showNote();
  }
  private pendingNote = '';
  private showNote() { if (this.pendingNote) { const t = this.pendingNote; this.pendingNote = ''; setTimeout(() => this.onNote(t), 0); } }

  private directHit(view: ViewName, u: number, v: number): { kind: 'point'; i: number } | { kind: 'handle'; i: number; which: 'in' | 'out' } | { kind: 'side'; k: number; t: number } | null {
    const t = this.directTarget();
    if (!t || !parallel(t.f.view, view)) return null;
    const tol = (HANDLE_PX + 3) / this.zoom;
    const near = (q: P2) => { const [a, b] = this.featToView(t.f, view, q[0], q[1]); return Math.hypot(a - u, b - v) <= tol; };
    const an = anchors(t.o);
    for (let i = 0; i < an.length; i++) if (near(an[i].p)) return { kind: 'point', i };
    for (let i = 0; i < an.length; i++) {
      if (an[i].outH && near(an[i].outH!)) return { kind: 'handle', i, which: 'out' };
      if (an[i].inH && near(an[i].inH!)) return { kind: 'handle', i, which: 'in' };
    }
    const s = sideAt(t.o, this.viewToFeat(t.f, view, u, v), PICK_PX / this.zoom);
    return s ? { kind: 'side', ...s } : null;
  }

  private directDown(view: ViewName, x: number, y: number, e: PointerEvent) {
    const [u, v] = this.fromSheet(view, x, y);
    const h = this.directHit(view, u, v);
    const f = this.st.one ? this.st.feature(this.st.one) : undefined;
    if (h && f) {
      if (h.kind === 'point' && e.altKey) {
        // Option-click: smooth ↔ corner
        this.st.change(() => { this.convert(f); toggleSmooth(f, h.i); });
        this.pathPick = { id: f.id, i: h.i };
        this.render();
        return;
      }
      if (h.kind === 'side') {
        let i = 0;
        this.st.change(() => { this.convert(f); i = splitSide(f, h.k, h.t); });
        this.pathPick = { id: f.id, i };
        this.render();
        return;
      }
      if (h.kind === 'point') this.pathPick = { id: f.id, i: h.i };
      this.drag = { kind: 'path', id: f.id, view, i: h.i, which: h.kind === 'handle' ? h.which : null, orig: this.st.text(), started: false, sx: e.clientX, sy: e.clientY };
      this.render();
      return;
    }
    // a shape to edit (just it, even in a group)
    const hit = this.pick(view, u, v);
    this.pathPick = null;
    if (hit && hit !== 'stock') {
      this.st.select([hit], null, true);
      const g = this.st.feature(hit);
      if (g && !canOutline(g)) this.onNote('Gears, text and holes keep their own settings: their points can’t be moved. Use the Select tool (V).');
    } else this.st.select([]);
    this.render();
  }

  /** ⌫ with the direct selection tool: take out the picked point. True when it was handled. */
  deletePathPoint(): boolean {
    const pk = this.pathPick;
    const f = pk ? this.st.feature(pk.id) : undefined;
    if (!pk || !f || this.st.tool !== 'direct' || this.st.one !== f.id) return false;
    const n = f.type === 'poly' || f.type === 'path' ? f.pts?.length || 0 : (this.directTarget()?.o.pts?.length || 0);
    if (n <= minPoints(f)) { this.onNote(f.type === 'path' ? 'A line needs at least 2 points: delete it with the Select tool instead.' : 'An outline needs at least 3 points: delete the shape with the Select tool instead.'); return true; }
    this.st.change(() => { this.convert(f); deletePoint(f, pk.i); recentre(f); });
    this.pathPick = null;
    this.relayout();
    return true;
  }

  // ------------------------------------------------------------ the line tool: click corners, close on the first

  private lineClick(view: ViewName, x: number, y: number, e: PointerEvent) {
    let [u, v] = this.fromSheet(view, x, y);
    if (this.line && this.line.view !== view) this.line = null;
    const pts = this.line?.pts;
    if (pts && pts.length >= 3) {
      const [fx, fy] = this.toSheet(view, pts[0][0], pts[0][1]);
      if (Math.hypot(fx - x, fy - y) * this.zoom <= PICK_PX + 2) { this.finishLine(true); return; }
    }
    [u, v] = this.linePoint(view, u, v, e.shiftKey, e.altKey);
    // snapped right onto the first point: that closes it too
    if (pts && pts.length >= 3 && Math.hypot(pts[0][0] - u, pts[0][1] - v) < 1e-6) { this.finishLine(true); return; }
    this.guides = [];
    if (!this.line) this.line = { view, pts: [], outs: [] };
    const last = this.line.pts[this.line.pts.length - 1];
    if (!last || Math.hypot(last[0] - u, last[1] - v) > 1e-6) { this.line.pts.push([u, v]); this.line.outs.push(null); }
    // drag before letting go: pull out handles, the point becomes smooth (a curve through it)
    this.penDrag = { i: this.line.pts.length - 1, sx: e.clientX, sy: e.clientY, on: false };
    this.render();
  }

  /** The next point: snapped, and (Shift) kept square to the last one: level, plumb or 45°. */
  private linePoint(view: ViewName, u: number, v: number, square: boolean, free: boolean): P2 {
    [u, v] = this.snapView(view, u, v, this.snapTargets(new Set()), free);
    const last = this.line?.pts[this.line.pts.length - 1];
    if (square && last) [u, v] = squareTo(last, [u, v], free ? 0 : this.st.p.grid);
    return [u, v];
  }

  /** Done drawing: closed (clicked back on the first point) makes a shape; otherwise an open line. */
  private finishLine(close = false) {
    const l = this.line;
    this.line = null;
    if (!l || l.pts.length < 2) { this.render(); return; }
    if (!close || l.pts.length < 3) { this.finishOpenLine(l); return; }
    const us = l.pts.map((p) => p[0]), vs = l.pts.map((p) => p[1]);
    const cu = (Math.min(...us) + Math.max(...us)) / 2, cv = (Math.min(...vs) + Math.max(...vs)) / 2;
    const rel = (p: P2): P2 => [round4(p[0] - cu), round4(p[1] - cv)];
    const n = l.pts.length, outs = l.outs;
    const inOf = (i: number): P2 | null => outs[i] ? [2 * l.pts[i][0] - outs[i]![0], 2 * l.pts[i][1] - outs[i]![1]] : null;
    const curves = l.pts.map((P, k) => {
      const Q = l.pts[(k + 1) % n], c1 = outs[k], c2 = inOf((k + 1) % n);
      return c1 || c2 ? [rel(c1 ?? P), rel(c2 ?? Q)] as Ctrl : null;
    });
    const f: Feature = {
      id: newId(), type: 'poly', view: l.view, cu, cv, w: 0, h: 0, r: 0, corner: 0,
      pts: l.pts.map(rel), d0: 0, d1: 0, op: 'add', through: false,
      ...(curves.some(Boolean) ? { curves, smooth: outs.map((o) => !!o) } : {}),
    };
    this.newShape(f, l.view);
  }

  /** An open line: a path the bit follows on its centre line, printed its width. */
  private finishOpenLine(l: { view: ViewName; pts: P2[]; outs: (P2 | null)[] }) {
    const us = l.pts.map((p) => p[0]), vs = l.pts.map((p) => p[1]);
    const cu = (Math.min(...us) + Math.max(...us)) / 2, cv = (Math.min(...vs) + Math.max(...vs)) / 2;
    const rel = (p: P2): P2 => [round4(p[0] - cu), round4(p[1] - cv)];
    const outs = l.outs, n = l.pts.length;
    const inOf = (i: number): P2 | null => outs[i] ? [2 * l.pts[i][0] - outs[i]![0], 2 * l.pts[i][1] - outs[i]![1]] : null;
    // side k runs point k to k+1; the last point has no side after it
    const curves = l.pts.slice(0, n - 1).map((P, k) => {
      const Q = l.pts[k + 1], c1 = outs[k], c2 = inOf(k + 1);
      return c1 || c2 ? [rel(c1 ?? P), rel(c2 ?? Q)] as Ctrl : null;
    });
    const f: Feature = {
      id: newId(), type: 'path', view: l.view, cu, cv, w: 0, h: 0, r: 0, corner: 0,
      pts: l.pts.map(rel), d0: 0, d1: 0, op: 'add', through: false, stroke: this.st.lastStroke,
      ...(curves.some(Boolean) ? { curves, smooth: outs.map((o) => !!o) } : {}),
    };
    this.newShape(f, l.view);
  }

  /** After a rebuild the edge list is new: forget the old hover. */
  rebuilt() { this.hoverEdge = null; }

  cancelLine() { if (this.line) { this.line = null; this.render(); return true; } return false; }

  // ------------------------------------------------------------ the edge tool

  /** The built edge nearest a point in a view (visible ones win over hidden ones behind them). */
  private edgeAt(view: ViewName, x: number, y: number): number | null {
    const E = this.st.built?.edges;
    if (!E) return null;
    const V = VIEWS[view];
    const [u, v] = this.fromSheet(view, x, y);
    const tol = PICK_PX / this.zoom;
    let best: number | null = null, bd = Infinity, bz = -Infinity;
    E.forEach((e, k) => {
      const poly: [number, number][] = [];
      let z = -Infinity;
      for (let i = 0; i < e.length; i += 3) { const q = V.toView([e[i], e[i + 1], e[i + 2]]); poly.push([q[0], q[1]]); z = Math.max(z, q[2]); }
      const d = polyDist(poly, u, v, false);
      if (d > tol) return;
      // much the same distance: the one nearer the viewer
      if (d < bd - tol / 2 || (Math.abs(d - bd) <= tol / 2 && z > bz)) { bd = d; bz = z; best = k; }
    });
    return best;
  }

  /** A point half way along a built edge: how a fillet remembers which edge it's on. */
  private edgeMid(k: number): Vec3 {
    const e = this.st.built!.edges[k];
    const pts: Vec3[] = [];
    for (let i = 0; i < e.length; i += 3) pts.push([e[i], e[i + 1], e[i + 2]]);
    let total = 0;
    for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
    let run = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (run + L >= total / 2 && L > 0) {
        const t = (total / 2 - run) / L;
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t].map(round4) as Vec3;
      }
      run += L;
    }
    return pts[0];
  }

  private edgePicked(k: number): boolean {
    const m = this.edgeMid(k);
    return this.st.edges.some((q) => Math.hypot(q[0] - m[0], q[1] - m[1], q[2] - m[2]) < 1e-3);
  }

  // ------------------------------------------------------------ dimensions

  private addDim(view: ViewName, target: string, u: number, v: number) {
    const it = itemFor(this.st, target);
    if (!it) return;
    const f = this.st.feature(target);
    const [ur, vr] = viewRanges(view, it);
    const mu = (ur[0] + ur[1]) / 2, mv = (vr[0] + vr[1]) / 2;
    const hw = Math.max(1e-6, (ur[1] - ur[0]) / 2), hh = Math.max(1e-6, (vr[1] - vr[0]) / 2);
    let axis: Dim['axis'], off: number;
    const gap = Math.max(4, Math.round(24 / this.zoom));
    if (f && f.type === 'circle' && parallel(f.view, view)) { axis = 'dia'; off = gap; }
    else if (Math.abs(v - mv) / hh >= Math.abs(u - mu) / hw) { axis = 'u'; off = v >= mv ? gap : -gap; }
    else { axis = 'v'; off = u >= mu ? gap : -gap; }
    const dims = this.st.p.dims || [];
    // one dimension of a kind per shape per view
    if (dims.some((d) => d.target === target && d.view === view && d.axis === axis && Math.sign(d.off) === Math.sign(off))) return;
    const dm: Dim = { id: newId(), target, view, axis, off };
    this.st.change((p) => { p.dims = [...(p.dims || []), dm]; });
    this.st.select([dm.id]);
  }

  /** How far each view's dimensions (and their numbers) reach outside the part's box. */
  private dimMargins(min: Vec3, max: Vec3): Partial<Record<ViewName, { l: number; r: number; t: number; b: number }>> {
    const out: Partial<Record<ViewName, { l: number; r: number; t: number; b: number }>> = {};
    const fs = 11 / this.zoom, th = fs * 0.9, gap = 6 / this.zoom;
    for (const dm of this.st.p.dims || []) {
      const g = this.dimGeom(dm);
      if (!g) continue;
      const V = VIEWS[dm.view];
      // the part's box as this view sees it
      const cs = [0, 1].flatMap((i) => [0, 1].flatMap((j) => [0, 1].map((k) => V.toView([[min[0], max[0]][i], [min[1], max[1]][j], [min[2], max[2]][k]]))));
      const u0 = Math.min(...cs.map((c) => c[0])), u1 = Math.max(...cs.map((c) => c[0]));
      const v0 = Math.min(...cs.map((c) => c[1])), v1 = Math.max(...cs.map((c) => c[1]));
      const label = (dm.axis === 'dia' ? 'Ø' : '') + fmtLen(g.value, this.st.p);
      const tw = (label.length * fs * 0.62 + 6 / this.zoom) / 2;
      const pts: P2[] = [g.a, g.b, ...g.ext.flat(), [g.text[0] - tw, g.text[1] - th], [g.text[0] + tw, g.text[1] + th]];
      const m = out[dm.view] || (out[dm.view] = { l: 0, r: 0, t: 0, b: 0 });
      for (const [u, v] of pts) {
        m.l = Math.max(m.l, u0 - u + gap * (u < u0 ? 1 : 0));
        m.r = Math.max(m.r, u - u1 + gap * (u > u1 ? 1 : 0));
        m.t = Math.max(m.t, v - v1 + gap * (v > v1 ? 1 : 0));
        m.b = Math.max(m.b, v0 - v + gap * (v < v0 ? 1 : 0));
      }
    }
    return out;
  }

  /** A dimension's measured size, its line ends and where its number goes, in view (u, v). */
  dimGeom(dm: Dim): { value: number; a: P2; b: P2; ext: [P2, P2][]; text: P2; vertical: boolean } | null {
    const it = itemFor(this.st, dm.target);
    if (!it || !this.st.p.views.includes(dm.view)) return null;
    const [ur, vr] = viewRanges(dm.view, it);
    if (dm.axis === 'u') {
      const y = dm.off >= 0 ? vr[1] + dm.off : vr[0] + dm.off;
      const from = dm.off >= 0 ? vr[1] : vr[0];
      return { value: ur[1] - ur[0], a: [ur[0], y], b: [ur[1], y], ext: [[[ur[0], from], [ur[0], y]], [[ur[1], from], [ur[1], y]]], text: [(ur[0] + ur[1]) / 2, y], vertical: false };
    }
    if (dm.axis === 'v') {
      const x = dm.off >= 0 ? ur[1] + dm.off : ur[0] + dm.off;
      const from = dm.off >= 0 ? ur[1] : ur[0];
      return { value: vr[1] - vr[0], a: [x, vr[0]], b: [x, vr[1]], ext: [[[from, vr[0]], [x, vr[0]]], [[from, vr[1]], [x, vr[1]]]], text: [x, (vr[0] + vr[1]) / 2], vertical: true };
    }
    // diameter: across the circle at 45°, the number out beyond it
    const cu = (ur[0] + ur[1]) / 2, cv = (vr[0] + vr[1]) / 2, r = (ur[1] - ur[0]) / 2, k = Math.SQRT1_2;
    return { value: 2 * r, a: [cu - r * k, cv - r * k], b: [cu + r * k, cv + r * k], ext: [[[cu + r * k, cv + r * k], [cu + (r + dm.off) * k, cv + (r + dm.off) * k]]], text: [cu + (r + dm.off) * k, cv + (r + dm.off) * k], vertical: false };
  }

  private dimAt(x: number, y: number) {
    return this.dimHits.find((h) => x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) || null;
  }

  /** Type a new size into a dimension: the shape changes to match (its left / bottom stays put). */
  editDim(id: string) {
    const dm = this.st.dim(id);
    const g = dm && this.dimGeom(dm);
    const hit = this.dimHits.find((q) => q.id === id);
    if (!dm || !g || !hit) return;
    this.dimInput?.remove();
    const inp = document.createElement('input');
    inp.className = 'ds-dim-input';
    const unit = this.st.p.units === 'in' ? 25.4 : 1;
    inp.value = String(+(g.value / unit).toFixed(this.st.p.precision + 1));
    const r = this.host.getBoundingClientRect(), sr = this.svg.getBoundingClientRect();
    inp.style.left = `${sr.left - r.left + this.panX + (hit.x + hit.w / 2) * this.zoom}px`;
    inp.style.top = `${sr.top - r.top + this.panY + (hit.y + hit.h / 2) * this.zoom}px`;
    this.host.appendChild(inp);
    this.dimInput = inp;
    setTimeout(() => { inp.focus(); inp.select(); }, 0);
    const done = (apply: boolean) => {
      if (this.dimInput !== inp) return;
      this.dimInput = null;
      inp.remove();
      const val = parseFloat(inp.value) * unit;
      if (apply && Number.isFinite(val) && val > 0 && Math.abs(val - g.value) > 1e-9) this.resizeTo(dm, val);
    };
    inp.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') done(true);
      else if (ev.key === 'Escape') done(false);
    });
    inp.addEventListener('blur', () => done(true));
  }

  resizeTo(dm: Dim, size: number) {
    const f = this.st.feature(dm.target);
    this.st.change(() => {
      if (dm.axis === 'dia' && f) {
        if (f.type === 'circle') f.r = size / 2;
        else if (f.type === 'polygon') f.r = size / 2;
        return;
      }
      const it = itemFor(this.st, dm.target);
      if (!it) return;
      const V = VIEWS[dm.view];
      const [ur, vr] = viewRanges(dm.view, it);
      const [a, sgn] = axisOf(dm.axis === 'u' ? V.uDir : V.vDir);
      const lo = dm.axis === 'u' ? ur[0] : vr[0];
      const edge = lo + size;                 // the view's right / top edge moves
      if (sgn > 0) it.setEdge(a, 1, edge); else it.setEdge(a, 0, -edge);
    });
    this.relayout();
  }


  private wheel(e: WheelEvent) {
    e.preventDefault();
    this.userView = true;
    const r = this.svg.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    // pinch (ctrl) or a mouse wheel zooms; a trackpad scroll pans
    const mouseWheel = e.deltaMode === 1 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 40 && Number.isInteger(e.deltaY));
    if (e.ctrlKey || e.metaKey || mouseWheel) {
      const k = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      const z = Math.max(0.3, Math.min(400, this.zoom * k));
      this.panX = mx - ((mx - this.panX) * z) / this.zoom;
      this.panY = my - ((my - this.panY) * z) / this.zoom;
      this.zoom = z;
    } else {
      this.panX -= e.deltaX;
      this.panY -= e.deltaY;
    }
    this.render();
    this.onZoom();
  }

  /** "25.4 mm  (X 20, Y 15.6, 38°)": a measured distance, and along the view's axes. */
  private measureText(m: { view: ViewName; a: P2; b: P2 }, short = false): string {
    const fmt = (v: number) => fmtLen(v, this.st.p);
    const V = VIEWS[m.view];
    const [ua, us] = axisOf(V.uDir), [va, vs] = axisOf(V.vDir);
    const du = (m.b[0] - m.a[0]) * us, dv = (m.b[1] - m.a[1]) * vs;
    const L = Math.hypot(du, dv);
    const ang = (Math.atan2(m.b[1] - m.a[1], m.b[0] - m.a[0]) * 180) / Math.PI;
    const unit = this.st.p.units === 'mm' ? ' mm' : '';
    const along = `${'XYZ'[ua]} ${fmt(Math.abs(du))}, ${'XYZ'[va]} ${fmt(Math.abs(dv))}`;
    return short ? `${fmt(L)}${unit}` : `${fmt(L)}${unit}   (${along}, ${+ang.toFixed(1)}°)`;
  }

  // ------------------------------------------------------------ hover + cursor

  private hoverAt(x: number, y: number, alt: boolean) {
    const view = this.viewAt(x, y);
    let h: string | null = null, cur = '';
    const ph = this.st.sketchEdit && this.st.tool === 'select' ? this.picAt(x, y) : null;
    if (ph) cur = ph.corner < 0 ? 'move' : ph.corner === 4 ? CURSORS.rotate : (ph.corner % 2 ? 1 : 0) ^ (Math.round(((ph.img.rot || 0) % 180 + 180) % 180 / 90) % 2) ? 'nesw-resize' : 'nwse-resize';
    else if (view && (this.st.tool === 'select' || this.st.tool === 'rotate' || this.st.tool === 'scale')) {
      const [u, v] = this.fromSheet(view, x, y);
      const hd = this.st.tool === 'select' ? this.handleAt(view, u, v) : null;
      if (this.rotateCornerAt(view, u, v) && !hd) cur = CURSORS.rotate;
      else if (this.st.tool === 'rotate' || this.st.tool === 'scale') { h = this.pick(view, u, v); if (h === 'stock') h = null; }
      else if (this.bulgeAt(view, u, v)) cur = 'grab';
      else if (hd) cur = hd.horiz ? 'ew-resize' : 'ns-resize';
      else if (alt && this.pickSide(view, u, v)) cur = 'pointer';
      else {
        h = this.pick(view, u, v);
        if (h && h !== 'stock' && this.st.sels.includes(h)) cur = 'move';
      }
    } else if (!view && this.ghosts().some((g) => { const b = this.placed[g].box; return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h; })) cur = 'pointer';
    if (h !== this.hover || cur !== this.hoverCursor) { this.hover = h; this.hoverCursor = cur; this.render(); }
  }

  setCursor() {
    let c: string;
    if (this.drag?.kind === 'pan') c = 'grabbing';
    else if (this.spaceDown) c = 'grab';
    else if (this.calib) c = 'crosshair';
    else if (this.st.tool === 'zoom') c = this.altDown ? CURSORS.zoomOut : CURSORS.zoom;
    else if (this.drag?.kind === 'rotate') c = CURSORS.rotate;
    else if (this.st.tool === 'rotate') c = this.hoverCursor || CURSORS.rotateTool;
    else if (this.st.tool === 'scale') c = this.hoverCursor || CURSORS.scaleTool;
    else if (this.st.tool !== 'select') c = CURSORS[this.st.tool] || 'crosshair';
    else c = this.hoverCursor || 'default';
    if (this.svg.style.cursor !== c) this.svg.style.cursor = c;
  }

  // ------------------------------------------------------------ status line

  status() {
    const c = this.cursor;
    const fmt = (mm: number) => fmtLen(mm, this.st.p);
    let t = '';
    if (c) {
      const V = VIEWS[c.view];
      const [ua, us] = axisOf(V.uDir), [va, vs] = axisOf(V.vDir);
      t = `${V.label}   ${'XYZ'[ua]} ${fmt(us * c.u)}   ${'XYZ'[va]} ${fmt(vs * c.v)}`;
    }
    const d = this.drag;
    if (d && d.kind === 'draw') {
      t += d.type === 'rect' || d.type === 'slot'
        ? `     ${fmt(Math.abs(d.u1 - d.u0))} × ${fmt(Math.abs(d.v1 - d.v0))}`
        : d.type === 'hole' ? '     click for the hole, or drag out roughly its size'
        : `     Ø ${fmt(2 * Math.hypot(d.u1 - d.u0, d.v1 - d.v0))}`;
    }
    if (this.line && c) {
      const last = this.line.pts[this.line.pts.length - 1];
      t += `     line ${fmt(Math.hypot(c.u - last[0], c.v - last[1]))}   (click the first point to close it into a shape, Return or double-click to end it as an open line, Shift keeps it square: level, plumb or 45°)`;
    }
    if (d && d.kind === 'bulge') {
      const f = this.st.feature(d.id);
      const s = f?.bulges?.[d.k] || 0;
      t += s ? `     arc: bowed ${fmt(Math.abs(s))}   (Option: no snapping; drag back to the side to straighten it)` : '     straight side';
    }
    if (d && d.kind === 'rguide' && d.started) t += d.overRuler ? '     let go on the ruler to remove the guide' : `     guide at ${'XYZ'[d.axis]} ${fmt(d.value)}   (drag it back onto a ruler to remove it; Option: no snapping)`;
    if (d && d.kind === 'mguide' && d.started) t += d.overRuler ? '     let go on the ruler to remove the measure guide' : '     drag it onto a ruler to remove it';
    if (d && d.kind === 'rotate' && d.started) t += `     turned ${+d.deg.toFixed(1)}°   (Shift: 15° steps, Option: free)`;
    const m = d && d.kind === 'measure' ? { view: d.view, a: [d.u0, d.v0] as P2, b: [d.u1, d.v1] as P2 } : this.trail || this.measure;
    if (this.trail && this.st.tool === 'measure') t += `     ${this.measureText(this.trail)}   (click to drop it as a guide, Esc to cancel)`;
    else if (m && this.st.tool === 'measure') t += `     ${this.measureText(m)}`;
    else if (this.st.tool === 'direct') t += this.st.one ? '     drag a point or handle · click a side to add a point · Option-click a point: smooth or corner · ⌫ deletes the picked point' : '     click a shape to see its points';
    else if (this.st.tool === 'line' && !this.line) t += '     click for a corner, click and drag for a curve';
    else if (this.st.tool === 'measure') t += '     drag to measure; or click a point, then click another to leave a measure guide (Shift: level or plumb, Option: no snapping)';
    else if (this.st.tool === 'section') t += '     drag a cutting line across a view: level or plumb, it snaps to corners and centres (the view it looks into shows the section)';
    if (this.st.tool === 'edge' && !this.st.built?.edges.length) t += '     Nothing to round yet: make a body first';
    this.onStatus(t);
  }

  // ------------------------------------------------------------ drawing

  /** Faint lines joining a selected shape's extremes in views that share an axis (third-angle projectors). */
  private projectionLines(): string[] {
    const shown = new Set(this.st.p.views);
    const column = (['top', 'front', 'bottom'] as ViewName[]).filter((v) => shown.has(v));
    const row = (['left', 'front', 'right', 'back'] as ViewName[]).filter((v) => shown.has(v));
    const out: string[] = [];
    const rect = (view: ViewName, id: string) => {
      const poly = this.outline(view, id);
      if (!poly || !poly.length) return null;
      const pts = poly.map(([u, v]) => this.toSheet(view, u, v));
      const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
      return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    };
    const seen = new Set<string>();
    const line = (x1: number, y1: number, x2: number, y2: number) => {
      const k = [x1, y1, x2, y2].map((n) => n.toFixed(3)).join();
      if (seen.has(k) || Math.hypot(x2 - x1, y2 - y1) < 1e-6) return;
      seen.add(k);
      out.push(`<line class="ds-proj" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`);
    };
    for (const id of this.st.sels) {
      if (id !== 'stock' && !this.st.feature(id)) continue;
      // down a column: vertical lines at the shape's left and right
      for (let i = 0; i + 1 < column.length; i++) {
        const a = rect(column[i], id), b = rect(column[i + 1], id);
        if (!a || !b) continue;
        for (const x of new Set([a.x0, a.x1, b.x0, b.x1].map((n) => +n.toFixed(4)))) line(x, a.y1, x, b.y0);
      }
      // along the row: horizontal lines at the shape's top and bottom
      for (let i = 0; i + 1 < row.length; i++) {
        const a = rect(row[i], id), b = rect(row[i + 1], id);
        if (!a || !b) continue;
        for (const y of new Set([a.y0, a.y1, b.y0, b.y1].map((n) => +n.toFixed(4)))) line(a.x1, y, b.x0, y);
      }
    }
    return out;
  }

  private hideBox(v: ViewName): Box2 {
    const b = this.placed[v].box;
    const fs = 12 / this.zoom;
    return { x: b.x + b.w - fs * 1.2, y: b.y + b.h + fs * 0.2, w: fs * 1.2, h: fs * 1.3 };
  }

  render() {
    if (!this.placed) return;
    if (this.trail && (this.st.tool !== 'measure' || !this.st.p.views.includes(this.trail.view))) this.trail = null;
    const z = this.zoom;
    const px = (n: number) => n / z;                 // screen px -> sheet mm
    const st = this.st, p = st.p;
    const parts: string[] = [];
    const built = st.built;
    const path = (view: ViewName, pts: [number, number][] | number[], closed = false) => {
      let s = '';
      if (pts.length && Array.isArray(pts[0])) {
        (pts as [number, number][]).forEach(([u, v], i) => { const [x, y] = this.toSheet(view, u, v); s += `${i ? 'L' : 'M'}${x.toFixed(3)} ${y.toFixed(3)}`; });
      } else {
        const a = pts as number[];
        for (let k = 0; k < a.length; k += 2) { const [x, y] = this.toSheet(view, a[k], a[k + 1]); s += `${k ? 'L' : 'M'}${x.toFixed(3)} ${y.toFixed(3)}`; }
      }
      return closed ? `${s}Z` : s;
    };

    // ghost boxes
    for (const g of this.ghosts()) {
      const b = this.placed[g].box;
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2, r = Math.min(b.w, b.h) * 0.2;
      parts.push(`<g class="ds-ghost"><title>Add the ${VIEWS[g].label.toLowerCase()} view</title><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${Math.min(px(10), b.w / 4)}" stroke-dasharray="4 4"/>`
        + `<path d="M${cx - r} ${cy}H${cx + r}M${cx} ${cy - r}V${cy + r}"/>`
        + `<text x="${cx}" y="${b.y + b.h + px(15)}" font-size="${px(10)}">${VIEWS[g].label}</text></g>`);
    }

    // guides: faint lines right across the sheet, through every aligned view
    const all = Object.values(this.placed).map((q) => q.box);
    const sx0 = Math.min(...all.map((b) => b.x)) - 200, sx1 = Math.max(...all.map((b) => b.x + b.w)) + 200;
    const sy0 = Math.min(...all.map((b) => b.y)) - 200, sy1 = Math.max(...all.map((b) => b.y + b.h)) + 200;
    for (const g of this.guides) {
      for (const v of p.views) {
        const V = VIEWS[v];
        const [ua, us] = axisOf(V.uDir), [va, vs] = axisOf(V.vDir);
        if (ua === g.axis) { const [x] = this.toSheet(v, us * g.value, 0); parts.push(`<line class="ds-guide" x1="${x}" y1="${sy0}" x2="${x}" y2="${sy1}"/>`); }
        if (va === g.axis) { const [, y] = this.toSheet(v, 0, vs * g.value); parts.push(`<line class="ds-guide" x1="${sx0}" y1="${y}" x2="${sx1}" y2="${y}"/>`); }
      }
    }

    // ruler guides: lines dragged out of the rulers, through every view that has their axis
    this.rguideHits = [];
    const showGuides = st.viewOpts.guides !== false;
    {
      const dr = this.drag && this.drag.kind === 'rguide' ? this.drag : null;
      const list = showGuides ? (p.rulerGuides || []).filter((g) => !(dr && dr.id === g.id)).map((g) => ({ ...g, cls: st.sels.includes(g.id) ? 'ds-rguide ds-rguide-sel' : 'ds-rguide' })) : [];
      if (dr && dr.started && Number.isFinite(dr.value)) list.push({ id: dr.id || '-', axis: dr.axis, value: dr.value, cls: `ds-rguide ds-rguide-drag${dr.overRuler ? ' ds-rguide-del' : ''}` });
      for (const g of list) {
        const xs = new Set<number>(), ys = new Set<number>();
        for (const v of p.views) {
          const V = VIEWS[v];
          const [ua, us] = axisOf(V.uDir), [va, vs] = axisOf(V.vDir);
          if (ua === g.axis) { const [gx] = this.toSheet(v, us * g.value, 0); xs.add(+gx.toFixed(5)); this.rguideHits.push({ id: g.id, view: v, vertical: true, at: gx }); }
          if (va === g.axis) { const [, gy] = this.toSheet(v, 0, vs * g.value); ys.add(+gy.toFixed(5)); this.rguideHits.push({ id: g.id, view: v, vertical: false, at: gy }); }
        }
        for (const gx of xs) parts.push(`<line class="${g.cls}" x1="${gx}" y1="${sy0 - 1e4}" x2="${gx}" y2="${sy1 + 1e4}"/>`);
        for (const gy of ys) parts.push(`<line class="${g.cls}" x1="${sx0 - 1e4}" y1="${gy}" x2="${sx1 + 1e4}" y2="${gy}"/>`);
      }
      this.rguideHits = this.rguideHits.filter((h) => h.id !== '-');
    }

    const selected = new Set(st.sels);
    // any object layer with its own line colour or see-through: lines drawn per shape in their layer's colour
    const tinted = layersOf(p).some((l) => l.kind === 'object' && l.show && (!!l.color || l.opacity < 1));
    for (const view of p.views) {
      const b = this.placed[view].box;
      // the active view (the last one clicked): paste and Insert… land on it
      parts.push(`<rect class="ds-viewbox${view === st.activeView && p.views.length > 1 ? ' ds-active' : ''}" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${px(6)}"/>`);
      // the drawing area, faint, behind everything
      const ab = areaBox(p);
      if (ab) {
        const V = VIEWS[view], lo: P2 = [Infinity, Infinity], hi: P2 = [-Infinity, -Infinity];
        for (const c of boxCorners(ab[0], ab[1])) { const q = V.toView(c); lo[0] = Math.min(lo[0], q[0]); lo[1] = Math.min(lo[1], q[1]); hi[0] = Math.max(hi[0], q[0]); hi[1] = Math.max(hi[1], q[1]); }
        const [x0, y0] = this.toSheet(view, lo[0], hi[1]), [x1, y1] = this.toSheet(view, hi[0], lo[1]);
        parts.push(`<rect class="ds-area" x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}"/>`);
      }
      if (st.viewOpts.grid) parts.push(this.gridLines(view, b));
      // sketch layers: this view's picture from each, under the drawing
      for (const l of layersOf(p)) {
        const im = l.kind === 'sketch' && l.show ? l.images?.[view] : undefined;
        const url = im ? pictureUrl(im.img, p.images?.[im.img]) : '';
        if (!im || !url) continue;
        const [ix, iy] = this.toSheet(view, im.cu - im.w / 2, im.cv + im.h / 2);
        // turned anticlockwise as the view sees it (the sheet's y runs down)
        const turn = im.rot ? ` transform="rotate(${-im.rot} ${ix + im.w / 2} ${iy + im.h / 2})"` : '';
        let g = `<image class="ds-pic" href="${url}" x="${ix}" y="${iy}" width="${im.w}" height="${im.h}" opacity="${l.opacity}" preserveAspectRatio="none"/>`;
        if (st.sketchEdit === l.id) {
          const s = px(HANDLE_PX);
          g += `<rect class="ds-pic-frame" x="${ix}" y="${iy}" width="${im.w}" height="${im.h}"/>`
            + [[ix, iy], [ix + im.w, iy], [ix + im.w, iy + im.h], [ix, iy + im.h]].map(([cx, cy]) => `<rect class="ds-handle" x="${cx - s}" y="${cy - s}" width="${2 * s}" height="${2 * s}"/>`).join('');
        }
        parts.push(`<g${turn}>${g}</g>`);
      }
      const ve = built?.views[view];
      const hat = built?.hatch?.[view];
      if (hat?.length && sectionIn(p, view)) parts.push(`<path class="ds-hatch" fill="url(#ds-hatch)" fill-rule="evenodd" d="${hat.map((l) => path(view, l, true)).join('')}"/>`);
      if (ve) {
        if (ve.hidden.length && st.viewOpts.hidden) parts.push(`<path class="ds-hidden" stroke-dasharray="6 4" d="${ve.hidden.map((l) => path(view, l)).join('')}"/>`);
        parts.push(`<path class="ds-visible${tinted ? ' ds-visible-soft' : ''}" d="${ve.visible.map((l) => path(view, l)).join('')}"/>`);
      }
      // object layers with their own colour or see-through: each shape's outline in it
      if (tinted) {
        for (const f of p.features) {
          if (!isShape(f)) continue;
          const l = layerOf(p, f);
          if (!l.show) continue;
          const polys = this.outlines(view, f.id);
          if (polys.length) parts.push(`<path class="ds-laypath" stroke="${l.color || '#111'}" stroke-opacity="${l.opacity}" d="${polys.map((q) => path(view, q, true)).join('')}"/>`);
        }
        const body = this.outline(view, 'stock');
        if (body) parts.push(`<path class="ds-laypath" stroke="#111" d="${path(view, body, true)}"/>`);
      }
      // features that aren't plain geometry: sketches, ones that do nothing, ones that failed
      for (const f of p.features) {
        if (!isShape(f)) continue;
        const polys = this.outlines(view, f.id);
        if (!polys.length) continue;
        const sketch = Math.abs(f.d0 - f.d1) < 1e-9 && !(f.op === 'cut' && f.through) && !f.revolve;
        let cls = '';
        if (built?.errors[f.id]) cls = 'ds-error';
        else if (sketch) cls = 'ds-sketch';
        else if (built && built.effect[f.id] === false) cls = 'ds-faded';
        if (f.id === this.hover && !selected.has(f.id)) cls += ' ds-hover';
        if (cls) parts.push(`<path class="ds-feat ${cls}" d="${polys.map((q) => path(view, q, true)).join('')}"/>`);
        // an open line: its centre line, the path a router bit follows
        if (f.type === 'path' && parallel(f.view, view)) {
          const c = centreLine(f).map(([u, v]) => this.featToView(f, view, u, v));
          if (c.length > 1) parts.push(`<path class="ds-centreline" d="${path(view, c, false)}"/>`);
        }
      }
      // cutting lines drawn on this view (and the one being dragged out): thick dash-dot, arrows looking the way the section does, letters
      const range = (): [P2, P2] => {
        const V = VIEWS[view], bb = built?.bbox, ext = px(16);
        const lo: P2 = [Infinity, Infinity], hi: P2 = [-Infinity, -Infinity];
        const box: [number[], number[]] = bb ? [bb[0], bb[1]] : [p.stock.min, p.stock.max];
        for (const x of [box[0][0], box[1][0]]) for (const y of [box[0][1], box[1][1]]) for (const zz of [box[0][2], box[1][2]]) {
          const q = V.toView([x, y, zz]);
          lo[0] = Math.min(lo[0], q[0]); lo[1] = Math.min(lo[1], q[1]); hi[0] = Math.max(hi[0], q[0]); hi[1] = Math.max(hi[1], q[1]);
        }
        return [[lo[0] - ext, lo[1] - ext], [hi[0] + ext, hi[1] + ext]];
      };
      const cuts = (p.sections || []).filter((sc) => sc.from === view).map((sc) => ({ sc, label: sc.label }));
      const dr = this.drag;
      if (dr && dr.kind === 'section' && dr.view === view) {
        const dir = Math.abs(dr.v1 - dr.v0) > Math.abs(dr.u1 - dr.u0) ? 'v' : 'u';
        cuts.push({ sc: { id: '-', ...sectionFor(p, view, dir, dr.u0, dr.v0) }, label: '' });
      }
      for (const { sc, label } of cuts) {
        const [lo, hi] = range();
        const cl = cuttingLine(sc, lo, hi);
        if (!cl) continue;
        const [ax, ay] = this.toSheet(view, ...cl.a), [bx, by] = this.toSheet(view, ...cl.b);
        // the look direction on the sheet (y down)
        const lx = cl.look[0], ly = -cl.look[1], al = px(16), aw = px(5);
        const arrow = (x: number, y: number) => {
          const tx = x + lx * al, ty = y + ly * al;
          return `<line x1="${x}" y1="${y}" x2="${tx}" y2="${ty}"/><path class="ds-cut-head" d="M${tx + lx * aw * 1.6} ${ty + ly * aw * 1.6}L${tx - ly * aw} ${ty + lx * aw}L${tx + ly * aw} ${ty - lx * aw}Z"/>`;
        };
        const fs = px(13);
        const txt = (x: number, y: number) => label ? `<text class="ds-cut-label" x="${x + lx * (al + fs)}" y="${y + ly * (al + fs) + fs * 0.35}" font-size="${fs}">${label}</text>` : '';
        parts.push(`<g class="ds-cut${label ? '' : ' ds-cut-new'}"><line class="ds-cut-line" x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}"/>${arrow(ax, ay)}${arrow(bx, by)}${txt(ax, ay)}${txt(bx, by)}</g>`);
      }
      // revolved shapes: their centre line, dash-dot, a little past the shape at each end
      for (const f of p.features) {
        if (!f.revolve || !isShape(f) || !parallel(f.view, view)) continue;
        const { at, dir } = f.revolve;
        const ou = f.cu + at[0], ov = f.cv + at[1];
        const ss = profile({ ...f, revolve: undefined }).map(([u, v]) => (u - ou) * dir[0] + (v - ov) * dir[1]);
        const ext = px(14);
        const a = Math.min(...ss) - ext, z = Math.max(...ss) + ext;
        const ends = [a, z].map((t) => this.featToView(f, view, ou + dir[0] * t, ov + dir[1] * t));
        parts.push(`<path class="ds-axis" d="${path(view, ends)}"/>`);
      }
      // the edge tool: picked edges, and the one under the pointer
      if (st.tool === 'edge' && built?.edges) {
        const V = VIEWS[view];
        built.edges.forEach((e, k) => {
          const hov = k === this.hoverEdge, pick = this.st.edges.length > 0 && this.edgePicked(k);
          if (!hov && !pick) return;
          const flat: number[] = [];
          for (let i = 0; i < e.length; i += 3) { const q = V.toView([e[i], e[i + 1], e[i + 2]]); flat.push(q[0], q[1]); }
          parts.push(`<path class="ds-edge${pick ? ' ds-edge-picked' : ''}" d="${path(view, flat)}"/>`);
        });
      }
      if (this.hover === 'stock' && !selected.has('stock') && !this.drag) {
        const poly = this.outline(view, 'stock');
        if (poly) parts.push(`<path class="ds-feat ds-hover" d="${path(view, poly, true)}"/>`);
      }
      const fs = px(12);
      const sec = sectionIn(p, view);
      parts.push(`<text class="ds-label${view === st.activeView ? ' ds-active' : ''}" x="${b.x + b.w / 2}" y="${b.y + b.h + fs * 1.3}" font-size="${fs}">${sec ? `SECTION ${sec.label}–${sec.label}` : VIEWS[view].label.toUpperCase()}</text>`);
      if (p.views.length > 1) {
        const hb = this.hideBox(view);
        parts.push(`<text class="ds-hide" x="${hb.x + hb.w / 2}" y="${hb.y + hb.h * 0.8}" font-size="${fs}"><title>Hide this view</title>×</text>`);
      }
    }

    // projection lines: the selected shapes' outer edges carried across to the next view in line
    if (st.viewOpts.projLines && st.sels.length) parts.push(...this.projectionLines());

    // the selection, in every view; handles when it's just one thing
    const sideSel = st.sides;
    for (const id of st.sels) {
      for (const view of p.views) {
        const polys = this.outlines(view, id);
        if (!polys.length) continue;
        if (this.st.feature(id)?.type === 'path') {
          // an open line's dashes or dots are all the line itself (copies are drawn with them)
          parts.push(`<path class="ds-feat ${sideSel ? 'ds-selected-soft' : 'ds-selected'}" d="${polys.map((q) => path(view, q, true)).join('')}"/>`);
        } else parts.push(`<path class="ds-feat ${sideSel ? 'ds-selected-soft' : 'ds-selected'}" d="${path(view, polys[0], true)}"/>`);
        if (polys.length > 1 && this.st.feature(id)?.type !== 'path') parts.push(`<path class="ds-feat ds-selected-soft" d="${polys.slice(1).map((q) => path(view, q, true)).join('')}"/>`);
        if (st.one && !sideSel && st.tool !== 'direct') {
          for (const h of this.handles(view, id)) {
            const [x, y] = this.toSheet(view, h.u, h.v);
            const s = px(HANDLE_PX);
            parts.push(`<rect class="ds-handle" x="${x - s}" y="${y - s}" width="${2 * s}" height="${2 * s}"/>`);
          }
          for (const bh of this.bulgeHandles(view)) {
            const [x, y] = this.toSheet(view, bh.u, bh.v);
            const s = px(HANDLE_PX);
            parts.push(`<path class="ds-handle ds-bulge" d="M${x} ${y - s * 1.3}L${x + s * 1.3} ${y}L${x} ${y + s * 1.3}L${x - s * 1.3} ${y}Z"><title>Drag to bow this side into an arc</title></path>`);
          }
        }
      }
    }
    // picked sides, and the corner two of them share
    if (sideSel) {
      const f = st.feature(sideSel.id);
      if (f) {
        for (const view of p.views) {
          if (!parallel(f.view, view)) continue;
          const segs = this.sideSegs(f, view);
          for (const k of sideSel.sides) parts.push(`<path class="ds-side" d="${path(view, segs[k])}"/>`);
          const vs = verts(f) || [];
          const c = sideSel.sides.length === 2 ? sharedCorner(sideSel.sides[0], sideSel.sides[1], vs.length) : -1;
          if (c >= 0 && vs[c]) {
            const [x, y] = this.toSheet(view, ...this.featToView(f, view, vs[c][0], vs[c][1]));
            parts.push(`<circle class="ds-corner" cx="${x}" cy="${y}" r="${px(5)}"/>`);
          }
        }
      }
    }

    // the direct selection tool: the outline's points (squares) and handles (dots on lines)
    if (st.tool === 'direct') {
      const t = this.directTarget();
      if (t) {
        for (const view of p.views) {
          if (!parallel(t.f.view, view)) continue;
          const at = (q: P2) => this.toSheet(view, ...this.featToView(t.f, view, q[0], q[1]));
          const an = anchors(t.o);
          let g = '';
          an.forEach((a, i) => {
            const [mx, my] = at(a.p);
            for (const h of [a.inH, a.outH]) {
              if (!h || Math.hypot(h[0] - a.p[0], h[1] - a.p[1]) < 1e-6) continue;
              const [hx, hy] = at(h);
              g += `<line x1="${mx}" y1="${my}" x2="${hx}" y2="${hy}"/><circle cx="${hx}" cy="${hy}" r="${px(3.2)}"/>`;
            }
            const on = this.pathPick?.id === t.f.id && this.pathPick.i === i, s = px(3.8);
            g += `<rect class="${on ? 'ds-pt-on' : ''}" x="${mx - s}" y="${my - s}" width="${2 * s}" height="${2 * s}"${a.smooth ? ` rx="${s}"` : ''}/>`;
          });
          parts.push(`<g class="ds-path-handles">${g}</g>`);
        }
      }
    }

    // the shape being drawn, the selection box
    const d = this.drag;
    if (d && d.kind === 'draw') {
      let poly: [number, number][];
      if (d.type === 'rect') poly = [[d.u0, d.v0], [d.u1, d.v0], [d.u1, d.v1], [d.u0, d.v1]];
      else if (d.type === 'slot') {
        const fake = { type: 'slot', cu: (d.u0 + d.u1) / 2, cv: (d.v0 + d.v1) / 2, w: Math.abs(d.u1 - d.u0), h: Math.abs(d.v1 - d.v0), rot: 0 } as Feature;
        poly = slotPath(fake) ? profile(fake) : [];
      }
      else if (d.type === 'polygon') {
        const fake = { type: 'polygon', cu: d.u0, cv: d.v0, r: Math.hypot(d.u1 - d.u0, d.v1 - d.v0), sides: st.polygonSides, rot: 0 } as Feature;
        poly = verts(fake) || [];
      } else {
        const r = Math.hypot(d.u1 - d.u0, d.v1 - d.v0);
        poly = Array.from({ length: 64 }, (_, i) => [d.u0 + r * Math.cos((i / 64) * 2 * Math.PI), d.v0 + r * Math.sin((i / 64) * 2 * Math.PI)] as [number, number]);
      }
      parts.push(`<path class="ds-feat ds-drawing" d="${path(d.view, poly, true)}"/>`);
    }
    if (this.line) {
      const L = this.line;
      const c = this.cursor;
      const next = c && c.view === L.view && !this.penDrag?.on ? this.linePoint(L.view, c.u, c.v, this.shiftDown, this.altDown) : null;
      // the path so far, curves and all, and the side on to the pointer
      const inOf = (i: number): P2 | null => L.outs[i] ? [2 * L.pts[i][0] - L.outs[i]![0], 2 * L.pts[i][1] - L.outs[i]![1]] : null;
      const pts: P2[] = [L.pts[0]];
      const side = (P: P2, c1: P2 | null, c2: P2 | null, Q: P2) => {
        if (!c1 && !c2) { pts.push(Q); return; }
        for (let i = 1; i <= 16; i++) pts.push(bezierAt(P, c1 ?? P, c2 ?? Q, Q, i / 16));
      };
      for (let k = 1; k < L.pts.length; k++) side(L.pts[k - 1], L.outs[k - 1], inOf(k), L.pts[k]);
      if (next) side(L.pts[L.pts.length - 1], L.outs[L.pts.length - 1], null, next);
      parts.push(`<path class="ds-feat ds-drawing" d="${path(L.view, pts)}"/>`);
      // the handles of the point just placed
      const li = L.pts.length - 1, o = L.outs[li], ih = inOf(li);
      if (o && ih) {
        const [ax, ay] = this.toSheet(L.view, ...ih), [bx, by] = this.toSheet(L.view, ...o), [mx, my] = this.toSheet(L.view, ...L.pts[li]);
        parts.push(`<g class="ds-path-handles"><line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}"/><circle cx="${ax}" cy="${ay}" r="${px(3)}"/><circle cx="${bx}" cy="${by}" r="${px(3)}"/><rect x="${mx - px(3.5)}" y="${my - px(3.5)}" width="${px(7)}" height="${px(7)}"/></g>`);
      }
      // the ruler: a dimension alongside the side being drawn, its length (and angle) by the cursor
      const last = this.line.pts[this.line.pts.length - 1];
      if (next && Math.hypot(next[0] - last[0], next[1] - last[1]) > 1e-6) {
        const [ax, ay] = this.toSheet(this.line.view, ...last), [bx, by] = this.toSheet(this.line.view, ...next);
        const L = Math.hypot(bx - ax, by - ay), nx = (ay - by) / L, ny = (bx - ax) / L, off = px(14), tk = px(5);
        const [a2x, a2y, b2x, b2y] = [ax + nx * off, ay + ny * off, bx + nx * off, by + ny * off];
        const lenMm = Math.hypot(next[0] - last[0], next[1] - last[1]);
        let deg = (Math.atan2(next[1] - last[1], next[0] - last[0]) * 180) / Math.PI;
        if (deg < 0) deg += 360;
        const lab = `${fmtLen(lenMm, p)}${p.units === 'mm' ? ' mm' : ' in'} · ${+deg.toFixed(1)}°`, fs = px(11);
        const tw = lab.length * fs * 0.6 + px(10), th = fs * 1.55;
        const tx = bx + px(18) + tw / 2, ty = by - px(18);
        parts.push(`<g class="ds-ruler"><line x1="${a2x}" y1="${a2y}" x2="${b2x}" y2="${b2y}"/>`
          + `<line x1="${a2x - nx * tk}" y1="${a2y - ny * tk}" x2="${a2x + nx * tk}" y2="${a2y + ny * tk}"/>`
          + `<line x1="${b2x - nx * tk}" y1="${b2y - ny * tk}" x2="${b2x + nx * tk}" y2="${b2y + ny * tk}"/>`
          + `<rect x="${tx - tw / 2}" y="${ty - th / 2}" width="${tw}" height="${th}" rx="${px(3)}"/>`
          + `<text x="${tx}" y="${ty + fs * 0.36}" font-size="${fs}">${lab}</text></g>`);
      }
      const [fx, fy] = this.toSheet(this.line.view, ...this.line.pts[0]);
      parts.push(`<circle class="ds-corner" cx="${fx}" cy="${fy}" r="${px(4)}"/>`);
    }
    if (d && (d.kind === 'box' || (d.kind === 'zoom' && !d.out)) && d.started) {
      parts.push(`<rect class="ds-marquee" x="${Math.min(d.x0, d.x1)}" y="${Math.min(d.y0, d.y1)}" width="${Math.abs(d.x1 - d.x0)}" height="${Math.abs(d.y1 - d.y0)}"/>`);
    }

    // a measurement drawn on the sheet: a line, a dot at each end, the distance in a tag
    const reading = (m: { view: ViewName; a: P2; b: P2 }, cls: string, id?: string) => {
      const [ax, ay] = this.toSheet(m.view, ...m.a), [bx, by] = this.toSheet(m.view, ...m.b);
      const dot = px(cls.includes('ds-calib') ? 1.5 : 3);      // calibrate / straighten: tiny, to see what's under them
      const lab = this.measureText(m, true), fs = px(11);
      const tw = lab.length * fs * 0.6 + px(8), th = fs * 1.5;
      const tx = (ax + bx) / 2, ty = (ay + by) / 2 - px(14);
      if (id) this.guideHits.push({ id, x: tx - tw / 2, y: ty - th / 2, w: tw, h: th, a: [ax, ay], b: [bx, by] });
      parts.push(`<g class="${cls}"><line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}"/>`
        + `<circle cx="${ax}" cy="${ay}" r="${dot}"/><circle cx="${bx}" cy="${by}" r="${dot}"/>`
        + `<rect x="${tx - tw / 2}" y="${ty - th / 2}" width="${tw}" height="${th}" rx="${px(3)}"/>`
        + `<text x="${tx}" y="${ty + fs * 0.36}" font-size="${fs}">${id ? '<title>A measure guide: click to select it, ⌫ deletes it</title>' : ''}${lab}</text></g>`);
    };
    // measure guides: measurements left on the sheet (saved with the part, never printed)
    this.guideHits = [];
    if (showGuides) {
      const md = d && d.kind === 'mguide' && d.started ? d : null;
      for (const g of p.measures || []) {
        if (!p.views.includes(g.view)) continue;
        // being dragged (onto a ruler to delete it): it follows the pointer
        const m = md && md.id === g.id ? { view: g.view, a: [g.a[0] + md.dx, g.a[1] - md.dy] as P2, b: [g.b[0] + md.dx, g.b[1] - md.dy] as P2 } : g;
        reading(m, `ds-mguide${selected.has(g.id) ? ' ds-mguide-sel' : ''}${md && md.id === g.id && md.overRuler ? ' ds-mguide-del' : ''}`, g.id);
      }
    }
    // the measure tool's reading, or the one following the pointer after a click
    const mm = d && d.kind === 'measure' ? { view: d.view, a: [d.u0, d.v0] as P2, b: [d.u1, d.v1] as P2 } : this.st.tool === 'measure' ? this.trail || this.measure : null;
    // calibrate: the line being dragged, or the one waiting for its real size
    const cm = d && d.kind === 'calib' ? { view: d.view, a: [d.u0, d.v0] as P2, b: [d.u1, d.v1] as P2 } : this.calib?.a && this.calib.b ? { view: this.calib.view, a: this.calib.a, b: this.calib.b } : null;
    if (cm && p.views.includes(cm.view)) reading(cm, 'ds-measure ds-calib');
    if (mm && p.views.includes(mm.view)) reading(mm, this.trail && mm === this.trail ? 'ds-measure ds-measure-trail' : 'ds-measure');
    if (d && d.kind === 'rotate' && d.started) {
      const [cx, cy] = this.toSheet(d.view, d.pu, d.pv);
      parts.push(`<g class="ds-pivot"><circle cx="${cx}" cy="${cy}" r="${px(4)}"/><path d="M${cx - px(8)} ${cy}h${px(16)}M${cx} ${cy - px(8)}v${px(16)}"/></g>`);
    }

    // dimensions
    this.dimHits = [];
    for (const dm of p.dims || []) {
      const tf = dm.target === 'stock' ? null : st.feature(dm.target);
      if (tf && !shown(p, tf)) continue;
      const g = this.dimGeom(dm);
      if (!g) continue;
      const v = dm.view;
      const sel = selected.has(dm.id) ? ' ds-dim-sel' : '';
      let s = '';
      for (const [a, b] of g.ext) s += path(v, [a, b]);
      s += path(v, [g.a, g.b]);
      // arrowheads: little ticks pointing at each end
      const [ax, ay] = this.toSheet(v, ...g.a), [bx, by] = this.toSheet(v, ...g.b);
      const L = Math.hypot(bx - ax, by - ay) || 1, ux = (bx - ax) / L, uy = (by - ay) / L, al = px(7), aw = px(2.5);
      const head = (x: number, y: number, dx: number, dy: number) => `M${x} ${y}L${x + dx * al - dy * aw} ${y + dy * al + dx * aw}L${x + dx * al + dy * aw} ${y + dy * al - dx * aw}Z`;
      const heads = head(ax, ay, ux, uy) + head(bx, by, -ux, -uy);
      const label = (dm.axis === 'dia' ? 'Ø' : '') + fmtLen(g.value, p);
      const fs = px(11);
      const [tx, ty] = this.toSheet(v, ...g.text);
      const tw = label.length * fs * 0.62 + px(6), th = fs * 1.4;
      const bx0 = g.vertical ? tx - tw / 2 : tx - tw / 2, by0 = ty - th / 2;
      this.dimHits.push({ id: dm.id, view: v, x: bx0, y: by0, w: tw, h: th });
      parts.push(`<g class="ds-dim${sel}"><path d="${s}"/><path class="ds-dim-head" d="${heads}"/>`
        + `<rect class="ds-dim-bg" x="${bx0}" y="${by0}" width="${tw}" height="${th}" rx="${px(3)}"/>`
        + `<text x="${tx}" y="${ty + fs * 0.36}" font-size="${fs}"><title>Double-click to type a new size</title>${label}</text></g>`);
    }

    const hs = px(6);     // hatching: 45° lines, the same spacing on screen at any zoom
    const defs = `<defs><pattern id="ds-hatch" patternUnits="userSpaceOnUse" width="${hs}" height="${hs}" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="${hs}" class="ds-hatch-line" stroke-width="${px(1)}"/></pattern></defs>`;
    this.svg.innerHTML = `${defs}<g transform="matrix(${z} 0 0 ${z} ${this.panX} ${this.panY})">${parts.join('')}</g>`;
    this.setCursor();
    this.drawRulers();
  }

  /** A measure guide under a sheet point: its tag, or within a few px of its line. */
  private guideAt(x: number, y: number) {
    const tol = 4 / this.zoom;
    return this.guideHits.find((h) => x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h)
      || this.guideHits.find((h) => polyDist([h.a, h.b], x, y, false) <= tol) || null;
  }

  /** A ruler guide's line within a few px of a sheet point. */
  private rguideAt(x: number, y: number) {
    const tol = 4 / this.zoom;
    let best: (typeof this.rguideHits)[number] | null = null, bd = tol;
    for (const h of this.rguideHits) { const dd = Math.abs((h.vertical ? x : y) - h.at); if (dd <= bd) { bd = dd; best = h; } }
    return best;
  }

  // ------------------------------------------------------------ rulers

  private rulersOn() { return this.st.viewOpts.rulers !== false; }

  /**
   * Rulers along the top and left edges, like a drawing program's: in the
   * active view's own coordinates (its 0, 0 is the origin), ticks spaced so
   * the numbers stay readable at any zoom, a mark where the pointer is.
   */
  drawRulers() {
    const cv = this.rulers;
    const on = this.rulersOn() && !!this.placed;
    cv.style.display = on ? '' : 'none';
    if (!on) return;
    const W = this.host.clientWidth, H = this.host.clientHeight, R = RULER_PX;
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      cv.style.width = `${W}px`; cv.style.height = `${H}px`;
    }
    const g = cv.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const p = this.st.p;
    const view = p.views.includes(this.st.activeView) ? this.st.activeView : p.views[0];
    const pl = this.placed[view];
    if (!pl) return;
    const inch = p.units === 'in';
    const unit = inch ? 25.4 : 1;                       // mm per ruler unit
    const z = this.zoom * unit;                         // px per ruler unit
    // the smallest 1/2/5 × 10^n step whose numbers are at least ~60 px apart
    let step = 1;
    { const want = 60 / z, e = Math.pow(10, Math.floor(Math.log10(want))); step = [1, 2, 5, 10].map((k) => k * e).find((s) => s >= want) || 10 * e; }
    const minor = step / (String(step / Math.pow(10, Math.floor(Math.log10(step)))).startsWith('2') ? 4 : 5);
    // screen px of view coordinate 0 on each axis
    const x0 = this.panX + pl.ou * this.zoom, y0 = this.panY + pl.ov * this.zoom;
    const css = getComputedStyle(this.host);
    const bg = css.getPropertyValue('--ds-ruler-bg').trim() || '#f3eef4';
    const ink = css.getPropertyValue('--ds-ruler-ink').trim() || '#6b5a70';
    const mark = '#b04aa5';
    const dr = this.drag;
    g.fillStyle = dr && (dr.kind === 'rguide' || dr.kind === 'mguide') && dr.started && dr.overRuler ? '#f6d3da' : bg;
    g.fillRect(0, 0, W, R);
    g.fillRect(0, 0, R, H);
    g.strokeStyle = ink; g.fillStyle = ink; g.lineWidth = 1;
    g.font = '10px ui-monospace, Menlo, monospace';
    const label = (n: number) => { const r = +n.toFixed(6); return String(Math.abs(r) < 1e-9 ? 0 : r); };
    g.beginPath();
    // top: u to the right
    const u0 = (R - x0) / z, u1 = (W - x0) / z;
    for (let k = Math.floor(u0 / minor); k * minor <= u1; k++) {
      const t = k * minor, x = Math.round(x0 + t * z) + 0.5;
      if (x < R + 1) continue;
      const big = Math.abs(t / step - Math.round(t / step)) < 1e-6;
      g.moveTo(x, R); g.lineTo(x, big ? 3 : R - 5);
      if (big) { g.textBaseline = 'top'; g.textAlign = 'left'; g.fillText(label(t), x + 2, 2); }
    }
    // left: v upward (screen y down), numbers turned to read along the ruler
    const v0 = (y0 - H) / z, v1 = (y0 - R) / z;
    for (let k = Math.floor(v0 / minor); k * minor <= v1; k++) {
      const t = k * minor, y = Math.round(y0 - t * z) + 0.5;
      if (y < R + 1) continue;
      const big = Math.abs(t / step - Math.round(t / step)) < 1e-6;
      g.moveTo(R, y); g.lineTo(big ? 3 : R - 5, y);
      if (big) { g.save(); g.translate(2, y - 2); g.rotate(-Math.PI / 2); g.textBaseline = 'top'; g.textAlign = 'left'; g.fillText(label(t), 0, 0); g.restore(); }
    }
    g.stroke();
    // edges, and the corner square (shows the unit)
    g.beginPath(); g.moveTo(R - 0.5, R); g.lineTo(R - 0.5, H); g.moveTo(R, R - 0.5); g.lineTo(W, R - 0.5); g.stroke();
    g.fillStyle = bg; g.fillRect(0, 0, R, R);
    g.fillStyle = ink; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = '9px ui-monospace, Menlo, monospace';
    g.fillText(inch ? 'in' : 'mm', R / 2, R / 2);
    // where the pointer is
    if (this.ptr) {
      const [px, py] = this.ptr;
      g.strokeStyle = mark; g.lineWidth = 1.5; g.beginPath();
      if (px >= R) { g.moveTo(px, 0); g.lineTo(px, R); }
      if (py >= R) { g.moveTo(0, py); g.lineTo(R, py); }
      g.stroke();
    }
  }
}

// ------------------------------------------------------------ helpers

export function isTyping(): boolean {
  const a = document.activeElement;
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || (a as HTMLElement).isContentEditable);
}

export function fmtLen(mm: number, p: { units: 'mm' | 'in'; precision: number }): string {
  const v = p.units === 'in' ? mm / 25.4 : mm;
  return `${(Math.abs(v) < 0.5 * 10 ** -p.precision ? 0 : v).toFixed(p.precision)}${p.units === 'in' ? '"' : ''}`;
}

function round4(n: number) { return Math.round(n * 1e4) / 1e4; }

function pointInPoly(poly: [number, number][], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function polyDist(poly: [number, number][], x: number, y: number, closed = true): number {
  let best = Infinity;
  const n = poly.length;
  for (let i = closed ? 0 : 1; i < n; i++) {
    const [x0, y0] = poly[i === 0 ? n - 1 : i - 1], [x1, y1] = poly[i];
    const dx = x1 - x0, dy = y1 - y0, L = dx * dx + dy * dy;
    const t = L > 0 ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / L)) : 0;
    best = Math.min(best, Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy)));
  }
  return best;
}

function polyArea(poly: [number, number][]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += (poly[j][0] + poly[i][0]) * (poly[j][1] - poly[i][1]);
  return Math.abs(a / 2);
}

/** Does a shape's outline touch a selection rectangle (inside it, around it, or crossing it)? */
function touches(poly: [number, number][], rect: [number, number][]): boolean {
  const xs = rect.map((p) => p[0]), ys = rect.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (poly.some(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1)) return true;
  if (rect.some(([x, y]) => pointInPoly(poly, x, y))) return true;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    for (let j = 0; j < 4; j++) if (segsCross(a, b, rect[j], rect[(j + 1) % 4])) return true;
  }
  return false;
}

function segsCross(a: [number, number], b: [number, number], c: [number, number], d: [number, number]): boolean {
  const o = (p: [number, number], q: [number, number], r: [number, number]) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
}

