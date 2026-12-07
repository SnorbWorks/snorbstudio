// SnorbBurn: the tab. The engraver's bed with the design on it; SnorbCAD's drawing tools
// (no gears or holes); a Properties box that follows what is selected; the laser's controls
// where SnorbCAD has its 3D view; and a library of its own (Designs and Templates).
import { Chunk, Design, Layer, Mode, Obj, Outline, P2, Shade, box, boxOf, buildJob, clock, corners, expand, fits, fmt as num, fromOutlines, hit, instanceObjs, layerOf, mainLayer, templateBox, templatesIn, LAYER_COLORS,
  localOutlines, newDesign, newId, newLayer, outlines, place, readDesign, refPoint, spread, toMachine, unitsOf, unplace } from './model.js';
import { FONTS, loadPictures, picture, rasterise, textSpots, textLayout, textWidth, thumbnail, fontCss } from './raster.js';
import { Engravers } from './machine.js';
import { importDxf, importSvg } from '../cam/importers.js';

interface Studio { show?: (p: string) => void; onPage?: (fn: (p: string) => void) => void; page?: string }
type Tool = 'select' | 'rect' | 'ellipse' | 'polygon' | 'line' | 'text' | 'zoom';
type Shelf = 'burn' | 'burntemplates';

const DRAFT = 'studio.burn.draft';
const NS = 'http://www.w3.org/2000/svg';
const IN = 25.4;
const ico = (body: string) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;
const ICONS: Record<string, string> = {
  select: ico('<path d="M6 3.5l12.5 8.2-6 1.2-3 5.6z" fill="currentColor" stroke-width="1.2"/>'),
  rect: ico('<rect x="4" y="6" width="16" height="12" rx="0.5"/>'),
  ellipse: ico('<circle cx="12" cy="12" r="8"/>'),
  polygon: ico('<path d="M8 4.5h8l4 7.5-4 7.5H8l-4-7.5z"/>'),
  line: ico('<path d="M4 19l4-11 6 6 6-10"/><circle cx="4" cy="19" r="1.3" fill="currentColor"/><circle cx="8" cy="8" r="1.3" fill="currentColor"/><circle cx="14" cy="14" r="1.3" fill="currentColor"/><circle cx="20" cy="4" r="1.3" fill="currentColor"/>'),
  text: ico('<path d="M5 6V4.5h14V6M12 4.5v15M9 19.5h6"/>'),
  image: ico('<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><circle cx="8.5" cy="10" r="1.6"/><path d="M4 17l5-4.5 3.5 3 3-2.5 4.5 4"/>'),
  zoom: ico('<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5l5 5M7.5 10.5h6M10.5 7.5v6"/>'),
  left: ico('<path d="M4 3v18"/><rect x="7" y="6" width="12" height="4"/><rect x="7" y="14" width="7" height="4"/>'),
  hcenter: ico('<path d="M12 3v18"/><rect x="5" y="6" width="14" height="4"/><rect x="8" y="14" width="8" height="4"/>'),
  right: ico('<path d="M20 3v18"/><rect x="5" y="6" width="12" height="4"/><rect x="10" y="14" width="7" height="4"/>'),
  top: ico('<path d="M3 4h18"/><rect x="6" y="7" width="4" height="12"/><rect x="14" y="7" width="4" height="7"/>'),
  vmiddle: ico('<path d="M3 12h18"/><rect x="6" y="5" width="4" height="14"/><rect x="14" y="8" width="4" height="8"/>'),
  disth: ico('<path d="M3 4v16M21 4v16"/><rect x="6" y="8" width="3" height="8"/><rect x="15" y="8" width="3" height="8"/><rect x="10.5" y="8" width="3" height="8"/>'),
  distv: ico('<path d="M4 3h16M4 21h16"/><rect x="8" y="6" width="8" height="3"/><rect x="8" y="15" width="8" height="3"/><rect x="8" y="10.5" width="8" height="3"/>'),
  bottom: ico('<path d="M3 20h18"/><rect x="6" y="5" width="4" height="12"/><rect x="14" y="10" width="4" height="7"/>'),
};
const TOOLS: { tool: Tool; key: string; tip: string }[] = [
  { tool: 'select', key: 'V', tip: 'Select (V): click or drag a box to select; Shift-click for more.&#10;Drag to move; drag a corner to resize; drag the round handle to turn.' },
  { tool: 'rect', key: 'R', tip: 'Rectangle (R): drag corner to corner. Shift keeps it square.' },
  { tool: 'ellipse', key: 'C', tip: 'Circle (C): drag corner to corner. Shift keeps it round.' },
  { tool: 'polygon', key: 'P', tip: 'Polygon (P): drag out its size; set the sides on the right.' },
  { tool: 'line', key: 'L', tip: 'Pen (L): click for each corner. Click the first point to close the shape,&#10;or press Return (or double-click) to leave it open. Shift keeps a side level, plumb or 45°.' },
  { tool: 'text', key: 'T', tip: 'Text (T): click where it goes, then type on the right.' },
  { tool: 'zoom', key: 'Z', tip: 'Zoom (Z): click to zoom in, Option-click to zoom out, drag a box to zoom to it.' },
];

const html = `
<div class="ds-tools bn-tools">
  <div class="bn-left">
    <button class="btn sm ghost bn-mbtn" id="bn-mfile" title="New, Library, Import, Save, Export">File ▾</button>
    <button class="btn sm ghost bn-mbtn" id="bn-medit" title="Undo, Cut, Copy, Paste, Duplicate, Delete, Select all">Edit ▾</button>
    <button class="btn sm ghost bn-mbtn" id="bn-mobj" title="Group, ungroup, order, centre">Objects ▾</button>
    <div class="ds-seg">
      <button id="bn-undo" title="Undo (⌘Z)">Undo</button>
      <button id="bn-redo" title="Redo (⇧⌘Z)">Redo</button>
    </div>
  </div>
  <input class="ds-name" id="bn-name" title="Design name" spellcheck="false">
  <div class="bn-right">
    <div class="ds-seg" id="bn-view" title="Design: draw and lay out. Monitor: watch a burn (it opens by itself when one starts)"><button data-v="design">Design</button><button data-v="template" title="Change a template: every placed copy of it follows">Template</button><button data-v="monitor">Monitor</button></div>
    <div class="ds-seg" title="Units shown"><button data-u="mm">mm</button><button data-u="in">in</button></div>
    <div class="printer-pick" id="bn-pick" title="Which engraver SnorbBurn is working with: click another to switch"></div>
  </div>
  <input type="file" id="bn-file" accept=".svg,.dxf,.png,.jpg,.jpeg,.gif,.webp,.bmp,.snorbburn,image/*" multiple hidden>
</div>
<div class="bn-tplbar" id="bn-tplbar" hidden></div>
<div class="bn-ctx" id="bn-ctx"></div>
<div class="ds-body">
  <nav class="ds-toolbox" id="bn-tool">
    ${TOOLS.map((t) => `<button data-tool="${t.tool}" title="${t.tip}">${ICONS[t.tool]}</button>`).join('')}
    <span class="ds-tool-sep"></span>
    <button id="bn-pic" title="Picture: bring in a JPG, PNG or other image (or an SVG / DXF drawing)">${ICONS.image}</button>
  </nav>
  <div class="ds-sheet-wrap bn-wrap" id="bn-wrap"><svg class="ds-sheet bn-sheet" id="bn-svg" tabindex="0"></svg></div>
  <aside class="ds-side bn-side">
    <div class="bn-laser" id="bn-laser"></div>
    <div class="ds-tabs" id="bn-tabs">
      <button data-tab="props" title="What is selected: where it is, how big, and how it is burnt">Properties</button>
      <button data-tab="layers" title="The colours and how each is burnt, in the order they run">Layers</button>
      <button data-tab="machine" title="The engravers, and the settings each one keeps">Machine</button>
    </div>
    <div class="ds-panel" id="bn-panel"></div>
  </aside>
</div>
<div class="ds-status"><span id="bn-status"></span><span class="spacer"></span>
  <button class="ds-zbtn ds-zfit" id="bn-est" title="Work out how long the burn will take">Estimate</button>
  <button class="ds-zbtn" id="bn-zout" title="Zoom out">−</button>
  <button class="ds-zpct" id="bn-zpct" title="Zoom">100%</button>
  <button class="ds-zbtn" id="bn-zin" title="Zoom in">+</button>
  <button class="ds-zbtn ds-zfit" id="bn-fit" title="Fit the bed (F)">Fit</button>
</div>`;

const el = (tag: string, attrs: Record<string, unknown> = {}, ...kids: (Node | string | null | false | undefined)[]) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = String(v);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, String(v));
  }
  for (const kid of kids) if (kid) e.append(kid);
  return e;
};
const sv = (tag: string, attrs: Record<string, unknown> = {}) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) e.setAttribute(k, String(v));
  return e;
};
const pathD = (lines: Outline[]) => lines.map((l) => l.pts.map(([x, y], i) => `${i ? 'L' : 'M'}${+x.toFixed(3)} ${+y.toFixed(3)}`).join('') + (l.closed ? 'Z' : '')).join('');
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

