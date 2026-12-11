// Maintenance page: printer/Pi status, Z guard, bed level map, guided
// calibration (Z offset, PID, mesh), calibration prints, config editor,
// logs and Pi power.

import { mr, printerKey } from './moonraker.js';
import { $, el, toast, attempt, confirmBox, fmtBytes, fmtDuration, fmtDate } from './ui.js';
import { BED } from './viewer.js';
import * as fil from './filaments.js';

let app;
let sysInfo = null;

export function initMaint(theApp) {
  app = theApp;
  $('#mainsail-link').href = `http://${location.hostname}:8080/`;
  $('#fw-restart').onclick = restartFirmware;
  initFeed();
  $('#svc-restart').onclick = restartService;
  $('#mesh-run').onclick = runMesh;
  $('#knob-check').onclick = runQuick;
  $('#zcal-start').onclick = zcalStart;
  $('#zcal-accept').onclick = zcalAccept;
  $('#zcal-abort').onclick = () => attempt(() => mr.gcode('ABORT'));
  document.querySelectorAll('[data-testz]').forEach((b) => b.onclick = () =>
    attempt(() => mr.gcode(`TESTZ Z=${b.dataset.testz}`)));
  $('#pid-hotend').onclick = () => pid('extruder', 200);
  $('#pid-bed').onclick = () => pid('heater_bed', 60);
  buildExtras();
  mr.on('status', update);
  mr.on('klippy', update);
  mr.on('procstat', (s) => { procStats = s; if (app.page === 'maint') renderSystem(); });
  app.onPage((p) => { if (p === 'maint') { loadSystem(); update(); } });
  mr.on('connection', (up) => { if (up && app.page === 'maint') { loadSystem(); loadConfigList(); } });
}

export async function restartFirmware() {
  await attempt(() => mr.call('printer.firmware_restart'), 'Restarting the printer board…');
}

export async function restartService() {
  await attempt(() => mr.call('machine.services.restart', { service: 'klipper' }), 'Restarting Klipper…');
  // After a guard stop the board itself also needs a reset once Klipper is back.
  setTimeout(() => { if (!mr.ready) mr.call('printer.firmware_restart').catch(() => {}); }, 8000);
}

const busy = () => {
  if (!mr.ready) { toast('The printer isn\'t ready.', 'err'); return true; }
  if (mr.busy) { toast('Not while a print is running.', 'err'); return true; }
  return false;
};

// --------------------------------------------------------------- status

let procStats = null;
async function loadSystem() {
  try {
    sysInfo = (await mr.call('machine.system_info')).system_info;
    procStats = await mr.call('machine.proc_stats');
  } catch (e) { /* ignore */ }
  renderSystem();
}

function renderSystem() {
  const kv = [];
  kv.push(['Klipper', mr.klippy === 'ready' ? 'ready' : `${mr.klippy}${mr.klippyMessage ? ` – ${mr.klippyMessage.split('\n')[0]}` : ''}`]);
  if (sysInfo) {
    kv.push(['Pi', sysInfo.cpu_info?.model || sysInfo.cpu_info?.processor || '–']);
    kv.push(['System', sysInfo.distribution?.name || '–']);
    const sd = sysInfo.sd_info;
    if (sd?.total_bytes) kv.push(['Storage', `${fmtBytes(sd.total_bytes - (sd.free_bytes || 0))} used of ${fmtBytes(sd.total_bytes)}`]);
  }
  if (procStats) {
    if (procStats.cpu_temp) kv.push(['Pi temperature', `${procStats.cpu_temp.toFixed(0)} °C`]);
    const mem = procStats.system_memory;
    if (mem) kv.push(['Memory', `${fmtBytes((mem.total - mem.available) * 1024)} used of ${fmtBytes(mem.total * 1024)}`]);
    if (procStats.system_uptime) kv.push(['Up for', fmtDuration(procStats.system_uptime)]);
    if (procStats.throttled_state?.flags?.length) kv.push(['Power warnings', procStats.throttled_state.flags.join(', ')]);
  }
  $('#sys-kv').replaceChildren(...kv.flatMap(([k, v]) => [el('span', {}, k), el('b', {}, v)]));
}

function update() {
  const p = mr.printer;
  const zg = p.z_guard;
  $('#zguard-kv').replaceChildren(...(zg ? [
    el('span', {}, 'Switch'), el('b', { style: `color:${zg.pressed ? '#ff8a80' : '#7fe0a6'}` }, zg.pressed ? 'PRESSED' : 'released'),
    el('span', {}, 'Armed'), el('b', {}, zg.armed ? 'yes (homing/probing now)' : 'only while homing or probing'),
  ] : [el('span', {}, 'Status'), el('b', {}, mr.ready ? 'not installed' : '–')]));
  renderMesh(p.bed_mesh);
  const mp = p.manual_probe;
  const zcal = !!mp?.is_active;
  $('#zcal-idle').classList.toggle('hidden', zcal);
  $('#zcal-active').classList.toggle('hidden', !zcal);
  if (zcal) $('#zcal-pos').textContent = `Z ${mp.z_position?.toFixed(3) ?? '?'}`;
  if (app.page === 'maint') renderSystem();
}

// --------------------------------------------------------------- mesh

function renderMesh(bm) {
  const box = $('#mesh-view');
  // after SAVE_CONFIG restarts Klipper nothing is loaded (probed_matrix is [[]]): show the saved map
  const live = !!bm?.probed_matrix?.[0]?.length;
  const pts = live ? bm.probed_matrix : bm?.profiles?.default?.points;
  if (!pts?.length || !pts[0].length) {
    box.replaceChildren(el('p', { class: 'muted small' }, 'No bed map yet.'));
    $('#mesh-range').textContent = '';
    return;
  }
  const flat = pts.flat();
  const lo = Math.min(...flat), hi = Math.max(...flat), span = Math.max(hi - lo, 0.05);
  $('#mesh-range').textContent = `spread ${(hi - lo).toFixed(2)} mm`;
  box.style.gridTemplateColumns = `repeat(${pts[0].length}, 1fr)`;
  const color = (v) => {
    // blue (low) -> green -> red (high)
    const t = (v - lo) / span;
    const h = 220 - t * 220;
    return `hsl(${h}, 70%, 62%)`;
  };
  box.replaceChildren(...pts.slice().reverse().flatMap((row) => row.map((v) =>
    el('div', { style: `background:${color(v)}` }, `${v >= 0 ? '+' : ''}${v.toFixed(2)}`))));
  renderKnobs(bm, pts, live);
}

