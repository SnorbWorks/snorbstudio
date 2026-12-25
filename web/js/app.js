// SnorbStudio: tabs, the always-visible header (state, temps, STOP),
// the Klipper-not-ready banner and starting prints.

import { mr, chosenPrinter, PRINTER_KEY } from './moonraker.js';
import { $, $$, el, toast, attempt, confirmBox, fmtDuration } from './ui.js';
import { initPrepare } from './prepare.js';
import { initPrint, bestThumb, dirOf } from './print.js';
import { initControl } from './control.js';
import { initFiles } from './files.js';
import { initMaint, restartFirmware, restartService } from './maint.js';
import { initSettings } from './settings.js';
import { initTabNext } from './tabnext.js';
import { timelapseChoice } from './timelapse.js';

const pageListeners = [];
// Which app each page belongs to (the tabs in the bar); an app's own pages sit in a row under it.
const APP_OF = { design: 'design', cam: 'cam', cut: 'cut', burn: 'burn', prepare: 'print', print: 'print', control: 'print', files: 'print', maint: 'print' };
const lastPageOf = (a) => { try { const p = localStorage.getItem(`studio.page.${a}`); if (APP_OF[p] === a) return p; } catch (e) { /* ignore */ } return a === 'print' ? 'prepare' : a; };
const app = {
  page: 'prepare',
  onPage(fn) { pageListeners.push(fn); },
  show(page) {
    app.page = page;
    const a = APP_OF[page] || 'print';
    $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.app === a));
    $$('.subtabs').forEach((n) => n.classList.toggle('hidden', n.dataset.app !== a));
    $$('.subtabs button').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
    try { localStorage.setItem(`studio.page.${a}`, page); } catch (e) { /* ignore */ }
    $$('.page').forEach((p) => p.classList.toggle('active', p.id === `page-${page}`));
    try { localStorage.setItem('studio.page', page); } catch (e) { /* ignore */ }
    if (location.hash.slice(1) !== page) history.replaceState(null, '', `#${page}`);
    for (const fn of pageListeners) fn(page);
  },
  startPrint,
};

async function startPrint(file) {
  if (!mr.ready) return toast('The printer isn\'t ready – check the banner at the top.', 'err');
  let meta = {};
  try { meta = await mr.call('server.files.metadata', { filename: file }); } catch (e) { /* ignore */ }
  const th = bestThumb(meta.thumbnails);
  const body = el('div', {},
    th ? el('img', { src: mr.fileUrl('gcodes', dirOf(file) + th.relative_path), style: 'width:140px;float:right;margin-left:12px;border-radius:8px;background:#1b111e' }) : null,
    el('p', {}, el('b', {}, file)),
    el('p', { class: 'muted small' }, [meta.estimated_time && `About ${fmtDuration(meta.estimated_time)}`,
      meta.filament_weight_total && `${meta.filament_weight_total.toFixed(0)} g of filament`].filter(Boolean).join(' · ')),
    el('p', { class: 'small' }, 'Before starting: the bed is clear, filament is loaded and the nozzle is clean. The printer heats up, homes, loads the bed map and draws a purge line first.'));
  if (mr.busy) {
    if (await confirmBox(printerName ? `${printerName} is already printing` : 'A print is already running', el('div', {}, body, el('p', {}, 'Add this file to the queue to print next?')), 'Add to queue')) {
      attempt(() => mr.call('server.job_queue.post_job', { filenames: [file] }), 'Added to the queue');
    }
    return;
  }
  const tl = await timelapseChoice(file, meta);
  if (tl) body.append(tl.node);
  if (!await confirmBox(printerName ? `Start printing on ${printerName}?` : 'Start printing?', body, 'Start print')) return;
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  if (tl) await tl.apply();
  const ok = await attempt(() => mr.call('printer.print.start', { filename: file }));
  if (ok !== undefined) app.show('print');
}

