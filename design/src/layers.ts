// Layers: object layers hold shapes (each with its own line colour, how see-
// through, shown or not, printed or not); sketch layers hold a picture for
// each view to draw over (never printed, no depth, each picture only on its
// own view). A part with no layers list has one object layer.

import type { Feature, Project, ViewName } from './model.js';
import { isShape } from './model.js';

/** A picture on a sketch layer, in its view's own measurements (mm): centre and size. */
export interface SketchImage { img: string; cu: number; cv: number; w: number; h: number; rot?: number }   // rot: degrees, anticlockwise as the view sees it

export interface Layer {
  id: string;
  name: string;
  kind: 'object' | 'sketch';
  show: boolean;            // seen on the sheet (objects: and in the 3D view)
  print?: boolean;          // object: part of what's printed and sent on (default yes)
  color?: string;           // object: its shapes' lines ('' or none: the usual)
  opacity: number;          // 0.05 … 1
  images?: Partial<Record<ViewName, SketchImage>>;   // sketch: one picture per view
}

export const FIRST = 'layer1';
export const COLORS = ['#2f6fdf', '#d63a3a', '#1a9a4a', '#c77d00', '#8a3fd1', '#0a9aa8', '#d1418c'];

const first = (): Layer => ({ id: FIRST, name: 'Layer 1', kind: 'object', show: true, print: true, opacity: 1 });

/** The part's layers, bottom first (one object layer when it has none yet). */
export function layersOf(p: Project): Layer[] {
  return p.layers?.length ? p.layers : [first()];
}

/** The part's layers list, made if it has none (call inside a change). */
export function ensureLayers(p: Project): Layer[] {
  if (!p.layers?.length) p.layers = [first()];
  return p.layers;
}

/** The object layer a shape is on. */
export function layerOf(p: Project, f: Feature): Layer {
  const ls = layersOf(p);
  return ls.find((l) => l.id === f.layer && l.kind === 'object') || ls.find((l) => l.kind === 'object') || first();
}

/** The object layer new shapes go on. */
export function drawLayer(p: Project): Layer {
  const ls = layersOf(p);
  return ls.find((l) => l.id === p.layer && l.kind === 'object') || ls.find((l) => l.kind === 'object') || first();
}

/** Can this shape be seen (and picked) on the sheet? */
export function shown(p: Project, f: Feature): boolean {
  return !p.layers?.length || layerOf(p, f).show;
}

/** Keep only the features `keep` likes; roundings go when a shape they round has gone. */
function only(p: Project, keep: (f: Feature) => boolean): Project {
  const out: Project = { ...p, images: undefined, layers: undefined, layer: undefined };
  if (!p.layers?.length) return out;
  const feats = p.features.filter(keep);
  const ids = new Set(feats.filter(isShape).map((f) => f.id));
  out.features = feats.filter((f) => isShape(f) || !f.fillet?.refs?.length || f.fillet.refs.every((r) => !r || r.owner === 'stock' || ids.has(r.owner)));
  out.dims = (p.dims || []).filter((d) => d.target === 'stock' || ids.has(d.target));
  return out;
}

/** What the sheet and the 3D view are built from: the shown object layers (no pictures). */
export function forView(p: Project): Project {
  return only(p, (f) => layerOf(p, f).show);
}

/** What's printed, exported and sent on: the object layers set to print, shown or not (no layers, no pictures). */
export function forPrint(p: Project): Project {
  return only(p, (f) => layerOf(p, f).print !== false);
}

/** What SnorbCAM gets: as printed, but keeping the object layers' names so its layers can follow them. */
export function forCam(p: Project): Project {
  const out = forPrint(p);
  if (p.layers?.length) out.layers = p.layers.filter((l) => l.kind === 'object').map((l) => ({ ...l, images: undefined }));
  return out;
}

/** The picture keys the layers use. */
export function usedImages(p: Project): Set<string> {
  const out = new Set<string>();
  for (const l of p.layers || []) for (const im of Object.values(l.images || {})) if (im) out.add(im.img);
  return out;
}

/** The part as saved to a file: only the pictures its layers use. */
export function forSave(p: Project): Project {
  if (!p.images) return p;
  const used = usedImages(p);
  const images = Object.fromEntries(Object.entries(p.images).filter(([k]) => used.has(k)));
  return { ...p, images: Object.keys(images).length ? images : undefined };
}

/** A name not yet used: "Layer 2", "Sketch 2" … */
export function nextName(p: Project, base: string): string {
  const names = new Set(layersOf(p).map((l) => l.name));
  for (let i = 1; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** The next unused line colour for a new object layer. */
export function nextColor(p: Project): string {
  const used = new Set(layersOf(p).map((l) => l.color));
  return COLORS.find((c) => !used.has(c)) || COLORS[layersOf(p).length % COLORS.length];
}