// Ender 3 bed screw positions (bed coordinates) and thread pitch.
const SCREWS = [['Front-left', 32, 36], ['Front-right', 202, 36], ['Back-left', 32, 206], ['Back-right', 202, 206]];
const MM_PER_TURN = 0.7;

// The bed's height under each knob, read off the map (bilinear, carried a
// little past the map's edge where a knob sits outside it). Reading the map at
// the knobs - not fitting a flat plane through it - is what catches a twisted
// bed: two opposite corners low, the other two high, which a plane fit calls level.
// How this printer pushes filament (kept on the Pi, per printer): it decides the retraction every slice starts from.
async function initFeed() {
  const pick = $('#feed-pick');
  const su = await fil.printerSetup();
  if (!su) { pick.disabled = true; $('#feed-note').textContent = 'The slicing helper on the Pi is not answering, so this cannot be read.'; return; }
  pick.value = su.feed || 'direct';
  fil.setupKnown('feed', pick.value);
  let was = pick.value;
  pick.onchange = async () => {
    const to = pick.value;
    const what = to === 'bowden' ? 'about 5 mm for most filaments (PETG 5.5, flexible 2)' : 'under 1 mm';
    if (!await confirmBox('Change the filament feed?', `Slices for this printer will pull filament back ${what} between moves. A retraction you typed for a filament on the Prepare page stays as you set it. Files already sliced are not changed: slice them again.`, 'Change')) { pick.value = was; return; }
    if (await fil.saveSetup('feed', to)) { was = to; toast('Saved for this printer', 'ok'); window.dispatchEvent(new CustomEvent('printer-feed-changed')); }
    else { pick.value = was; toast('That was not saved: the Pi did not answer.', 'err', 7000); }
  };
}

export function bedAt(pts, min, max, x, y) {
  const ny = pts.length, nx = pts[0].length;
  const gx = (x - min[0]) / (max[0] - min[0]) * (nx - 1), gy = (y - min[1]) / (max[1] - min[1]) * (ny - 1);
  const i = Math.min(Math.max(Math.floor(gx), 0), nx - 2), j = Math.min(Math.max(Math.floor(gy), 0), ny - 2);
  const tx = gx - i, ty = gy - j;
  const a = pts[j][i], b = pts[j][i + 1], c = pts[j + 1][i], d = pts[j + 1][i + 1];
  return a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + d * tx * ty;
}

// How far to turn each knob, from the bed's height at each one ({name: z}).
// The knob nearest the average stays put; the other three move to meet it.
// rates: each knob's mm per turn (learned; MM_PER_TURN until then).
export function knobTurns(heights, rates = {}) {
  const h = SCREWS.map(([name]) => [name, heights[name]]);
  const mean = h.reduce((s2, [, z]) => s2 + z, 0) / h.length;
  const ref = h.reduce((best, cur) => (Math.abs(cur[1] - mean) < Math.abs(best[1] - mean) ? cur : best));
  return { ref: ref[0], knobs: h.map(([name, z]) => ({ name, dz: z - ref[1], turns: (z - ref[1]) / (rates[name] || MM_PER_TURN) })) };
}

/**
 * Knobs don't all move the bed the same amount per turn (a squashed spring
 * moves less). Each new measurement is compared with the last one: what a
 * knob actually moved, over the turn it was told to make, is its real mm per
 * turn, and the next advice uses that. Kept in this browser.
 * Returns { rates, learned: names that have a learned rate }.
 */
const KNOB_KEY = printerKey('studio.knobs');            // knob rates belong to one printer's bed
export function learnRates(prev, heights, sig) {
  const rates = { ...(prev?.rates || {}) };
  if (prev && prev.sig !== sig && prev.ref && prev.rel && prev.turns) {
    for (const [name] of SCREWS) {
      const told = prev.turns[name];
      if (name === prev.ref || !told || Math.abs(told) < 1 / 8) continue;
      const moved = prev.rel[name] - (heights[name] - heights[prev.ref]);   // + when it went down
      const r = moved / told;
      if (r < 0.1 || r > 1.5) continue;     // not turned (or turned the wrong way): learn nothing
      rates[name] = rates[name] ? (rates[name] + r) / 2 : r;
    }
  }
  return rates;
}

function loadKnobs() { try { return JSON.parse(localStorage.getItem(KNOB_KEY) || 'null'); } catch (e) { return null; } }
function saveKnobs(v) { try { localStorage.setItem(KNOB_KEY, JSON.stringify(v)); } catch (e) { /* ignore */ } }

// A quick knob check's result (heights beside each knob); newer than the map until the map is measured again.
let quick = null;

const LEVEL_MM = 0.05;    // every knob within this of the others: level