// --------------------------------------------------------------- header

function updateHeader() {
  const p = mr.printer;
  const pill = $('#state-pill');
  let text, cls;
  if (!mr.connected) { text = 'Pi offline'; cls = 'error'; }
  else if (mr.klippy !== 'ready') { text = mr.klippy === 'shutdown' ? 'Stopped' : mr.klippy === 'startup' ? 'Starting…' : 'Printer offline'; cls = 'error'; }
  else {
    const st = p.print_stats?.state;
    const pct = Math.round((p.display_status?.progress ?? p.virtual_sdcard?.progress ?? 0) * 100);
    if (st === 'printing') { text = `Printing ${pct}%`; cls = 'printing'; }
    else if (st === 'paused') { text = `Paused ${pct}%`; cls = 'paused'; }
    else if (p.idle_timeout?.state === 'Printing') { text = 'Busy'; cls = 'printing'; }
    else { text = 'Ready'; cls = 'ready'; }
  }
  pill.textContent = text;
  pill.className = `pill ${cls}${printerName ? ' hidden' : ''}`;   // with the picker, its button shows this
  const mine = printerButtons[mr.printerId];
  if (mine) { mine.st.textContent = text; mine.st.className = `st ${cls}`; }
  const t = (h) => (h ? `${h.temperature.toFixed(0)}°${h.target ? `/${h.target.toFixed(0)}°` : ''}` : '--');
  $('#hdr-noz').textContent = t(p.extruder);
  $('#hdr-bed').textContent = t(p.heater_bed);
  const busy = mr.busy;
  const printTab = $('#subtabs-print [data-page="print"]');
  printTab.innerHTML = busy ? 'Print <span class="badge">●</span>' : 'Print';
  // a print running shows from every app
  $('#tabs [data-app="print"]').innerHTML = busy ? 'SnorbPrint <span class="badge">●</span>' : 'SnorbPrint';
  document.title = [busy && text, printerName, BRAND].filter(Boolean).join(' · ');
}

function updateBanner() {
  const b = $('#klippy-banner');
  const show = mr.connected && mr.klippy !== 'ready';
  b.classList.toggle('hidden', !show && mr.connected);
  // designing doesn't need the printer: no banner taking up room on the Design tab
  if (app.page === 'design' || app.page === 'cam' || app.page === 'cut' || app.page === 'burn') { b.classList.add('hidden'); return; }
  if (!mr.connected) {
    $('#kb-title').textContent = 'Can\'t reach the Pi';
    $('#kb-msg').textContent = 'Reconnecting…';
    b.querySelector('.row').classList.add('hidden');
    return;
  }
  b.querySelector('.row').classList.remove('hidden');
  $('#kb-title').textContent = mr.klippy === 'shutdown' ? 'The printer stopped' : 'Printer not ready';
  $('#kb-msg').textContent = friendlyKlippy();
}

// --------------------------------------------------------------- printers

// More than one printer on the Pi: a button for each in the top bar (with its
// state), the one this page drives highlighted, and its name + colour on the
// SnorbPrint page row. Switching reloads the page onto the other printer.
const PRINTER_COLORS = ['#d9a3d8', '#7fd1c7', '#f7c873', '#8fb8ff'];
const printerButtons = {};

function stateOf(st) {
  // st: printer.objects.query status (print_stats, virtual_sdcard, idle_timeout) or null when offline
  if (!st) return ['Offline', 'error'];
  const s = st.print_stats?.state;
  const pct = Math.round((st.virtual_sdcard?.progress ?? 0) * 100);
  if (s === 'printing') return [`Printing ${pct}%`, 'printing'];
  if (s === 'paused') return [`Paused ${pct}%`, 'paused'];
  if (st.idle_timeout?.state === 'Printing') return ['Busy', 'printing'];
  return ['Ready', 'ready'];
}

