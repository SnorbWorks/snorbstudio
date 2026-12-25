// Timelapse (server/timelapse.py): the choice in the Start print box, and the
// list of a printer's videos (Print page > Timelapses).
//
// Every slice calls TIMELAPSE_FRAME at each layer; the Start print box sets
// this print's _TIMELAPSE (stills wanted, fps, park) just before starting,
// and the printer works out the layers between stills from the file's layer count.

import { mr } from './moonraker.js';
import { $, el, toast, confirmBox, fmtBytes, fmtDate } from './ui.js';
import * as fil from './filaments.js';

const FPS = [10, 15, 24, 30, 60];
const PARK_SECONDS = 3;          // about what one parked still adds (park, settle, shoot, back)

async function hasCamera(id) {
  try {
    const r = await fetch('/studio-api/cameras', { cache: 'no-store' });
    return r.ok && !!(await r.json()).printers?.[id]?.camera;
  } catch (e) { return false; }
}

function layerCount(meta) {
  if (meta.layer_count > 0) return meta.layer_count;
  const h = meta.object_height, lh = meta.layer_height, fl = meta.first_layer_height || lh;
  return h > 0 && lh > 0 ? Math.max(1, Math.round((h - fl) / lh) + 1) : 0;
}

/** The timelapse part of the Start print box, or null when this printer has no camera.
 *  {node, apply()}: apply() sets the print's timelapse; call it just before starting. */
export async function timelapseChoice(file, meta) {
  const id = String(mr.printerId);
  if (!await hasCamera(id)) return null;
  const setup = (await fil.printerSetup()) || {};
  const t = { seconds: 10, fps: 30, park: true, ...(setup.timelapse || {}) };
  let ready = true;
  try {
    const r = await fetch(`/studio-api/timelapse-check?printer=${encodeURIComponent(id)}&file=${encodeURIComponent(file)}`, { cache: 'no-store' });
    ready = r.ok && (await r.json()).ready;
  } catch (e) { ready = false; }
  const layers = layerCount(meta);

  const on = el('input', { type: 'checkbox' });
  const secs = el('input', { type: 'number', min: 1, max: 600, step: 1, value: t.seconds, style: 'width:70px' });
  const fps = el('select', {}, ...FPS.map((f) => el('option', { value: f }, `${f}`)));
  fps.value = String(t.fps);
  const park = el('input', { type: 'checkbox' });
  park.checked = !!t.park;
  const sum = el('p', { class: 'muted small tl-sum' });
  const opts = el('div', { class: 'tl-opts' },
    el('label', {}, 'Video length ', secs, ' s'),
    el('label', {}, 'Frames per second ', fps),
    el('label', { title: 'The head moves aside and waits for each still, so the printer looks still in the video and only the part grows. Adds time and can leave a faint mark where the nozzle leaves the part.' }, park, ' Park the head for each still'),
    sum);
  const stills = () => Math.max(2, Math.round((+secs.value || 10) * +fps.value));
  const show = () => {
    opts.classList.toggle('hidden', !on.checked);
    if (!layers) { sum.textContent = `About ${stills()} stills, spread over the print's layers.`; return; }
    const every = Math.max(1, Math.ceil(layers / stills()));
    const n = Math.floor((layers - 1) / every) + 1 + ((layers - 1) % every ? 1 : 0);
    const len = n / +fps.value;
    const add = park.checked ? `adds about ${Math.max(1, Math.round(n * PARK_SECONDS / 60))} min` : 'adds hardly any time';
    sum.textContent = `${layers} layers: a still every ${every === 1 ? 'layer' : `${every} layers`}, ${n} stills, a ${len < 10 ? len.toFixed(1) : Math.round(len)} s video; ${add}.`
      + (layers < stills() ? ' (Fewer layers than stills: the video comes out shorter.)' : '');
  };
  [on, secs, fps, park].forEach((x) => { x.oninput = show; x.onchange = show; });
  show();
  const node = el('div', { class: 'tl-choice' },
    el('label', { class: 'tl-on' }, on, ' Record a timelapse'),
    ready ? opts : el('p', { class: 'muted small' }, 'This file was sliced before timelapses existed: slice it again to record one.'));
  if (!ready) on.disabled = true;
  return {
    node,
    async apply() {
      const want = on.checked && ready;
      if (want) fil.saveSetup('timelapse', { seconds: +secs.value || 10, fps: +fps.value, park: park.checked });
      const retract = setup.feed === 'bowden' ? 4 : 1;
      try {
        await mr.gcode(want ? `_TIMELAPSE FRAMES=${stills()} FPS=${fps.value} PARK=${park.checked ? 1 : 0} RETRACT=${retract}` : '_TIMELAPSE FRAMES=0');
      } catch (e) {
        if (want) toast('The timelapse could not be switched on (the printer needs the latest SnorbStudio update). Printing without it.', 'err', 8000);
      }
    },
  };
}