function renderKnobs(bm, pts, live) {
  let box = $('#knob-advice');
  if (!box) {
    box = el('div', { id: 'knob-advice', class: 'knobs' });
    $('#mesh-view').after(box);
  }
  let heights, sig, from;
  if (quick) {
    ({ heights, sig } = quick);
    from = 'the quick knob check';
  } else {
    const min = live ? bm.mesh_min : bm.profiles?.default?.mesh_params && [bm.profiles.default.mesh_params.min_x, bm.profiles.default.mesh_params.min_y];
    const max = live ? bm.mesh_max : bm.profiles?.default?.mesh_params && [bm.profiles.default.mesh_params.max_x, bm.profiles.default.mesh_params.max_y];
    if (!min || !max || pts.length < 2 || pts[0].length < 2 || max[0] <= min[0] || max[1] <= min[1]) { box.replaceChildren(); return; }
    heights = Object.fromEntries(SCREWS.map(([name, x, y]) => [name, bedAt(pts, min, max, x, y)]));
    sig = 'm' + pts.flat().map((v) => v.toFixed(3)).join(',');
    from = 'the map';
  }
  // learn from the last round once per new measurement, then remember this round's advice
  const prev = loadKnobs();
  const rates = prev?.sig === sig ? (prev.rates || {}) : learnRates(prev, heights, sig);
  const adv = knobTurns(heights, rates);
  if (prev?.sig !== sig) {
    saveKnobs({ sig, ref: adv.ref, rates,
      rel: Object.fromEntries(adv.knobs.map((k) => [k.name, k.dz])),
      turns: Object.fromEntries(adv.knobs.map((k) => [k.name, Math.abs(k.dz) >= LEVEL_MM ? k.turns : 0])) });
  }
  const off = Math.max(...adv.knobs.map((k) => Math.abs(k.dz)));
  const frac = (t) => {
    const eighths = Math.round(Math.abs(t) * 8);
    if (eighths === 0) return null;
    const whole = Math.floor(eighths / 8), rest = eighths % 8;
    const names = ['', '⅛', '¼', '⅜', '½', '⅝', '¾', '⅞'];
    return `${whole ? `${whole}${rest ? ' ' : ''}` : ''}${names[rest]} turn${whole > 1 || (whole === 1 && rest) ? 's' : ''}`;
  };
  const rows = adv.knobs.map(({ name, dz, turns }) => {
    const t = Math.abs(dz) >= LEVEL_MM ? frac(turns) : null;
    const note = `${dz >= 0 ? '+' : ''}${dz.toFixed(2)} mm${rates[name] ? ` · this knob: ${rates[name].toFixed(2)} mm/turn` : ''}`;
    const mm = el('span', { class: 'muted small' }, note);
    if (!t) return el('div', {}, el('b', {}, name), el('span', { class: 'muted' }, name === adv.ref ? 'leave it (the others meet it)' : 'leave it'), mm);
    const up = dz < 0;
    return el('div', {}, el('b', {}, name),
      el('span', {}, `${up ? 'raise' : 'lower'} ${t}`),
      el('span', { class: 'muted small' }, up ? 'push the knob\'s front edge left' : 'push the knob\'s front edge right'), mm);
  });
  box.replaceChildren(el('div', { class: 'panel-h' }, 'Levelling assistant',
    el('span', { class: 'muted small' }, off < LEVEL_MM ? `the bed is level – no turning needed (${from})` : `corners up to ${off.toFixed(2)} mm off (${from})`)),
  ...(off < LEVEL_MM ? [] : rows),
  el('p', { class: 'muted small' }, off < LEVEL_MM
    ? (quick ? 'Now press "Measure the bed again" so the printer has a fresh map to print with.' : '')
    : 'Make the turns, then press "Quick knob check" (about a minute) and repeat until it says level. Then "Measure the bed again" for a fresh map. Heights are read at each knob, so a twisted bed shows up too; each knob\'s real movement per turn is learned as you go.'));
}

// The four knobs' corners, from where screws_tilt_adjust probes (nozzle coordinates, so left/right and front/back are enough).
function knobOfPoint(x, y, mid) {
  return `${y < mid[1] ? 'Front' : 'Back'}-${x < mid[0] ? 'left' : 'right'}`;
}

async function runQuick() {
  if (busy()) return;
  if (!await confirmBox('Quick knob check?', 'The bed heats to 60 °C, the printer homes, and the probe touches the bed beside each of the four knobs (about a minute once it\'s hot). Nothing is saved.', 'Start')) return;
  toast('Checking the knobs…', '', 6000);
  await attempt(async () => {
    await mr.gcode('M190 S60');
    await mr.gcode('G28');
    await mr.gcode('SCREWS_TILT_CALCULATE');
    const q = await mr.call('printer.objects.query', { objects: { screws_tilt_adjust: null, configfile: ['settings'] } });
    const res = q?.status?.screws_tilt_adjust?.results || {};
    const cfg = q?.status?.configfile?.settings?.screws_tilt_adjust || {};
    const pts = Object.keys(res).map((k) => ({ xy: cfg[k], z: res[k].z })).filter((p) => p.xy && typeof p.z === 'number');
    if (pts.length !== 4) throw new Error('The knob check didn\'t return all four knobs');
    const mid = [0, 1].map((i) => pts.reduce((s2, p) => s2 + p.xy[i], 0) / 4);
    const heights = {};
    for (const p of pts) heights[knobOfPoint(p.xy[0], p.xy[1], mid)] = p.z;
    if (Object.keys(heights).length !== 4) throw new Error('Couldn\'t tell the four knobs apart from their positions');
    quick = { heights, sig: `q${Date.now()}` };
    update();
  }, 'Knob check done');
}

async function runMesh() {
  if (busy()) return;
  if (!await confirmBox('Measure the bed?', 'The bed heats to 60 °C, the printer homes, and the probe touches 81 points across the bed (about 10 minutes). The new map is saved and Klipper restarts. Stay near the printer.', 'Start')) return;
  toast('Measuring the bed – this takes about 10 minutes…', '', 8000);
  quick = null;
  await attempt(async () => {
    await mr.gcode('M190 S60');
    await mr.gcode('G28');
    await mr.gcode('BED_MESH_CALIBRATE PROBE_COUNT=9,9');
    await mr.gcode('SAVE_CONFIG');
  }, 'Bed map saved');
}

// --------------------------------------------------------------- calibration

async function zcalStart() {
  if (busy()) return;
  if (!await confirmBox('Z offset calibration', 'The nozzle heats to 150 °C, the printer homes, the probe touches the middle of the bed, then the nozzle moves over that spot. Have a sheet of printer paper ready.', 'Start')) return;
  await attempt(async () => {
    await mr.gcode('M109 S150');
    await mr.gcode('G28');
    await mr.gcode('PROBE_CALIBRATE SPEED=3');
    await mr.gcode('TESTZ Z=-4');
  });
}

async function zcalAccept() {
  await attempt(async () => {
    await mr.gcode('ACCEPT');
    await mr.gcode('G91\nG1 Z10 F300\nG90');
    await mr.gcode('M104 S0');
    await mr.gcode('SAVE_CONFIG');
  }, 'Z offset saved – Klipper is restarting');
}

