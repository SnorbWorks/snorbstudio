// Filament presets (served by the slicing helper) shared by the Prepare,
// Control, Print and Maintenance pages, plus the per-filament first-layer
// "squish" the printer remembers (SAVE_VARIABLE squish_<key>).
//
// Squish is a Z change relative to PLA: + raises the nozzle (less squish),
// - lowers it.  PLA is the reference, so its squish is always 0 and its
// tuning lives in the probe Z offset.

import { mr, printerKey } from './moonraker.js';

const SETTINGS_KEY = printerKey('studio.printSettings', true);
let info = null;

export async function loadInfo() {
  if (!info) info = fetch(`/studio-api/info?printer=${encodeURIComponent(mr.printerId)}`).then((r) => r.json()).catch((e) => { info = null; throw e; });
  return info;
}

// This printer's own setup, kept on the Pi so every device sees the same: {feed, print, edits}
// (see PRINTER_SETTINGS in server/studio_server.py). null when the Pi cannot be asked.
let setup = null;
const SETUP_URL = () => `/studio-api/printer-settings/${encodeURIComponent(mr.printerId)}`;
export function printerSetup() {
  if (!setup) setup = fetch(SETUP_URL(), { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return setup;
}
const sent = {}; let waiting = {}, sendTimer = 0;
/** Note what the Pi already holds for a part of the setup, so it is not sent straight back. */
export function setupKnown(part, value) { sent[part] = JSON.stringify(value); }
/** Keep a part of the setup ('print', 'edits' or 'feed') on the Pi. Sends only what changed, a moment later. */
export function saveSetup(part, value) {
  const text = JSON.stringify(value);
  if (sent[part] === text) { delete waiting[part]; return Promise.resolve(true); }
  waiting[part] = value;
  clearTimeout(sendTimer);
  return new Promise((done) => {
    sendTimer = setTimeout(async () => {
      const patch = waiting; waiting = {};
      if (!Object.keys(patch).length) return done(true);
      try {
        const r = await fetch(SETUP_URL(), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
        if (!r.ok) throw new Error(String(r.status));
        for (const [k, v] of Object.entries(patch)) sent[k] = JSON.stringify(v);
        const now = await r.json(); setup = Promise.resolve(now);
        done(true);
      } catch (e) { done(false); }
    }, part === 'feed' ? 0 : 800);
  });
}
/** The feed changed: filament presets (retraction) must be read again. */
export function forgetInfo() { info = null; }

export async function materials() {
  try { return (await loadInfo()).materials || {}; } catch (e) { return {}; }
}

export function savedSquish(key) {
  const v = mr.printer.save_variables?.variables?.[`squish_${key}`];
  return v == null ? null : +v;
}

export function squishFor(mats, key) {
  if (key === 'pla') return 0;
  const s = savedSquish(key);
  return s != null ? s : (mats[key]?.squish ?? 0);
}

export function fmtSquish(z) {
  if (Math.abs(z) < 0.0005) return '±0 (same as PLA)';
  return `${z > 0 ? '+' : '−'}${Math.abs(z).toFixed(2)} mm (${z > 0 ? 'less' : 'more'} squish)`;
}

// The filament picked on the Prepare page (remembered in the browser).
export function selectedMaterial() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}').material || 'pla'; } catch (e) { return 'pla'; }
}

// What the running print's PRINT_START applied ({material, squish}).
export function activeFilament() {
  const f = mr.printer['gcode_macro _STUDIO_FILAMENT'] || {};
  return { material: f.material || '', squish: +(f.squish || 0) };
}

// Saved size calibrations ({material: {sx, sy, outside, hole_fit, date}}).
let sizeCals = null;
export async function sizeCal() {
  if (!sizeCals) sizeCals = fetch(`/studio-api/calibration/size?printer=${encodeURIComponent(mr.printerId)}`).then((r) => r.json()).then((j) => j.saved || {}).catch(() => { sizeCals = null; return {}; });
  return sizeCals;
}
window.addEventListener('sizecal-changed', () => { sizeCals = null; });
