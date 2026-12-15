// Folders in the libraries (SnorbCAD's parts, models, footprints and components; SnorbBurn's designs and
// templates), on the printer's Pi and on the office copy alike.
// Folders only group names: the server keeps them in a small file beside each library
// (/studio-api/folders/<library>), and nothing on disk moves, so templates, linked copies and plates that
// point at an item by name keep working. Each tile gets a tick box in its top left corner; with some
// ticked, a bar offers Move to, New folder from these, and Delete. Tiles (ticked ones together) and
// folders can be dragged onto a folder, or onto a name in the path above to go back up.

export type Folder = { id: string; name: string; parent: string | null };
type Data = { folders: Folder[]; in: Record<string, string> };
export type LibItem = {
  key: string;              // what the folder file remembers it by: its name in the library
  tile: HTMLElement;        // the tile, already built (a .ds-tile)
  fixed?: boolean;          // built in: can go in a folder, can't be deleted
};
export type ShelfOpts = {
  store: string;            // designs, models, footprints, components, burn, burntemplates
  items: LibItem[];
  what?: [string, string];  // what one and several are called ("part", "parts")
  /** Delete these (already confirmed); the caller then shows the shelf again. */
  onDelete?: (keys: string[]) => Promise<void>;
};

const cache = new Map<string, Data>();
const here = new Map<string, string | null>();   // the folder open on each shelf, this visit

const el = (tag: string, attrs: Record<string, unknown> = {}, ...kids: (Node | string | null | false | undefined)[]) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) (e as any)[k] = v;
    else if (k === 'class') e.className = String(v);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
};
const FOLDER_PIC = '<svg viewBox="0 0 48 40" class="ds-folder-pic"><path d="M3 8a3 3 0 0 1 3-3h12l4 5h20a3 3 0 0 1 3 3v21a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z"/></svg>';