async function pid(heater, temp) {
  if (busy()) return;
  const what = heater === 'extruder' ? 'nozzle' : 'bed';
  if (!await confirmBox(`Tune the ${what}?`, `The ${what} heats to ${temp} °C and cycles for ${heater === 'extruder' ? 'about 5' : 'about 10'} minutes. Nothing moves. The result is saved and Klipper restarts.`, 'Start')) return;
  toast(`Tuning the ${what}…`, '', 8000);
  await attempt(async () => {
    await mr.gcode(`PID_CALIBRATE HEATER=${heater} TARGET=${temp}`);
    await mr.gcode('SAVE_CONFIG');
  }, `${what[0].toUpperCase() + what.slice(1)} tuned and saved`);
}

// --------------------------------------------------------------- extras

function buildExtras() {
  const layout = $('#page-maint .maint-layout');

  layout.prepend(updateCard());

  // Calibration prints
  const cal = el('div', { class: 'card wide' },
    el('div', { class: 'panel-h' }, 'Calibration prints'),
    el('p', { class: 'muted small' }, 'Test prints that help dial the printer in. They go onto the Prepare bed (or straight to Files for the temperature tower).'),
    el('div', { class: 'calprints' },
      calPrint('First layer test', 'Five thin squares across the bed. Shows whether the Z offset and bed level are right everywhere.', firstLayerTest),
      calPrint('20 mm cube', 'Checks dimensions (should measure 20.0 mm) and general print quality.', () => boxModel('cal_cube_20mm.stl', [[0, 0, 0, 20, 20, 20]])),
      calPrint('Temperature tower', 'Steps the nozzle temperature down through the filament\'s range (the one picked on Prepare). Pick the block that looks best.', tempTower),
      calPrint('Bridging test', 'Pillars joined by 10-50 mm bridges. Shows how well unsupported spans print.', bridgeTest)));
  layout.append(cal);
  layout.append(extruderCard());
  layout.append(squishCard());
  layout.append(sizeCard());

  // Config editor
  const files = el('div', { class: 'editor-files', id: 'cfg-files' });
  const ta = el('textarea', { class: 'editor', id: 'cfg-text', spellcheck: 'false' });
  const editor = el('div', { class: 'card wide' },
    el('div', { class: 'panel-h' }, 'Printer configuration', el('span', { class: 'muted small', id: 'cfg-name' }),
      el('span', { class: 'spacer' }),
      el('button', { class: 'btn sm', id: 'cfg-save', onclick: () => saveConfig(false) }, 'Save'),
      el('button', { class: 'btn sm primary', onclick: () => saveConfig(true) }, 'Save & restart')),
    el('p', { class: 'muted small' }, 'Advanced: the files that define the printer. A typo here can stop Klipper from starting – the previous version is kept as a backup when you save.'),
    el('div', { class: 'editor-wrap' }, files, ta));
  layout.append(editor);

  // Logs + power
  layout.append(el('div', { class: 'card wide' },
    el('div', { class: 'panel-h' }, 'Logs & power'),
    el('div', { class: 'row' },
      el('a', { class: 'btn sm ghost', href: `${mr.base}/server/files/klippy.log`, download: 'klippy.log' }, 'Download Klipper log'),
      el('a', { class: 'btn sm ghost', href: `${mr.base}/server/files/moonraker.log`, download: 'moonraker.log' }, 'Download Moonraker log'),
      el('button', { class: 'btn sm ghost', onclick: showLogTail }, 'Show recent Klipper log'),
      el('span', { class: 'spacer' }),
      el('button', { class: 'btn sm ghost', onclick: () => power('reboot') }, 'Reboot Pi'),
      el('button', { class: 'btn sm ghost danger', onclick: () => power('shutdown') }, 'Shut down Pi')),
    el('pre', { class: 'console hidden', id: 'log-tail' })));

  app.onPage((p) => { if (p === 'maint' && !files.childElementCount) loadConfigList(); });
}

// --------------------------------------------------------------- updates
// SnorbStudio updates itself from GitHub (studio/server/updater.py): it
// checks once per start-up (after the services settle) and installs when
// the printer is idle.

let upd = null;
const isoDate = (s) => fmtDate(Date.parse(s) / 1000);