async function pollOther(p) {
  const b = printerButtons[p.id];
  let st = null;
  try {
    const r = await fetch(`${p.prefix}/printer/objects/query?print_stats=state&virtual_sdcard=progress&idle_timeout=state`, { cache: 'no-store' });
    if (r.ok) st = (await r.json()).result.status;
  } catch (e) { /* offline */ }
  const [text, cls] = stateOf(st);
  b.st.textContent = text;
  b.st.className = `st ${cls}`;
  b.btn.title = `${p.name}: ${text}. Click to switch SnorbPrint to it.`;
}

async function initPrinters() {
  let list = [];
  try { list = await (await fetch('/studio-api/printers', { cache: 'no-store' })).json(); } catch (e) { return; }
  if (!Array.isArray(list) || !list.length) return;
  const cur = chosenPrinter();
  const save = (p) => { try { localStorage.setItem(PRINTER_KEY, JSON.stringify({ id: String(p.id), prefix: p.prefix || '' })); } catch (e) { /* ignore */ } };
  const me = list.find((p) => String(p.id) === cur.id);
  // the chosen printer went away (or moved): back to the first, on a fresh page
  if (!me || (me.prefix || '') !== (cur.prefix || '')) { save(me || list[0]); location.reload(); return; }
  const color = (p, i) => p.color || PRINTER_COLORS[i % PRINTER_COLORS.length];
  document.documentElement.style.setProperty('--pc', color(me, list.indexOf(me)));
  if (list.length < 2) return;
  $('#state-pill').classList.add('hidden');
  const pick = $('#printer-pick');
  pick.classList.remove('hidden');
  list.forEach((p, i) => {
    const st = el('span', { class: 'st' }, '…');
    const btn = el('button', { class: String(p.id) === cur.id ? 'active' : '' }, el('b', {}, p.name), st);
    btn.style.setProperty('--pc', color(p, i));
    btn.onclick = () => {
      if (String(p.id) === cur.id) return;
      save(p);
      location.reload();
    };
    printerButtons[p.id] = { btn, st };
    pick.append(btn);
    if (String(p.id) !== cur.id) { pollOther(p); setInterval(() => pollOther(p), 4000); }
  });
  const tag = $('#printer-tag');
  tag.textContent = me.name;
  tag.classList.remove('hidden');
  $('#subtabs-print').classList.add('two-printers');
  $('#estop').title = `Emergency stop ${me.name}: cuts its motors and heaters instantly`;
  document.title = `${me.name} · ${BRAND}`;
  printerName = me.name;
  updateHeader();
}
let printerName = '';
// the office copy goes by SnorbOffice, so its tab can't be mixed up with the printer Pi's
const BRAND = document.documentElement.dataset.host === 'office' ? 'SnorbOffice' : 'SnorbStudio';

// Klipper's state message, in plain words where we know what it means.
export function friendlyKlippy() {
  const msg = (mr.klippyMessage || '').split('\n')[0];
  if (/Unable to connect|Lost communication|mcu .* not connected/i.test(msg)) {
    return 'The printer board isn\'t answering. Is the printer switched on? Then press "Restart printer board".';
  }
  if (/Z guard/i.test(msg)) return 'The Z crash guard stopped the printer. Check nothing is jammed, then press "Restart Klipper service".';
  if (/emergency stop/i.test(msg)) return 'Emergency stop. Press "Restart printer board" to carry on.';
  if (mr.klippy === 'disconnected' && !msg) return 'Klipper is not connected.';
  return msg;
}

// --------------------------------------------------------------- start

