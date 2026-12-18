// The Layers tab: object layers (shapes, each layer its own line colour) and
// sketch layers (a picture per view to draw over). Top of the list = on top.

import type { State } from './state.js';
import type { ViewName } from './model.js';
import { newId, isShape } from './model.js';
import { VIEWS, VIEW_ORDER } from './views.js';
import { type Layer, type SketchImage, layersOf, ensureLayers, drawLayer, layerOf, nextName, nextColor } from './layers.js';
import { readPicture, pictureUrl } from './imgstore.js';
import { layBox } from './laybox.js';

export interface LayerHooks {
  flash(t: string): void;
  redraw(): void;                                   // the sheet, after a look-only change
  partBox(view: ViewName): [number, number, number, number];   // the part in a view (u0, v0, u1, v1), to size a new picture to
  calibrate(layer: string, view: ViewName, mode: 'scale' | 'level'): void;   // scale: measure something, type its real size; level: draw along an edge to square it
}

const EYE = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" opacity=".35"/><path d="M4 4l16 16"/></svg>';
const PRINTER = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/></svg>';
const PICTURE = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-6-6-9 9"/></svg>';

export class LayerPanel {
  private open: string | null = null;          // the layer whose settings show
  private armed: string | null = null;         // delete pressed once
  constructor(private el: HTMLElement, private st: State, private hooks: LayerHooks) {}

