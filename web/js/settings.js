// Settings (the gear in the top bar): which Snorb apps show on this copy of SnorbStudio.
// The choice is kept by the computer that serves SnorbStudio (/studio-api/settings), so
// everyone who opens this copy sees the same apps; another copy keeps its own choice.

import { $, $$, el, toast, confirmBox } from './ui.js';

// `startsOn: 'office'` = a new app that starts switched off, except on the office copy
// (owner rule for SnorbBurn and anything else the printer's Pi has no use for).
export const APPS = [
  { id: 'design', name: 'SnorbCAD', what: 'Design parts' },
  { id: 'cam', name: 'SnorbCAM', what: 'Lay parts on a sheet and make cut files for the ShopBot' },
  { id: 'cut', name: 'SnorbCut', what: 'The ShopBot: watch, pause or stop a cut' },
  { id: 'burn', name: 'SnorbBurn', what: 'The laser engravers: design, send and watch a burn', startsOn: 'office' },
  { id: 'print', name: 'SnorbPrint', what: 'The 3D printer', needsPrinter: true },
];

export function initSettings(app, office, appOf, lastPageOf) {
  const list = APPS.filter((a) => !(office && a.needsPrinter));
  let choice = {};   // app id -> true/false once someone has chosen here; otherwise the app's own start
  try { choice = JSON.parse(localStorage.getItem('studio.apps') || '{}') || {}; } catch (e) { choice = {}; }
  const startsOn = (a) => (a.startsOn === 'office' ? office : true);
  const shown = (id) => { const a = list.find((x) => x.id === id); return !!a && (typeof choice[id] === 'boolean' ? choice[id] : startsOn(a)); };

  function apply() {
    $$('#tabs button').forEach((b) => b.classList.toggle('hidden', !shown(b.dataset.app)));
    // the page in view belongs to an app that was just switched off: go to the first one left
    if (app.page && !shown(appOf[app.page])) {
      const first = list.find((a) => shown(a.id));
      if (first) app.show(lastPageOf(first.id));
    }
  }
  function take(apps) {
    choice = {};
    for (const a of list) if (apps && typeof apps[a.id] === 'boolean') choice[a.id] = apps[a.id];
    if (!list.some((a) => shown(a.id))) choice = {};   // never an empty bar
    try { localStorage.setItem('studio.apps', JSON.stringify(choice)); } catch (e) { /* ignore */ }
    apply();
  }

  async function open() {
    const boxes = list.map((a) => el('label', { class: 'set-app' },
      el('input', { type: 'checkbox', 'data-app': a.id, checked: shown(a.id) }),
      el('span', {}, el('b', {}, a.name), el('span', { class: 'muted small' }, a.what))));
    const body = el('div', {},
      el('p', { class: 'small muted' }, 'Choose which apps show in the bar on this copy of SnorbStudio. Nothing is deleted: an app you switch off keeps its saved work and comes back when you switch it on.'),
      ...boxes);
    if (!await confirmBox('Settings', body, 'Save')) return;
    const apps = {};
    for (const b of boxes) { const i = b.querySelector('input'); apps[i.dataset.app] = i.checked; }
    if (!Object.values(apps).some(Boolean)) { toast('Keep at least one app switched on.', 'err'); return; }
    try {
      const r = await fetch('/studio-api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apps }) });
      if (!r.ok) throw new Error(`the server answered ${r.status}`);
      take((await r.json()).apps);
      toast('Settings saved', 'ok');
    } catch (e) { toast(`Settings were not saved: ${e.message}`, 'err', 7000); }
  }

  $('#settings-btn').onclick = open;
  apply();
  fetch('/studio-api/settings').then((r) => (r.ok ? r.json() : null)).then((s) => { if (s && s.apps) take(s.apps); }).catch(() => {});
  return shown;
}