function init() {
  initTabNext();       // Tab goes to the next typing box, in every app
  // an app tab opens the page last used in it
  $$('#tabs button').forEach((b) => b.onclick = () => app.show(lastPageOf(b.dataset.app)));
  $$('.subtabs button').forEach((b) => b.onclick = () => app.show(b.dataset.page));
  $('#estop').onclick = () => {
    mr.call('printer.emergency_stop').catch(() => {});
    toast(`EMERGENCY STOP sent${printerName ? ` to ${printerName}` : ''} – motors and heaters are off. Restart the printer board to continue.`, 'err', 12000);
  };
  $('#kb-fw').onclick = restartFirmware;
  $('#kb-svc').onclick = restartService;

  app.prepare = initPrepare(app);
  initPrint(app);
  initControl(app);
  const files = initFiles(app);
  app.fileCard = files.fileCard;
  initMaint(app);

  app.onPage(updateBanner);

  // Design (the CAD sheet) loads on first visit: it brings a 22 MB engine.
  let design = null;
  app.onPage((p) => {
    if (p !== 'design' || design) return;
    design = import('../design/design.js')
      .then((m) => m.mount($('#design-root'), app))
      .catch((e) => { design = null; toast(`SnorbCAD failed to load: ${e.message}`, 'err', 10000); });
  });
  // SnorbCAM (the router's CAM) loads on first visit too
  let cam = null;
  const loadCam = () => cam ||= import('../design/cam.js')
    .then((m) => m.mount($('#cam-root'), app))
    .catch((e) => { cam = null; toast(`SnorbCAM failed to load: ${e.message}`, 'err', 10000); });
  app.onPage((p) => { if (p === 'cam') loadCam(); });
  // SnorbBurn (the laser engravers) loads on first visit
  let burn = null;
  app.onPage((p) => {
    if (p !== 'burn') return;
    burn ||= import('../design/burn.js')
      .then((m) => m.mount($('#burn-root'), app))
      .catch((e) => { burn = null; toast(`SnorbBurn failed to load: ${e.message}`, 'err', 10000); });
  });
  // SnorbCut (the ShopBot) is its own small page, shared with the bridge on the ShopBot laptop.
  // It loads on first visit and talks to the laptop through the Pi (/cut-api/).
  app.onPage((p) => {
    if (p !== 'cut') return;
    const f = $('#cut-root iframe');
    if (f) { try { f.contentWindow.wake(); } catch (e) { /* still loading */ } return; }
    $('#cut-root').append(el('iframe', { src: 'cut/index.html', title: 'SnorbCut', allow: 'screen-wake-lock' }));
  });
  // SnorbCAD's "Send to SnorbCAM": add that part to the router job
  app.sendToCam = async (project, name) => {
    app.show('cam');
    const api = await loadCam();
    if (api) api.addCad(project, name);
  };
  // the library's "Send to Design": open that model in the Design tab
  app.openInDesign = async (name) => {
    app.show('design');
    const api = await design;
    if (api) await api.openModel(name);
  };

  mr.on('status', updateHeader);
  mr.on('klippy', () => { updateHeader(); updateBanner(); });
  mr.on('connection', () => { updateHeader(); updateBanner(); });
  setInterval(updateHeader, 2000);
  initPrinters();

  let start = location.hash.slice(1);
  try { start ||= localStorage.getItem('studio.page'); } catch (e) { /* ignore */ }
  // the office copy has no printer: SnorbPrint is left out (app.css hides it) and it opens on SnorbCAD
  const office = document.documentElement.dataset.host === 'office';
  const pages = office ? ['design', 'cam', 'cut', 'burn'] : ['design', 'cam', 'cut', 'burn', 'prepare', 'print', 'control', 'files', 'maint'];
  // the gear: apps switched off on this copy are left out of the bar
  const shown = initSettings(app, office, APP_OF, lastPageOf);
  const ok = (p) => pages.includes(p) && shown(APP_OF[p]);
  const first = ['print', 'design', 'cam', 'cut', 'burn'].find(shown);
  app.show(ok(start) ? start : ok('prepare') ? 'prepare' : lastPageOf(first));
  window.addEventListener('hashchange', () => {
    const p = location.hash.slice(1);
    if (p && p !== app.page && ok(p)) app.show(p);
  });
}

init();