async function updAction(path, body) {
  const r = await fetch(`/studio-api/update${path}`, {
    method: path ? 'POST' : 'GET',
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || 'Failed');
  upd = j;
  renderUpdate();
  return j;
}

function updateCard() {
  const card = el('div', { class: 'card wide', id: 'update-card' },
    el('div', { class: 'panel-h' }, 'Software updates', el('span', { class: 'spacer' }),
      el('button', { class: 'btn sm ghost', id: 'upd-check', onclick: () =>
        attempt(async () => { await updAction('/check'); if (upd.error) throw new Error(upd.error); },
          null) }, 'Check now')),
    el('div', { id: 'upd-body', class: 'small' }, 'Checking…'));
  $('#ub-reload').onclick = () => location.reload();
  const poll = () => updAction('').catch(() => {});
  poll();
  setInterval(poll, 5 * 60 * 1000);
  app.onPage((p) => { if (p === 'maint') poll(); });
  return card;
}

// The page's own code is whatever was installed when it loaded; after an
// update, offer a reload (not automatic: it would drop models on the plate).
let loadedSha = null;
function checkPageVersion(u) {
  const sha = u?.version?.sha;
  if (!sha) return;
  if (!loadedSha) loadedSha = sha;
  if (sha === loadedSha) return;
  $('#ub-msg').textContent = ` – reload to use the new version (${u.version.subject}).`;
  $('#update-banner').classList.remove('hidden');
}

function renderUpdate() {
  const u = upd;
  checkPageVersion(u);
  const tab = document.querySelector('[data-page="maint"]');
  tab?.classList.toggle('has-update', !!(u && u.behind && !u.installing));
  document.querySelector('#tabs [data-app="print"]')?.classList.toggle('has-update', !!(u && u.behind && !u.installing));
  const box = $('#upd-body');
  if (!box || !u) return;
  if (!u.git) {
    return box.replaceChildren(el('p', { class: 'muted' },
      'This copy was installed by hand, so it can\'t update itself. Re-install it from GitHub once to turn updates on.'));
  }
  const v = u.version || {};
  const rows = [el('p', {}, 'Installed: ', el('b', {}, v.subject || '?'),
    el('span', { class: 'muted' }, ` (${v.sha || '?'}${v.date ? ', ' + isoDate(v.date) : ''})`))];
  if (u.installing) {
    rows.push(el('p', { class: 'upd-note' }, 'Installing the update… SnorbStudio restarts by itself, then this page reconnects.'));
    followInstall();
  } else if (u.behind) {
    rows.push(el('p', { class: 'upd-note' }, `${u.behind} update${u.behind > 1 ? 's' : ''} ready:`),
      el('ul', { class: 'upd-list' }, ...u.commits.map((c) =>
        el('li', {}, c.subject, el('span', { class: 'muted' }, ` – ${isoDate(c.date)}`)))),
      el('p', { class: 'muted' }, u.auto
        ? 'It installs by itself the next time the printer is idle (not printing, heaters off). Or:'
        : 'Automatic updates are off.'),
      el('button', { class: 'btn sm primary', onclick: installUpdate }, 'Install now'));
  } else {
    rows.push(el('p', { class: 'muted' }, u.checked
      ? `Up to date – last checked ${fmtDate(u.checked)}.`
      : u.startup === 'checking' ? 'Checking for updates…'
        : 'Checks for updates once the printer services have started up.'));
  }
  if (u.error) rows.push(el('p', { class: 'upd-err' }, u.error));
  const l = u.last;
  if (l && l.result !== 'ok') rows.push(el('p', { class: 'upd-err' }, l.message));
  else if (l) rows.push(el('p', { class: 'muted' }, `Last update installed ${isoDate(l.time)}.`));
  const auto = el('input', { type: 'checkbox', checked: u.auto, onchange: () =>
    attempt(() => updAction('/auto', { auto: auto.checked }), auto.checked ? 'Automatic updates on' : 'Automatic updates off') });
  rows.push(el('label', { class: 'chk' }, auto, ' Install updates automatically when the printer is idle'),
    el('p', { class: 'muted' }, 'Looks for updates each time the Pi starts up, or when you press Check now.'));
  if (u.repo) rows.push(el('p', { class: 'muted' }, 'From ', el('a', { href: u.repo.replace(/\.git$/, ''), target: '_blank' }, u.repo.replace(/^https:\/\/github.com\//, '').replace(/\.git$/, ''))));
  box.replaceChildren(...rows);
}

// SnorbStudio restarts mid-install, so keep asking (failures included)
// until it answers as not installing - for up to 3 minutes.
let following = false;
async function followInstall() {
  if (following) return;
  following = true;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    try { if (!(await updAction('')).installing) break; } catch (e) { /* restarting */ }
  }
  following = false;
}

async function installUpdate() {
  if (mr.busy) return toast('Not while a print is running.', 'err');
  if (!await confirmBox('Install the update?', 'SnorbStudio restarts (about 10 seconds). If the update changes the printer macros, Klipper restarts too. If anything fails to start, it goes back to the current version by itself.', 'Install')) return;
  attempt(() => updAction('/install'), 'Installing…');
}

// Per-filament first-layer squish (relative to PLA, saved on the printer).
function squishCard() {
  const rows = el('div', { class: 'squish-rows' });
  const card = el('div', { class: 'card' },
    el('div', { class: 'panel-h' }, 'Filament first layer'),
    el('p', { class: 'muted small' }, 'How much higher (+) or lower (−) the nozzle starts for each filament, compared with PLA. PLA uses the Z offset. The easiest way to tune these is live on the Print page – "Save for this filament" lands here.'),
    rows);
  let mats = {};
  const render = () => {
    if (document.activeElement?.closest?.('.squish-rows')) return;   // don't clobber typing
    rows.replaceChildren(...Object.entries(mats).filter(([k]) => k !== 'pla').map(([k, m]) => {
      const cur = fil.squishFor(mats, k);
      const input = el('input', { type: 'number', step: '0.01', min: '-0.3', max: '0.3', value: cur.toFixed(2) });
      const save = (v) => {
        if (!mr.ready) return toast('The printer isn\'t ready.', 'err');
        v = Math.max(-0.3, Math.min(0.3, +v || 0));
        attempt(() => mr.gcode(`SAVE_VARIABLE VARIABLE=squish_${k} VALUE=${v.toFixed(3)}`), `${m.label}: ${fil.fmtSquish(v)}`);
      };
      return el('div', { class: 'squish-row' },
        el('span', {}, m.label), input, el('i', { class: 'muted small' }, 'mm'),
        el('button', { class: 'btn sm', onclick: () => save(input.value) }, 'Save'),
        el('button', { class: 'btn sm ghost', title: `Default ${fil.fmtSquish(m.squish)}`, onclick: () => save(m.squish) }, 'Default'));
    }));
  };
  fil.materials().then((m) => { mats = m; render(); });
  mr.on('status', (st) => { if (st && 'save_variables' in st) render(); });
  return card;
}

// --------------------------------------------------------------- size calibration

// Print an L-shaped plate (sliced with no corrections), measure eight sizes
// with calipers, and the server works out how much this filament prints too
// small or big. Saved per filament: the slicer then scales every print and
// fixes the outsides; holes go to SnorbCAD's printer fit.
const pct = (s) => `${Math.abs((s - 1) * 100).toFixed(2)} % ${s < 1 ? 'small' : 'big'}`;
const mm = (v, d = 2) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)} mm`;

function sizeSummary(c) {
  return `X ${pct(c.sx)}, Y ${pct(c.sy)}, outsides ${c.outside >= 0 ? '+' : '−'}${Math.abs(c.outside).toFixed(2)} mm, holes ${c.hole_fit.toFixed(2)} mm small`;
}

function sizePicture() {
  // Seen from above, front of the bed at the bottom (mm, Y flipped for SVG).
  const Y = (y) => 100 - y;
  const hex = (cx, cy, af) => {
    const r = af / 2 / Math.cos(Math.PI / 6);
    return Array.from({ length: 6 }, (_, k) => `${(cx + r * Math.cos(k * Math.PI / 3)).toFixed(2)},${(cy + r * Math.sin(k * Math.PI / 3)).toFixed(2)}`).join(' ');
  };
  const tag = (n, x, y) => `<g class="sz-tag"><circle cx="${x}" cy="${y}" r="4.2"/><text x="${x}" y="${y + 1.6}">${n}</text></g>`;
  const dimH = (x0, x1, y) => `<path class="sz-dim" d="M${x0} ${y}H${x1}M${x0} ${y - 2}v4M${x1} ${y - 2}v4"/>`;
  const dimV = (x, y0, y1) => `<path class="sz-dim" d="M${x} ${y0}V${y1}M${x - 2} ${y0}h4M${x - 2} ${y1}h4"/>`;
  const svg = `<svg viewBox="-16 -8 152 126" class="sz-pic" role="img" aria-label="The size test plate seen from above, with the eight measurements numbered">
    <path class="sz-body" d="M0 ${Y(0)}H120V${Y(20)}H20V${Y(100)}H0Z"/>
    <circle class="sz-hole" cx="30" cy="${Y(10)}" r="2.5"/><circle class="sz-hole" cx="50" cy="${Y(10)}" r="5"/>
    <polygon class="sz-hole" points="${hex(70, Y(10), 11)}"/><circle class="sz-hole" cx="90" cy="${Y(10)}" r="7"/>
    ${dimH(0, 120, 108)}${tag(1, 60, 108)}
    ${dimH(0, 20, Y(70))}${tag(2, 10, Y(70) - 6)}
    ${dimV(-8, 0, 100)}${tag(3, -8, 50)}
    ${dimV(110, Y(20), Y(0))}${tag(4, 110, Y(20) - 6)}
    ${tag(5, 30, Y(26))}${tag(6, 50, Y(26))}${tag(7, 70, Y(26))}${tag(8, 90, Y(26))}
    <text class="sz-note" x="60" y="${Y(40)}">front of the bed ↓</text>
  </svg>`;
  const box = el('div', { class: 'sz-pic-wrap' });
  box.innerHTML = svg;
  return box;
}

function sizeCard() {
  const matSel = el('select', { id: 'sz-mat' });
  const inputs = el('div', { class: 'sz-inputs' });
  const result = el('div', { class: 'sz-result muted small' });
  const saved = el('div', { class: 'sz-saved small' });
  let measures = [], mats = {}, last = null;

  const card = el('div', { class: 'card wide' },
    el('div', { class: 'panel-h' }, 'Size calibration'),
    el('p', { class: 'muted small' }, 'Makes prints come out the size you drew them. Print the test plate, let it cool, measure the eight numbered sizes with calipers and type them in. It works out how much this filament prints too small or big; the slicer then fixes every print, and holes are handled by SnorbCAD\'s printer fit.'),
    el('div', { class: 'row' }, el('label', {}, 'Filament ', matSel),
      el('button', { class: 'btn sm', onclick: printPlate }, 'Print the test plate')),
    el('div', { class: 'sz-layout' }, sizePicture(),
      el('div', {}, inputs,
        el('p', { class: 'muted small' }, 'Measure the arms a little above the bottom (the first layer spreads). Holes: measure across in two directions and type the average. The hex hole is across the flats.'),
        el('div', { class: 'row' }, el('button', { class: 'btn sm primary', onclick: () => work(false) }, 'Work it out')),
        result)),
    el('div', { class: 'panel-h small' }, 'Saved'), saved);

  function matLabel(k) { return mats[k]?.label || k; }

  function renderInputs() {
    inputs.replaceChildren(...measures.map((m, i) => el('label', { class: 'sz-in' },
      el('b', {}, `${i + 1}`), el('span', {}, m.label),
      el('input', { type: 'number', step: '0.01', min: '0', 'data-sz': m.key, placeholder: m.size.toFixed(2) }),
      el('i', { class: 'muted' }, 'mm'))));
  }

  async function renderSaved() {
    const r = await (await fetch(`/studio-api/calibration/size?printer=${encodeURIComponent(mr.printerId)}`)).json();
    measures = r.measures; if (!inputs.childElementCount) renderInputs();
    const rows = Object.entries(r.saved || {});
    saved.replaceChildren(...(rows.length ? rows.map(([k, c]) => el('div', { class: 'sz-row' },
      el('b', {}, matLabel(k)), el('span', {}, `${sizeSummary(c)} · ${c.borrowed ? 'printer 1\u2019s, used until this printer is measured' : c.date || ''}`),
      c.borrowed ? null : el('button', { class: 'btn sm ghost', onclick: () => forget(k) }, 'Forget'))) :
      [el('span', { class: 'muted' }, 'Nothing saved yet: prints are sliced at the size drawn.')]));
  }

  function readings() {
    const out = {};
    for (const f of inputs.querySelectorAll('[data-sz]')) if (f.value !== '') out[f.dataset.sz] = +f.value;
    return out;
  }

  async function work(save) {
    const key = matSel.value;
    try {
      const r = await fetch('/studio-api/calibration/size', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ material: key, measured: save && last ? last.measured : readings(), save, printer: mr.printerId }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Failed');
      if (save) {
        toast(`Saved for ${matLabel(key)}`, 'ok');
        window.dispatchEvent(new CustomEvent('sizecal-changed'));
        result.replaceChildren(); last = null;
        return renderSaved();
      }
      last = j;
      const holes = Object.entries(j.holes).map(([k, v]) => `${measures.find((m) => m.key === k)?.label}: ${mm(v)}`).join(' · ');
      result.replaceChildren(
        el('p', {}, el('b', {}, 'Size: '), `prints ${pct(j.sx)} in X and ${pct(j.sy)} in Y. Every print is scaled to make up for it.`),
        el('p', {}, el('b', {}, 'Outsides: '), Math.abs(j.outside) < 0.005 ? 'already right.' :
          `${mm(Math.abs(j.outside))} per side too ${j.outside > 0 ? 'big' : 'small'}. The slicer moves the walls to fix it.`),
        el('p', {}, el('b', {}, 'Holes: '), `print ${mm(j.hole_fit)} small across, after the fixes above. That becomes SnorbCAD's printer fit for new parts (and a "Use" button on existing ones).`),
        el('p', {}, `Each hole was small by: ${holes}. If one is far from the others, re-measure it.`),
        el('button', { class: 'btn sm primary', onclick: () => work(true) }, `Save for ${matLabel(key)}`));
    } catch (e) { toast(e.message, 'err', 9000); }
  }

  async function forget(k) {
    if (!await confirmBox(`Forget the ${matLabel(k)} size calibration?`, 'Prints with this filament go back to the size drawn, with no corrections.', 'Forget')) return;
    await attempt(() => fetch(`/studio-api/calibration/size/${encodeURIComponent(k)}?printer=${encodeURIComponent(mr.printerId)}`, { method: 'DELETE' }), 'Forgotten');
    window.dispatchEvent(new CustomEvent('sizecal-changed'));
    renderSaved();
  }

  async function printPlate() {
    const key = matSel.value;
    if (!await confirmBox(`Size test plate – ${matLabel(key)}`,
      'An L-shaped plate 120 × 100 mm, 3 mm thick, with four holes (about 50 minutes). It is sliced with no size corrections, so it shows what the printer really does. It appears in Files when ready.', 'Create')) return;
    toast('Slicing the size test plate…');
    try {
      const r = await fetch('/studio-api/calibration/size_test', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ material: key, printer: mr.printerId }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Failed');
      for (let i = 0; i < 180; i++) {
        await new Promise((res) => setTimeout(res, 1000));
        const st = await (await fetch(`/studio-api/jobs/${j.id}`)).json();
        if (st.state === 'done') { toast(`Ready: ${st.file}`, 'ok'); app.prepare.previewFile(st.file); return; }
        if (st.state === 'error') throw new Error(st.message);
      }
    } catch (e) { toast(e.message, 'err', 9000); }
  }

  matSel.onchange = () => { result.replaceChildren(); last = null; };
  fil.materials().then((m) => {
    mats = m;
    const cur = m[fil.selectedMaterial()] ? fil.selectedMaterial() : 'pla';
    matSel.replaceChildren(...Object.entries(m).map(([k, v]) => el('option', { value: k, selected: k === cur }, v.label)));
    renderSaved().catch(() => saved.replaceChildren(el('span', { class: 'muted' }, 'Couldn\'t load the saved calibrations.')));
  });
  return card;
}

