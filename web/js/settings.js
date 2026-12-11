// Settings (the gear in the top bar): which Snorb apps show on this copy of SnorbStudio.
// The choice is kept by the computer that serves SnorbStudio (/studio-api/settings), so
// everyone who opens this copy sees the same apps; another copy keeps its own choice.
// Which laser engravers show is different: that is kept in the browser (localStorage
// `studio.burn.hidden`), so each engraver's own computer can show just its own.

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

  // ---- software updates (the office copy; the printer's Pi has its own card under Maintenance)
  let upd = null;
  const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const mark = () => $('#settings-btn').classList.toggle('has-update', !!(upd && upd.behind));
  async function updAsk(path) {
    const r = await fetch(`/studio-api/update${path}`, { method: path ? 'POST' : 'GET' });
    if (!r.ok) throw new Error(`the server answered ${r.status}`);
    upd = await r.json(); mark();
    return upd;
  }
  function updateBox() {
    const body = el('div', { class: 'small' }, 'Looking…');
    const check = el('button', { class: 'btn sm ghost', type: 'button' }, 'Check now');
    const run = async (path, btn, label) => {
      btn.disabled = true; btn.textContent = label;
      try {
        const u = await updAsk(path);
        if (u.restarting) {
          body.replaceChildren(el('p', { class: 'upd-note' }, 'Installed. SnorbStudio is restarting; this page reloads in a moment.'));
          setTimeout(() => location.reload(), 4000);
          return;
        }
      } catch (e) { toast(`That did not work: ${e.message}`, 'err', 7000); }
      render();
    };
    check.onclick = () => run('/check', check, 'Checking…');
    function render() {
      check.disabled = false; check.textContent = 'Check now';
      const u = upd;
      if (!u) return body.replaceChildren(el('p', { class: 'muted' }, 'Could not ask this copy about updates.'));
      if (!u.git) return body.replaceChildren(el('p', { class: 'muted' }, "This copy was not installed from GitHub, so it can't update itself."));
      const v = u.version || {};
      const rows = [el('p', {}, 'Installed: ', el('b', {}, v.subject || '?'), el('span', { class: 'muted' }, ` (${v.sha || '?'}${v.date ? ', ' + when(v.date) : ''})`))];
      if (u.behind) {
        const go = el('button', { class: 'btn sm primary', type: 'button' }, 'Install now');
        go.onclick = () => run('/install', go, 'Installing…');
        rows.push(el('p', { class: 'upd-note' }, `${u.behind} update${u.behind > 1 ? 's' : ''} ready:`),
          el('ul', { class: 'upd-list' }, ...u.commits.map((c) => el('li', {}, c.subject, el('span', { class: 'muted' }, ` – ${when(c.date)}`)))), go);
      } else {
        rows.push(el('p', { class: 'muted' }, u.checked ? `Up to date – last checked ${when(u.checked * 1000)}.` : 'Not checked yet since SnorbStudio started.'));
      }
      if (u.error) rows.push(el('p', { class: 'upd-err' }, u.error));
      body.replaceChildren(...rows);
    }
    updAsk('').catch(() => { upd = null; }).then(render);
    return el('div', { class: 'set-upd' }, el('div', { class: 'set-upd-h' }, el('b', {}, 'Software updates'), check),
      el('p', { class: 'small muted' }, 'This copy follows SnorbStudio on GitHub. It looks once when it starts, and when you press Check now.'), body);
  }
  if (office) setTimeout(() => updAsk('').catch(() => {}), 40000);     // after the copy's own look at start-up: mark the gear

  // ---- which laser engravers show in this browser (SnorbBurn reads the same key and listens for the event)
  const BURN_HIDDEN = 'studio.burn.hidden';
  const getJ = async (url) => { const c = new AbortController(), t = setTimeout(() => c.abort(), 3000); try { const r = await fetch(url, { signal: c.signal }); return r.ok ? await r.json() : null; } catch (e) { return null; } finally { clearTimeout(t); } };
  async function lasersBox() {
    if (!list.some((a) => a.id === 'burn')) return null;
    const [ms, here] = await Promise.all([getJ('/burn-api/machines'), getJ('/burn-api/here')]);
    const mine = here && here.here ? String(here.id) : '';
    const all = ms && Array.isArray(ms.machines) ? ms.machines.map((m) => ({ id: String(m.id), name: String(m.name || m.id) })) : [];
    if (mine && !all.some((m) => m.id === mine)) all.unshift({ id: mine, name: String(here.name || 'This engraver') });
    if (all.length < 2) return null;
    let hidden = []; try { hidden = JSON.parse(localStorage.getItem(BURN_HIDDEN) || '[]') || []; } catch (e) { hidden = []; }
    const rows = all.map((m) => el('label', { class: 'set-app' },
      el('input', { type: 'checkbox', 'data-laser': m.id, checked: m.id === mine || !hidden.includes(m.id), disabled: m.id === mine }),
      el('span', {}, el('b', {}, m.name), el('span', { class: 'muted small' }, m.id === mine ? 'The laser on this computer: always shown here' : 'Show this laser in SnorbBurn on this computer'))));
    const box = el('div', { class: 'set-lasers' }, el('p', { class: 'set-lasers-h' }, el('b', {}, 'Lasers shown on this computer')),
      el('p', { class: 'small muted' }, 'Unlike the apps above, this choice is kept in this browser only. Each laser\u2019s computer can show just its own laser, and switching one off here changes nothing anywhere else.'), ...rows);
    box.save = () => {
      const off = rows.map((r) => r.querySelector('input')).filter((i) => !i.checked && !i.disabled).map((i) => i.dataset.laser);
      if (!mine && off.length === all.length) { toast('Keep at least one laser showing. The lasers were left as they were.', 'err'); return; }
      const keep = hidden.filter((id) => !all.some((m) => m.id === id));   // lasers that are not on the list right now stay as they were
      try { localStorage.setItem(BURN_HIDDEN, JSON.stringify([...keep, ...off])); } catch (e) { /* ignore */ }
      window.dispatchEvent(new Event('studio-burn-shown'));
    };
    return box;
  }

  async function open() {
    const lasers = await lasersBox();
    const boxes = list.map((a) => el('label', { class: 'set-app' },
      el('input', { type: 'checkbox', 'data-app': a.id, checked: shown(a.id) }),
      el('span', {}, el('b', {}, a.name), el('span', { class: 'muted small' }, a.what))));
    const body = el('div', {},
      el('p', { class: 'small muted' }, 'Choose which apps show in the bar on this copy of SnorbStudio. Nothing is deleted: an app you switch off keeps its saved work and comes back when you switch it on.'),
      ...boxes, lasers, office ? updateBox() : null);
    if (!await confirmBox('Settings', body, 'Save')) return;
    const apps = {};
    for (const b of boxes) { const i = b.querySelector('input'); apps[i.dataset.app] = i.checked; }
    if (!Object.values(apps).some(Boolean)) { toast('Keep at least one app switched on.', 'err'); return; }
    if (lasers) lasers.save();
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
