// SnorbBurn: the browser side of scanning. Draws objects onto a canvas (for the job: one pixel per
// scan line spacing; for the library: a small picture) and reads the darkness back.
import { Design, Layer, Obj, Raster, Shade, boxOf, dots, layerOf, localOutlines } from './model.js';

export const FONTS = ['Arial', 'Helvetica', 'Verdana', 'Trebuchet MS', 'Georgia', 'Times New Roman', 'Courier New', 'Impact', 'Arial Black', 'Comic Sans MS', 'Brush Script MT'];
const LINE = 1.2;     // line height, in text sizes

const images = new Map<string, HTMLImageElement>();
/** The decoded picture for a design's asset (cached); null until it has loaded. */
export function picture(d: Design, key: string | undefined, onLoad?: () => void): HTMLImageElement | null {
  if (!key || !d.assets[key]) return null;
  let img = images.get(key);
  if (!img) {
    img = new Image();
    img.onload = () => onLoad?.();
    img.src = d.assets[key];
    images.set(key, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}
export function loadPictures(d: Design, objs: Obj[]): Promise<void> {
  const waits = objs.filter((o) => o.kind === 'image' && o.asset && d.assets[o.asset]).map((o) => new Promise<void>((res) => {
    const img = picture(d, o.asset, res);
    if (img) res(); else { const i = images.get(o.asset!)!; i.addEventListener('error', () => res(), { once: true }); }
  }));
  return Promise.all(waits).then(() => undefined);
}

// ------------------------------------------------------------------ text

export interface TextLayout { lines: string[]; size: number; lineH: number }
export function textLayout(o: Obj): TextLayout {
  const lines = (o.text || '').split('\n');
  const lineH = o.h / Math.max(1, lines.length);
  return { lines, size: lineH / LINE, lineH };
}
export const fontCss = (o: Obj, px: number) => `${o.italic ? 'italic ' : ''}${o.bold ? 'bold ' : ''}${px}px "${o.font || 'Arial'}", sans-serif`;
let measurer: CanvasRenderingContext2D | null = null;
/** How wide the text is, for its size (the height of one line / 1.2). */
export function textWidth(o: Obj): number {
  measurer ||= document.createElement('canvas').getContext('2d')!;
  measurer.font = fontCss(o, 100);
  const { lines, size } = textLayout(o);
  return Math.max(0.5, ...lines.map((l) => measurer!.measureText(l || ' ').width)) / 100 * size;
}
/** Where each line's baseline starts, from the object's centre. */
export function textSpots(o: Obj): { text: string; x: number; y: number }[] {
  const { lines, size, lineH } = textLayout(o);
  const x = o.align === 'left' ? -o.w / 2 : o.align === 'right' ? o.w / 2 : 0;
  return lines.map((text, i) => ({ text, x, y: -o.h / 2 + i * lineH + size * 0.92 }));
}

// ------------------------------------------------------------------ drawing

/** Draw one object, turned and placed, in whatever units the context is set up for (mm). */
export function draw(ctx: CanvasRenderingContext2D, d: Design, o: Obj, color: string, filled: boolean, hair: number) {
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.rot * Math.PI / 180);
  ctx.fillStyle = ctx.strokeStyle = color;
  if (o.kind === 'image') {
    const img = picture(d, o.asset);
    if (img) ctx.drawImage(img, -o.w / 2, -o.h / 2, o.w, o.h);
  } else if (o.kind === 'text') {
    const { size } = textLayout(o);
    ctx.textAlign = o.align === 'left' ? 'left' : o.align === 'right' ? 'right' : 'center';
    ctx.textBaseline = 'alphabetic';
    for (const s of textSpots(o)) {
      // a big font scaled down: small canvas fonts are drawn badly
      ctx.save(); ctx.translate(s.x, s.y); ctx.scale(size / 100, size / 100); ctx.font = fontCss(o, 100); ctx.fillText(s.text, 0, 0); ctx.restore();
    }
  } else {
    ctx.beginPath();
    let open = false;
    for (const l of localOutlines(o)) {
      l.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      if (l.closed) ctx.closePath(); else open = true;
    }
    if (filled && !open) ctx.fill('evenodd');
    else { ctx.lineWidth = hair; ctx.lineJoin = 'round'; ctx.stroke(); }
  }
  ctx.restore();
}

export const MAX_PIXELS = 36e6;

/** Scan these objects at one pixel per `px` mm. `how`: fill = solid where there is ink; otherwise the greys become dots, greys or black/white. */
export function rasterise(d: Design, objs: Obj[], px: number, how: 'fill' | Shade): Raster | null {
  const b = boxOf(objs);
  if (!b) return null;
  const x0 = Math.floor(b[0] / px) * px, y0 = Math.floor(b[1] / px) * px;
  const w = Math.ceil((b[2] - x0) / px), h = Math.ceil((b[3] - y0) / px);
  if (w < 1 || h < 1) return null;
  if (w * h > MAX_PIXELS) throw new Error(`That is too much to scan in one go (${w} × ${h} points). Make the scanned area smaller or the line spacing wider.`);
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.setTransform(1 / px, 0, 0, 1 / px, -x0 / px, -y0 / px);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  for (const o of objs) draw(ctx, d, o, '#000', true, px);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  let data: Uint8Array = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) data[i] = 255 - Math.round(0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]);
  if (how === 'fill' || how === 'threshold') for (let i = 0; i < data.length; i++) data[i] = data[i] >= 128 ? 255 : 0;
  else if (how === 'dots') data = dots(data, w, h);
  else for (let i = 0; i < data.length; i++) if (data[i] < 6) data[i] = 0;    // paper white stays untouched
  return { x0, y0, px, w, h, data };
}

/** A small picture of the design for the library. */
export function thumbnail(d: Design, size = 240): string {
  const b = boxOf(d.objs);
  const cv = document.createElement('canvas'); cv.width = size; cv.height = Math.round(size * 0.7);
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
  if (!b) return cv.toDataURL('image/png');
  const pad = 10, s = Math.min((cv.width - 2 * pad) / Math.max(b[2] - b[0], 0.1), (cv.height - 2 * pad) / Math.max(b[3] - b[1], 0.1));
  ctx.setTransform(s, 0, 0, s, cv.width / 2 - (b[0] + b[2]) / 2 * s, cv.height / 2 - (b[1] + b[3]) / 2 * s);
  for (const o of d.objs) { const l: Layer = layerOf(d, o); draw(ctx, d, o, l.color, l.mode !== 'line', 1.4 / s); }
  return cv.toDataURL('image/png');
}
