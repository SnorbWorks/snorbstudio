// Solid modelling with replicad (OpenCASCADE). Runs in the worker, and in
// node for the tests. Nothing here touches the DOM.

import {
  cast, getOC, makeBaseBox, makeCompound, makeCylinder, makeProjectedEdges, measureVolume, Plane, ProjectionCamera,
  draw, drawCircle, drawText,
} from 'replicad';
import type { Drawing } from 'replicad';
import type { Feature, Op, P2, Project, Vec3, ViewName } from './model.js';
import { shellCavity, canRevolve, revolveCrosses, canTeardrop, teardropPoints, upIn, bulgeMid, cornerRadii, depthRange, farDepth, fitOf, nearDepth, fromRef, gearProfile, hasArcs, instances, into, isShape, polyPath, strokeRegions, roundCorner, slotPath, verts } from './model.js';
import { hexPoints, shaftPoints } from './holes.js';
import { joinLines } from './dxf.js';
import type { Section } from './section.js';
import { pitchRadius, outerRadius, gearPath, placePath, type Path } from './gears.js';
import { VIEWS, VIEW_ORDER } from './views.js';
import { simplify as fewerPoints } from './svgimport.js';

/**
 * Dense outlines (SVG imports are traced in hundreds of tiny steps) are built
 * with the points that sit within this of a straight run left out. Every
 * point becomes a face and an edge, and every face slows every later cut and
 * every view; 0.03 mm is well under what the printer can make.
 */
export const DENSE_POINTS = 24, DENSE_TOL = 0.03;

export type Line = number[];         // flat [u0, v0, u1, v1, ...]

export interface ViewEdges { visible: Line[]; hidden: Line[] }

export interface BuildResult {
  views: Partial<Record<ViewName, ViewEdges>>;
  hatch: Partial<Record<ViewName, Line[]>>;   // section views: the cut faces, as closed loops in the view's (u, v)
  effect: Record<string, boolean>;   // feature id -> does it change the part
  mesh: { vertices: number[]; triangles: number[] } | null;
  edges: number[][];                 // the part's edges in 3D, flat [x,y,z, ...], for picking edges to round
  textSize: Record<string, [number, number]>;   // text features: measured width and height
  volume: number;
  bbox: [number[], number[]] | null;
  errors: Record<string, string>;
  fillets: Record<string, (Vec3 | null)[]>;   // fillet id -> where each of its edges is now (null: gone)
  baseBox: [Vec3, Vec3] | null;               // the library model's box, when the body is one
}

type Solid = any;

/** Fonts for the text tool, loaded by whoever runs the builds (worker or tests). */
export const fonts = { sans: false, bold: false };

/** A closed outline with its own radius at each corner. */
function roundedPolygon(v: P2[], r: number[]) {
  const n = v.length;
  const start = roundCorner(v[n - 1], v[0], v[1], r[0]);
  let pen = draw(start ? start.t2 : v[0]);
  for (let k = 1; k <= n; k++) {
    const i = k % n;
    const rc = roundCorner(v[(i + n - 1) % n], v[i], v[(i + 1) % n], r[i]);
    if (!rc) { if (i !== 0) pen = pen.lineTo(v[i]); continue; }
    pen = pen.lineTo(rc.t1).threePointsArcTo(rc.t2, rc.mid);
  }
  return pen.close();
}

function polyline(pts: P2[]) {
  let pen = draw(pts[0]);
  for (let i = 1; i < pts.length; i++) pen = pen.lineTo(pts[i]);
  return pen.close();
}

/** A closed outline of lines, Béziers and arcs. */
function smooth(path: Path) {
  let pen = draw(path.start);
  const n = path.segs.length;
  path.segs.forEach((g, i) => {
    if (i === n - 1 && g.t === 'L') return;          // close() draws the last line
    const end = i === n - 1 ? path.start : g.p;
    if (g.t === 'L') pen = pen.lineTo(end);
    else if (g.t === 'C') pen = pen.cubicBezierCurveTo(end, g.c1, g.c2);
    else pen = pen.threePointsArcTo(end, g.m);
  });
  return pen.close();
}

/** An outline with some sides bowed into arcs. */
function arcOutline(f: Feature) {
  const { pts, bulge, curve } = polyPath(f), n = pts.length;
  let pen = draw(pts[0]);
  for (let k = 0; k < n; k++) {
    const P = pts[k], Q = pts[(k + 1) % n], c = curve[k];
    if (c) pen = pen.cubicBezierCurveTo(Q, c[0], c[1]);
    else if (Math.abs(bulge[k]) > 1e-9) pen = pen.threePointsArcTo(Q, bulgeMid(P, Q, bulge[k]));
    else if (k < n - 1) pen = pen.lineTo(Q);
  }
  return pen.close();
}

/** Rounded corners stay the same shape when an outline is made bigger. */
function grownCorners(f: Feature, grow: number): Partial<Feature> {
  const g = (c: number) => (c > 1e-9 ? c + grow / 2 : 0);
  return { corner: g(f.corner || 0), ...(f.corners ? { corners: f.corners.map(g) } : {}) };
}