async function load(store: string): Promise<Data> {
  try {
    const r = await fetch(`/studio-api/folders/${store}`, { cache: 'no-store' });
    if (r.ok) { const d = await r.json(); cache.set(store, { folders: d.folders || [], in: d.in || {} }); }
  } catch { /* keep what we had */ }
  if (!cache.has(store)) cache.set(store, { folders: [], in: {} });
  return cache.get(store)!;
}
async function save(store: string, d: Data): Promise<boolean> {
  cache.set(store, d);
  try {
    const r = await fetch(`/studio-api/folders/${store}`, { method: 'PUT', body: JSON.stringify(d), headers: { 'Content-Type': 'application/json' } });
    if (!r.ok) return false;
    const back = await r.json();
    cache.set(store, { folders: back.folders || [], in: back.in || {} });
    return true;
  } catch { return false; }
}
const newId = () => `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The library shelf with folders: returns the element to show (it fills in once the folders are read). */
export function folderShelf(opts: ShelfOpts): HTMLElement {
  const host = el('div', { class: 'ds-fshelf' });
  const [one, many] = opts.what || ['item', 'items'];
  const count = (n: number) => `${n} ${n === 1 ? one : many}`;
  let d: Data = cache.get(opts.store) || { folders: [], in: {} };
  let sel = new Set<string>();
  const folderOf = (key: string) => { const f = d.in[key]; return f && d.folders.some((x) => x.id === f) ? f : null; };
  const kids = (id: string | null) => d.folders.filter((f) => f.parent === id).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const inside = (id: string): number => opts.items.filter((i) => folderOf(i.key) === id).length + kids(id).reduce((n, f) => n + inside(f.id), 0);
  const path = (id: string | null): Folder[] => { const out: Folder[] = []; let f = d.folders.find((x) => x.id === id); while (f) { out.unshift(f); f = d.folders.find((x) => x.id === f!.parent); } return out; };
  const under = (id: string, maybe: string | null): boolean => { for (let p = maybe; p; p = d.folders.find((x) => x.id === p)?.parent ?? null) if (p === id) return true; return false; };
  const cur = () => { const c = here.get(opts.store) ?? null; return c && d.folders.some((f) => f.id === c) ? c : null; };
  const go = (id: string | null) => { here.set(opts.store, id); sel = new Set(); note = ''; render(); };
  let note = '';
  const change = async (fn: (x: Data) => void, said = '') => {
    const next: Data = JSON.parse(JSON.stringify(d));
    fn(next);
    d = next; sel = new Set(); note = said; render();
    if (!await save(opts.store, next)) { note = 'The folders could not be saved: is the Pi (or the office copy) reachable?'; render(); }
    else { d = cache.get(opts.store)!; render(); }
  };
  const move = (items: string[], folders: string[], to: string | null) => change((x) => {
    for (const k of items) { if (to) x.in[k] = to; else delete x.in[k]; }
    for (const id of folders) { const f = x.folders.find((y) => y.id === id); if (f && id !== to && !under(id, to)) f.parent = to; }
  }, `Moved to ${to ? d.folders.find((f) => f.id === to)?.name : 'the top level'}.`);

  // ---- naming a folder: a small box in place, no browser dialogs
  const nameBox = (start: string, done: (name: string | null) => void) => {
    const inp = el('input', { class: 'ds-fname', value: start, spellcheck: 'false', placeholder: 'Folder name' }) as HTMLInputElement;
    let over = false;
    const finish = (ok: boolean) => { if (over) return; over = true; const v = inp.value.trim().slice(0, 80); done(ok && v ? v : null); };
    inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') { e.preventDefault(); finish(false); } };
    inp.onblur = () => finish(true);
    setTimeout(() => { inp.focus(); inp.select(); });
    return inp;
  };
  let naming: { id: string | 'new' | 'from'; } | null = null;

  // ---- dragging: a tile (and the other ticked ones), or a folder, onto a folder or a name in the path.
  // Done with pointer events (not the browser's drag and drop), so it works the same in Safari and Chrome
  // and never meets the pages' own file-drop catchers.
  const dropOn = (target: HTMLElement, to: string | null) => { target.dataset.fdrop = to ?? ''; };
  const draggable = (t: HTMLElement, what: () => { items: string[]; folders: string[]; label: string }) => {
    t.onpointerdown = (e: PointerEvent) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('.ds-tile-chk, .ds-tile-del, .ds-tile-edit, input')) return;
      const x0 = e.clientX, y0 = e.clientY;
      let ghost: HTMLElement | null = null, over: HTMLElement | null = null, got: ReturnType<typeof what> | null = null;
      const at = (ev: PointerEvent) => {
        if (ghost) ghost.style.display = 'none';
        const under = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-fdrop]') || null;
        if (ghost) ghost.style.display = '';
        return under && host.contains(under) && under !== t ? under : null;
      };
      const moveFn = (ev: PointerEvent) => {
        if (!ghost) {
          if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
          got = what();
          ghost = el('div', { class: 'ds-fghost' }, got.label);
          document.body.append(ghost);
          host.classList.add('dragging');
        }
        ghost.style.left = `${ev.clientX + 12}px`; ghost.style.top = `${ev.clientY + 10}px`;
        const u = at(ev);
        if (u !== over) { over?.classList.remove('drop'); over = u; over?.classList.add('drop'); }
      };
      const upFn = (ev: PointerEvent) => {
        window.removeEventListener('pointermove', moveFn, true);
        window.removeEventListener('pointerup', upFn, true);
        if (!ghost) return;
        ghost.remove(); host.classList.remove('dragging'); over?.classList.remove('drop');
        // the click that follows a drag must not open the tile
        // (if the browser sends that click at all: it comes straight after, so the guard only waits a moment)
        const eat = (c: Event) => { c.stopPropagation(); c.preventDefault(); };
        window.addEventListener('click', eat, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', eat, true), 80);
        const u = at(ev);
        if (!u || !got) return;
        const to = u.dataset.fdrop || null;
        move(got.items, got.folders.filter((f) => f !== to), to);
      };
      window.addEventListener('pointermove', moveFn, true);
      window.addEventListener('pointerup', upFn, true);
    };
  };

  // ---- the Move to list: every folder, indented
  let menu: HTMLElement | null = null;
  const closeMenu = () => { menu?.remove(); menu = null; window.removeEventListener('pointerdown', outside, true); };
  const outside = (e: Event) => { if (menu && !menu.contains(e.target as Node) && !(e.target as HTMLElement).closest('.ds-fmove')) closeMenu(); };
  const moveMenu = (anchor: HTMLElement) => {
    if (menu) { closeMenu(); return; }
    const items = [...sel];
    const at = cur();
    menu = el('div', { class: 'bn-menu ds-fmenu' });
    const add = (label: string, to: string | null, depth: number) => menu!.append(el('button', {
      disabled: to === at, style: `padding-left:${10 + depth * 14}px`, onclick: () => { closeMenu(); move(items, [], to); },
    }, el('span', {}, label)));
    add('Top level (no folder)', null, 0);
    const walk = (id: string | null, depth: number) => { for (const f of kids(id)) { add(`📁 ${f.name}`, f.id, depth); walk(f.id, depth + 1); } };
    walk(null, 0);
    if (!d.folders.length) menu.append(el('p', { class: 'ds-note' }, 'No folders yet: use New folder from these.'));
    anchor.parentElement!.append(menu);
    window.addEventListener('pointerdown', outside, true);
  };

  function render() {
    closeMenu();
    const at = cur();
    const shown = opts.items.filter((i) => folderOf(i.key) === at);
    sel = new Set([...sel].filter((k) => shown.some((i) => i.key === k)));

    // the path: Library › Brackets › Small; each one a place to drop things
    const crumbs = el('div', { class: 'ds-fpath' });
    const crumb = (label: string, id: string | null, last: boolean) => {
      const b = el('button', { class: `ds-fcrumb${last ? ' here' : ''}`, onclick: () => go(id), title: last ? '' : 'Open; or drop things here to move them up' }, label);
      if (last) return b;          // the folder you are in takes no drops
      dropOn(b, id);
      return b;
    };
    const p = path(at);
    crumbs.append(crumb('All', null, !p.length));
    p.forEach((f, i) => crumbs.append(el('span', { class: 'ds-fsep' }, '›'), crumb(f.name, f.id, i === p.length - 1)));

    const all = el('input', { type: 'checkbox', title: 'Tick every one here' }) as HTMLInputElement;
    all.checked = shown.length > 0 && sel.size === shown.length;
    all.indeterminate = sel.size > 0 && sel.size < shown.length;
    all.disabled = !shown.length;
    all.onchange = () => { sel = all.checked ? new Set(shown.map((i) => i.key)) : new Set(); render(); };
    const newBtn = naming?.id === 'new'
      ? nameBox('New folder', (name) => { naming = null; if (name) change((x) => { x.folders.push({ id: newId(), name, parent: at }); }, `Folder "${name}" made.`); else render(); })
      : el('button', { class: 'btn sm ghost', onclick: () => { naming = { id: 'new' }; render(); } }, '+ New folder');
    const bar = el('div', { class: 'ds-fbar' }, el('label', { class: 'ds-fall', title: 'Tick every one here' }, all, el('span', {}, 'Tick all')), crumbs, el('span', { class: 'spacer' }), newBtn);

    // with some ticked: what can be done to them all at once
    let batch: HTMLElement | null = null;
    if (sel.size) {
      const items = [...sel];
      const deletable = items.filter((k) => !opts.items.find((i) => i.key === k)?.fixed);
      const moveBtn = el('button', { class: 'btn sm ghost ds-fmove', onclick: () => moveMenu(moveBtn) }, 'Move to ▾');
      const fromBtn = naming?.id === 'from'
        ? nameBox('New folder', (name) => {
          naming = null;
          if (!name) { render(); return; }
          change((x) => { const id = newId(); x.folders.push({ id, name, parent: at }); for (const k of items) x.in[k] = id; }, `Folder "${name}" made with ${count(items.length)} in it.`);
        })
        : el('button', { class: 'btn sm ghost', onclick: () => { naming = { id: 'from' }; render(); } }, 'New folder from these');
      let armed = false;
      const delBtn = opts.onDelete && deletable.length ? el('button', { class: 'btn sm ghost danger', title: deletable.length < items.length ? 'The built-in ones stay' : '', onclick: async () => {
        if (!armed) { armed = true; delBtn!.textContent = `Delete ${count(deletable.length)}? Click again`; delBtn!.classList.add('armed'); setTimeout(() => { if (delBtn!.isConnected) { armed = false; delBtn!.textContent = `Delete ${deletable.length}`; delBtn!.classList.remove('armed'); } }, 4000); return; }
        delBtn!.textContent = 'Deleting…'; (delBtn as HTMLButtonElement).disabled = true;
        await save(opts.store, (() => { const x: Data = JSON.parse(JSON.stringify(d)); for (const k of deletable) delete x.in[k]; return x; })());
        await opts.onDelete!(deletable);
      } }, `Delete ${deletable.length}`) : null;
      batch = el('div', { class: 'ds-fbatch' }, el('b', {}, `${count(items.length)} ticked`), moveBtn, fromBtn, delBtn,
        el('span', { class: 'spacer' }), el('button', { class: 'btn sm ghost', onclick: () => { sel = new Set(); render(); } }, 'Clear'));
    }

    const grid = el('div', { class: 'ds-tiles' });
    // folders first
    for (const f of kids(at)) {
      const n = inside(f.id);
      const main = el('button', { class: 'ds-tile-main ds-folder', onclick: () => go(f.id), title: 'Open the folder' });
      main.innerHTML = `<div class="ds-tile-pic ds-folder-box">${FOLDER_PIC}</div>`;
      if (naming?.id === f.id) main.append(nameBox(f.name, (name) => { naming = null; if (name && name !== f.name) change((x) => { x.folders.find((y) => y.id === f.id)!.name = name; }); else render(); }));
      else main.append(el('b', {}, f.name));
      main.append(el('span', {}, n ? count(n) : 'empty'));
      const ren = el('button', { class: 'ds-tile-edit ds-fren', title: 'Rename the folder', onclick: (e: Event) => { e.stopPropagation(); naming = { id: f.id }; render(); } }, 'Rename');
      let armed = false;
      const del = el('button', { class: 'ds-tile-del', title: 'Remove the folder (click twice). What is in it moves up a level: nothing is deleted.', onclick: (e: Event) => {
        e.stopPropagation();
        if (!armed) { armed = true; del.textContent = 'Remove?'; del.classList.add('armed'); setTimeout(() => { if (del.isConnected) { armed = false; del.textContent = '✕'; del.classList.remove('armed'); } }, 3000); return; }
        change((x) => {
          for (const k of Object.keys(x.in)) if (x.in[k] === f.id) { if (f.parent) x.in[k] = f.parent; else delete x.in[k]; }
          for (const y of x.folders) if (y.parent === f.id) y.parent = f.parent;
          x.folders = x.folders.filter((y) => y.id !== f.id);
        }, `Folder "${f.name}" removed; what was in it moved up a level.`);
      } }, '✕');
      const t = el('div', { class: 'ds-tile ds-ftile' }, main, ren, del);
      if (naming?.id !== f.id) draggable(t, () => ({ items: [], folders: [f.id], label: `📁 ${f.name}` }));
      dropOn(t, f.id);
      grid.append(t);
    }
    // then what is in this folder
    for (const it of shown) {
      const t = it.tile;
      t.classList.add('ds-ftile');
      t.classList.toggle('ticked', sel.has(it.key));
      t.querySelector('.ds-tile-chk')?.remove();
      const box = el('input', { type: 'checkbox', title: 'Tick to move or delete several at once' }) as HTMLInputElement;
      box.checked = sel.has(it.key);
      box.onchange = () => { if (box.checked) sel.add(it.key); else sel.delete(it.key); render(); };
      t.prepend(el('label', { class: 'ds-tile-chk', onclick: (e: Event) => e.stopPropagation() }, box));
      draggable(t, () => { const items = sel.has(it.key) ? [...sel] : [it.key]; return { items, folders: [], label: items.length > 1 ? count(items.length) : it.key.replace(/^builtin:/, '') }; });
      // while some are ticked, a click on a tile ticks it rather than opening it
      if (!(t as any)._fsel) {
        (t as any)._fsel = true;
        t.addEventListener('click', (e) => {
          const s = (t as any)._fstate as { on: () => boolean; flip: () => void } | undefined;
          if (!s || !s.on()) return;
          const tgt = e.target as HTMLElement;
          if (tgt.closest('.ds-tile-chk, .ds-tile-del, .ds-tile-edit')) return;
          e.preventDefault(); e.stopPropagation(); s.flip();
        }, true);
      }
      (t as any)._fstate = { on: () => sel.size > 0, flip: () => { if (sel.has(it.key)) sel.delete(it.key); else sel.add(it.key); render(); } };
      grid.append(t);
    }
    const empty = !shown.length && !kids(at).length
      ? el('p', { class: 'ds-note' }, at ? 'This folder is empty: drag things onto it, or tick them and use Move to.' : 'Nothing here yet.')
      : null;
    host.replaceChildren(bar, ...(batch ? [batch] : []), ...(note ? [el('p', { class: 'ds-note ds-fnote' }, note)] : []), grid, ...(empty ? [empty] : []));
  }

  render();
  load(opts.store).then((x) => {
    d = x;
    render();
  });
  return host;
}