  private h(tag: string, cls = '', text = ''): HTMLElement {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  private btn(label: string, title: string, fn: () => void, cls = 'btn sm ghost'): HTMLButtonElement {
    const b = document.createElement('button');
    b.className = cls; b.innerHTML = label; b.title = title;
    b.onclick = (e) => { e.stopPropagation(); fn(); };
    return b;
  }

  private edit(fn: (l: Layer) => void, id: string, record = true) {
    this.st.change((p) => { const l = ensureLayers(p).find((x) => x.id === id); if (l) fn(l); }, record);
  }

  private u(mm: number) { return this.st.p.units === 'in' ? mm / 25.4 : mm; }
  private mm(v: number) { return this.st.p.units === 'in' ? v * 25.4 : v; }

  render() {
    // typing in a box here: leave it be (it redraws when the box is left)
    if (this.el.contains(document.activeElement) && (document.activeElement as HTMLElement).matches('input:not([type=checkbox]):not([type=range]):not([type=color])')) return;
    const st = this.st, p = st.p;
    const ls = layersOf(p);
    const draw = drawLayer(p);
    if (!this.open || !ls.some((l) => l.id === this.open)) this.open = st.sketchEdit && ls.some((l) => l.id === st.sketchEdit) ? st.sketchEdit : draw.id;
    const kids: HTMLElement[] = [];
    const add = this.h('div', 'ds-lay-add');
    add.append(
      this.btn('+ Object layer', 'A new layer for shapes, with its own line colour. New shapes go on it.', () => this.addLayer('object')),
      this.btn('+ Sketch layer', 'A layer for pictures to draw over (a photo or drawing for each view). Never printed.', () => this.addLayer('sketch')),
    );
    kids.push(add);
    kids.push(this.h('div', 'ds-note', 'Click a layer to work on it. Shapes you draw go on the object layer marked ✎; a sketch layer’s pictures can be dragged and sized on the sheet while it’s picked.'));
    const list = this.h('div', 'ds-lay-list');
    const counts = new Map<string, number>();
    for (const f of p.features) if (isShape(f)) { const id = layerOf(p, f).id; counts.set(id, (counts.get(id) || 0) + 1); }
    // the layers holding something selected (Illustrator's filled squares)
    const selShapes = st.sels.map((id) => st.feature(id)).filter((f): f is NonNullable<typeof f> => !!f && isShape(f));
    const holding = new Set(selShapes.map((f) => layerOf(p, f).id));
    [...ls].reverse().forEach((l) => {
      const i = ls.indexOf(l);
      const row = this.h('div', `ds-lay${this.open === l.id ? ' open' : ''}${!l.show ? ' off' : ''}${holding.has(l.id) ? ' has-sel' : ''}`);
      row.dataset.lay = l.id;
      if (l.kind !== 'object') row.dataset.nodrop = '1';
      row.onclick = () => this.pick(l);
      const eye = this.btn(l.show ? EYE : EYE_OFF, l.show ? 'Shown: click to hide it' : 'Hidden: click to show it', () => this.toggleShow(l), 'ds-lay-ico');
      const sw = this.h('span', 'ds-lay-sw');
      if (l.kind === 'sketch') { sw.innerHTML = PICTURE; sw.title = 'Sketch layer: pictures, never printed'; }
      else { sw.style.background = l.color || 'var(--text)'; sw.title = 'Its line colour'; }
      const name = this.h('span', 'ds-lay-name', l.name);
      name.title = 'Double-click to rename';
      name.ondblclick = (e) => { e.stopPropagation(); this.rename(l, name); };
      const tag = this.h('span', 'ds-lay-tag');
      if (l.kind === 'object') {
        const n = counts.get(l.id) || 0;
        tag.textContent = `${l.id === draw.id ? '✎ ' : ''}${n}`;
        tag.title = `${n} shape${n === 1 ? '' : 's'}${l.id === draw.id ? ' · new shapes go here' : ''}`;
      } else {
        const n = Object.keys(l.images || {}).length;
        tag.textContent = `${n}/6`;
        tag.title = `Pictures for ${n} of the 6 views`;
      }
      row.append(eye, sw, name, tag);
      if (l.kind === 'object') {
        const pr = this.btn(PRINTER, l.print !== false ? 'Printed: click to leave this layer out of what’s printed and exported' : 'Not printed: click to print it again', () => this.edit((x) => { x.print = x.print === false; }, l.id), `ds-lay-ico${l.print === false ? ' ds-lay-noprint' : ''}`);
        row.append(pr);
        row.append(layBox({
          id: l.id, color: l.color || '#f4e9f5', filled: holding.has(l.id), list,
          drop: (to) => this.moveSelection(to),
          click: () => this.selectLayer(l),
        }));
      }
      list.append(row);
      if (this.open === l.id) list.append(this.details(l, i, ls, counts.get(l.id) || 0));
    });
    kids.push(list);
    this.el.replaceChildren(...kids);
  }

  /** The selected shapes go on layer `to` (shown, if it was hidden). */
  private moveSelection(to: string) {
    const st = this.st, ids = new Set(st.sels);
    const l = layersOf(st.p).find((x) => x.id === to);
    if (!l || l.kind !== 'object') return;
    let n = 0;
    st.change((p) => { const x = ensureLayers(p).find((y) => y.id === to)!; x.show = true; for (const f of p.features) if (ids.has(f.id) && isShape(f) && f.layer !== to) { f.layer = to; n++; } });
    this.hooks.flash(`${n || 'No'} shape${n === 1 ? '' : 's'} moved to ${l.name}.`);
  }
  /** Select everything on a layer (shown, if it was hidden). */
  private selectLayer(l: Layer) {
    const st = this.st;
    if (!l.show) this.edit((x) => { x.show = true; }, l.id);
    const ids = st.p.features.filter((f) => isShape(f) && layerOf(st.p, f).id === l.id).map((f) => f.id);
    st.select(ids);
    if (!ids.length) this.hooks.flash(`${l.name} has no shapes yet.`);
  }

  /** A layer's settings, under its row. */
  private details(l: Layer, i: number, ls: Layer[], n: number): HTMLElement {
    const st = this.st;
    const box = this.h('div', 'ds-lay-more');
    // how see-through
    const op = this.h('label', 'ds-lay-field');
    op.append(this.h('span', '', 'Opacity'));
    const range = document.createElement('input');
    range.type = 'range'; range.min = '5'; range.max = '100'; range.value = String(Math.round(l.opacity * 100));
    const pct = this.h('i', '', `${range.value}%`);
    let snapped = false;
    range.oninput = () => {
      if (!snapped) { st.snapshot(); snapped = true; }
      const v = +range.value / 100;
      pct.textContent = `${range.value}%`;
      const x = ensureLayers(st.p).find((y) => y.id === l.id);
      if (x) { x.opacity = v; st.save(); this.hooks.redraw(); }
    };
    range.onchange = () => { snapped = false; };
    op.append(range, pct);
    box.append(op);
    if (l.kind === 'object') {
      const col = this.h('label', 'ds-lay-field');
      col.append(this.h('span', '', 'Line colour'));
      const c = document.createElement('input');
      c.type = 'color'; c.value = l.color || '#202020';
      c.onchange = () => this.edit((x) => { x.color = c.value; }, l.id);
      col.append(c);
      if (l.color) col.append(this.btn('Usual', 'Back to the usual line colour', () => this.edit((x) => { delete x.color; }, l.id)));
      box.append(col);
      const pr = this.h('label', 'ds-check');
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.checked = l.print !== false;
      cb.onchange = () => this.edit((x) => { x.print = cb.checked; }, l.id);
      pr.append(cb, document.createTextNode(' Print this layer'));
      pr.title = 'Off: its shapes still show here but are left out of the STL, Send to Prepare and SnorbCAM (handy for reference shapes)';
      box.append(pr);
      const sel = st.sels.filter((id) => { const f = st.feature(id); return f && isShape(f) && layerOf(st.p, f).id !== l.id; });
      const row = this.h('div', 'ds-lay-btns');
      if (drawLayer(st.p).id !== l.id) row.append(this.btn('Draw on this layer', 'New shapes go on this layer', () => { this.st.change((p) => { ensureLayers(p); p.layer = l.id; }); }));
      if (sel.length) row.append(this.btn(`Move ${sel.length} selected here`, 'Put the selected shapes on this layer', () => {
        const ids = new Set(sel);
        this.st.change((p) => { ensureLayers(p); for (const f of p.features) if (ids.has(f.id)) f.layer = l.id; });
        this.hooks.flash(`${sel.length} shape${sel.length === 1 ? '' : 's'} moved to ${l.name}.`);
      }));
      if (n) row.append(this.btn('Select its shapes', 'Select every shape on this layer', () => {
        if (!l.show) this.edit((x) => { x.show = true; }, l.id);
        st.select(st.p.features.filter((f) => isShape(f) && layerOf(st.p, f).id === l.id).map((f) => f.id));
      }));
      box.append(row);
    } else {
      box.append(this.h('div', 'ds-note', 'One picture for each view; each shows only on its own view. Drag a picture on the sheet to move it, drag a corner to size it (⇧: stretch freely), drag just outside a corner to turn it (⇧: 15° steps). Edges snap to guides dragged out of the rulers, so the views can be lined up.'));
      for (const v of VIEW_ORDER) box.append(this.pictureRow(l, v));
    }
    // order and delete
    const foot = this.h('div', 'ds-lay-btns');
    if (i < ls.length - 1) foot.append(this.btn('▲ Up', 'Move this layer up (drawn over the ones below)', () => this.move(l.id, 1)));
    if (i > 0) foot.append(this.btn('▼ Down', 'Move this layer down', () => this.move(l.id, -1)));
    const objects = ls.filter((x) => x.kind === 'object').length;
    if (l.kind === 'sketch' || objects > 1) {
      const armed = this.armed === l.id;
      const what = l.kind === 'object' && n ? `Delete it and its ${n} shape${n === 1 ? '' : 's'}` : 'Delete layer';
      foot.append(this.btn(armed ? `${what}?` : 'Delete layer', armed ? 'Click again to delete (Undo brings it back)' : 'Delete this layer', () => {
        if (!armed) { this.armed = l.id; this.render(); return; }
        this.armed = null;
        this.remove(l);
      }, `btn sm ${armed ? 'danger' : 'ghost'}`));
    }
    box.append(foot);
    return box;
  }

  /** One view's picture on a sketch layer: choose, replace, remove, and its place and size. */
  private pictureRow(l: Layer, v: ViewName): HTMLElement {
    const im = l.images?.[v];
    const row = this.h('div', `ds-lay-pic${this.st.activeView === v ? ' here' : ''}`);
    const head = this.h('div', 'ds-lay-pichead');
    const thumb = this.h('span', 'ds-lay-thumb');
    const url = im ? pictureUrl(im.img, this.st.p.images?.[im.img]) : '';
    if (url) thumb.style.backgroundImage = `url("${url}")`;
    head.append(thumb, this.h('b', '', VIEWS[v].label));
    head.append(this.btn(im ? 'Replace…' : 'Choose picture…', `A photo or drawing of the part from the ${VIEWS[v].label.toLowerCase()}`, () => this.choose(l, v)));
    const tools = this.h('div', 'ds-lay-btns ds-lay-tools');
    if (im) tools.append(this.btn('Calibrate', 'Set its scale: drag across something on the picture whose real size you know (a hole, an edge), type that size, and the picture is scaled to match', () => {
      this.st.sketchEdit = l.id;
      if (!this.st.p.views.includes(v)) { this.st.change((p) => { p.views.push(v); }, false); this.st.emit('view'); }
      this.st.activeView = v;
      this.hooks.calibrate(l.id, v, 'scale');
      this.st.emit('select');
    }));
    if (im) tools.append(this.btn('Straighten', 'Turn it square: drag along an edge on the picture that should be level or upright, and the picture turns to make it so', () => {
      this.st.sketchEdit = l.id;
      if (!this.st.p.views.includes(v)) { this.st.change((p) => { p.views.push(v); }, false); this.st.emit('view'); }
      this.st.activeView = v;
      this.hooks.calibrate(l.id, v, 'level');
      this.st.emit('select');
    }));
    if (im) head.append(this.btn('✕', 'Remove this picture', () => this.edit((x) => { if (x.images) delete x.images[v]; }, l.id), 'btn sm ghost ds-lay-x'));
    row.append(head);
    if (im) {
      const unit = this.st.p.units;
      const nums = this.h('div', 'ds-lay-nums');
      const field = (label: string, val: number, set: (mm: number, img: SketchImage) => void, tip: string) => {
        const f = this.h('label', 'ds-lay-num');
        f.title = tip;
        const inp = document.createElement('input');
        inp.type = 'number'; inp.step = 'any'; inp.value = String(+this.u(val).toFixed(this.st.p.precision));
        const commit = () => {
          const x = parseFloat(inp.value);
          if (!Number.isFinite(x)) return;
          this.edit((y) => { const g = y.images?.[v]; if (g) set(this.mm(x), g); }, l.id);
        };
        inp.onchange = commit;
        inp.onkeydown = (e) => { if (e.key === 'Enter') { commit(); inp.select(); } };
        f.append(this.h('span', '', label), inp);
        return f;
      };
      const ratio = im.h / im.w;
      nums.append(
        field('X', im.cu, (x, g) => { g.cu = x; }, `Its centre, across (${unit})`),
        field('Y', im.cv, (x, g) => { g.cv = x; }, `Its centre, up (${unit})`),
        field('W', im.w, (x, g) => { if (x > 0) { g.w = x; g.h = x * ratio; } }, `Its width (${unit}): the height follows`),
        field('H', im.h, (x, g) => { if (x > 0) { g.h = x; g.w = x / ratio; } }, `Its height (${unit}): the width follows`),
      );
      // the angle: degrees, not a length
      const ang = this.h('label', 'ds-lay-num');
      ang.title = 'Turned this many degrees, anticlockwise (or drag just outside a corner on the sheet)';
      const ai = document.createElement('input');
      ai.type = 'number'; ai.step = 'any'; ai.value = String(+(im.rot || 0).toFixed(1));
      const setAng = () => {
        const x = parseFloat(ai.value);
        if (!Number.isFinite(x)) return;
        const deg = +((((x + 180) % 360) + 360) % 360 - 180).toFixed(2);
        this.edit((y) => { const g = y.images?.[v]; if (g) g.rot = deg || undefined; }, l.id);
      };
      ai.onchange = setAng;
      ai.onkeydown = (e) => { if (e.key === 'Enter') { setAng(); ai.select(); } };
      ang.append(this.h('span', '', '∠'), ai, this.h('span', '', '°'));
      nums.append(ang);
      row.append(nums, tools);
    }
    return row;
  }

  private pick(l: Layer) {
    this.open = l.id;
    this.armed = null;
    if (l.kind === 'object') {
      this.st.sketchEdit = null;
      if (this.st.p.layer !== l.id || !this.st.p.layers?.length) { ensureLayers(this.st.p); this.st.p.layer = l.id; this.st.save(); }
    } else {
      this.st.sketchEdit = l.id;
      if (!l.show) this.edit((x) => { x.show = true; }, l.id);
    }
    this.st.emit('select');
  }

  private addLayer(kind: Layer['kind']) {
    const id = newId();
    this.st.change((p) => {
      const ls = ensureLayers(p);
      if (kind === 'object') {
        ls.push({ id, name: nextName(p, 'Layer'), kind, show: true, print: true, color: nextColor(p), opacity: 1 });
        p.layer = id;
      } else {
        // sketch layers go under the object layers (pictures behind the shapes)
        const at = ls.findIndex((l) => l.kind === 'object');
        ls.splice(at < 0 ? ls.length : at, 0, { id, name: nextName(p, 'Sketch'), kind, show: true, opacity: 0.5, images: {} });
      }
    });
    this.open = id;
    this.st.sketchEdit = kind === 'sketch' ? id : null;
    this.st.emit('select');
    this.hooks.flash(kind === 'object' ? 'New object layer: shapes you draw now go on it.' : 'New sketch layer: choose a picture for each view you have one for.');
  }

  private toggleShow(l: Layer) {
    const hide = l.show;
    this.edit((x) => { x.show = !x.show; }, l.id);
    if (hide && l.kind === 'object') this.st.select(this.st.sels.filter((id) => { const f = this.st.feature(id); return !f || layerOf(this.st.p, f).id !== l.id; }));
    if (hide && this.st.sketchEdit === l.id) this.st.sketchEdit = null;
  }

  private rename(l: Layer, span: HTMLElement) {
    const inp = document.createElement('input');
    inp.className = 'ds-lay-rename'; inp.value = l.name;
    span.replaceWith(inp);
    inp.focus(); inp.select();
    let done = false;
    const finish = (keep: boolean) => {
      if (done) return;
      done = true;
      const nm = inp.value.trim();
      inp.blur();
      if (keep && nm && nm !== l.name) this.edit((x) => { x.name = nm.slice(0, 60); }, l.id);
      else this.render();
    };
    inp.onclick = (e) => e.stopPropagation();
    inp.onkeydown = (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); e.stopPropagation(); };
    inp.onblur = () => finish(true);
  }