/** The feature's 2D drawing in its own view (u, v); grow: made this much bigger across (printer fit). */
function drawing(f: Feature, grow = 0): Drawing | null {
  if (f.type === 'circle' && f.teardrop && canTeardrop(f)) return f.r + grow / 2 > 1e-6 ? polyline(teardropPoints(f.cu, f.cv, f.r + grow / 2, upIn(f.view)!, 64)) : null;
  if (f.type === 'circle') return f.r + grow / 2 > 1e-6 ? drawCircle(f.r + grow / 2).translate(f.cu, f.cv) : null;
  if (f.type === 'slot') {
    const s = slotPath(f, grow);
    if (!s) return null;
    return draw(s.a).lineTo(s.b).threePointsArcTo(s.c, s.m1).lineTo(s.d).threePointsArcTo(s.a, s.m2).close();
  }
  // printer fit on an outline: a rectangle or polygon is simply made bigger
  // (its corners keep their shape); anything else is offset outward
  if (grow > 1e-9) {
    if (f.type === 'rect') return drawing({ ...f, w: f.w + grow, h: f.h + grow, ...grownCorners(f, grow) });
    if (f.type === 'polygon') {
      const n = Math.max(3, Math.round(f.sides || 6));
      return drawing({ ...f, r: f.r + grow / 2 / Math.cos(Math.PI / n), ...grownCorners(f, grow) });
    }
    const d: Drawing | null = drawing(f);
    if (!d) return d;
    try { return d.offset(grow / 2); } catch { return d; }
  }
  if (hasArcs(f)) return arcOutline(f);
  if (f.type === 'path') {
    // as printed: caps, arrows, dashes or dots (each piece its own outline)
    const rs = strokeRegions(f);
    if (!rs.length) return null;
    return rs.slice(1).reduce((d: Drawing, r) => d.fuse(polyline(r)), polyline(rs[0]));
  }
  if (f.type === 'gear' && f.gear) {
    const g = f.gear, rot = f.rot || 0;
    if (g.kind === 'rack') return polyline(gearProfile(f).outer);
    if (g.kind === 'ring') {
      const R = outerRadius(g);
      return drawCircle(R).translate(f.cu, f.cv).cut(smooth(placePath(gearPath(g.module, g.teeth, g.pa, 1.25, 1, -g.backlash), f.cu, f.cv, rot)));
    }
    return smooth(placePath(gearPath(g.module, g.teeth, g.pa, 1, 1.25, g.backlash), f.cu, f.cv, rot));
  }
  if (f.type === 'text' && f.text) {
    if (!f.text.s.trim()) return null;
    const fam = f.text.bold && fonts.bold ? 'bold' : 'sans';
    let d = drawText(f.text.s, { fontSize: f.text.size, fontFamily: fam });
    const bb = d.boundingBox;
    const [[x0, y0], [x1, y1]] = bb.bounds;
    d = d.translate(f.cu - (x0 + x1) / 2, f.cv - (y0 + y1) / 2);
    if (f.rot) d = d.rotate(f.rot, [f.cu, f.cv]);
    return d;
  }
  let v = verts(f);
  if (!v) return null;
  if (f.type === 'rect' && (f.w <= 1e-6 || f.h <= 1e-6)) return null;
  const radii = cornerRadii(f);
  if (f.type === 'poly' && v.length > DENSE_POINTS && radii.every((r) => !(r > 1e-9))) { v = fewerPoints(v, DENSE_TOL); return roundedPolygon(v, v.map(() => 0)); }
  return roundedPolygon(v, radii);
}

/** Measured size of a text feature (before turning). */
export function textSize(f: Feature): [number, number] | null {
  if (f.type !== 'text' || !f.text || !f.text.s.trim()) return null;
  const fam = f.text.bold && fonts.bold ? 'bold' : 'sans';
  const [[x0, y0], [x1, y1]] = drawText(f.text.s, { fontSize: f.text.size, fontFamily: fam }).boundingBox.bounds;
  return [x1 - x0, y1 - y0];
}

/** The feature's own solid (one copy), before patterns and mirrors. */
export function featureSolid(f: Feature, p: Project): Solid | null {
  if (!isShape(f)) return null;
  if (f.revolve && canRevolve(f)) return revolveSolid(f);
  const [lo, hi] = depthRange(f, p);
  if (hi - lo < 1e-6) return null;
  if (f.type === 'hole') return holeSolid(f, p, lo, hi);
  const d = drawing(f, fitOf(f, p));
  if (!d) return null;
  const v = VIEWS[f.view];
  const plane = new Plane(v.toWorld(0, 0, lo), v.uDir, v.eye);
  const g = f.gear;
  let solid: Solid;
  if (g && g.kind === 'helical') {
    // teeth twist round the axis: the helix angle measured at the pitch circle
    const twist = (((hi - lo) * Math.tan((g.helix * Math.PI) / 180)) / pitchRadius(g)) * (180 / Math.PI);
    solid = d.sketchOnPlane(plane).extrude(hi - lo, { twistAngle: twist, origin: v.toWorld(f.cu, f.cv, lo) });
  } else solid = d.sketchOnPlane(plane).extrude(hi - lo);
  if (g && g.kind !== 'rack') solid = gearExtras(f, solid);
  return solid;
}