export function mount(root: HTMLElement, studio: Studio) {
  root.innerHTML = html;
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector(s) as T;
  const svg = $('#bn-svg') as unknown as SVGSVGElement;
  const panel = $('#bn-panel');

  let design: Design = loadDraft() || newDesign();
  // ---- templates: linked copies. `tpls` holds the templates this sheet uses, as last read from the library.
  const tpls: Record<string, Design | undefined> = {};
  const tplSig: Record<string, string> = {};
  let editing: { name: string; before: string; stash: { design: Design; savedAs: { name: string; shelf: Shelf } | null; undo: string[]; redo: string[]; view: typeof view } } | null = null;
  const isTpl = (o: Obj) => o.kind === 'template';
  /** The sheet with placed templates turned into their objects: what is burnt, checked and measured. */
  const flat = () => expand(design, tpls);
  const tplUrl = (n: string) => `/studio-api/burntemplates/${encodeURIComponent(n)}.json`;
  /** Read the templates the sheet uses (again, if `fresh`) and size each placed copy to its template. Returns the names that are gone. */
  async function loadTemplates(fresh = false): Promise<string[]> {
    const sheet = design;
    await Promise.all(templatesIn(sheet).map(async (n) => {
      if (tpls[n] && !fresh) return;
      try {
        const r = await fetch(tplUrl(n), { cache: 'no-store' });
        if (r.status === 404) { delete tpls[n]; tplSig[n] = 'gone'; return; }
        if (!r.ok) return;
        const text = await r.text(), t = readDesign(JSON.parse(text));
        let a = 5381; for (let i = 0; i < text.length; i += 7) a = (Math.imul(a, 33) + text.charCodeAt(i)) | 0;
        tpls[n] = t; tplSig[n] = `${text.length}.${a >>> 0}`;
      } catch { /* keep what was read before */ }
    }));
    const gone = new Set<string>();
    for (const o of sheet.objs) if (isTpl(o)) {
      const t = tpls[o.tpl!], b = t && templateBox(t);
      if (!b) { gone.add(o.tpl!); continue; }
      o.w = b[2] - b[0]; o.h = b[3] - b[1];
    }
    if (sheet === design) { draw(); syncBar(); }
    return [...gone];
  }
  let savedAs: { name: string; shelf: Shelf } | null = null;
  let sel = new Set<string>();
  let tool: Tool = 'select';
  let tab: 'props' | 'layers' | 'machine' = 'props';
  let units: 'mm' | 'in' = (() => { try { return localStorage.getItem('studio.burn.units') === 'in' ? 'in' : 'mm'; } catch { return 'mm'; } })();
  let view = { x: -20, y: -20, w: 440, h: 440 };       // the part of the bed in view (mm)
  let estimate = '';
  let ref: P2 = [0.5, 0.5];                            // which point of the selection X and Y are measured at (0..1 from its left / top)
  let alignTo: 'sel' | 'bed' = 'sel';
  try { const r = JSON.parse(localStorage.getItem('studio.burn.ref') || 'null'); if (Array.isArray(r) && r.length === 2) ref = [+r[0] || 0, +r[1] || 0]; } catch { /* ignore */ }
  const undo: string[] = [], redo: string[] = [];
  let pen: P2[] | null = null, penAt: P2 | null = null;

  const toast = (msg: string, kind = '') => {
    if (!msg) return;
    const host = document.getElementById('toasts');
    if (!host) return;
    const t = el('div', { class: `toast ${kind}` }, msg);
    host.append(t); setTimeout(() => t.remove(), kind === 'err' ? 8000 : 4500);
  };
  const visible = () => root.offsetParent !== null;
  const syncView = () => {
    const mon = eng.view === 'monitor', now = mon ? 'monitor' : editing ? 'template' : 'design';
    if (root.classList.contains('bn-mon') !== mon) { root.classList.toggle('bn-mon', mon); if (mon) { sel = new Set(); tool = 'select'; } }
    root.classList.toggle('bn-tpl', !!editing);
    root.querySelectorAll<HTMLElement>('[data-v]').forEach((b) => b.classList.toggle('active', b.dataset.v === now));
    const bar = $('#bn-tplbar');
    if (bar.hidden !== !editing || (editing && bar.dataset.n !== editing.name)) {
      bar.hidden = !editing; bar.dataset.n = editing?.name || '';
      bar.replaceChildren(...(editing ? [el('b', {}, `Template: ${editing.name}`), el('span', {}, 'Every placed copy follows what you change here, on every design.'),
        el('button', { class: 'btn sm primary', title: 'Save the template and go back to the design', onclick: () => { leaveTemplate(); } }, 'Done')] : []));
    }
  };
  const eng = new Engravers(toast, (what) => {
    syncView();
    if (what === 'list' || what === 'picker') eng.renderPicker($('#bn-pick'));
    if (what === 'picker') return;
    if (what !== 'status') { draw(); renderPanel(); }
    eng.renderControls($('#bn-laser'));
    if (what === 'status') { drawLive(); if (tab === 'machine' && !panel.contains(document.activeElement)) renderPanel(); }
  }, visible);
  eng.openTab = () => { tab = 'machine'; renderPanel(); };
  // Prepare: the engraver's button asks for these. The fingerprint changes whenever the sheet (or the bed it is for) does.
  let fpOf = '', fpIs = '';
  const fingerprint = () => {
    const m = eng.bed, src = snapshot().replace(/^\{"name":"(?:[^"\\]|\\.)*",/, '{') + `|${m.width}x${m.height}${m.origin}|${m.maxS}|${m.maxFeed}|${templatesIn(design).map((n) => n + (tplSig[n] || '')).join(',')}`;
    if (src !== fpOf) { fpOf = src; let a = 2166136261, b = 5381; for (let i = 0; i < src.length; i++) { const c = src.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = (Math.imul(b, 33) + c) | 0; } fpIs = (a >>> 0).toString(36) + (b >>> 0).toString(36) + src.length.toString(36); }
    return fpIs;
  };
  eng.sheet = () => { const d = flat(); return { fp: fingerprint(), empty: !d.objs.some((o) => layerOf(d, o).on) }; };
  eng.prepare = async () => {
    try {
      const j = await makeJob(), fp = fingerprint();
      if (await eng.sendJob(design.name, j.gcode, j.seconds, fp)) toast(`"${design.name}" is prepared on ${eng.bed.name}: about ${clock(j.seconds)}.${eng.local ? '' : ` Start it at ${eng.bed.name}.`}`, 'ok');
    } catch (e) { toast((e as Error).message, 'err'); }
  };
  // Trace outline: what is selected, or everything that will burn. One box round the lot, or each object's own
  // edge (plain shapes are followed exactly; text, pictures and drawings by their box).
  eng.outline = (each) => {
    const objs = selected().length ? selected() : design.objs.filter((o) => layerOf(design, o).on);
    if (!objs.length) return [];
    const m = eng.bed, to = (p: P2) => toMachine(m, p);
    if (!each) { const b = boxOf(objs)!; return [[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]].map((p) => to(p as P2))]; }
    return objs.map((o) => {
      const lines = o.kind === 'rect' || o.kind === 'ellipse' || o.kind === 'polygon' || o.kind === 'path' ? outlines(o) : [];
      return (lines.length === 1 && lines[0].closed ? lines[0].pts : corners(o)).map(to);
    });
  };
  const bed = () => ({ w: eng.bed.width, h: eng.bed.height });

  // ------------------------------------------------------------ units

  const L = (mm: number) => (units === 'in' ? mm / IN : mm);
  const fromL = (v: number) => (units === 'in' ? v * IN : v);
  const show = (mm: number) => `${+L(mm).toFixed(units === 'in' ? 3 : 2)}`;

  // ------------------------------------------------------------ the design: changes, undo, draft

  const snapshot = () => JSON.stringify({ name: design.name, objs: design.objs, layers: design.layers });
  function saveDraft() {
    if (editing) return;
    try { localStorage.setItem(DRAFT, JSON.stringify(design)); }
    catch { try { localStorage.setItem(DRAFT, JSON.stringify({ ...design, objs: design.objs.filter((o) => o.kind !== 'image'), assets: {} })); } catch { /* full */ } }
  }
  function loadDraft(): Design | null { try { const s = localStorage.getItem(DRAFT); return s ? readDesign(JSON.parse(s)) : null; } catch { return null; } }
  /** Call before changing the design: remembers how it was. */
  function mark() { undo.push(snapshot()); if (undo.length > 80) undo.shift(); redo.length = 0; }
  function changed(panelToo = true) { estimate = ''; saveDraft(); draw(); if (panelToo) renderPanel(); syncBar(); }
  function restore(s: string) {
    const d = JSON.parse(s); design.name = d.name; design.objs = d.objs; design.layers = d.layers;
    sel = new Set([...sel].filter((id) => design.objs.some((o) => o.id === id)));
    changed();
  }
  const doUndo = () => { const s = undo.pop(); if (s) { redo.push(snapshot()); restore(s); } };
  const doRedo = () => { const s = redo.pop(); if (s) { undo.push(snapshot()); restore(s); } };
  const selected = () => design.objs.filter((o) => sel.has(o.id));
  const curLayer = () => (selected()[0] ? layerOf(design, selected()[0]) : design.layers.find((l) => l.id === lastLayer) || mainLayer(design));
  let lastLayer = mainLayer(design).id;
  /** The layer new outlines go in: the one in use, unless that is a pictures layer. */
  function drawLayer(): Layer {
    const l = curLayer();
    if (l.mode !== 'image') return l;
    let other = design.layers.find((x) => x.mode !== 'image' && !x.guide);
    if (!other) { other = newLayer(design.layers.length - 1); design.layers.push(other); }
    return other;
  }

  function syncBar() {
    ($('#bn-name') as HTMLInputElement).value = design.name;
    ($('#bn-undo') as HTMLButtonElement).disabled = !undo.length;
    ($('#bn-redo') as HTMLButtonElement).disabled = !redo.length;
    root.querySelectorAll<HTMLElement>('[data-u]').forEach((b) => b.classList.toggle('active', b.dataset.u === units));
    root.querySelectorAll<HTMLElement>('#bn-tool [data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
    root.querySelectorAll<HTMLElement>('#bn-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    renderCtx();
    svg.style.cursor = tool === 'select' ? 'default' : tool === 'zoom' ? 'zoom-in' : tool === 'text' ? 'text' : 'crosshair';
    status();
  }
  function status(at?: P2) {
    const s = selected(), parts: string[] = [];
    parts.push(`${design.objs.length} object${design.objs.length === 1 ? '' : 's'}`);
    if (s.length) { const b = boxOf(s)!; parts.push(`${s.length} selected: ${show(b[2] - b[0])} × ${show(b[3] - b[1])} ${units}`); }
    if (at) { const m = toMachine(eng.bed, at); parts.push(`X ${show(m[0])}  Y ${show(m[1])}`); }
    const bad = fits(flat(), eng.bed);
    if (bad) parts.push(`⚠ ${bad}`);
    if (estimate) parts.push(estimate);
    $('#bn-status').textContent = parts.join('   ·   ');
  }

  // ------------------------------------------------------------ the sheet

  const px = () => view.w / Math.max(1, svg.clientWidth);     // mm per screen pixel
  function setView() {
    const W = Math.max(1, svg.clientWidth), H = Math.max(1, svg.clientHeight);
    view.h = view.w * H / W;
    svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
    $('#bn-zpct').textContent = `${Math.round(W / view.w / (96 / IN) * 100)}%`;
  }
  function fit() {
    const W = Math.max(1, svg.clientWidth), H = Math.max(1, svg.clientHeight), b = bed(), pad = 1.16;
    const w = Math.max(b.w * pad, b.h * pad * W / H);
    view = { x: b.w / 2 - w / 2, y: b.h / 2 - w * H / W / 2, w, h: w * H / W };
    draw();
  }
  function zoomAt(p: P2, f: number) {
    const w = Math.max(2, Math.min(20000, view.w * f)), k = w / view.w;
    view = { x: p[0] - (p[0] - view.x) * k, y: p[1] - (p[1] - view.y) * k, w, h: view.h * k };
    draw();
  }
  function pt(ev: { clientX: number; clientY: number }): P2 {
    const r = svg.getBoundingClientRect();
    return [view.x + (ev.clientX - r.left) / r.width * view.w, view.y + (ev.clientY - r.top) / r.height * view.h];
  }

  const gBed = sv('g'), gObjs = sv('g'), gLive = sv('g', { 'pointer-events': 'none' }), gSel = sv('g'), gTemp = sv('g', { 'pointer-events': 'none' }), gRule = sv('g', { 'pointer-events': 'none' });
  svg.append(gBed, gObjs, gLive, gSel, gTemp, gRule);

  function drawBed() {
    const b = bed(), k = px(), m = eng.bed;
    gBed.replaceChildren();
    gBed.append(sv('rect', { x: 0, y: 0, width: b.w, height: b.h, class: 'bn-bed' }));
    // blocks of 50 mm with fainter 1 mm lines inside (1 in and 1/8 in when showing inches), counted from
    // the engraver's zero corner. Zoomed far out the fine lines would be a grey wash, so they widen.
    const block = units === 'in' ? IN : 50;
    const fines = units === 'in' ? [IN / 8, IN / 4, IN / 2] : [1, 5, 10];
    const fine = fines.find((f) => f / k >= 2) || 0;
    const fx = m.origin.endsWith('right'), fy = m.origin.startsWith('front');
    const rule = (step: number, skip: number) => {
      let d = '';
      for (let i = 1; i * step < b.w - 0.01; i++) { if (skip && Math.abs(i * step / skip - Math.round(i * step / skip)) < 1e-6) continue; const x = fx ? b.w - i * step : i * step; d += `M${+x.toFixed(3)} 0V${b.h}`; }
      for (let i = 1; i * step < b.h - 0.01; i++) { if (skip && Math.abs(i * step / skip - Math.round(i * step / skip)) < 1e-6) continue; const y = fy ? b.h - i * step : i * step; d += `M0 ${+y.toFixed(3)}H${b.w}`; }
      return d;
    };
    const mid = units === 'in' ? 0 : 10, top = units === 'in' ? 0 : 100;
    const d1 = fine && fine !== mid ? rule(fine, mid || block) : '';
    const dMid = mid && mid / k >= 4 ? rule(mid, block) : '';
    const d2 = rule(block, top), dTop = top ? rule(top, 0) : '';
    // the strips by the zero corner the head must stay out of
    const ex = m.edgeX || 0, ey = m.edgeY || 0;
    if (ex > 0) gBed.append(sv('rect', { x: fx ? b.w - ex : 0, y: 0, width: ex, height: b.h, class: 'bn-keepout' }));
    if (ey > 0) gBed.append(sv('rect', { x: 0, y: fy ? b.h - ey : 0, width: b.w, height: ey, class: 'bn-keepout' }));
    gBed.append(sv('path', { d: d1, class: 'bn-grid' }), sv('path', { d: dMid, class: 'bn-grid bn-grid10' }), sv('path', { d: d2, class: 'bn-grid bn-grid2' }), sv('path', { d: dTop, class: 'bn-grid bn-grid100' }));
    // the zero corner
    const z = toMachine(m, [0, 0]) as P2, zx = m.origin.endsWith('right') ? b.w : 0, zy = m.origin.startsWith('front') ? b.h : 0;
    void z;
    const a = 14 * k, sx = m.origin.endsWith('right') ? -1 : 1, sy = m.origin.startsWith('front') ? -1 : 1;
    gBed.append(sv('path', { d: `M${zx} ${zy}h${a * sx}M${zx} ${zy}v${a * sy}`, class: 'bn-zero' }), sv('circle', { cx: zx, cy: zy, r: 3 * k, class: 'bn-zero-dot' }));
    const label = sv('text', { x: b.w / 2, y: -6 * k, 'font-size': 11 * k, 'text-anchor': 'middle', class: 'bn-bedname' });
    label.textContent = `${m.name}  ·  ${show(b.w)} × ${show(b.h)} ${units}`;
    gBed.append(label);
  }

  function drawObj(o: Obj, d: Design = design): SVGElement {
    const l = layerOf(d, o);
    const g = sv('g', { transform: `translate(${o.x} ${o.y}) rotate(${o.rot})`, 'data-id': o.id, class: `bn-obj${l.on || l.guide ? '' : ' bn-off'}${l.guide ? ' bn-guide' : ''}` });
    if (o.kind === 'template') {
      // a linked copy: the template's own objects, drawn from the template as last read
      const t = o.tpl ? tpls[o.tpl] : undefined, tb = t && templateBox(t);
      g.setAttribute('class', 'bn-obj bn-tplobj');
      g.append(sv('rect', { x: -o.w / 2, y: -o.h / 2, width: o.w, height: o.h, fill: 'transparent', class: `bn-tplbox${tb ? '' : ' bn-tplgone'}`, 'vector-effect': 'non-scaling-stroke' }));
      if (t && tb) {
        const inner = sv('g', { transform: `translate(${-(tb[0] + tb[2]) / 2} ${-(tb[1] + tb[3]) / 2})`, 'pointer-events': 'none' });
        for (const c of t.objs) if (c.kind !== 'template') inner.append(drawObj(c, t));
        g.append(inner);
      }
      return g;
    }
    if (o.kind === 'image') {
      const src = o.asset && d.assets[o.asset];
      if (src) { const im = sv('image', { x: -o.w / 2, y: -o.h / 2, width: o.w, height: o.h, preserveAspectRatio: 'none' }); im.setAttributeNS('http://www.w3.org/1999/xlink', 'href', src); im.setAttribute('href', src); g.append(im); }
      g.append(sv('rect', { x: -o.w / 2, y: -o.h / 2, width: o.w, height: o.h, fill: 'none', stroke: l.color, 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke', 'stroke-dasharray': '3 3', opacity: .6 }));
    } else if (o.kind === 'text') {
      const { size } = textLayout(o);
      const t = sv('text', { 'font-size': size, 'text-anchor': o.align === 'left' ? 'start' : o.align === 'right' ? 'end' : 'middle', fill: l.color });
      t.setAttribute('style', `font: ${fontCss(o, size)}; white-space: pre;`);
      for (const s of textSpots(o)) { const ts = sv('tspan', { x: s.x, y: s.y }); ts.textContent = s.text || ' '; t.append(ts); }
      g.append(sv('rect', { x: -o.w / 2, y: -o.h / 2, width: o.w, height: o.h, fill: 'transparent' }), t);
    } else {
      const lines = localOutlines(o), open = lines.some((x) => !x.closed), fill = l.mode !== 'line' && !open;
      // fill goes in the style: design.css gives every path on a sheet fill none
      g.append(sv('path', { d: pathD(lines), style: `fill:${fill ? l.color : 'none'};fill-opacity:.85`, 'fill-rule': 'evenodd', stroke: l.color, 'stroke-width': 1.4, 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round' }));
    }
    return g;
  }

  function drawSel() {
    gSel.replaceChildren();
    const s = selected(), k = px();
    if (!s.length || tool !== 'select') return;
    const hs = 7 * k;
    const handle = (p: P2, name: string, cursor: string) => gSel.append(sv('rect', { x: p[0] - hs / 2, y: p[1] - hs / 2, width: hs, height: hs, class: 'ds-handle bn-h', 'data-h': name, 'vector-effect': 'non-scaling-stroke', style: `cursor:${cursor}` }));
    if (s.length === 1) {
      const o = s[0], c = corners(o), a = o.w / 2, b = o.h / 2;
      gSel.append(sv('path', { d: `M${c.map((p) => p.join(' ')).join('L')}Z`, class: 'bn-selbox', 'vector-effect': 'non-scaling-stroke' }));
      const top = place(o, 0, -b), rp = place(o, 0, -b - 22 * k);
      gSel.append(sv('path', { d: `M${top.join(' ')}L${rp.join(' ')}`, class: 'bn-selbox', 'vector-effect': 'non-scaling-stroke' }));
      gSel.append(sv('circle', { cx: rp[0], cy: rp[1], r: 4.5 * k, class: 'ds-handle bn-h', 'data-h': 'rot', 'vector-effect': 'non-scaling-stroke', style: 'cursor:grab' }));
      const spots: [number, number, string][] = [[-1, -1, 'nw'], [1, -1, 'ne'], [1, 1, 'se'], [-1, 1, 'sw'], [0, -1, 'n'], [1, 0, 'e'], [0, 1, 's'], [-1, 0, 'w']];
      for (const [u, v, n] of spots) { if (o.kind === 'text' && (u === 0 || v === 0)) continue; handle(place(o, u * a, v * b), n, n.length === 2 ? (n === 'nw' || n === 'se' ? 'nwse-resize' : 'nesw-resize') : (u ? 'ew-resize' : 'ns-resize')); }
    } else {
      const [x0, y0, x1, y1] = boxOf(s)!;
      for (const o of s) gSel.append(sv('path', { d: `M${corners(o).map((p) => p.join(' ')).join('L')}Z`, class: 'bn-selbox bn-soft', 'vector-effect': 'non-scaling-stroke' }));
      gSel.append(sv('rect', { x: x0, y: y0, width: x1 - x0, height: y1 - y0, class: 'bn-selbox', 'vector-effect': 'non-scaling-stroke' }));
      const rp: P2 = [(x0 + x1) / 2, y0 - 22 * k];
      gSel.append(sv('path', { d: `M${(x0 + x1) / 2} ${y0}L${rp.join(' ')}`, class: 'bn-selbox', 'vector-effect': 'non-scaling-stroke' }));
      gSel.append(sv('circle', { cx: rp[0], cy: rp[1], r: 4.5 * k, class: 'ds-handle bn-h', 'data-h': 'rot', 'vector-effect': 'non-scaling-stroke', style: 'cursor:grab' }));
      handle([x0, y0], 'nw', 'nwse-resize'); handle([x1, y0], 'ne', 'nesw-resize'); handle([x1, y1], 'se', 'nwse-resize'); handle([x0, y1], 'sw', 'nesw-resize');
    }
  }

  /** What changes while a burn runs: the head, where it has been, the edge of the loaded job. */
  function drawLive() {
    gLive.replaceChildren();
    const s = eng.status, k = px(), m = eng.bed, mon = eng.view === 'monitor';
    // Monitor: the art sits faintly under the trail, and only when it is what is being burnt
    gObjs.style.opacity = mon ? '0.3' : ''; gObjs.style.pointerEvents = mon ? 'none' : '';
    gObjs.style.display = mon && !eng.sheetIsJob() ? 'none' : '';
    if (!s) return;
    if (s.job.lines > 0 && s.job.box.length === 4 && s.job.box[2] > s.job.box[0]) {
      const a = toMachine(m, [s.job.box[0], s.job.box[1]]), b = toMachine(m, [s.job.box[2], s.job.box[3]]);
      gLive.append(sv('rect', { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), width: Math.abs(b[0] - a[0]), height: Math.abs(b[1] - a[1]), class: 'bn-jobbox', 'vector-effect': 'non-scaling-stroke' }));
    }
    let on = '', off = '';
    if (mon) for (const t of eng.trail) { const seg = `M${+t.a[0].toFixed(2)} ${+t.a[1].toFixed(2)}L${+t.b[0].toFixed(2)} ${+t.b[1].toFixed(2)}`; if (t.on) on += seg; else off += seg; }
    if (off) gLive.append(sv('path', { d: off, class: 'bn-trail', 'vector-effect': 'non-scaling-stroke' }));
    if (on) gLive.append(sv('path', { d: on, class: 'bn-trail bn-burnt', 'vector-effect': 'non-scaling-stroke' }));
    const hd = eng.head();
    if (hd) {
      const r = 9 * k, g = sv('g', { class: `bn-headmark${s.s > 0 ? ' hot' : ''}` });
      g.append(sv('circle', { cx: hd[0], cy: hd[1], r, 'vector-effect': 'non-scaling-stroke' }), sv('path', { d: `M${hd[0] - r * 1.6} ${hd[1]}h${r * 3.2}M${hd[0]} ${hd[1] - r * 1.6}v${r * 3.2}`, 'vector-effect': 'non-scaling-stroke' }));
      (g.firstChild as SVGElement).style.stroke = m.color;
      gLive.append(g);
    }
  }

  /** Rulers along the top and left edges, numbered from the engraver's zero corner. */
  let pointer: P2 | null = null;
  function drawRulers() {
    gRule.replaceChildren();
    const k = px(), R = 20 * k, b = bed(), m = eng.bed;
    const fx = m.origin.endsWith('right'), fy = m.origin.startsWith('front');
    const steps = units === 'in' ? [0.125, 0.25, 0.5, 1, 2, 5, 10, 20, 50] : [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
    const step = fromL(steps.find((v) => fromL(v) / k >= 56) || steps[steps.length - 1]);
    const parts = units === 'in' ? 4 : 5, minor = step / parts;
    const bg = 'fill:#f4f5f7;stroke:none', txt = 'fill:#6b6d76;stroke:none;font-family:ui-monospace,Menlo,monospace';
    gRule.append(sv('rect', { x: view.x, y: view.y, width: view.w, height: R, style: bg }), sv('rect', { x: view.x, y: view.y, width: R, height: view.h, style: bg }));
    let ticks = '';
    // across the top: the engraver's X
    const mx = (x: number) => (fx ? b.w - x : x), my = (y: number) => (fy ? b.h - y : y);
    const xa = Math.min(mx(view.x + R), mx(view.x + view.w)), xb = Math.max(mx(view.x + R), mx(view.x + view.w));
    for (let i = Math.ceil(xa / minor); i * minor <= xb; i++) {
      const x = mx(i * minor), big = i % parts === 0;          // mx is its own inverse
      ticks += `M${+x.toFixed(3)} ${view.y + R}v${-(big ? R * 0.55 : R * 0.25)}`;
      if (big) { const t = sv('text', { x: x + 3 * k, y: view.y + 9.5 * k, 'font-size': 9.5 * k, style: txt }); t.textContent = `${+L(i * minor).toFixed(3)}`; gRule.append(t); }
    }
    // down the side: the engraver's Y
    const ya = Math.min(my(view.y + R), my(view.y + view.h)), yb = Math.max(my(view.y + R), my(view.y + view.h));
    for (let i = Math.ceil(ya / minor); i * minor <= yb; i++) {
      const y = my(i * minor), big = i % parts === 0;
      ticks += `M${view.x + R} ${+y.toFixed(3)}h${-(big ? R * 0.55 : R * 0.25)}`;
      if (big) { const tx = view.x + 9.5 * k, ty = y - 3 * k; const t = sv('text', { x: tx, y: ty, 'font-size': 9.5 * k, transform: `rotate(-90 ${tx} ${ty})`, style: txt }); t.textContent = `${+L(i * minor).toFixed(3)}`; gRule.append(t); }
    }
    gRule.append(sv('path', { d: ticks, style: 'stroke:#8c8e97;stroke-width:1' }));
    gRule.append(sv('path', { d: `M${view.x} ${view.y + R}H${view.x + view.w}M${view.x + R} ${view.y}V${view.y + view.h}`, style: 'stroke:#c9ccd4;stroke-width:1' }));
    if (pointer) gRule.append(sv('path', { d: `M${pointer[0]} ${view.y}v${R}M${view.x} ${pointer[1]}h${R}`, style: 'stroke:#b04aa5;stroke-width:1.2', id: 'bn-rcur' }));
    const corner = sv('rect', { x: view.x, y: view.y, width: R, height: R, style: bg }); gRule.append(corner);
    const u = sv('text', { x: view.x + R / 2, y: view.y + 13 * k, 'font-size': 9 * k, 'text-anchor': 'middle', style: txt }); u.textContent = units; gRule.append(u);
  }
  function rulerMark(p: P2 | null) {
    pointer = p;
    const k = px(), R = 20 * k; let c = gRule.querySelector('#bn-rcur');
    if (!p) { c?.remove(); return; }
    if (!c) { drawRulers(); return; }
    c.setAttribute('d', `M${p[0]} ${view.y}v${R}M${view.x} ${p[1]}h${R}`);
  }

  function draw() {
    setView(); drawBed(); drawRulers();
    gObjs.replaceChildren(...design.objs.map((o) => drawObj(o)));
    drawSel(); drawLive(); drawTemp();
  }
  function drawTemp() {
    gTemp.replaceChildren();
    if (pen && pen.length) {
      const pts = penAt ? [...pen, penAt] : pen;
      gTemp.append(sv('path', { d: pathD([{ pts, closed: false }]), class: 'bn-rubber', 'vector-effect': 'non-scaling-stroke' }));
      gTemp.append(sv('circle', { cx: pen[0][0], cy: pen[0][1], r: 4 * px(), class: 'ds-handle', 'vector-effect': 'non-scaling-stroke' }));
    }
  }

  // ------------------------------------------------------------ making things

  function add(o: Obj, select = true) { design.objs.push(o); lastLayer = o.layer; if (select) sel = new Set([o.id]); }
  function setText(o: Obj) { o.w = textWidth(o); }
  function finishPen(closed: boolean) {
    const pts = pen; pen = null; penAt = null;
    if (pts && pts.length >= 2) {
      const o = fromOutlines('path', [{ pts, closed: closed && pts.length > 2 }], drawLayer().id);
      if (o) { mark(); add(o); tool = 'select'; }
    }
    changed();
  }

  async function importFiles(files: FileList | File[], at?: P2) {
    const b = bed(); let n = 0;
    const centre: P2 = at || [b.w / 2, b.h / 2];
    for (const f of Array.from(files)) {
      const ext = f.name.toLowerCase().split('.').pop() || '';
      try {
        if (ext === 'snorbburn' || ext === 'json') { const d = readDesign(JSON.parse(await f.text())); openDesign(d, null); return; }
        if (ext === 'svg' || ext === 'dxf') {
          const text = await f.text();
          const part = ext === 'svg' ? importSvg(text, f.name) : importDxf(text, f.name);
          // SnorbCAM's importers hand back mm with Y up; the bed is drawn Y down
          const lines = part.contours.map((c) => ({ closed: c.closed, pts: c.pts.map(([x, y]) => [x, -y] as P2) }));
          if (!n) mark();
          const o = fromOutlines('svg', lines, drawLayer().id);
          if (!o) throw new Error('nothing to draw in it');
          const s = Math.min(1, b.w * 0.9 / o.w, b.h * 0.9 / o.h);
          o.w *= s; o.h *= s; o.x = centre[0]; o.y = centre[1]; o.name = f.name.replace(/\.\w+$/, '');
          add(o, !n); if (n) sel.add(o.id); n++;
          if (s < 1) toast(`${f.name} was bigger than the bed, so it was made to fit.`);
        } else if (f.type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext)) {
          const url = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error('could not read it')); r.readAsDataURL(f); });
          const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('not a picture this browser can open')); i.src = url; });
          const key = newId('a'); design.assets[key] = url;
          let w = img.naturalWidth * IN / 96, hh = img.naturalHeight * IN / 96;
          const s = Math.min(1, b.w * 0.6 / w, b.h * 0.6 / hh); w *= s; hh *= s;
          // pictures get a layer of their own kind (scanned in dots), made the first time one is needed
          let l = design.layers.find((x) => x.mode === 'image');
          if (!n) mark();
          if (!l) { l = newLayer(design.layers.length - 1, 'image'); l.name = 'Pictures'; design.layers.push(l); }
          const o: Obj = { id: newId(), kind: 'image', x: centre[0], y: centre[1], w, h: hh, rot: 0, layer: l.id, lock: true, asset: key, name: f.name.replace(/\.\w+$/, '') };
          design.objs.push(o); if (!n) sel = new Set([o.id]); else sel.add(o.id); n++;
        } else toast(`${f.name}: SnorbBurn can bring in JPG, PNG, GIF, WebP, BMP, SVG and DXF.`, 'err');
      } catch (e) { toast(`${f.name}: ${(e as Error).message}`, 'err'); }
    }
    if (n) { tool = 'select'; changed(); }
  }

  // ------------------------------------------------------------ the mouse

  type Drag = { kind: 'move' | 'resize' | 'rotate' | 'marquee' | 'shape' | 'pan' | 'zoombox'; start: P2; before: Obj[]; handle?: string; moved: boolean; marked: boolean; id?: string; box?: number[]; shift0?: boolean; view0?: typeof view; client0?: P2 };
  let drag: Drag | null = null;
  let space = false;
  const topAt = (p: P2): Obj | null => { for (let i = design.objs.length - 1; i >= 0; i--) if (hit(design.objs[i], p, 3 * px())) return design.objs[i]; return null; };

  svg.addEventListener('pointerdown', (ev) => {
    svg.focus();
    const p = pt(ev);
    if (ev.button === 1 || space) { drag = { kind: 'pan', start: p, before: [], moved: false, marked: false, view0: { ...view }, client0: [ev.clientX, ev.clientY] }; svg.setPointerCapture(ev.pointerId); return; }
    if (ev.button !== 0 || eng.view === 'monitor') return;      // Monitor is for watching: nothing on the sheet can be changed
    svg.setPointerCapture(ev.pointerId);
    if (tool === 'zoom') { drag = { kind: 'zoombox', start: p, before: [], moved: false, marked: false }; return; }
    if (tool === 'line') {
      let q = p;
      if (pen && pen.length && ev.shiftKey) q = snap45(pen[pen.length - 1], p);
      if (pen && pen.length > 2 && Math.hypot(q[0] - pen[0][0], q[1] - pen[0][1]) < 7 * px()) { finishPen(true); return; }
      pen = pen ? [...pen, q] : [q]; penAt = q; drawTemp(); return;
    }
    if (tool === 'text') {
      mark();
      const o: Obj = { id: newId(), kind: 'text', x: p[0], y: p[1], w: 10, h: 8 * 1.2, rot: 0, layer: curLayer().id, text: 'Text', font: 'Arial', align: 'center', lock: true };
      // lettering is filled in: it goes in a Fill layer (made the first time one is needed)
      if (curLayer().mode !== 'fill') {
        let fl = design.layers.find((l) => l.mode === 'fill');
        if (!fl) { fl = newLayer(design.layers.length - 1, 'fill'); fl.name = 'Fill'; design.layers.push(fl); }
        o.layer = fl.id;
      }
      setText(o); add(o); tool = 'select'; tab = 'props'; changed();
      requestAnimationFrame(() => { const t = panel.querySelector<HTMLTextAreaElement>('#bn-text'); t?.focus(); t?.select(); });
      return;
    }
    if (tool === 'rect' || tool === 'ellipse' || tool === 'polygon') {
      const o: Obj = { id: newId(), kind: tool, x: p[0], y: p[1], w: 0.01, h: 0.01, rot: 0, layer: '' };
      if (tool === 'polygon') o.sides = 6;
      drag = { kind: 'shape', start: p, before: [], moved: false, marked: false, id: o.id };
      mark(); drag.marked = true; o.layer = drawLayer().id; add(o); draw(); return;
    }
    // select
    const hEl = (ev.target as Element).closest('[data-h]');
    if (hEl && sel.size) {
      const name = hEl.getAttribute('data-h')!;
      if (name !== 'rot' && selected().some(isTpl)) { toast('A placed template keeps its size. To resize it, change the template itself.', 'err'); return; }
      drag = { kind: name === 'rot' ? 'rotate' : 'resize', start: p, before: clone(selected()), handle: name, moved: false, marked: false, box: boxOf(selected())! };
      return;
    }
    const o = topAt(p);
    if (o) {
      const mates = o.group ? design.objs.filter((x) => x.group === o.group).map((x) => x.id) : [o.id];
      if (ev.shiftKey) { if (sel.has(o.id)) mates.forEach((i) => sel.delete(i)); else mates.forEach((i) => sel.add(i)); }
      else if (!sel.has(o.id)) sel = new Set(mates);
      if (ev.altKey && sel.has(o.id)) {          // Option-drag: move a copy
        mark();
        const copies = recopy(selected(), 0);
        design.objs.push(...copies); sel = new Set(copies.map((c) => c.id));
        drag = { kind: 'move', start: p, before: clone(copies), moved: false, marked: true };
      } else drag = { kind: 'move', start: p, before: clone(selected()), moved: false, marked: false };
      draw(); renderPanel(); status(p);
    } else {
      if (!ev.shiftKey) sel = new Set();
      drag = { kind: 'marquee', start: p, before: [], moved: false, marked: false, shift0: ev.shiftKey };
      draw(); renderPanel();
    }
  });

  const snap45 = (a: P2, b: P2): P2 => {
    const dx = b[0] - a[0], dy = b[1] - a[1], ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * Math.PI / 4, d = Math.hypot(dx, dy);
    return [a[0] + d * Math.cos(ang), a[1] + d * Math.sin(ang)];
  };
  const byId = (id: string) => design.objs.find((o) => o.id === id);

  svg.addEventListener('pointermove', (ev) => {
    const p = pt(ev);
    rulerMark(p);
    if (!drag) {
      if (tool === 'line' && pen) { penAt = ev.shiftKey && pen.length ? snap45(pen[pen.length - 1], p) : p; drawTemp(); }
      status(p); return;
    }
    const d = drag, dx = p[0] - d.start[0], dy = p[1] - d.start[1];
    if (!d.moved && Math.hypot(dx, dy) < 2.5 * px() && d.kind !== 'pan') return;
    d.moved = true;
    if (d.kind === 'pan') {
      const k = d.view0!.w / Math.max(1, svg.clientWidth);
      view = { ...d.view0!, x: d.view0!.x - (ev.clientX - d.client0![0]) * k, y: d.view0!.y - (ev.clientY - d.client0![1]) * k };
      draw(); return;
    }
    if ((d.kind === 'move' || d.kind === 'resize' || d.kind === 'rotate') && !d.marked) { undo.push(JSON.stringify({ name: design.name, objs: design.objs.map((o) => d.before.find((b) => b.id === o.id) || o), layers: design.layers })); redo.length = 0; d.marked = true; }
    if (d.kind === 'move') {
      let mx = dx, my = dy;
      if (ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) my = 0; else mx = 0; }
      for (const b of d.before) { const o = byId(b.id); if (o) { o.x = b.x + mx; o.y = b.y + my; } }
    } else if (d.kind === 'rotate') {
      const c: P2 = d.before.length === 1 ? [d.before[0].x, d.before[0].y] : [(d.box![0] + d.box![2]) / 2, (d.box![1] + d.box![3]) / 2];
      let da = (Math.atan2(p[1] - c[1], p[0] - c[0]) - Math.atan2(d.start[1] - c[1], d.start[0] - c[0])) * 180 / Math.PI;
      if (ev.shiftKey) { const base = d.before.length === 1 ? d.before[0].rot : 0; da = Math.round((base + da) / 15) * 15 - base; }
      const cs = Math.cos(da * Math.PI / 180), sn = Math.sin(da * Math.PI / 180);
      for (const b of d.before) {
        const o = byId(b.id); if (!o) continue;
        const rx = b.x - c[0], ry = b.y - c[1];
        o.x = c[0] + rx * cs - ry * sn; o.y = c[1] + rx * sn + ry * cs; o.rot = ((b.rot + da) % 360 + 360) % 360;
      }
    } else if (d.kind === 'resize') {
      const hn = d.handle!;
      if (d.before.length === 1) {
        const b = d.before[0], o = byId(b.id); if (!o) return;
        const hu = hn.includes('e') ? 1 : hn.includes('w') ? -1 : 0, hv = hn.includes('s') ? 1 : hn.includes('n') ? -1 : 0;
        const [u, v] = unplace(b, p);                       // the pointer, in the shape's own frame
        const anchor: P2 = [-hu * b.w / 2, -hv * b.h / 2];   // the opposite side stays put
        let w = hu ? Math.max(0.2, (u - anchor[0]) * hu) : b.w, hh = hv ? Math.max(0.2, (v - anchor[1]) * hv) : b.h;
        const keep = (b.lock || b.kind === 'text') !== ev.shiftKey;
        if (keep && hu && hv) { const s = Math.max(w / b.w, hh / b.h); w = b.w * s; hh = b.h * s; }
        else if (keep) { if (hu) hh = b.h * w / b.w; else w = b.w * hh / b.h; }
        const cu = hu ? anchor[0] + hu * w / 2 : 0, cv = hv ? anchor[1] + hv * hh / 2 : 0;
        const c = place(b, cu, cv);
        o.w = w; o.h = hh; o.x = c[0]; o.y = c[1];
        if (o.kind === 'text') setText(o);
      } else {
        const [x0, y0, x1, y1] = d.box!, ax = hn.includes('e') ? x0 : x1, ay = hn.includes('s') ? y0 : y1;
        const s = Math.max(0.01, Math.max(Math.abs(p[0] - ax) / (x1 - x0), Math.abs(p[1] - ay) / (y1 - y0)));
        for (const b of d.before) { const o = byId(b.id); if (o) { o.x = ax + (b.x - ax) * s; o.y = ay + (b.y - ay) * s; o.w = b.w * s; o.h = b.h * s; if (o.kind === 'text') setText(o); } }
      }
    } else if (d.kind === 'shape') {
      const o = byId(d.id!); if (!o) return;
      let w = Math.abs(dx), hh = Math.abs(dy);
      if (ev.shiftKey) w = hh = Math.max(w, hh);
      o.w = Math.max(0.01, w); o.h = Math.max(0.01, hh); o.x = d.start[0] + Math.sign(dx || 1) * w / 2; o.y = d.start[1] + Math.sign(dy || 1) * hh / 2;
    } else if (d.kind === 'marquee' || d.kind === 'zoombox') {
      gTemp.replaceChildren(sv('rect', { x: Math.min(p[0], d.start[0]), y: Math.min(p[1], d.start[1]), width: Math.abs(dx), height: Math.abs(dy), class: 'ds-marquee', 'vector-effect': 'non-scaling-stroke' }));
      return;
    }
    gObjs.replaceChildren(...design.objs.map((o) => drawObj(o))); drawSel(); status(p);
    if (d.kind !== 'shape') liveFields();
  });

  svg.addEventListener('pointerup', (ev) => {
    const d = drag; drag = null;
    if (!d) return;
    const p = pt(ev);
    if (d.kind === 'pan') return;
    if (d.kind === 'zoombox') {
      gTemp.replaceChildren();
      if (d.moved) { const W = svg.clientWidth, H = svg.clientHeight; const w = Math.max(Math.abs(p[0] - d.start[0]), Math.abs(p[1] - d.start[1]) * W / H, 2); view = { x: (p[0] + d.start[0]) / 2 - w / 2, y: (p[1] + d.start[1]) / 2 - w * H / W / 2, w, h: w * H / W }; draw(); }
      else zoomAt(p, ev.altKey ? 1.6 : 1 / 1.6);
      return;
    }
    if (d.kind === 'marquee') {
      gTemp.replaceChildren();
      if (d.moved) {
        const x0 = Math.min(p[0], d.start[0]), x1 = Math.max(p[0], d.start[0]), y0 = Math.min(p[1], d.start[1]), y1 = Math.max(p[1], d.start[1]);
        for (const o of design.objs) { const b = box(o); if (b[0] >= x0 && b[2] <= x1 && b[1] >= y0 && b[3] <= y1) sel.add(o.id); }
        const gs = new Set(selected().map((o) => o.group).filter(Boolean));
        for (const o of design.objs) if (o.group && gs.has(o.group)) sel.add(o.id);
      }
      draw(); renderPanel(); syncBar(); return;
    }
    if (d.kind === 'shape') {
      const o = byId(d.id!);
      if (o && (!d.moved || o.w < 0.3 || o.h < 0.3)) { o.w = o.h = 20; o.x = d.start[0]; o.y = d.start[1]; }   // a plain click: a 20 mm one
      tool = 'select'; changed(); return;
    }
    if (d.moved) changed(); else { drawSel(); }
  });
  svg.addEventListener('pointerleave', () => rulerMark(null));
  svg.addEventListener('dblclick', (ev) => {
    if (tool === 'line' && pen) { pen.pop(); finishPen(false); return; }
    const o = topAt(pt(ev));
    if (o && isTpl(o)) { editTemplate(o.tpl!); return; }
    if (o && o.kind === 'text') { tab = 'props'; renderPanel(); const t = panel.querySelector<HTMLTextAreaElement>('#bn-text'); t?.focus(); t?.select(); }
  });
  svg.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    if (ev.ctrlKey || ev.metaKey) zoomAt(pt(ev), Math.exp(ev.deltaY * 0.01));
    else { const k = px(); view.x += ev.deltaX * k; view.y += ev.deltaY * k; draw(); }
  }, { passive: false });
  $('#bn-wrap').addEventListener('dragover', (ev) => ev.preventDefault());
  $('#bn-wrap').addEventListener('drop', (ev) => { ev.preventDefault(); ev.stopPropagation(); const f = (ev as DragEvent).dataTransfer?.files; if (f?.length) importFiles(f, pt(ev as DragEvent)); });

  // ------------------------------------------------------------ the keyboard

  let clip: Obj[] = [];
  /** Copies with ids of their own; copied groups become new groups, apart from the originals. */
  const recopy = (src: Obj[], shift: number): Obj[] => {
    const gm = new Map<string, string>();
    return src.map((o) => {
      const c = { ...clone(o), id: newId(), x: o.x + shift, y: o.y + shift };
      if (c.group) { if (!gm.has(c.group)) gm.set(c.group, newId('g')); c.group = gm.get(c.group); }
      return c;
    });
  };
  const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  const del = () => { if (!sel.size) return; mark(); design.objs = design.objs.filter((o) => !sel.has(o.id)); sel = new Set(); changed(); };
  const paste = (src: Obj[], shift: number) => {
    if (!src.length) return;
    if (editing && src.some(isTpl)) { toast('A template can not hold another template.', 'err'); return; }
    mark(); const c = recopy(src, shift); design.objs.push(...c); sel = new Set(c.map((o) => o.id)); changed();
    if (c.some(isTpl)) loadTemplates();
  };
  window.addEventListener('keydown', (ev) => {
    if (!visible() || typing(ev.target) || document.querySelector('.ds-modal')) return;
    const cmd = ev.metaKey || ev.ctrlKey, key = ev.key.toLowerCase();
    if (ev.key === ' ') { space = true; svg.style.cursor = 'grab'; ev.preventDefault(); return; }
    if (eng.view === 'monitor') return;
    if (cmd && key === 'z') { ev.preventDefault(); if (ev.shiftKey) doRedo(); else doUndo(); return; }
    if (cmd && key === 's') { ev.preventDefault(); save(false); return; }
    if (cmd && key === 'a') { ev.preventDefault(); sel = new Set(design.objs.map((o) => o.id)); tool = 'select'; draw(); renderPanel(); syncBar(); return; }
    if (cmd && key === 'c') { clip = clone(selected()); return; }
    if (cmd && key === 'x') { clip = clone(selected()); del(); return; }
    if (cmd && key === 'v') { ev.preventDefault(); paste(clip, 5); return; }
    if (cmd && key === 'g') { ev.preventDefault(); if (ev.shiftKey) ungroup(); else group(); return; }
    if (cmd && key === 'd') { ev.preventDefault(); paste(selected(), 5); return; }
    if (cmd) return;
    if (ev.key === 'Escape') { if (pen) { pen = null; penAt = null; drawTemp(); } else if (tool !== 'select') { tool = 'select'; syncBar(); draw(); } else { sel = new Set(); draw(); renderPanel(); syncBar(); } return; }
    if (ev.key === 'Enter' && pen) { finishPen(false); return; }
    if (ev.key === 'Backspace' || ev.key === 'Delete') { if (pen) { pen.pop(); if (!pen.length) pen = null; drawTemp(); } else del(); ev.preventDefault(); return; }
    if (ev.key.startsWith('Arrow') && sel.size) {
      ev.preventDefault(); mark();
      const step = (ev.shiftKey ? 10 : 1) * (units === 'in' ? IN / 16 : 1), dx = ev.key === 'ArrowLeft' ? -step : ev.key === 'ArrowRight' ? step : 0, dy = ev.key === 'ArrowUp' ? -step : ev.key === 'ArrowDown' ? step : 0;
      for (const o of selected()) { o.x += dx; o.y += dy; }
      changed(); return;
    }
    if (key === 'f') { fit(); return; }
    const t = TOOLS.find((x) => x.key.toLowerCase() === key);
    if (t) { setTool(t.tool); }
  });
  window.addEventListener('keyup', (ev) => { if (ev.key === ' ') { space = false; syncBar(); } });
  function setTool(t: Tool) { if (pen) finishPen(false); tool = t; syncBar(); draw(); }

  // ------------------------------------------------------------ Properties (follows the selection)

  const field = (label: string, value: string, unit: string, set: (v: number) => void, tip = '', id = '') => {
    const inp = el('input', { value, inputmode: 'decimal', 'data-f': id || undefined }) as HTMLInputElement;
    inp.addEventListener('change', () => { const v = parseFloat(inp.value.replace(',', '.')); if (isFinite(v)) set(v); else renderPanel(); });
    inp.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') inp.blur(); });
    return el('label', { class: 'ds-field', title: tip }, el('span', {}, label), inp, el('i', {}, unit));
  };
  const seg = <T extends string>(opts: [T, string][], cur: T, set: (v: T) => void) =>
    el('div', { class: 'ds-seg' }, ...opts.map(([v, label]) => el('button', { class: v === cur ? 'active' : '', onclick: () => set(v) }, label)));
  const edit = (fn: () => void) => { mark(); fn(); changed(); };
  const group = () => { const s = selected(); if (unitsOf(s).length < 2) return; edit(() => { const g = newId('g'); for (const o of s) o.group = g; }); };
  const ungroup = () => { const s = selected().filter((o) => o.group); if (s.length) edit(() => { for (const o of s) delete o.group; }); };
  const toFront = () => { const s = selected(); if (s.length) edit(() => { design.objs = [...design.objs.filter((o) => !sel.has(o.id)), ...s]; }); };
  const toBack = () => { const s = selected(); if (s.length) edit(() => { design.objs = [...s, ...design.objs.filter((o) => !sel.has(o.id))]; }); };
  const selectAll = () => { sel = new Set(design.objs.map((o) => o.id)); tool = 'select'; draw(); renderPanel(); };
  /** The 3 × 3 dots: which point of the selection X and Y are measured at (and which stays put when its size is typed). */
  const refGrid = () => {
    const g = el('div', { class: 'bn-ref', title: 'Which point of the selection X and Y are measured at.&#10;It also stays put when you type a new size.'.replace('&#10;', '\n') });
    for (const v of [0, 0.5, 1]) for (const u of [0, 0.5, 1]) {
      g.append(el('button', { class: ref[0] === u && ref[1] === v ? 'active' : '', onclick: () => { ref = [u, v]; try { localStorage.setItem('studio.burn.ref', JSON.stringify(ref)); } catch { /* ignore */ } renderPanel(); } }));
    }
    return g;
  };
  const setters = (s: Obj[]): Record<string, (v: number) => unknown> => ({
    x: (v) => edit(() => moveTo(s, fromL(v), null)), y: (v) => edit(() => moveTo(s, null, fromL(v))),
    w: (v) => v > 0 && !s.some(isTpl) && edit(() => resizeTo(s, fromL(v), null)), h: (v) => v > 0 && !s.some(isTpl) && edit(() => resizeTo(s, null, fromL(v))),
    rot: (v) => edit(() => { s[0].rot = ((v % 360) + 360) % 360; }),
  });
  const ALIGNS: [string, string][] = [['left', 'Left edges'], ['hcenter', 'Centres, side to side'], ['right', 'Right edges'], ['top', 'Top edges'], ['vmiddle', 'Middles, up and down'], ['bottom', 'Bottom edges']];
  const iconBtn = (icon: string, tip: string, fn: () => void, off = false) => { const b = el('button', { class: 'ds-ibtn', title: tip, disabled: off, onclick: fn }); b.innerHTML = icon; return b; };
  const alignBtns = (s: Obj[]) => { const toBed = unitsOf(s).length < 2 || alignTo === 'bed'; return ALIGNS.map(([how, tip]) => iconBtn(ICONS[how], `${tip}${toBed ? ' of the bed' : ''}`, () => edit(() => align(s, how)))); };
  const alignSeg = (s: Obj[]) => (unitsOf(s).length < 2 ? null : seg<'sel' | 'bed'>([['sel', 'to each other'], ['bed', 'to the bed']], alignTo, (v) => { alignTo = v; renderPanel(); }));
  const DISTS: [string, string, 'h' | 'v', 'centre' | 'gap'][] = [
    ['Centres evenly across', 'the outer two stay put', 'h', 'centre'], ['Centres evenly down', 'the outer two stay put', 'v', 'centre'],
    ['Equal gaps across', 'the same space between each', 'h', 'gap'], ['Equal gaps down', 'the same space between each', 'v', 'gap']];

  /** A drop-down under a button. */
  function popup(anchor: HTMLElement, items: ([string, string, () => void, boolean?] | null)[]) {
    const was = root.querySelector('.bn-menu'); was?.remove();
    if (was && (was as HTMLElement).dataset.for === anchor.id) return;
    const m = el('div', { class: 'bn-menu', 'data-for': anchor.id });
    for (const it of items) {
      if (!it) { m.append(el('hr')); continue; }
      const [label, key, fn, off] = it;
      m.append(el('button', { disabled: !!off, onclick: () => { m.remove(); fn(); } }, el('span', {}, label), el('kbd', {}, key)));
    }
    const r = anchor.getBoundingClientRect(), rr = root.getBoundingClientRect();
    m.style.left = `${r.left - rr.left}px`; m.style.top = `${r.bottom - rr.top + 4}px`;
    root.append(m);
    const close = (ev: Event) => { if (m.contains(ev.target as Node) || anchor.contains(ev.target as Node)) return; m.remove(); window.removeEventListener('pointerdown', close, true); };
    window.addEventListener('pointerdown', close, true);
  }

  /** The row under the bar: follows the tool and what is selected. */
  const HINTS: Record<Tool, string> = {
    select: 'Click something to select it; drag a box round several; Shift-click for more. Drag to move, a corner to resize, the round handle to turn.',
    rect: 'Rectangle: drag corner to corner. Shift keeps it square.', ellipse: 'Circle: drag corner to corner. Shift keeps it round.',
    polygon: 'Polygon: drag out its size; set the sides on the right.', line: 'Pen: click for each corner. Click the first point to close the shape, or press Return to leave it open.',
    text: 'Text: click where it goes, then type on the right.', zoom: 'Zoom: click to zoom in, Option-click to zoom out, drag a box to zoom to it.',
  };
  function renderCtx() {
    const host = $('#bn-ctx');
    // typing in one of its number boxes: leave the row alone (rebuilding would throw the cursor out), just refresh the numbers
    if (document.activeElement instanceof HTMLInputElement && host.contains(document.activeElement)) { liveFields(); return; }
    host.replaceChildren();
    const s = selected();
    if (!s.length || tool !== 'select') { host.append(el('span', { class: 'ds-ctx-hint' }, HINTS[tool])); return; }
    const g = geom(s), set = setters(s), us = unitsOf(s);
    const numBox = (label: string, f: string, value: string, tip: string) => {
      const inp = el('input', { class: 'ds-ctx-num', value, inputmode: 'decimal', 'data-f': f, title: tip }) as HTMLInputElement;
      inp.addEventListener('change', () => { const v = parseFloat(inp.value.replace(',', '.')); if (isFinite(v)) set[f](v); else liveFields(); });
      inp.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') inp.blur(); });
      return el('label', { class: 'bn-cnum' }, el('span', {}, label), inp);
    };
    const where = "counted from the engraver's zero corner, at the dot picked on the left";
    host.append(refGrid(), numBox('X', 'x', show(g.x), `X, ${where}`), numBox('Y', 'y', show(g.y), `Y, ${where}`), numBox('W', 'w', show(g.w), 'Width'), numBox('H', 'h', show(g.h), 'Height'));
    if (s.length === 1) host.append(numBox('∠', 'rot', `${+s[0].rot.toFixed(2)}`, 'Turned, in degrees clockwise'));
    host.append(el('span', { class: 'ds-ctx-hint' }, units), el('i', { class: 'bn-sep' }), el('div', { class: 'bn-igroup' }, ...alignBtns(s)));
    const sg = alignSeg(s); host.append(sg || el('span', { class: 'ds-ctx-hint' }, 'to the bed'));
    host.append(el('i', { class: 'bn-sep' }), el('div', { class: 'bn-igroup' },
      iconBtn(ICONS.disth, 'Space the centres evenly across (3 or more; a group counts as one)', () => edit(() => distribute(s, 'h', 'centre')), us.length < 3),
      iconBtn(ICONS.distv, 'Space the centres evenly up and down (3 or more; a group counts as one)', () => edit(() => distribute(s, 'v', 'centre')), us.length < 3)));
    const more = el('button', { class: 'btn sm ghost bn-mbtn', id: 'bn-mdist', title: 'More ways to space things out; a set distance is in Properties', disabled: us.length < 3,
      onclick: () => popup(more, DISTS.map(([label, note, dir, by]) => [label, note, () => edit(() => distribute(s, dir, by))])) }, 'Distribute ▾');
    host.append(more);
    if (us.length > 1 || s.some((o) => o.group)) host.append(el('i', { class: 'bn-sep' }),
      el('button', { class: 'btn sm ghost', title: 'Group (⌘G): they are picked, moved and lined up as one', disabled: us.length < 2, onclick: group }, 'Group'),
      el('button', { class: 'btn sm ghost', title: 'Ungroup (⇧⌘G)', disabled: !s.some((o) => o.group), onclick: ungroup }, 'Ungroup'));
  }
  /** While dragging: keep the numbers in step without rebuilding the panel. */
  function liveFields() {
    const s = selected(); if (!s.length) return;
    const set = (f: string, v: string) => root.querySelectorAll<HTMLInputElement>(`input[data-f="${f}"]`).forEach((i) => { if (document.activeElement !== i) i.value = v; });
    const g = geom(s);
    set('x', show(g.x)); set('y', show(g.y)); set('w', show(g.w)); set('h', show(g.h)); if (s.length === 1) set('rot', `${+s[0].rot.toFixed(2)}`);
  }
  /** Where the selection is (its reference dot, counted from the engraver's zero corner) and its size. */
  function geom(s: Obj[]) {
    const b = boxOf(s)!, m = toMachine(eng.bed, refPoint(b, ref)), one = s.length === 1;
    return { x: m[0], y: m[1], w: one ? s[0].w : b[2] - b[0], h: one ? s[0].h : b[3] - b[1] };
  }
  function moveTo(s: Obj[], mx: number | null, my: number | null) {
    const g = geom(s), want = toMachine(eng.bed, [mx ?? g.x, my ?? g.y]), now = toMachine(eng.bed, [g.x, g.y]);
    for (const o of s) { o.x += want[0] - now[0]; o.y += want[1] - now[1]; }
  }
  /** A typed size: the reference dot stays where it is. */
  function resizeTo(s: Obj[], w: number | null, hh: number | null) {
    const a = refPoint(boxOf(s)!, ref);
    resizeRaw(s, w, hh);
    const b = refPoint(boxOf(s)!, ref);
    for (const o of s) { o.x += a[0] - b[0]; o.y += a[1] - b[1]; }
  }
  function resizeRaw(s: Obj[], w: number | null, hh: number | null) {
    if (s.length === 1) {
      const o = s[0], keep = o.lock || o.kind === 'text';
      if (w != null) { const k = w / o.w; o.w = w; if (keep) o.h *= k; }
      if (hh != null) { const k = hh / o.h; o.h = hh; if (keep) o.w *= k; }
      if (o.kind === 'text') setText(o);
      return;
    }
    const b = boxOf(s)!, cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2, k = w != null ? w / (b[2] - b[0]) : hh! / (b[3] - b[1]);
    for (const o of s) { o.x = cx + (o.x - cx) * k; o.y = cy + (o.y - cy) * k; o.w *= k; o.h *= k; if (o.kind === 'text') setText(o); }
  }
  /** Line up: several things to each other (a group moves as one), or to the bed; one thing always to the bed. */
  function align(s: Obj[], how: string) {
    const us = unitsOf(s), toBed = us.length < 2 || alignTo === 'bed';
    const b = toBed ? [0, 0, eng.bed.width, eng.bed.height] : boxOf(s)!;
    for (const u of us) {
      const ob = boxOf(u)!;
      const dx = how === 'left' ? b[0] - ob[0] : how === 'right' ? b[2] - ob[2] : how === 'hcenter' ? (b[0] + b[2]) / 2 - (ob[0] + ob[2]) / 2 : 0;
      const dy = how === 'top' ? b[1] - ob[1] : how === 'bottom' ? b[3] - ob[3] : how === 'vmiddle' ? (b[1] + b[3]) / 2 - (ob[1] + ob[3]) / 2 : 0;
      for (const o of u) { o.x += dx; o.y += dy; }
    }
  }
  function distribute(s: Obj[], dir: 'h' | 'v', by: 'centre' | 'gap', step?: number) {
    const us = unitsOf(s), k = dir === 'h' ? 0 : 1;
    const d = spread(us.map((u) => { const b = boxOf(u)!; return [b[k], b[k + 2]] as [number, number]; }), by, step);
    us.forEach((u, i) => u.forEach((o) => { if (k) o.y += d[i]; else o.x += d[i]; }));
  }

  function layerFields(l: Layer, host: HTMLElement) {
    if (l.guide) { host.append(el('p', { class: 'ds-note' }, 'The Guide layer is never engraved. Use it for frames, the edge of the material and other marks that help you place things.')); return; }
    const set = (fn: () => void) => edit(fn);
    host.append(el('div', { class: 'ds-field' }, el('span', {}, 'Burn as'), seg<Mode>([['line', 'Line'], ['fill', 'Fill'], ['image', 'Picture']], l.mode, (v) => set(() => { l.mode = v; if (v !== 'line' && l.speed < 1000) l.speed = 3000; if (v === 'line' && l.speed > 2000) l.speed = 600; }))));
    host.append(el('p', { class: 'ds-note' }, l.mode === 'line' ? 'The laser follows the outlines.' : l.mode === 'fill' ? 'Shapes and text are filled in solid, scanned side to side.' : 'Pictures are scanned side to side; their greys become dots, shades or plain black and white.'));
    host.append(field('Power', `${+l.power.toFixed(1)}`, '%', (v) => set(() => { l.power = Math.max(0, Math.min(100, v)); }), "Percent of the engraver's top power"));
    host.append(field('Speed', `${+l.speed.toFixed(0)}`, 'mm/min', (v) => set(() => { l.speed = Math.max(10, Math.min(60000, v)); }), `How fast the head moves while burning (this engraver's top speed is ${num(eng.bed.maxFeed)} mm/min)`));
    host.append(field('Passes', `${l.passes}`, '×', (v) => set(() => { l.passes = Math.max(1, Math.min(50, Math.round(v))); }), 'How many times it goes over the same work'));
    if (l.mode !== 'line') host.append(field('Line spacing', `${+l.interval.toFixed(3)}`, 'mm', (v) => set(() => { l.interval = Math.max(0.03, Math.min(5, v)); }), 'The gap between scan lines. Smaller is finer and slower; about the width of the laser dot is usual (0.08 to 0.1 mm)'));
    if (l.mode === 'image') host.append(el('div', { class: 'ds-field' }, el('span', {}, 'Greys as'), seg<Shade>([['dots', 'Dots'], ['gray', 'Shades'], ['threshold', 'B/W']], l.shade, (v) => set(() => { l.shade = v; }))));
  }

  function renderProps() {
    const s = selected();
    if (!s.length) {
      const b = eng.bed;
      panel.append(el('div', { class: 'ds-h' }, 'Nothing selected'),
        el('p', { class: 'ds-note' }, 'Draw with the tools on the left, or bring in a picture or drawing with Import. Click something to see and change where it is, how big, and how it is burnt.'),
        el('div', { class: 'ds-h' }, 'Bed'),
        el('p', { class: 'ds-note' }, `${b.name}: ${show(b.width)} × ${show(b.height)} ${units}, zero at the ${b.origin.replace('-', ' ')} corner. Change these in the Machine tab.`));
      const bad = fits(flat(), b);
      if (bad) panel.append(el('p', { class: 'ds-note ds-warn' }, bad));
      return;
    }
    const one = s.length === 1 ? s[0] : null, g = geom(s);
    const kinds: Record<string, string> = { rect: 'Rectangle', ellipse: 'Circle', polygon: 'Polygon', path: 'Line', svg: 'Drawing', text: 'Text', image: 'Picture', template: 'Template' };
    const us = unitsOf(s), set = setters(s);
    panel.append(el('div', { class: 'ds-h' }, one ? `${kinds[one.kind]}${one.name ? `: ${one.name}` : ''}` : us.length === 1 ? `Group of ${s.length} objects` : `${s.length} objects${s.some((o) => o.group) ? ` (${us.length} with groups as one)` : ''}`));
    if (one && isTpl(one)) {
      const t = tpls[one.tpl!];
      panel.append(el('p', { class: `ds-note${t ? '' : ' ds-warn'}` }, t ? 'A linked copy. Change the template and every copy of it follows, on every design.' : `The template "${one.tpl}" is not in the library any more, so this copy is empty.`),
        el('div', { class: 'ds-btnrow' },
          el('button', { class: 'btn sm', disabled: !t, title: 'Open the template to change it (or double-click the copy)', onclick: () => editTemplate(one.tpl!) }, 'Edit the template'),
          el('button', { class: 'btn sm ghost', disabled: !t, title: 'Turn this copy into ordinary objects that no longer follow the template', onclick: () => unlink([one]) }, 'Unlink this copy')));
    } else if (s.some(isTpl)) {
      panel.append(el('div', { class: 'ds-btnrow' }, el('button', { class: 'btn sm ghost', title: 'Turn the picked template copies into ordinary objects that no longer follow their templates', onclick: () => unlink(s.filter(isTpl)) }, 'Unlink the template copies')));
    }
    panel.append(el('div', { class: 'ds-field bn-reffield', title: 'Which point of the selection X and Y are measured at' }, el('span', {}, 'Measure at'), refGrid()));
    const at = "counted from the engraver's zero corner, at the dot picked above";
    panel.append(field('X', show(g.x), units, set.x, `X, ${at}`, 'x'), field('Y', show(g.y), units, set.y, `Y, ${at}`, 'y'),
      field('Width', show(g.w), units, set.w, 'The dot picked above stays put', 'w'), field('Height', show(g.h), units, set.h, 'The dot picked above stays put', 'h'));
    if (one && one.kind !== 'text') {
      const lock = el('input', { type: 'checkbox' }) as HTMLInputElement; lock.checked = !!one.lock;
      lock.addEventListener('change', () => edit(() => { one.lock = lock.checked; }));
      panel.append(el('label', { class: 'bn-check', title: 'Width and height change together' }, lock, 'Keep proportions'));
    }
    if (one) panel.append(field('Turned', `${+one.rot.toFixed(2)}`, '°', set.rot, 'Clockwise', 'rot'));
    else panel.append(field('Turn by', '0', '°', (v) => edit(() => {
      const b = boxOf(s)!, c: P2 = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], cs = Math.cos(v * Math.PI / 180), sn = Math.sin(v * Math.PI / 180);
      for (const o of s) { const rx = o.x - c[0], ry = o.y - c[1]; o.x = c[0] + rx * cs - ry * sn; o.y = c[1] + rx * sn + ry * cs; o.rot = ((o.rot + v) % 360 + 360) % 360; }
    }), 'Turn them all, about their middle, clockwise'));
    panel.append(el('div', { class: 'ds-btnrow' },
      ...[0, 90, 180, 270].map((a) => one ? el('button', { class: 'btn sm ghost', onclick: () => edit(() => { one.rot = a; }) }, `${a}°`) : null)));

    if (one?.kind === 'rect') panel.append(field('Corner radius', show(one.radius || 0), units, (v) => edit(() => { one.radius = Math.max(0, fromL(v)); })));
    if (one?.kind === 'polygon') panel.append(field('Sides', `${one.sides || 6}`, '', (v) => edit(() => { one.sides = Math.max(3, Math.min(60, Math.round(v))); })));
    if (one?.kind === 'text') {
      const ta = el('textarea', { id: 'bn-text', rows: Math.min(6, Math.max(2, (one.text || '').split('\n').length)), spellcheck: 'false' }) as HTMLTextAreaElement;
      ta.value = one.text || '';
      let marked = false;
      ta.addEventListener('input', () => { if (!marked) { mark(); marked = true; } const lines0 = textLayout(one).lines.length, size = textLayout(one).size; one.text = ta.value; const n = one.text.split('\n').length; if (n !== lines0) one.h = size * 1.2 * n; setText(one); changed(false); liveFields(); });
      ta.addEventListener('blur', () => { if (!one.text?.trim()) { design.objs = design.objs.filter((o) => o !== one); sel.delete(one.id); changed(); } });
      panel.append(el('div', { class: 'ds-h' }, 'Text'), ta);
      const font = el('select', {}) as HTMLSelectElement;
      for (const f of FONTS) { const o = el('option', { value: f }, f) as HTMLOptionElement; o.selected = f === (one.font || 'Arial'); o.style.fontFamily = f; font.append(o); }
      font.addEventListener('change', () => edit(() => { one.font = font.value; setText(one); }));
      panel.append(el('label', { class: 'ds-field' }, el('span', {}, 'Font'), font));
      panel.append(field('Letter height', show(textLayout(one).size), units, (v) => v > 0 && edit(() => { one.h = fromL(v) * 1.2 * textLayout(one).lines.length; setText(one); }), 'The size of the type (about the height of a capital with its tail room)'));
      panel.append(el('div', { class: 'ds-field' }, el('span', {}, 'Style'), el('div', { class: 'ds-seg' },
        el('button', { class: one.bold ? 'active' : '', style: 'font-weight:700', onclick: () => edit(() => { one.bold = !one.bold; setText(one); }) }, 'B'),
        el('button', { class: one.italic ? 'active' : '', style: 'font-style:italic', onclick: () => edit(() => { one.italic = !one.italic; setText(one); }) }, 'I'))));
      panel.append(el('div', { class: 'ds-field' }, el('span', {}, 'Lines'), seg<'left' | 'center' | 'right'>([['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], one.align || 'center', (v) => edit(() => { one.align = v; }))));
    }
    panel.append(el('div', { class: 'ds-h' }, 'Line up'));
    panel.append(el('div', { class: 'ds-btnrow' }, ...alignBtns(s)));
    const sg = alignSeg(s);
    panel.append(sg ? el('div', { class: 'ds-btnrow' }, sg) : el('p', { class: 'ds-note' }, 'One thing is lined up to the bed. Select two or more to line them up to each other.'));
    if (us.length > 1) {
      panel.append(el('div', { class: 'ds-h' }, 'Space out'));
      const list = el('div', { class: 'ds-list' });
      for (const [label, note, dir, by] of DISTS) list.append(el('button', { disabled: us.length < 3, title: us.length < 3 ? 'Needs three or more' : note, onclick: () => edit(() => distribute(s, dir, by)) }, `${label} (${note})`));
      panel.append(list);
      // a set distance: works with two or more, starting from the left-most / top-most one
      let how: 'gap' | 'centre' = distBy;
      const dist = el('input', { value: show(distStep), inputmode: 'decimal' }) as HTMLInputElement;
      const read = () => { const v = parseFloat(dist.value.replace(',', '.')); if (isFinite(v)) distStep = fromL(v); return distStep; };
      panel.append(el('div', { class: 'ds-field' }, el('span', {}, 'A set distance'), seg<'gap' | 'centre'>([['gap', 'gaps'], ['centre', 'centres']], how, (v) => { read(); distBy = v; renderPanel(); })));
      panel.append(el('label', { class: 'ds-field', title: how === 'gap' ? 'The space left between each' : 'From the middle of one to the middle of the next' }, el('span', {}, how === 'gap' ? 'Gap between' : 'Centre to centre'), dist, el('i', {}, units)));
      panel.append(el('div', { class: 'ds-btnrow' },
        el('button', { class: 'btn sm ghost', title: 'Starting from the left-most one', onclick: () => { const v = read(); edit(() => distribute(s, 'h', how, v)); } }, 'Across'),
        el('button', { class: 'btn sm ghost', title: 'Starting from the top-most one', onclick: () => { const v = read(); edit(() => distribute(s, 'v', how, v)); } }, 'Down')));
      if (s.some((o) => o.group)) panel.append(el('p', { class: 'ds-note' }, 'A group counts as one thing.'));
    }

    // how it is burnt: its colour (layer), and that colour's settings
    if (s.every(isTpl)) panel.append(el('div', { class: 'ds-h' }, 'Burn'), el('p', { class: 'ds-note' }, 'A template carries its own colours and burn settings. Change them in the template.'));
    else {
    panel.append(el('div', { class: 'ds-h' }, 'Burn'));
    const chips = el('div', { class: 'bn-chips' });
    const mine = new Set(s.map((o) => layerOf(design, o).id));
    for (const l of design.layers) {
      const c = el('button', { class: `bn-chip${mine.has(l.id) ? ' active' : ''}`, title: `${l.name}: ${l.mode === 'line' ? 'line' : l.mode === 'fill' ? 'fill' : 'picture'}, ${num(l.power)}% at ${num(l.speed)} mm/min`, onclick: () => edit(() => { for (const o of s) o.layer = l.id; lastLayer = l.id; }) });
      c.style.background = l.color; chips.append(c);
    }
    chips.append(el('button', { class: 'bn-chip bn-chip-new', title: 'A new colour with its own burn settings', onclick: () => edit(() => { const l = newLayer(design.layers.length - 1, s.every((o) => o.kind === 'image') ? 'image' : s.every((o) => o.kind === 'text') ? 'fill' : 'line'); design.layers.push(l); for (const o of s) o.layer = l.id; lastLayer = l.id; }) }, '+'));
    panel.append(chips);
    if (mine.size === 1) {
      const l = design.layers.find((x) => x.id === [...mine][0])!;
      const others = design.objs.filter((o) => layerOf(design, o).id === l.id && !sel.has(o.id)).length;
      panel.append(el('p', { class: 'ds-note' }, `${l.name}${others ? `: shared with ${others} other object${others === 1 ? '' : 's'}; changing it changes them too.` : '.'}`));
      const box2 = el('div', {}); layerFields(l, box2); panel.append(box2);
      if (s.some((o) => o.kind === 'text') && l.mode === 'line') panel.append(el('p', { class: 'ds-note ds-warn' }, 'Text is always filled in for now; outline-only lettering is not built yet.'));
      if (s.some((o) => o.kind === 'image') && l.mode !== 'image') panel.append(el('p', { class: 'ds-note ds-warn' }, 'A picture in this colour is scanned as dots.'));
    } else panel.append(el('p', { class: 'ds-note' }, 'These are in different colours. Pick one colour to give them the same burn settings.'));
    }

    panel.append(el('div', { class: 'ds-h' }, 'Arrange'));
    panel.append(el('div', { class: 'ds-btnrow' },
      el('button', { class: 'btn sm ghost', title: '⌘G: picked, moved and lined up as one', disabled: us.length < 2, onclick: group }, 'Group'),
      el('button', { class: 'btn sm ghost', title: '⇧⌘G', disabled: !s.some((o) => o.group), onclick: ungroup }, 'Ungroup')));
    panel.append(el('div', { class: 'ds-btnrow' },
      el('button', { class: 'btn sm ghost', title: 'Burnt, and drawn, after everything else in its colour', onclick: () => edit(() => { design.objs = [...design.objs.filter((o) => !sel.has(o.id)), ...s]; }) }, 'To front'),
      el('button', { class: 'btn sm ghost', onclick: () => edit(() => { design.objs = [...s, ...design.objs.filter((o) => !sel.has(o.id))]; }) }, 'To back'),
      el('button', { class: 'btn sm ghost', title: '⌘D', onclick: () => paste(s, 5) }, 'Duplicate'),
      el('button', { class: 'btn sm ghost', title: '⌫', onclick: del }, 'Delete')));
    panel.append(el('div', { class: 'ds-btnrow' },
      el('button', { class: 'btn sm ghost', title: "Put its middle on the middle of the bed", onclick: () => edit(() => { const b = boxOf(s)!, dx = eng.bed.width / 2 - (b[0] + b[2]) / 2, dy = eng.bed.height / 2 - (b[1] + b[3]) / 2; for (const o of s) { o.x += dx; o.y += dy; } }) }, 'Centre on bed')));
  }

  function renderLayers() {
    panel.append(el('div', { class: 'ds-h' }, 'Layers'), el('p', { class: 'ds-note' }, 'Each colour has its own burn settings. They run from the top down; click one to change it. Untick one to leave it out of the burn. The Guide layer is never engraved.'));
    design.layers.forEach((l, i) => {
      const count = design.objs.filter((o) => layerOf(design, o).id === l.id).length;
      const on = el('input', { type: 'checkbox', title: 'Burn this colour, or leave it out of the job' }) as HTMLInputElement; on.checked = l.on;
      on.addEventListener('change', () => edit(() => { l.on = on.checked; }));
      const chip = el('input', { type: 'color', value: l.color, class: 'bn-color', title: 'Its colour on the sheet' }) as HTMLInputElement;
      chip.addEventListener('change', () => edit(() => { l.color = chip.value; }));
      const name = el('input', { value: l.name, class: 'bn-lname', spellcheck: 'false' }) as HTMLInputElement; name.disabled = !!l.guide;
      name.addEventListener('change', () => edit(() => { l.name = name.value.trim() || l.name; }));
      const open = openLayer === l.id;
      const row = el('div', { class: `bn-layer${open ? ' open' : ''}` },
        el('div', { class: 'bn-lrow' }, l.guide ? el('span', { class: 'bn-gtag', title: 'Shown on the sheet, never engraved' }, '⊘') : on, chip, name,
          el('span', { class: 'bn-lsum', onclick: () => { openLayer = open ? '' : l.id; renderPanel(); } }, l.guide ? `Not engraved · ${count}` : `${l.mode === 'line' ? 'Line' : l.mode === 'fill' ? 'Fill' : 'Picture'} · ${num(l.power)}% · ${count}`),
          el('button', { class: 'ds-ibtn', title: 'Earlier', disabled: i <= 1 || !!l.guide, onclick: () => edit(() => { design.layers.splice(i - 1, 0, design.layers.splice(i, 1)[0]); }) }, '↑'),
          el('button', { class: 'ds-ibtn', title: 'Later', disabled: !!l.guide || i === design.layers.length - 1, onclick: () => edit(() => { design.layers.splice(i + 1, 0, design.layers.splice(i, 1)[0]); }) }, '↓')));
      if (open) {
        const body = el('div', { class: 'bn-lbody' }); layerFields(l, body);
        body.append(el('div', { class: 'ds-btnrow' },
          el('button', { class: 'btn sm ghost', disabled: !count, onclick: () => { sel = new Set(design.objs.filter((o) => layerOf(design, o).id === l.id).map((o) => o.id)); tool = 'select'; draw(); syncBar(); } }, 'Select what is in it'),
          el('button', { class: 'btn sm ghost', disabled: count > 0 || !!l.guide || design.layers.length < 3, title: l.guide ? 'The Guide layer always stays' : count ? 'Only an empty layer can be removed' : '', onclick: () => edit(() => { design.layers = design.layers.filter((x) => x !== l); }) }, 'Remove')));
        row.append(body);
      }
      panel.append(row);
    });
    panel.append(el('div', { class: 'ds-btnrow' }, el('button', { class: 'btn sm', onclick: () => edit(() => { const l = newLayer(design.layers.length - 1); design.layers.push(l); openLayer = l.id; }) }, 'Add a layer')));
  }
  let openLayer = '';
  let distStep = 5, distBy: 'gap' | 'centre' = 'gap';

  function renderPanel() {
    const keep = panel.scrollTop;
    panel.replaceChildren();
    if (tab === 'props') renderProps();
    else if (tab === 'layers') renderLayers();
    else eng.renderMachine(panel, { L, from: fromL, name: units });
    panel.scrollTop = keep;
    syncBar();
  }

  // ------------------------------------------------------------ the job

  async function makeJob() {
    const m = eng.bed;
    // placed templates are read fresh, so a burn always uses each template as it is now
    const gone = await loadTemplates(true);
    if (gone.length) throw new Error(`The template "${gone[0]}" is not in the library any more. Delete its copies from the sheet, or put the template back.`);
    const d = flat();
    const bad = fits(d, m);
    if (bad) throw new Error(bad);
    await loadPictures(d, d.objs);
    const chunks: Chunk[] = [];
    for (const l of d.layers) {
      if (!l.on) continue;
      const mine = d.objs.filter((o) => layerOf(d, o).id === l.id);
      const pics = mine.filter((o) => o.kind === 'image'), texts = mine.filter((o) => o.kind === 'text'), shapes = mine.filter((o) => o.kind !== 'image' && o.kind !== 'text');
      const open = (o: Obj) => localOutlines(o).some((x) => !x.closed);
      if (pics.length) { const r = rasterise(d, pics, l.interval, l.mode === 'image' ? l.shade : 'dots'); if (r) chunks.push({ layer: l, raster: r }); }
      const solid = [...texts, ...(l.mode === 'line' ? [] : shapes.filter((o) => !open(o)))];
      if (solid.length) { const r = rasterise(d, solid, l.interval, 'fill'); if (r) chunks.push({ layer: l, raster: r }); }
      const traced = l.mode === 'line' ? shapes : shapes.filter(open);
      if (traced.length) chunks.push({ layer: l, lines: traced.flatMap(outlines) });
    }
    const job = buildJob(chunks, m, design.name);
    if (!job.lines) throw new Error('There is nothing to burn: the design is empty, or every layer is switched off.');
    estimate = `About ${clock(job.seconds)} on ${m.name}`;
    status();
    return job;
  }
  const working = async <T>(btn: string, fn: () => Promise<T>): Promise<T | null> => {
    const b = $(btn) as HTMLButtonElement, was = b.textContent; b.disabled = true; b.textContent = 'Working…';
    await new Promise((r) => setTimeout(r, 30));
    try { return await fn(); } catch (e) { toast((e as Error).message, 'err'); return null; } finally { b.disabled = false; b.textContent = was; }
  };

  // ------------------------------------------------------------ the library (Designs and Templates, apart from SnorbCAD's)

  const SHELVES: { id: Shelf; name: string; what: string }[] = [
    { id: 'burn', name: 'Designs', what: 'Finished work, to open and burn again' },
    { id: 'burntemplates', name: 'Templates', what: 'Parts to place on a design, as many copies as you like. Change a template and every copy follows' },
  ];
  function modal(cls: string, ...kids: Node[]) {
    const box2 = el('div', { class: `ds-dialog ${cls}` }, ...kids);
    const m = el('div', { class: 'ds-modal' }, box2);
    m.addEventListener('pointerdown', (ev) => { if (ev.target === m) m.remove(); });
    const esc = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { m.remove(); window.removeEventListener('keydown', esc, true); } };
    window.addEventListener('keydown', esc, true);
    root.append(m);
    return m;
  }
  function openDesign(d: Design, from: { name: string; shelf: Shelf } | null) {
    if (editing) { toast('Finish with the template first (Done, above the sheet).', 'err'); return; }
    design = d; savedAs = from; sel = new Set(); undo.length = 0; redo.length = 0; lastLayer = mainLayer(design).id; pen = null;
    changed(); fit(); loadTemplates(true);
  }

  // ------------------------------------------------------------ templates: place, edit, unlink
  /** Put a linked copy of a template in the middle of the bed. */
  async function placeTemplate(name: string) {
    if (editing) { toast('A template can not hold another template.', 'err'); return; }
    const before = snapshot();
    const o: Obj = { id: newId(), kind: 'template', tpl: name, name, x: eng.bed.width / 2, y: eng.bed.height / 2, w: 10, h: 10, rot: 0, layer: mainLayer(design).id };
    design.objs.push(o);
    const gone = await loadTemplates(true);
    if (gone.includes(name)) { design.objs = design.objs.filter((x) => x !== o); toast(`The template "${name}" is empty, so there is nothing to place.`, 'err'); changed(); return; }
    undo.push(before); redo.length = 0;
    sel = new Set([o.id]); tool = 'select'; eng.setView('design');
    changed();
    toast(`Placed "${name}". Copy and paste it for more; double-click one to change the template.`, 'ok');
  }
  /** Open a template in the Template view. The design waits behind it, untouched. */
  async function editTemplate(name: string) {
    if (editing) return;
    let t: Design;
    try { const r = await fetch(tplUrl(name), { cache: 'no-store' }); if (!r.ok) throw new Error(); t = readDesign(await r.json()); }
    catch { toast(`The template "${name}" could not be opened.`, 'err'); return; }
    t.name = name; t.objs = t.objs.filter((o) => o.kind !== 'template');
    const stash = { design, savedAs, undo: undo.splice(0), redo: redo.splice(0), view: { ...view } };
    design = t; savedAs = { name, shelf: 'burntemplates' }; sel = new Set(); lastLayer = mainLayer(design).id; pen = null; tool = 'select';
    editing = { name, before: snapshot(), stash };
    eng.setView('design'); syncView(); changed(); fit();
  }
  /** Leave the Template view: the template is saved if it changed, and every copy on the sheet follows. */
  async function leaveTemplate(): Promise<boolean> {
    if (!editing) return true;
    const e = editing, was = snapshot() !== e.before;
    if (was) {
      const st = await put(e.name, 'burntemplates', true).catch(() => 0);
      if (st !== 200) { toast('The template could not be saved, so it is still open.', 'err'); return false; }
    }
    editing = null;
    design = e.stash.design; savedAs = e.stash.savedAs; undo.length = 0; undo.push(...e.stash.undo); redo.length = 0; redo.push(...e.stash.redo);
    sel = new Set(); lastLayer = mainLayer(design).id; pen = null; tool = 'select'; Object.assign(view, e.stash.view);
    syncView();
    await loadTemplates(true);
    const n = design.objs.filter((o) => o.tpl === e.name).length;
    if (was) toast(`Template "${e.name}" saved.${n ? ` ${n === 1 ? 'Its copy' : `All ${n} copies`} on this sheet ${n === 1 ? 'follows' : 'follow'}.` : ''}`, 'ok');
    changed();
    return true;
  }
  /** The Template button: the picked copy's template, or a list to choose from. */
  async function chooseTemplate(anchor: HTMLElement) {
    const one = selected().length === 1 && isTpl(selected()[0]) ? selected()[0] : null;
    if (one) { editTemplate(one.tpl!); return; }
    let names: string[] = [];
    try { const r = await fetch('/studio-api/burntemplates', { cache: 'no-store' }); names = ((await r.json()).burntemplates || []).map((x: { name: string }) => x.name); } catch { /* none */ }
    if (!names.length) { toast('No templates yet. Draw one in Design, then File > Save as… and pick Templates.', 'err'); return; }
    const used = new Set(templatesIn(design));
    names.sort((a, b) => Number(used.has(b)) - Number(used.has(a)) || a.localeCompare(b));
    popup(anchor, names.map((n) => [n, used.has(n) ? 'on this sheet' : '', () => { editTemplate(n); }] as [string, string, () => void]));
  }
  /** Turn placed copies into ordinary objects, frozen as they are now. */
  function unlink(list: Obj[]) {
    edit(() => {
      for (const o of list) {
        const t = tpls[o.tpl!];
        if (!t) continue;
        const key = `free.${o.tpl}`, gid = newId('g');
        const objs = instanceObjs(o, t, key).map((c) => ({ ...c, id: newId(), group: gid }));
        for (const l of t.layers) { const id = `${key}~${l.id}`; if (!l.guide && !design.layers.some((x) => x.id === id)) design.layers.push({ ...l, id, name: `${o.tpl}: ${l.name}` }); }
        for (const [k, v] of Object.entries(t.assets)) design.assets[`${key}~${k}`] = v;
        design.objs.splice(design.objs.indexOf(o), 1, ...objs);
        sel.delete(o.id); for (const c of objs) sel.add(c.id);
      }
    });
  }
  async function openLibrary(start: Shelf = 'burn') {
    let shelf: Shelf = start;
    const body = el('div', { class: 'ds-lib-body' });
    const tabs = el('div', { class: 'ds-seg ds-lib-tabs' });
    const note = el('p', { class: 'ds-note' });
    const m = modal('ds-lib', el('h3', {}, 'SnorbBurn library'), tabs, note, body,
      el('div', { class: 'ds-dialog-foot' }, el('button', { class: 'btn sm ghost', onclick: () => { m.remove(); ($('#bn-file') as HTMLInputElement).click(); } }, 'Open a file from this computer…'), el('span', { class: 'spacer' }), el('button', { class: 'btn', onclick: () => m.remove() }, 'Close')));
    const fill = async () => {
      tabs.replaceChildren(...SHELVES.map((s) => el('button', { class: s.id === shelf ? 'active' : '', onclick: () => { shelf = s.id; fill(); } }, s.name)));
      note.textContent = SHELVES.find((s) => s.id === shelf)!.what + '.';
      body.replaceChildren(el('p', { class: 'ds-note' }, 'Looking…'));
      let items: { name: string; modified: number; thumb?: string }[] = [];
      try { const r = await fetch(`/studio-api/${shelf}`, { cache: 'no-store' }); items = (await r.json())[shelf] || []; }
      catch { body.replaceChildren(el('p', { class: 'ds-note ds-err' }, 'The library did not answer.')); return; }
      if (!items.length) { body.replaceChildren(el('p', { class: 'ds-note' }, shelf === 'burn' ? 'No designs saved yet. Use Save… to keep one here.' : 'No templates yet. Draw one, then use Save as… and pick Templates.')); return; }
      const tiles = el('div', { class: 'ds-tiles' });
      for (const it of items) {
        const pic = el('div', { class: 'ds-tile-pic' }, it.thumb ? el('img', { src: it.thumb, alt: '' }) : el('i', { class: 'ds-tile-none' }, 'no picture'));
        const main = el('button', { class: 'ds-tile-main', onclick: async () => {
          if (shelf === 'burntemplates') { m.remove(); placeTemplate(it.name); return; }
          try {
            const r = await fetch(`/studio-api/${shelf}/${encodeURIComponent(it.name)}.json`, { cache: 'no-store' });
            if (!r.ok) throw new Error('it could not be opened');
            const d = readDesign(await r.json());
            d.name = it.name; openDesign(d, { name: it.name, shelf });
            m.remove();
          } catch (e) { toast(`${it.name}: ${(e as Error).message}`, 'err'); }
        } }, pic, el('b', {}, it.name), el('span', {}, new Date(it.modified * 1000).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })));
        const delBtn = el('button', { class: 'ds-tile-del', title: 'Delete (click twice)', onclick: async () => {
          if (!delBtn.classList.contains('armed')) { delBtn.classList.add('armed'); delBtn.textContent = 'Delete?'; setTimeout(() => { delBtn.classList.remove('armed'); delBtn.textContent = '✕'; }, 3000); return; }
          await fetch(`/studio-api/${shelf}/${encodeURIComponent(it.name)}.json`, { method: 'DELETE' });
          if (shelf === 'burntemplates') { delete tpls[it.name]; loadTemplates(true); }
          if (savedAs && savedAs.name === it.name && savedAs.shelf === shelf) savedAs = null;
          fill();
        } }, '✕');
        if (shelf === 'burntemplates') main.title = 'Place a copy on the sheet';
        const extra = shelf === 'burntemplates' ? [el('button', { class: 'ds-tile-edit', title: 'Open the template to change it', onclick: () => { m.remove(); editTemplate(it.name); } }, 'Edit')] : [];
        tiles.append(el('div', { class: 'ds-tile' }, main, ...extra, delBtn));
      }
      body.replaceChildren(tiles);
    };
    fill();
  }
  async function put(name: string, shelf: Shelf, replace: boolean): Promise<number> {
    design.name = name; design.bed = bed();
    await loadPictures(design, design.objs);
    const used = new Set(design.objs.map((o) => o.asset).filter(Boolean) as string[]);
    const body = JSON.stringify({ ...design, assets: Object.fromEntries(Object.entries(design.assets).filter(([k]) => used.has(k))), thumb: thumbnail(flat()) });
    const r = await fetch(`/studio-api/${shelf}/${encodeURIComponent(name)}.json${replace ? '?replace=1' : ''}`, { method: 'PUT', body, headers: { 'Content-Type': 'application/json' } });
    return r.status;
  }
  async function save(ask: boolean) {
    if (!ask && savedAs) {
      const st = await put(savedAs.name, savedAs.shelf, true).catch(() => 0);
      toast(st === 200 ? `Saved "${savedAs.name}".` : 'It could not be saved.', st === 200 ? 'ok' : 'err'); syncBar(); return;
    }
    let shelf: Shelf = savedAs?.shelf || 'burn';
    const name = el('input', { class: 'ds-save-name', value: design.name, spellcheck: 'false' }) as HTMLInputElement;
    const where = el('div', { class: 'ds-save-where' });
    const note = el('p', { class: 'ds-note' });
    const paint = () => where.replaceChildren(...SHELVES.map((s) => el('button', { class: `ds-save-opt${s.id === shelf ? ' active' : ''}`, onclick: () => { shelf = s.id; paint(); } }, el('span', {}, el('b', {}, s.name), el('i', {}, s.what)))),
      el('button', { class: 'ds-save-opt', onclick: () => { download(`${name.value.trim() || 'design'}.snorbburn`, JSON.stringify({ ...design, name: name.value.trim() || design.name }), 'application/json'); m.remove(); } }, el('span', {}, el('b', {}, 'A file on this computer'), el('i', {}, 'A .snorbburn file to keep or pass on; open it again with Import'))));
    const go = async (replace: boolean) => {
      const n = name.value.trim().replace(/[\\/:*?"<>|]+/g, ' ').trim();
      if (!n) { note.textContent = 'Give it a name.'; return; }
      if (shelf === 'burntemplates' && design.objs.some(isTpl)) { note.textContent = 'A template can not hold placed templates. Unlink those copies first (Properties), then save.'; return; }
      const st = await put(n, shelf, replace).catch(() => 0);
      if (st === 409) {
        note.replaceChildren(`There is already one called "${n}" on that shelf. `, el('button', { class: 'btn sm', onclick: () => go(true) }, 'Replace it'));
        return;
      }
      if (st !== 200) { note.textContent = 'It could not be saved.'; return; }
      if (shelf === 'burntemplates') delete tpls[n];
      savedAs = { name: n, shelf }; toast(`Saved "${n}" in ${SHELVES.find((s) => s.id === shelf)!.name}.`, 'ok'); m.remove(); changed();
    };
    const m = modal('', el('h3', {}, 'Save as a design or a template'), el('label', { class: 'ds-field ds-text' }, el('span', {}, 'Name'), name), where, note,
      el('div', { class: 'ds-dialog-foot' }, el('button', { class: 'btn', onclick: () => m.remove() }, 'Cancel'), el('button', { class: 'btn primary', onclick: () => go(false) }, 'Save')));
    paint(); name.focus(); name.select();
    name.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') go(false); });
  }
  function download(name: string, text: string, type: string) {
    const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }) as HTMLAnchorElement;
    document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ------------------------------------------------------------ the bar

  $('#bn-name').addEventListener('change', () => { mark(); design.name = ($('#bn-name') as HTMLInputElement).value.trim() || 'Untitled'; changed(); });
  $('#bn-undo').onclick = doUndo; $('#bn-redo').onclick = doRedo;
  const newDoc = () => { if (design.objs.length && !confirm('Start a new design? Anything not saved in the library is lost.')) return; openDesign(newDesign(), null); };
  const pickFile = () => ($('#bn-file') as HTMLInputElement).click();
  const exportGcode = () => working('#bn-mfile', async () => { const j = await makeJob(); download(`${design.name}.gcode`, j.gcode, 'text/plain'); toast(`Saved ${design.name}.gcode: ${j.lines} moves, about ${clock(j.seconds)}.`, 'ok'); });
  $('#bn-mfile').onclick = () => popup($('#bn-mfile'), [
    ['New', '', newDoc], ['Open from the library…', '', () => openLibrary()], ['Place a template…', '', () => openLibrary('burntemplates')], ['Import a picture or drawing…', 'JPG PNG SVG DXF', pickFile], null,
    ['Save', '⌘S', () => save(false)], ['Save as…', '', () => save(true)], null, ['Export G-code', '', exportGcode]]);
  $('#bn-mobj').onclick = () => {
    const s = selected(), none = !s.length;
    popup($('#bn-mobj'), [
      ['Group', '⌘G', group, unitsOf(s).length < 2], ['Ungroup', '⇧⌘G', ungroup, !s.some((o) => o.group)], null,
      ['Bring to front', '', toFront, none], ['Send to back', '', toBack, none], null,
      ['Centre on the bed', '', () => edit(() => { const b = boxOf(s)!, dx = eng.bed.width / 2 - (b[0] + b[2]) / 2, dy = eng.bed.height / 2 - (b[1] + b[3]) / 2; for (const o of s) { o.x += dx; o.y += dy; } }), none]]);
  };
  $('#bn-medit').onclick = () => {
    const none = !selected().length;
    popup($('#bn-medit'), [
      ['Undo', '⌘Z', doUndo, !undo.length], ['Redo', '⇧⌘Z', doRedo, !redo.length], null,
      ['Cut', '⌘X', () => { clip = clone(selected()); del(); }, none], ['Copy', '⌘C', () => { clip = clone(selected()); }, none],
      ['Paste', '⌘V', () => paste(clip, 5), !clip.length], ['Duplicate', '⌘D', () => paste(selected(), 5), none], ['Delete', '⌫', del, none], null,
      ['Select all', '⌘A', selectAll, !design.objs.length]]);
  };
  $('#bn-pic').onclick = pickFile;
  $('#bn-file').addEventListener('change', () => { const i = $('#bn-file') as HTMLInputElement; if (i.files?.length) importFiles(i.files); i.value = ''; });
  $('#bn-est').onclick = () => working('#bn-est', async () => { const j = await makeJob(); toast(`About ${clock(j.seconds)} on ${eng.bed.name}: ${j.lines} moves, ${num(Math.round(j.burnMm))} mm of burning.`, 'ok'); });
  $('#bn-fit').onclick = fit;
  $('#bn-zin').onclick = () => zoomAt([view.x + view.w / 2, view.y + view.h / 2], 1 / 1.4);
  $('#bn-zout').onclick = () => zoomAt([view.x + view.w / 2, view.y + view.h / 2], 1.4);
  $('#bn-zpct').onclick = () => { const w = svg.clientWidth / (96 / IN); zoomAt([view.x + view.w / 2, view.y + view.h / 2], w / view.w); };
  root.querySelectorAll<HTMLElement>('[data-v]').forEach((b) => b.onclick = async () => {
    const v = b.dataset.v as 'design' | 'template' | 'monitor';
    if (v === 'template') { if (editing) eng.setView('design'); else await chooseTemplate(b); syncView(); return; }
    if (v === 'design' && !(await leaveTemplate())) return;
    eng.setView(v); syncView();
  });
  syncView();
  loadTemplates();
  root.querySelectorAll<HTMLElement>('[data-u]').forEach((b) => b.onclick = () => { units = b.dataset.u as 'mm' | 'in'; try { localStorage.setItem('studio.burn.units', units); } catch { /* ignore */ } draw(); renderPanel(); });
  root.querySelectorAll<HTMLElement>('#bn-tool [data-tool]').forEach((b) => b.onclick = () => setTool(b.dataset.tool as Tool));
  root.querySelectorAll<HTMLElement>('#bn-tabs button').forEach((b) => b.onclick = () => { tab = b.dataset.tab as typeof tab; if (tab === 'machine') eng.loadMachine(); renderPanel(); });

  let fitted = false;
  const firstLook = () => { if (!fitted && svg.clientWidth > 0) { fitted = true; fit(); } };
  new ResizeObserver(() => { if (!svg.clientWidth) return; if (!fitted) firstLook(); else draw(); }).observe(svg);
  let bedSeen = '';
  const origChanged = () => { const k = `${eng.bed.width}x${eng.bed.height}x${eng.bed.origin}`; if (k !== bedSeen) { bedSeen = k; if (fitted) fit(); } };
  setInterval(origChanged, 500);
  for (const o of design.objs) picture(design, o.asset, () => draw());
  renderPanel(); eng.renderControls($('#bn-laser')); eng.renderPicker($('#bn-pick')); draw();
  eng.start();
  (window as unknown as Record<string, unknown>).__burn = { get design() { return design; }, eng, makeJob, get sel() { return sel; }, select: (ids: string[]) => { sel = new Set(ids); draw(); renderPanel(); } };
  return { name: () => design.name };
}
