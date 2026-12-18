// Settings (the gear in the top bar): which Snorb apps show on this copy of SnorbStudio.
// The choice is kept by the computer that serves SnorbStudio (/studio-api/settings), so
// everyone who opens this copy sees the same apps; another copy keeps its own choice.
// Software updates are here too, on every copy (the office copy's own, or the printer Pi's:
// server/updater.py, which installs only while the printers are idle).
// Which laser engravers show is different: that is kept in the browser (localStorage
// `studio.burn.hidden`), so each engraver's own computer can show just its own.

import { $, $$, el, toast, confirmBox, attempt, fmtDate, reloadHold } from './ui.js';
import { mr } from './moonraker.js';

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

  // ---- software updates on the office copy (the printer's Pi has its own flavour, below)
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

  // ---- software updates on the printer's Pi (server/updater.py): it checks once per start-up, after the
  // services settle, and installs when the printers are idle. The gear wears a dot while one is waiting.
  let pu = null, piBody = null, following = false, loadedSha = null;
  const isoDate = (s) => fmtDate(Date.parse(s) / 1000);
  async function piAsk(path, body) {
    const r = await fetch(`/studio-api/update${path}`, {
      method: path ? 'POST' : 'GET',
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Failed');
    pu = j;
    piRender();
    return j;
  }
  // The page's own code is whatever was installed when it loaded; after an
  // update it reloads itself (owner's choice, like the office copy) after a
  // 10 s count, waiting while a reload would lose something (reloadHold).
  let reloadTimer = null, reloadOff = false;
  function checkPageVersion(u) {
    const sha = u?.version?.sha;
    if (!sha) return;
    if (!loadedSha) loadedSha = sha;
    if (sha === loadedSha) return;
    $('#update-banner').classList.remove('hidden');
    if (reloadTimer || reloadOff) return;
    const subject = u.version.subject;
    let left = 10;
    const tick = () => {
      const hold = reloadHold();
      if (hold) { left = 10; $('#ub-msg').textContent = ` – it reloads by itself once ${hold}.`; return; }
      if (left <= 0) { clearInterval(reloadTimer); location.reload(); return; }
      $('#ub-msg').textContent = ` – reloading in ${left} s for the new version (${subject}).`;
      left--;
    };
    tick();
    reloadTimer = setInterval(tick, 1000);
  }
  // SnorbStudio restarts mid-install, so keep asking (failures included)
  // until it answers as not installing - for up to 3 minutes.
  async function followInstall() {
    if (following) return;
    following = true;
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      try { if (!(await piAsk('')).installing) break; } catch (e) { /* restarting */ }
    }
    following = false;
  }
  async function installUpdate() {
    if (mr.busy) return toast('Not while a print is running.', 'err');
    // this takes over the Settings box, which closes with it
    if (!await confirmBox('Install the update?', 'SnorbStudio restarts (about 10 seconds). If the update changes the printer macros, Klipper restarts too. If anything fails to start, it goes back to the current version by itself.', 'Install')) return;
    attempt(() => piAsk('/install'), 'Installing…');
  }
  function piRender() {
    const u = pu;
    checkPageVersion(u);
    $('#settings-btn').classList.toggle('has-update', !!(u && u.behind && !u.installing));
    if (u && u.installing) followInstall();
    const box = piBody;
    if (!box || !box.isConnected) return;
    if (!u) return box.replaceChildren(el('p', { class: 'muted' }, 'Could not ask the Pi about updates.'));
    if (!u.git) {
      return box.replaceChildren(el('p', { class: 'muted' },
        'This copy was installed by hand, so it can\'t update itself. Re-install it from GitHub once to turn updates on.'));
    }
    const v = u.version || {};
    const rows = [el('p', {}, 'Installed: ', el('b', {}, v.subject || '?'),
      el('span', { class: 'muted' }, ` (${v.sha || '?'}${v.date ? ', ' + isoDate(v.date) : ''})`))];
    if (u.installing) {
      rows.push(el('p', { class: 'upd-note' }, 'Installing the update… SnorbStudio restarts by itself, then this page reconnects.'));
    } else if (u.behind) {
      rows.push(el('p', { class: 'upd-note' }, `${u.behind} update${u.behind > 1 ? 's' : ''} ready:`),
        el('ul', { class: 'upd-list' }, ...u.commits.map((c) =>
          el('li', {}, c.subject, el('span', { class: 'muted' }, ` – ${isoDate(c.date)}`)))),
        el('p', { class: 'muted' }, u.auto
          ? 'It installs by itself the next time the printer is idle (not printing, heaters off). Or:'
          : 'Automatic updates are off.'),
        el('button', { class: 'btn sm primary', type: 'button', onclick: installUpdate }, 'Install now'));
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
      attempt(() => piAsk('/auto', { auto: auto.checked }), auto.checked ? 'Automatic updates on' : 'Automatic updates off') });
    rows.push(el('label', { class: 'chk' }, auto, ' Install updates automatically when the printer is idle'));
    if (u.repo) rows.push(el('p', { class: 'muted' }, 'From ', el('a', { href: u.repo.replace(/\.git$/, ''), target: '_blank' }, u.repo.replace(/^https:\/\/github.com\//, '').replace(/\.git$/, ''))));
    box.replaceChildren(...rows);
  }
  function piUpdateBox() {
    piBody = el('div', { class: 'small' }, 'Looking…');
    const check = el('button', { class: 'btn sm ghost', type: 'button', onclick: () =>
      attempt(async () => { await piAsk('/check'); if (pu.error) throw new Error(pu.error); }, null) }, 'Check now');
    const box = el('div', { class: 'set-upd' }, el('div', { class: 'set-upd-h' }, el('b', {}, 'Software updates'), check),
      el('p', { class: 'small muted' }, 'This Pi follows SnorbStudio on GitHub. It looks once each time it starts up, and when you press Check now.'), piBody);
    piAsk('').catch(() => { pu = null; }).then(piRender);
    return box;
  }
  if (!office) {
    $('#ub-reload').onclick = () => location.reload();
    $('#ub-later').onclick = () => {
      reloadOff = true; clearInterval(reloadTimer); reloadTimer = null;
      $('#ub-msg').textContent = ' – reload when you’re ready.';
      $('#ub-later').classList.add('hidden');
    };
    const poll = () => piAsk('').catch(() => {});
    poll();
    setInterval(poll, 5 * 60 * 1000);
  }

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
      ...boxes, lasers, office ? updateBox() : piUpdateBox());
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