/** A shape spun round its centre line (see model.Revolve). */
function revolveSolid(f: Feature): Solid | null {
  const r = f.revolve!;
  if (revolveCrosses(f)) throw new Error('the shape crosses its centre line: keep it all on one side');
  const d = drawing(f);
  if (!d) return null;
  const V = VIEWS[f.view];
  const plane = new Plane(V.toWorld(0, 0, f.d0), V.uDir, V.eye);
  const origin = V.toWorld(f.cu + r.at[0], f.cv + r.at[1], f.d0);
  const dir: Vec3 = [0, 1, 2].map((k) => V.uDir[k] * r.dir[0] + V.vDir[k] * r.dir[1]) as Vec3;
  const angle = Math.max(1, Math.min(360, r.angle || 360));
  return (d.sketchOnPlane(plane) as any).revolve(dir, { origin, angle }) as Solid;
}

/**
 * A screw hole as one cutter: the bore, plus a counterbore or countersink at
 * the face it was drawn on, or a hex nut pocket at the other end. Everything
 * made the printer fit bigger across.
 */
function holeSolid(f: Feature, p: Project, lo: number, hi: number): Solid | null {
  const h = f.hole;
  if (!h || !(h.d > 0)) return null;
  const V = VIEWS[f.view];
  const fit = fitOf(f, p);
  const inn = into(f);                         // depth direction into the material
  const out = -inn;
  // a blind heat-set insert hole goes the insert's length (and a bit) unless set deeper
  const plane = (d: number) => new Plane(V.toWorld(0, 0, d), V.uDir, V.eye);
  const up = f.teardrop ? upIn(f.view) : null;
  const disc = (r: number, d0: number, d1: number) => {
    const a = Math.min(d0, d1), b = Math.max(d0, d1);
    const d = up ? polyline(teardropPoints(f.cu, f.cv, r, up, 64)) : drawCircle(r).translate(f.cu, f.cv);
    return d.sketchOnPlane(plane(a)).extrude(b - a);
  };
  const R = (h.d + fit) / 2;
  const face = f.d0;
  // a shaft: round with a flat or two, so the shaft can't spin in it
  if (h.kind === 'shaft') {
    const a = Math.min(face + out * 0.5, inn < 0 ? lo : hi), b = Math.max(face + out * 0.5, inn < 0 ? lo : hi);
    return polyline(shaftPoints(f.cu, f.cv, h, fit, 96) as P2[]).sketchOnPlane(plane(a)).extrude(b - a);
  }
  // the bore, poking 0.5 mm out past the face so it never leaves a skin
  let tool: Solid = disc(R, face + out * 0.5, inn < 0 ? lo : hi);
  if (h.kind === 'cbore' && h.headD > 0 && h.headDepth > 0) {
    tool = tool.fuse(disc((h.headD + fit) / 2, face + out * 0.5, face + inn * h.headDepth));
  } else if (h.kind === 'csk' && h.headD > h.d) {
    // 90°: the cone narrows by its depth on each side
    const rTop = (h.headD + fit) / 2, depth = rTop - R;
    const a = drawCircle(rTop).translate(f.cu, f.cv).sketchOnPlane(plane(face));
    const b = drawCircle(R).translate(f.cu, f.cv).sketchOnPlane(plane(face + inn * depth));
    const cone = (a as any).loftWith(b);
    tool = tool.fuse(cone).fuse(disc(rTop, face, face + out * 0.5));
  } else if (h.kind === 'nut' && h.nutAF > 0 && h.nutDepth > 0) {
    // at the far end of the hole: the nut drops in from the other side
    // (a through hole reaches past the part: use the part's own far side)
    const end = f.op === 'cut' && f.through ? (f.far ? nearDepth(f.view, p) : farDepth(f.view, p)) : (inn < 0 ? lo : hi);
    const hex = hexPoints(f.cu, f.cv, h.nutAF + fit, h.nutRot + 30);
    const a = Math.min(end - inn * h.nutDepth, end + inn * 0.5), b = Math.max(end - inn * h.nutDepth, end + inn * 0.5);
    const pocket = polyline(hex as P2[]).sketchOnPlane(plane(a)).extrude(b - a);
    tool = tool.fuse(pocket);
  }
  return tool;
}