function calPrint(title, text, fn) {
  return el('div', { class: 'calprint' }, el('b', {}, title), el('p', {}, text),
    el('button', { class: 'btn sm', onclick: fn }, 'Create'));
}

// Boxes [x0,y0,z0,x1,y1,z1] -> binary STL ArrayBuffer.
function boxesSTL(boxes) {
  const tris = [];
  for (const [x0, y0, z0, x1, y1, z1] of boxes) {
    const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
    const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
    const nrm = [[0, 0, -1], [0, 0, -1], [0, 0, 1], [0, 0, 1], [0, -1, 0], [0, -1, 0], [1, 0, 0], [1, 0, 0], [0, 1, 0], [0, 1, 0], [-1, 0, 0], [-1, 0, 0]];
    f.forEach((t, i) => tris.push([nrm[i], v[t[0]], v[t[1]], v[t[2]]]));
  }
  const buf = new ArrayBuffer(84 + 50 * tris.length);
  const dv = new DataView(buf);
  dv.setUint32(80, tris.length, true);
  let o = 84;
  for (const t of tris) { for (const p of t) for (const c of p) { dv.setFloat32(o, c, true); o += 4; } o += 2; }
  return buf;
}

function boxModel(name, boxes) {
  app.prepare.addFiles([{ name, buffer: boxesSTL(boxes) }], { saveToLibrary: false });
  app.show('prepare');
}