/** Print page: this printer's timelapse videos. */
export async function openTimelapses(id, name) {
  const player = el('video', { class: 'tl-player hidden', controls: true, playsinline: true });
  const list = el('div', { class: 'tl-list' });
  const note = el('p', { class: 'muted small' });
  let box;
  const close = () => { player.pause(); player.removeAttribute('src'); box.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape' && $('#modal').classList.contains('hidden')) close(); };
  box = el('div', { class: 'modal cam-modal', onclick: (e) => { if (e.target === box) close(); } },
    el('div', { class: 'modal-card cam-card' },
      el('div', { class: 'cam-head' }, el('h3', {}, `${name}: timelapses`), el('button', { class: 'btn sm', onclick: close }, 'Close')),
      player, note, list));
  document.addEventListener('keydown', onKey);
  document.body.append(box);

  const url = (n) => `/timelapse/${encodeURIComponent(id)}/${encodeURIComponent(n)}`;
  async function load() {
    let st;
    try { st = await (await fetch(`/studio-api/timelapse/${encodeURIComponent(id)}`, { cache: 'no-store' })).json(); } catch (e) { st = null; }
    if (!st || !st.videos) { note.textContent = 'The helper on the Pi is not answering.'; return; }
    note.textContent = [
      st.recording && `Recording now: ${st.recording} still${st.recording === 1 ? '' : 's'} so far.`,
      st.rendering && 'Making a video…',
      st.waiting && !st.rendering && 'A video will be made once no printer is printing.',
      !st.videos.length && !st.recording && 'No timelapses yet. Tick "Record a timelapse" when you start a print.',
    ].filter(Boolean).join(' ');
    list.replaceChildren(...st.videos.map((v) => el('div', { class: 'tl-item' },
      el('button', { class: 'tl-thumb', title: 'Play', onclick: () => { player.src = url(v.name); player.classList.remove('hidden'); player.play().catch(() => {}); } },
        v.thumb ? el('img', { src: url(v.thumb), alt: '' }) : el('span', {}, '▶')),
      el('div', { class: 'tl-meta' }, el('b', {}, v.name.replace(/\.mp4$/, '')), el('span', { class: 'muted small' }, `${fmtDate(v.time)} · ${fmtBytes(v.size)}`)),
      el('a', { class: 'btn sm ghost', href: url(v.name), download: v.name }, 'Download'),
      el('button', { class: 'btn sm ghost danger', onclick: async () => {
        if (!await confirmBox('Delete this timelapse?', v.name, 'Delete', true)) return;
        const r = await fetch(`/studio-api/timelapse/${encodeURIComponent(id)}/${encodeURIComponent(v.name)}`, { method: 'DELETE' }).catch(() => null);
        if (r?.ok) { if (player.src.endsWith(encodeURIComponent(v.name))) { player.pause(); player.classList.add('hidden'); } load(); } else toast('That was not deleted: the Pi did not answer.', 'err');
      } }, 'Delete'))));
  }
  load();
}