/** A gear's hub, bore and set screw. */
function gearExtras(f: Feature, solid: Solid): Solid {
  const g = f.gear!, V = VIEWS[f.view];
  const out = f.d1 >= f.d0 ? -1 : 1;                   // the hub sticks out the other way from the teeth
  const axisW = (d: number) => V.toWorld(f.cu, f.cv, d);
  const dir: Vec3 = [V.eye[0] * out, V.eye[1] * out, V.eye[2] * out];
  if (g.hubD > 0 && g.hubLen > 0) solid = solid.fuse(makeCylinder(g.hubD / 2, g.hubLen, axisW(f.d0), dir));
  const span = Math.abs(f.d1 - f.d0) + g.hubLen + 2;
  const startD = f.d0 + out * (g.hubLen + 1);
  const back: Vec3 = [-dir[0], -dir[1], -dir[2]];
  if (g.bore !== 'none' && g.boreD > 0) {
    const r = g.boreD / 2;
    let hole = makeCylinder(r, span, axisW(startD), back);
    if (g.bore === 'd') {
      // a flat on the -u side: the shaft's flat face sits flat_x from the centre
      const flatX = g.flat - r;
      // a block covering everything past the flat on the -u side, removed from the hole
      const blockPlane = new Plane(V.toWorld(0, 0, Math.min(startD, startD - out * span)), V.uDir, V.eye);
      const block = drawRectFrom(f.cu - 3 * r, f.cu - flatX, f.cv - 2 * r, f.cv + 2 * r).sketchOnPlane(blockPlane).extrude(span);
      hole = (hole as any).cut(block);
    }
    solid = solid.cut(hole);
  }
  if (g.screw > 0) {
    // radial, along +u, through the middle of the hub (or of the gear without one)
    const mid = g.hubLen > 0 ? f.d0 + out * g.hubLen / 2 : (f.d0 + f.d1) / 2;
    const R = Math.max(g.hubD / 2, pitchRadius(g) + g.module * 2);
    solid = solid.cut(makeCylinder(g.screw / 2, R + 1, V.toWorld(f.cu, f.cv, mid), V.uDir));
  }
  return solid;
}

function drawRectFrom(u0: number, u1: number, v0: number, v1: number) {
  return draw([u0, v0]).lineTo([u1, v0]).lineTo([u1, v1]).lineTo([u0, v1]).close();
}

/** Move a copy of a solid by a list of moves (see model.instances). */
function applyOpsSolid(s: Solid, ops: Op[]): Solid {
  for (const o of ops) {
    if ('t' in o) s = s.translate(o.t[0], o.t[1], o.t[2]);
    else if ('mir' in o) { const n: Vec3 = [0, 0, 0]; n[o.mir] = 1; const c: Vec3 = [0, 0, 0]; c[o.mir] = o.at; s = s.mirror(n, c); }
    else s = s.rotate(o.rot, o.c, o.ax);
  }
  return s;
}

/** Every copy of a feature (pattern, mirror) as one tool. */
export function featureTool(f: Feature, p: Project): Solid | null {
  const base = featureSolid(f, p);
  if (!base) return null;
  const list = instances(f);
  if (list.length === 1) return base;
  let tool: Solid = null;
  for (const ops of list) {
    const c = applyOpsSolid(base.clone(), ops);
    tool = tool ? tool.fuse(c) : c;
  }
  return tool;
}

/** Library models used as bodies, loaded by whoever runs the builds (worker or tests), by name. */
export const bases: Record<string, Solid> = {};

/**
 * An STL (a skin of triangles) as a solid OpenCASCADE can cut and fillet:
 * the triangles sewn into one shell, flat neighbours merged into faces.
 */
export function importMesh(bytes: Uint8Array): Solid {
  const n = bytes.length >= 84 ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(80, true) : 0;
  if (n > 60000 && bytes.length === 84 + 50 * n) throw new Error(`It has ${n.toLocaleString()} triangles; the most SnorbCAD can work with is 60,000`);
  const oc = getOC();
  const file = `/mesh${Date.now()}.stl`;
  oc.FS.writeFile(file, bytes);
  try {
    const raw = new oc.TopoDS_Shell();
    if (!new oc.StlAPI_Reader().Read(raw, file.slice(1))) throw new Error('Not an STL file');
    const sew = new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false);
    sew.Add(raw);
    sew.Perform(new oc.Message_ProgressRange());
    const u = new oc.ShapeUpgrade_UnifySameDomain(sew.SewedShape(), true, true, false);
    u.Build();
    const mk = new oc.BRepBuilderAPI_MakeSolid();
    const ex = new oc.TopExp_Explorer(u.Shape(), oc.TopAbs_ShapeEnum.TopAbs_SHELL, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    let shells = 0;
    for (; ex.More(); ex.Next()) { mk.Add(oc.TopoDS.Shell(ex.Current())); shells++; }
    if (!shells) throw new Error("Couldn't make a closed solid from it");
    let solid: Solid = cast(mk.Solid());
    // the triangles' winding decides inside from outside: turn it out the right way
    if (measureVolume(solid) < 0) solid = cast(solid.wrapped.Reversed());
    return solid;
  } finally {
    try { oc.FS.unlink(file); } catch { /* gone */ }
  }
}

export function stockSolid(p: Project): Solid | null {
  if (p.base) {
    const b = bases[p.base.model];
    if (!b) throw new Error(`The library model “${p.base.model}” isn't loaded`);
    return b.clone();
  }
  if (p.stock.off) return null;
  const round = p.stock.shape === 'cylinder';
  // a block, or an upright cylinder as wide as the box in X
  const shape = (a: Vec3, b: Vec3): Solid => (round
    ? makeCylinder((b[0] - a[0]) / 2, b[2] - a[2], [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, a[2]], [0, 0, 1])
    : makeBaseBox(b[0] - a[0], b[1] - a[1], b[2] - a[2]).translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, a[2]));
  let body = shape(p.stock.min, p.stock.max);
  // a hollow body: the inside taken out, open on one face
  const cav = shellCavity(p);
  if (cav) body = body.cut(shape(cav[0], cav[1]));
  return body;
}