function firstLayerTest() {
  // Squares under where the probe measured: near each corner and the middle.
  const s = 30, m = 25, h = 0.2;
  const xs = [m, BED.x - m - s], ys = [m, BED.y - m - s];
  const boxes = [];
  for (const x of xs) for (const y of ys) boxes.push([x, y, 0, x + s, y + s, h]);
  boxes.push([BED.x / 2 - s / 2, BED.y / 2 - s / 2, 0, BED.x / 2 + s / 2, BED.y / 2 + s / 2, h]);
  boxModel('cal_first_layer.stl', boxes);
  toast('Slice it with "Standard" quality; watch the first layer and use the live Z buttons on the Print tab to fine-tune.', '', 10000);
}

function bridgeTest() {
  const boxes = [[0, 0, 0, 120, 12, 1]];
  let x = 0;
  for (const span of [10, 20, 30, 40, 50]) {
    if (x + 6 + span + 6 > 120) break;
    boxes.push([x, 0, 1, x + 4, 12, 12], [x + 4 + span, 0, 1, x + 8 + span, 12, 12], [x, 0, 12, x + 8 + span, 12, 14]);
    x += 8 + span + 4;
  }
  boxModel('cal_bridges.stl', boxes);
}

async function tempTower() {
  const mats = await fil.materials();
  const key = mats[fil.selectedMaterial()] ? fil.selectedMaterial() : 'pla';
  const m = mats[key] || { label: 'PLA', tower: [220, 190] };
  const [hot, cool] = m.tower;
  const blocks = Math.round((hot - cool) / 5) + 1;
  if (!await confirmBox(`Temperature tower – ${m.label}`,
    `${blocks} blocks from ${hot} °C down to ${cool} °C in 5° steps (about ${Math.round(blocks * 8.5 / 5) * 5} minutes). Uses the filament picked on the Prepare page. It appears in Files when ready.`, 'Create')) return;
  toast('Slicing the temperature tower…');
  try {
    const r = await fetch('/studio-api/calibration/temp_tower', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ material: key, start: hot, end: cool, step: 5, printer: mr.printerId }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Failed');
    for (let i = 0; i < 120; i++) {
      await new Promise((res) => setTimeout(res, 1000));
      const st = await (await fetch(`/studio-api/jobs/${j.id}`)).json();
      if (st.state === 'done') { toast(`Ready: ${st.file}`, 'ok'); app.prepare.previewFile(st.file); return; }
      if (st.state === 'error') throw new Error(st.message);
    }
  } catch (e) { toast(e.message, 'err', 9000); }
}

// --------------------------------------------------------------- extruder

