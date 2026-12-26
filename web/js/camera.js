// Printer cameras (server/cameras.py): which printer has one, the big camera
// window (Print page > Camera, or a click on the Control page's picture) and
// the live picture on the Control page.  A stream runs only while it is shown.

import { mr, printerList } from './moonraker.js';
import { $, el } from './ui.js';

let cams = null;
/** {id, name} when this printer has a camera picked, else null. */
export async function cameraFor(printerId) {
  const id = String(printerId);
  if (!cams) cams = fetch('/studio-api/cameras', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const got = await cams;
  if (!got?.printers?.[id]?.camera) return null;
  const me = (await printerList()).find((p) => String(p.id) === id);
  return { id, name: me?.name || 'Printer' };
}

const streamUrl = (id) => `/camera/${encodeURIComponent(id)}/stream?t=${Date.now()}`;
const NOT_ANSWERING = 'The camera is not answering. Check it is plugged in, or pick it again on Maintenance > Printer.';

export function openCamera(id, name) {
  const img = el('img', { class: 'cam-img', alt: 'Camera' });
  const note = el('p', { class: 'muted small cam-note' }, 'Connecting to the camera…');
  let box;
  const close = () => { img.src = ''; box.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  box = el('div', { class: 'modal cam-modal', onclick: (e) => { if (e.target === box) close(); } },
    el('div', { class: 'modal-card cam-card' },
      el('div', { class: 'cam-head' },
        el('h3', {}, `${name}: camera`),
        el('a', { class: 'btn sm ghost', href: `/camera/${id}/snapshot`, target: '_blank', title: 'Open a still picture in a new tab' }, 'Snapshot'),
        el('button', { class: 'btn sm', onclick: close }, 'Close')),
      img, note));
  img.onload = () => note.remove();
  img.onerror = () => { note.textContent = NOT_ANSWERING; };
  img.src = streamUrl(id);
  document.addEventListener('keydown', onKey);
  document.body.append(box);
}

/** Control page: the live picture in place of Macros (which moves below the
 *  console). Runs while the Control page is open and the tab is visible. */
export async function initControlCamera(app) {
  const cam = await cameraFor(mr.printerId);
  if (!cam) return false;
  const img = el('img', { class: 'cam-img', alt: 'Camera', title: 'Click for a bigger picture' });
  const note = el('p', { class: 'muted small cam-note' });
  img.onclick = () => openCamera(cam.id, cam.name);
  img.onload = () => { note.textContent = ''; };
  img.onerror = () => { if (img.getAttribute('src')) note.textContent = NOT_ANSWERING; };
  const card = el('div', { class: 'card cam-live' },
    el('div', { class: 'panel-h' }, 'Camera',
      el('button', { class: 'btn sm ghost', onclick: () => openCamera(cam.id, cam.name) }, 'Bigger')),
    img, note);
  let on = false;
  const sync = () => {
    const want = app.page === 'control' && !document.hidden;
    if (want === on) return;
    on = want;
    if (on) { note.textContent = 'Connecting to the camera…'; img.src = streamUrl(cam.id); }
    else img.removeAttribute('src');
  };
  app.onPage(sync);
  document.addEventListener('visibilitychange', sync);
  return { card, sync };
}