/** Does an edge pass within tol of a point? (Rounds and chamfers find their edges this way.) */
function edgeNear(e: any, pt: Vec3, tol = 0.05): boolean {
  const poly = edgePoints(e, 24);
  for (let k = 0; k + 5 < poly.length; k += 3) {
    if (segDist3(pt, [poly[k], poly[k + 1], poly[k + 2]], [poly[k + 3], poly[k + 4], poly[k + 5]]) < tol) return true;
  }
  return false;
}

/** The finished part, plus which features actually changed it. */
export function buildSolid(p: Project): { solid: Solid | null; effect: Record<string, boolean>; errors: Record<string, string>; fillets: Record<string, (Vec3 | null)[]> } {
  const fillets: Record<string, (Vec3 | null)[]> = {};
  let solid: Solid | null = null;
  try { solid = stockSolid(p); } catch (e: any) { (fillets as any).__baseError = String(e?.message || e); }
  let vol = solid ? measureVolume(solid) : 0;
  const effect: Record<string, boolean> = {};
  const errors: Record<string, string> = {};
  const batches = solid ? planBatches(p) : new Map<string, Batch>();
  for (const f of p.features) {
    try {
      let next: Solid | null = null;
      if (f.type === 'fillet' && f.fillet) {
        if (!solid) { effect[f.id] = false; continue; }
        const { mode, size, edges, refs } = f.fillet;
        // each edge: where its reference says it is now, else where it was
        const polys: number[][] = solid.edges.map((e: any) => edgePoints(e, 24));
        const onEdge = (pt: Vec3) => polys.some((poly) => nearPoly(poly, pt));
        const found = edges.map((pt, i) => {
          const r = refs?.[i];
          const viaRef = r ? fromRef(r, p) : null;
          if (viaRef && onEdge(viaRef)) return viaRef;
          return onEdge(pt) ? pt : null;
        });
        fillets[f.id] = found;
        const live = found.filter((q): q is Vec3 => !!q);
        if (!(size > 0) || !live.length) { effect[f.id] = false; continue; }
        const pick = (e: any) => (live.some((pt) => edgeNear(e, pt)) ? size : 0);
        next = mode === 'chamfer' ? solid.chamfer(pick as any) : solid.fillet(pick as any);
      } else if (batches.has(f.id)) {
        const batch = batches.get(f.id)!;
        if (!batch.length) continue;                  // built with the first of its batch
        if (!solid) throw new Error('no solid');      // (cannot happen: batches start after a solid exists)
        const before = solid.boundingBox;
        const all = makeCompound(batch.map((b) => b.tool.clone()));   // (makeCompound uses up what it's given)
        next = f.op === 'add' ? solid.fuse(all) : solid.cut(all);
        const nv = measureVolume(next);
        const changed = Math.abs(nv - vol) > 1e-6 * Math.max(1, vol);
        // one boolean for the lot, so whether each one did anything is judged by where it is
        for (const b of batch) effect[b.f.id] = changed && !before.isOut(b.box);
        solid = next;
        vol = nv;
        continue;
      } else {
        const tool = featureTool(f, p);
        if (!tool) { effect[f.id] = false; continue; }
        if (f.op === 'add') next = solid ? solid.fuse(tool) : tool;
        else if (solid) next = solid.cut(tool);
        else { effect[f.id] = false; continue; }
      }
      const nv = measureVolume(next);
      effect[f.id] = Math.abs(nv - vol) > 1e-6 * Math.max(1, vol);
      solid = next;
      vol = nv;
    } catch (e: any) {
      const batch = batches.get(f.id);
      if (batch?.length) {
        // the joint boolean failed: do them one at a time, as before
        for (const b of batch) {
          try {
            const next: Solid = f.op === 'add' ? solid.fuse(b.tool) : solid.cut(b.tool);
            const nv = measureVolume(next);
            effect[b.f.id] = Math.abs(nv - vol) > 1e-6 * Math.max(1, vol);
            solid = next;
            vol = nv;
          } catch (e2: any) {
            effect[b.f.id] = false;
            errors[b.f.id] = String(e2?.message || e2);
          }
        }
        continue;
      }
      effect[f.id] = false;
      errors[f.id] = String(e?.message || e);
    }
  }
  return { solid, effect, errors, fillets };
}

type Batch = { f: Feature; tool: Solid; box: any }[];