  private move(id: string, by: number) {
    this.st.change((p) => {
      const ls = ensureLayers(p), i = ls.findIndex((l) => l.id === id), j = i + by;
      if (i < 0 || j < 0 || j >= ls.length) return;
      [ls[i], ls[j]] = [ls[j], ls[i]];
    });
  }

  private remove(l: Layer) {
    const st = this.st;
    st.change((p) => {
      const ls = ensureLayers(p);
      if (l.kind === 'object') {
        const gone = new Set(p.features.filter((f) => layerOf(p, f).id === l.id).map((f) => f.id));
        p.features = p.features.filter((f) => !gone.has(f.id) && !(f.fillet?.refs?.length && f.fillet.refs.every((r) => r && gone.has(r.owner))));
        p.dims = (p.dims || []).filter((d) => !gone.has(d.target));
      }
      p.layers = ls.filter((x) => x.id !== l.id);
      if (p.layer === l.id) p.layer = p.layers.find((x) => x.kind === 'object')?.id;
    });
    if (st.sketchEdit === l.id) st.sketchEdit = null;
    st.prune();
    st.emit('select');
    this.hooks.flash(`${l.name} deleted. Undo brings it back.`);
  }

  private choose(l: Layer, v: ViewName) {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*';
    inp.onchange = async () => {
      const file = inp.files?.[0];
      if (!file) return;
      let pic: { url: string; w: number; h: number };
      try { pic = await readPicture(file); } catch (e: any) { this.hooks.flash(e.message || 'That picture could not be read.'); return; }
      const key = newId();
      // sized to fit the part as this view sees it, centred on it
      const [u0, v0, u1, v1] = this.hooks.partBox(v);
      const bw = Math.max(u1 - u0, 1), bh = Math.max(v1 - v0, 1), ratio = pic.h / pic.w;
      const w = Math.min(bw, bh / ratio);
      const old = l.images?.[v];
      const img: SketchImage = old ? { ...old, img: key, h: old.w * ratio } : { img: key, cu: (u0 + u1) / 2, cv: (v0 + v1) / 2, w, h: w * ratio };
      this.st.p.images = { ...this.st.p.images, [key]: pic.url };
      this.edit((x) => { x.images = { ...x.images, [v]: img }; x.show = true; }, l.id);
      this.st.sketchEdit = l.id;
      if (!this.st.p.views.includes(v)) { this.st.change((p) => { p.views.push(v); }, false); this.st.emit('view'); }
      this.st.emit('select');
      this.hooks.flash(`Picture on the ${VIEWS[v].label} view. Drag it to move it, drag a corner to size it.`);
    };
    inp.click();
  }
}
