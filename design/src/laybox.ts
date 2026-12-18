// The selection square on a layer row, as in Illustrator, for SnorbCAD and
// SnorbCAM alike: filled in the layer's colour when something selected is on
// that layer, open otherwise. Drag a filled square onto another layer's row to
// move the selection there; click an open one to select what is on that layer.
// Rows that can take a drop carry data-lay (the layer id); data-nodrop="1"
// marks one that can't. Pointer events, so it works the same in every browser.

export interface LayBoxOpts {
  id: string;                         // this square's layer
  color: string;
  filled: boolean;
  list: HTMLElement;                  // the rows live in here
  drop?: (to: string) => void;        // the selection was dragged onto layer `to`
  click?: () => void;                 // clicked without dragging
  title?: string;
}

export function layBox(o: LayBoxOpts): HTMLElement {
  const b = document.createElement('span');
  b.className = `lay-box${o.filled ? ' filled' : ''}`;
  b.style.setProperty('--lay', o.color);
  b.title = o.title ?? (o.filled
    ? 'Something selected is on this layer. Drag this square onto another layer to move it there.'
    : 'Click to select everything on this layer');
  b.onclick = (e) => e.stopPropagation();
  b.onpointerdown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    b.setPointerCapture(e.pointerId);
    const x0 = e.clientX, y0 = e.clientY;
    let ghost: HTMLElement | null = null, over: HTMLElement | null = null;
    const rowAt = (x: number, y: number) => {
      ghost && (ghost.style.display = 'none');
      const el = document.elementFromPoint(x, y) as HTMLElement | null;
      ghost && (ghost.style.display = '');
      const r = el?.closest<HTMLElement>('[data-lay]');
      return r && o.list.contains(r) && r.dataset.lay !== o.id && r.dataset.nodrop !== '1' ? r : null;
    };
    b.onpointermove = (m) => {
      if (!o.filled || !o.drop) return;
      if (!ghost && Math.hypot(m.clientX - x0, m.clientY - y0) < 3) return;
      if (!ghost) {
        ghost = document.createElement('span');
        ghost.className = 'lay-box filled lay-ghost';
        ghost.style.setProperty('--lay', o.color);
        document.body.appendChild(ghost);
        o.list.classList.add('lay-dragging');
      }
      ghost.style.left = `${m.clientX - 6}px`; ghost.style.top = `${m.clientY - 6}px`;
      const r = rowAt(m.clientX, m.clientY);
      if (r !== over) { over?.classList.remove('lay-drop'); r?.classList.add('lay-drop'); over = r; }
    };
    const end = (ok: boolean) => {
      b.onpointermove = b.onpointerup = b.onpointercancel = null;
      over?.classList.remove('lay-drop');
      o.list.classList.remove('lay-dragging');
      const dragged = !!ghost;
      ghost?.remove();
      if (!ok) return;
      if (dragged) { if (over && o.drop) o.drop(over.dataset.lay!); }
      else o.click?.();
    };
    b.onpointerup = () => end(true);
    b.onpointercancel = () => end(false);
  };
  return b;
}