/** A flat outline's edge as a polygon in its view (curves sampled), or null when it isn't a plain one. */
function outline2d(f: Feature): P2[] | null {
  if (instances(f).length !== 1 || f.revolve || f.gear || f.text) return null;
  if (f.type === 'circle') return Array.from({ length: 32 }, (_, k) => [f.cu + f.r * 1.02 * Math.cos((k * Math.PI) / 16), f.cv + f.r * 1.02 * Math.sin((k * Math.PI) / 16)] as P2);
  if (f.type === 'slot') { const s = slotPath(f, 0); return s ? [s.a, s.b, s.c, s.d] : null; }
  if (f.type !== 'poly' && f.type !== 'rect' && f.type !== 'polygon') return null;
  if (f.type !== 'poly') return verts(f);
  const { pts, bulge, curve } = polyPath(f), n = pts.length, out: P2[] = [];
  for (let k = 0; k < n; k++) {
    const P = pts[k], Q = pts[(k + 1) % n], c = curve[k];
    out.push(P);
    if (c) for (let i = 1; i < 8; i++) {
      const t = i / 8, s = 1 - t;
      out.push([s * s * s * P[0] + 3 * s * s * t * c[0][0] + 3 * s * t * t * c[1][0] + t * t * t * Q[0], s * s * s * P[1] + 3 * s * s * t * c[0][1] + 3 * s * t * t * c[1][1] + t * t * t * Q[1]]);
    }
    else if (Math.abs(bulge[k]) > 1e-9) out.push(bulgeMid(P, Q, bulge[k]));
  }
  return out;
}

function segGap(a: P2, b: P2, c: P2, d: P2): number {
  const cross = (o: P2, p: P2, q: P2) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return 0;
  const pd = (p: P2, x: P2, y: P2) => {
    const dx = y[0] - x[0], dy = y[1] - x[1], L = dx * dx + dy * dy;
    const t = L < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p[0] - x[0]) * dx + (p[1] - x[1]) * dy) / L));
    return Math.hypot(p[0] - x[0] - t * dx, p[1] - x[1] - t * dy);
  };
  return Math.min(pd(a, c, d), pd(b, c, d), pd(c, a, b), pd(d, a, b));
}

/**
 * Two flat shapes on the same view whose outlines are clear of each other
 * (by a safety gap, more with printer fit), neither inside the other. False
 * whenever unsure: they're then just built separately.
 */