function extruderCard() {
  const step = (n, text, ...kids) => el('div', { class: 'estep' }, el('b', {}, `${n}.`), el('div', {}, el('p', { class: 'small' }, text), ...kids));
  return el('div', { class: 'card' },
    el('div', { class: 'panel-h' }, 'Extruder calibration'),
    el('p', { class: 'muted small' }, 'Checks that asking for 100 mm of filament really feeds 100 mm. Fixes thin or blobby prints across the board.'),
    step(1, 'Load filament, then heat the nozzle.', el('button', { class: 'btn sm', onclick: () => attempt(() => mr.gcode('SET_HEATER_TEMPERATURE HEATER=extruder TARGET=210'), 'Heating to 210 °C') }, 'Heat to 210 °C')),
    step(2, 'With a marker, make a mark on the filament exactly 120 mm above where it enters the extruder.'),
    step(3, 'Feed 100 mm slowly (takes about 2 minutes).', el('button', { class: 'btn sm', onclick: feed100 }, 'Extrude 100 mm')),
    step(4, 'Measure from the extruder entrance to your mark now.',
      el('div', { class: 'row' }, el('input', { type: 'number', id: 'esteps-left', step: '0.5', placeholder: 'mm left' }),
        el('button', { class: 'btn sm primary', onclick: saveRotation }, 'Calculate & save'))),
    el('p', { class: 'muted small', id: 'esteps-current' }));
}

async function feed100() {
  if (busy()) return;
  if ((mr.printer.extruder?.temperature || 0) < 190) return toast('Wait until the nozzle is at least 190 °C.', 'err');
  await attempt(() => mr.gcode('M83\nG1 E100 F60'), 'Done – now measure to your mark');
}

async function saveRotation() {
  const left = parseFloat($('#esteps-left').value);
  if (!(left >= 0 && left < 60)) return toast('Enter how many mm are left between the extruder and the mark (normally 10–30).', 'err');
  const actual = 120 - left;
  const q = await mr.call('printer.objects.query', { objects: { configfile: ['settings'] } });
  const old = q.status.configfile.settings.extruder.rotation_distance;
  const next = +(old * actual / 100).toFixed(3);
  const pct = ((actual - 100)).toFixed(1);
  if (Math.abs(actual - 100) < 0.5) return toast(`It fed ${actual.toFixed(1)} mm – already accurate. Nothing to change.`, 'ok', 8000);
  if (!await confirmBox('Save extruder calibration?', `It fed ${actual.toFixed(1)} mm instead of 100 (${pct > 0 ? '+' : ''}${pct} mm). rotation_distance changes from ${old} to ${next}. Klipper restarts.`, 'Save')) return;
  await attempt(async () => {
    const text = await (await fetch(mr.fileUrl('config', 'printer.cfg'), { cache: 'no-store' })).text();
    const lines = text.split('\n');
    let section = '', done = false;
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^\[([^\]]+)\]/);
      if (m) section = m[1].trim();
      if (section === 'extruder' && /^rotation_distance\s*:/.test(lines[i])) {
        lines[i] = `rotation_distance: ${next}  # calibrated ${new Date().toLocaleDateString()} (was ${old})`;
        done = true;
        break;
      }
    }
    if (!done) throw new Error('Couldn\'t find rotation_distance under [extruder] in printer.cfg');
    await mr.upload(new File([text], 'printer.cfg.bak-extruder'), 'config');
    await mr.upload(new File([lines.join('\n')], 'printer.cfg'), 'config');
    await mr.call('printer.firmware_restart');
  }, 'Extruder calibrated – Klipper is restarting');
}

// --------------------------------------------------------------- config

let cfgFile = null;
async function loadConfigList() {
  try {
    const files = (await mr.call('server.files.list', { root: 'config' }))
      .filter((f) => /\.(cfg|conf)$/.test(f.path) && !/^printer-\d{8}_\d{6}\.cfg$/.test(f.path))
      .sort((a, b) => (a.path === 'printer.cfg' ? -1 : b.path === 'printer.cfg' ? 1 : a.path.localeCompare(b.path)));
    $('#cfg-files').replaceChildren(...files.map((f) => el('button', { onclick: (e) => openConfig(f.path, e.target) }, f.path)));
    $('#cfg-files').firstChild?.click();
  } catch (e) { /* ignore */ }
}

async function openConfig(path, btn) {
  const r = await fetch(mr.fileUrl('config', path), { cache: 'no-store' });
  $('#cfg-text').value = await r.text();
  cfgFile = path;
  $('#cfg-name').textContent = path;
  document.querySelectorAll('#cfg-files button').forEach((b) => b.classList.toggle('active', b === btn));
}

async function saveConfig(restart) {
  if (!cfgFile) return;
  if (restart && mr.busy) return toast('Not while printing.', 'err');
  await attempt(async () => {
    // Keep the previous version next to it.
    const old = await (await fetch(mr.fileUrl('config', cfgFile), { cache: 'no-store' })).text();
    await mr.upload(new File([old], `${cfgFile}.bak`), 'config');
    await mr.upload(new File([$('#cfg-text').value], cfgFile), 'config');
    if (restart) {
      await mr.call(cfgFile === 'moonraker.conf' ? 'machine.services.restart' : 'printer.firmware_restart',
        cfgFile === 'moonraker.conf' ? { service: 'moonraker' } : {});
    }
  }, restart ? 'Saved – restarting' : 'Saved');
}

async function showLogTail() {
  const pre = $('#log-tail');
  pre.classList.toggle('hidden');
  if (pre.classList.contains('hidden')) return;
  pre.textContent = 'Loading…';
  try {
    const r = await fetch(`${mr.base}/server/files/klippy.log`, { headers: { Range: 'bytes=-60000' } });
    const text = await r.text();
    pre.textContent = text.split('\n').filter((l) => !l.startsWith('Stats ')).slice(-200).join('\n');
    pre.scrollTop = pre.scrollHeight;
  } catch (e) { pre.textContent = e.message; }
}

async function power(what) {
  const msg = what === 'reboot'
    ? 'The Pi restarts (about a minute). Any print in progress will stop.'
    : 'The Pi shuts down. You\'ll need to switch it off and on to bring it back.';
  if (!await confirmBox(what === 'reboot' ? 'Reboot the Pi?' : 'Shut down the Pi?', msg, what === 'reboot' ? 'Reboot' : 'Shut down', true)) return;
  attempt(() => mr.call(`machine.${what}`));
}
