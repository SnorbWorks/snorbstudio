// The drop-down menus under File, Edit, Objects and the rest, in SnorbCAD and SnorbBurn alike.

/** One line: its words, the key that does the same (or a note), what it does, and whether it is greyed out. */
export type MenuItem = [string, string, () => void, boolean?] | null;

/** Open a menu under a button; a second click on the same button closes it. A null item draws a line. */
export function popup(root: HTMLElement, anchor: HTMLElement, items: MenuItem[]) {
  const was = root.querySelector('.bn-menu') as HTMLElement | null;
  was?.remove();
  if (was && was.dataset.for === anchor.id) return;
  const m = document.createElement('div');
  m.className = 'bn-menu';
  m.dataset.for = anchor.id;
  for (const it of items) {
    if (!it) { m.append(document.createElement('hr')); continue; }
    const [label, key, fn, off] = it;
    const b = document.createElement('button');
    b.disabled = !!off;
    const s = document.createElement('span'); s.textContent = label;
    const k = document.createElement('kbd'); k.textContent = key;
    b.append(s, k);
    b.onclick = () => { m.remove(); fn(); };
    m.append(b);
  }
  const r = anchor.getBoundingClientRect(), rr = root.getBoundingClientRect();
  m.style.left = `${r.left - rr.left}px`; m.style.top = `${r.bottom - rr.top + 4}px`;
  root.append(m);
  const done = () => { m.remove(); window.removeEventListener('pointerdown', close, true); window.removeEventListener('keydown', esc, true); };
  const close = (ev: Event) => { if (!m.isConnected) return done(); if (!m.contains(ev.target as Node) && !anchor.contains(ev.target as Node)) done(); };
  const esc = (ev: KeyboardEvent) => { if (!m.isConnected) return done(); if (ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); done(); } };
  window.addEventListener('pointerdown', close, true);
  window.addEventListener('keydown', esc, true);
}