function outlinesApart(f: Feature, g: Feature, p: Project): boolean {
  if (f.view !== g.view) return false;
  const [a0, a1] = depthRange(f, p), [b0, b1] = depthRange(g, p);
  if (a1 < b0 - 1e-6 || b1 < a0 - 1e-6) return true;     // one above the other: never meet
  const A = outline2d(f), B = outline2d(g);
  if (!A || !B || A.length < 3 || B.length < 3) return false;
  const gap = 0.2 + fitOf(f, p) + fitOf(g, p);
  for (let i = 0; i < A.length; i++) for (let j = 0; j < B.length; j++) {
    if (segGap(A[i], A[(i + 1) % A.length], B[j], B[(j + 1) % B.length]) < gap) return false;
  }
  const inside = (q: P2, poly: P2[]) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > q[1]) !== (yj > q[1]) && q[0] < ((xj - xi) * (q[1] - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  return !inside(A[0], B) && !inside(B[0], A);
}

/**
 * Fewest back-to-back cuts (or adds) worth batching. Below this each feature is built alone, which also
 * tells exactly whether it changed anything ("buried" / "cuts only empty
 * space"); in a batch that is judged by position only.
 */
const BATCH_MIN = 4;

/**
 * Back-to-back cuts (or adds) are done in one boolean when their tools don't
 * overlap each other: on a part with many faces each boolean costs about the
 * same however small the tool, so an imported logo of 40 shapes is 40 times
 * faster this way (BATCH_MIN or more of them). Map: first feature of a batch -> the batch; the others ->
 * []. Features not in the map are built one at a time.
 */
function planBatches(p: Project): Map<string, Batch> {
  const out = new Map<string, Batch>();
  const fs = p.features;
  let i = 0;
  while (i < fs.length) {
    const op = fs[i].op;
    let j = i;
    while (j < fs.length && fs[j].type !== 'fillet' && fs[j].op === op) j++;
    if (j - i >= BATCH_MIN) {
      const groups: { items: Batch; boxes: any[] }[] = [];
      for (const f of fs.slice(i, j)) {
        let tool: Solid | null = null;
        try { tool = featureTool(f, p); } catch { continue; }   // built alone, which reports its error
        if (!tool) continue;
        const box = tool.boundingBox;
        // tools that overlap or touch can't share a boolean (it comes out wrong): boxes first, then the outlines
        const apart = (b: any, other: Feature) => b.isOut(box) || outlinesApart(f, other, p);
        const g = groups.find((g) => g.boxes.every((b, k) => apart(b, g.items[k].f)));
        if (g) { g.items.push({ f, tool, box }); g.boxes.push(box); }
        else groups.push({ items: [{ f, tool, box }], boxes: [box] });
      }
      for (const g of groups) {
        if (g.items.length < 2) continue;
        out.set(g.items[0].f.id, g.items);
        for (const b of g.items.slice(1)) out.set(b.f.id, []);
      }
    }
    i = Math.max(j, i + 1);
  }
  return out;
}

function nearPoly(poly: number[], pt: Vec3, tol = 0.05): boolean {
  for (let k = 0; k + 5 < poly.length; k += 3) {
    if (segDist3(pt, [poly[k], poly[k + 1], poly[k + 2]], [poly[k + 3], poly[k + 4], poly[k + 5]]) < tol) return true;
  }
  return false;
}

/** Points along an edge, flat [x,y,z, ...]. */
/**
 * A section: the part with everything in front of the cut taken away, seen
 * from the section's view, and the faces the cut made (to hatch).
 */
export function sectionView(solid: Solid, s: Section): { edges: ViewEdges; hatch: Line[] } {
  const V = VIEWS[s.view];
  const [lo, hi] = solid.boundingBox.bounds as [Vec3, Vec3];
  const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 2 + 20;
  const c = V.toView([(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2]);
  const front = drawRectFrom(c[0] - size, c[0] + size, c[1] - size, c[1] + size)
    .sketchOnPlane(new Plane(V.toWorld(0, 0, s.d), V.uDir, V.eye)).extrude(size);
  const cut = solid.cut(front as Solid);
  const hatch: Line[] = [];
  for (const f of (cut as any).faces) {
    if (f.geomType !== 'PLANE') continue;
    const n = f.normalAt(), q = f.center;
    if (Math.abs(n.x * V.eye[0] + n.y * V.eye[1] + n.z * V.eye[2]) < 0.999) continue;
    if (Math.abs(q.x * V.eye[0] + q.y * V.eye[1] + q.z * V.eye[2] - s.d) > 1e-4) continue;
    const segs: Line[] = f.edges.map((e: any) => {
      const w = edgePoints(e, 48), l: number[] = [];
      for (let i = 0; i < w.length; i += 3) { const t = V.toView([w[i], w[i + 1], w[i + 2]]); l.push(t[0], t[1]); }
      return l;
    });
    hatch.push(...joinLines(segs));
  }
  return { edges: projectView(cut as Solid, s.view), hatch };
}

function edgePoints(e: any, nCurve = 24): number[] {
  const oc = getOC();
  const c = new oc.BRepAdaptor_Curve(e.wrapped);
  const a = c.FirstParameter(), b = c.LastParameter();
  const n = c.GetType() === oc.GeomAbs_CurveType.GeomAbs_Line ? 1 : nCurve;
  const out: number[] = [];
  for (let i = 0; i <= n; i++) {
    const q = c.Value(a + ((b - a) * i) / n);
    out.push(q.X(), q.Y(), q.Z());
    q.delete();
  }
  c.delete();
  return out;
}

function segDist3(p: Vec3, a: Vec3, b: Vec3): number {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const L = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
  let t = L > 0 ? ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - a[0] - t * d[0], p[1] - a[1] - t * d[1], p[2] - a[2] - t * d[2]);
}

function edgePolyline(e: any, view: ViewName): Line {
  const oc = getOC();
  const c = new oc.BRepAdaptor_Curve(e.wrapped);
  const a = c.FirstParameter(), b = c.LastParameter();
  const isLine = c.GetType() === oc.GeomAbs_CurveType.GeomAbs_Line;
  let n = 1;
  if (!isLine) {
    // enough points for a smooth curve: by its length, at least 12
    const p0 = c.Value(a), pm = c.Value((a + b) / 2), p1 = c.Value(b);
    const len = Math.hypot(pm.X() - p0.X(), pm.Y() - p0.Y()) + Math.hypot(p1.X() - pm.X(), p1.Y() - pm.Y());
    p0.delete(); pm.delete(); p1.delete();
    n = Math.max(12, Math.min(160, Math.ceil(len / 0.4)));
  }
  const out: number[] = [];
  for (let i = 0; i <= n; i++) {
    const p = c.Value(a + ((b - a) * i) / n);
    out.push(p.X(), p.Y());
    p.delete();
  }
  c.delete();
  void view;
  return out;
}

export function projectView(solid: Solid, view: ViewName): ViewEdges {
  const v = VIEWS[view];
  const cam = new ProjectionCamera([0, 0, 0], v.eye, v.uDir);
  const { visible, hidden } = makeProjectedEdges(solid, cam);
  const vis = visible.map((e: any) => edgePolyline(e, view));
  const hid = hidden.map((e: any) => edgePolyline(e, view));
  return { visible: vis, hidden: subtractCovered(hid, vis) };
}

/**
 * Drafting rule: a visible line wins over a hidden one in the same place.
 * Cut the hidden lines into short pieces and drop the pieces that lie on a
 * visible line.
 */
export function subtractCovered(hidden: Line[], visible: Line[], tol = 0.01): Line[] {
  const cell = 2;
  const grid = new Map<string, number[]>();     // cell -> segment list [x0,y0,x1,y1,...]
  const key = (i: number, j: number) => `${i},${j}`;
  for (const l of visible) {
    for (let k = 0; k + 3 < l.length; k += 2) {
      const x0 = l[k], y0 = l[k + 1], x1 = l[k + 2], y1 = l[k + 3];
      const i0 = Math.floor((Math.min(x0, x1) - tol) / cell), i1 = Math.floor((Math.max(x0, x1) + tol) / cell);
      const j0 = Math.floor((Math.min(y0, y1) - tol) / cell), j1 = Math.floor((Math.max(y0, y1) + tol) / cell);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        const kk = key(i, j);
        let a = grid.get(kk);
        if (!a) grid.set(kk, (a = []));
        a.push(x0, y0, x1, y1);
      }
    }
  }
  const covered = (x: number, y: number) => {
    const a = grid.get(key(Math.floor(x / cell), Math.floor(y / cell)));
    if (!a) return false;
    for (let k = 0; k < a.length; k += 4) if (segDist(x, y, a[k], a[k + 1], a[k + 2], a[k + 3]) < tol) return true;
    return false;
  };
  const out: Line[] = [];
  for (const l of hidden) {
    let cur: number[] = [];
    const flush = () => { if (cur.length >= 4) out.push(cur); cur = []; };
    for (let k = 0; k + 3 < l.length; k += 2) {
      const x0 = l[k], y0 = l[k + 1], x1 = l[k + 2], y1 = l[k + 3];
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 0.2));
      for (let s = 0; s < n; s++) {
        const ax = x0 + ((x1 - x0) * s) / n, ay = y0 + ((y1 - y0) * s) / n;
        const bx = x0 + ((x1 - x0) * (s + 1)) / n, by = y0 + ((y1 - y0) * (s + 1)) / n;
        const hid = covered((ax + bx) / 2, (ay + by) / 2) && covered(ax, ay) && covered(bx, by);
        if (hid) { flush(); continue; }
        if (!cur.length) cur.push(ax, ay);
        cur.push(bx, by);
      }
    }
    flush();
  }
  return dedupe(out.map(simplify));
}

/** Lines running the same way, with duplicates dropped: two hidden edges on top of each
 *  other drawn in opposite directions would fill in each other's dash gaps. */
export function dedupe(lines: Line[]): Line[] {
  const seen = new Set<string>();
  const out: Line[] = [];
  for (let l of lines) {
    const n = l.length;
    if (l[0] > l[n - 2] + 1e-9 || (Math.abs(l[0] - l[n - 2]) <= 1e-9 && l[1] > l[n - 1])) {
      const r: number[] = [];
      for (let k = n - 2; k >= 0; k -= 2) r.push(l[k], l[k + 1]);
      l = r;
    }
    const key = l.map((x) => x.toFixed(3)).join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(l);
  }
  return out;
}

/** Merge runs of collinear points back into single segments. */
function simplify(l: Line): Line {
  if (l.length <= 4) return l;
  const out = [l[0], l[1]];
  for (let k = 2; k + 2 < l.length; k += 2) {
    const ax = out[out.length - 2], ay = out[out.length - 1];
    const bx = l[k], by = l[k + 1], cx = l[k + 2], cy = l[k + 3];
    const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(cross) > 1e-6) out.push(bx, by);
  }
  out.push(l[l.length - 2], l[l.length - 1]);
  return out;
}

function segDist(px: number, py: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = x1 - x0, dy = y1 - y0;
  const L = dx * dx + dy * dy;
  let t = L > 0 ? ((px - x0) * dx + (py - y0) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

export function build(p: Project, views: ViewName[] = VIEW_ORDER, withMesh = true, withEdges = true): BuildResult {
  const { solid, effect, errors, fillets } = buildSolid(p);
  const baseErr = (fillets as any).__baseError;
  delete (fillets as any).__baseError;
  if (baseErr) errors.base = baseErr;
  let baseBox: [Vec3, Vec3] | null = null;
  if (p.base && bases[p.base.model]) { const bb = bases[p.base.model].boundingBox.bounds; baseBox = [bb[0], bb[1]]; }
  const out: BuildResult = { views: {}, hatch: {}, effect, errors, fillets, baseBox, mesh: null, edges: [], textSize: {}, volume: 0, bbox: null };
  for (const f of p.features) {
    try { const ts = textSize(f); if (ts) out.textSize[f.id] = ts; } catch (e: any) { errors[f.id] = String(e?.message || e); }
  }
  if (!solid) return out;
  out.volume = measureVolume(solid);
  for (const v of views) out.views[v] = projectView(solid, v);
  // section views stand in for the view they look along
  for (const s of p.sections || []) {
    if (!views.includes(s.view)) continue;
    try {
      const r = sectionView(solid, s);
      out.views[s.view] = r.edges;
      out.hatch[s.view] = r.hatch;
    } catch (e: any) { errors[`section:${s.id}`] = String(e?.message || e); }
  }
  if (withMesh) {
    const m = solid.mesh({ tolerance: 0.05, angularTolerance: 0.2 });
    out.mesh = { vertices: m.vertices, triangles: m.triangles };
  }
  // every edge in 3D, for the edge tool (skipped otherwise: on a big STL body it takes a while)
  if (withEdges) out.edges = solid.edges.map((e: any) => edgePoints(e, 24));
  const bb = solid.boundingBox.bounds;
  out.bbox = [bb[0], bb[1]];
  return out;
}

export function stl(p: Project): Blob | null {
  const { solid } = buildSolid(p);
  return solid ? solid.blobSTL({ tolerance: 0.01, angularTolerance: 0.1, binary: true }) : null;
}
