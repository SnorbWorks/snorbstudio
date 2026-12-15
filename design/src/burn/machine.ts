// SnorbBurn: the engravers. Each one has a bridge on its own computer (bridge/burn); this picks
// one, watches it, and draws its controls and its Machine settings.
//
// Opened on an engraver's own computer at http://localhost:<port>/ the page is talking to that
// bridge directly ("here"), and only then will the bridge start a burn, move the head, fire the
// laser or save settings. From anywhere else requests go through SnorbStudio (/burn-api/m/<id>/),
// and the bridge allows watching, Pause, Stop and sending a job. The bridge decides; this only
// greys out what it knows will be refused.
import { DEFAULT_MACHINE, Machine, P2, clock, fmt, fromMachine, shownEngravers } from './model.js';

export interface Entry { id: string; name: string; color: string; address?: string; online?: boolean; here?: boolean }
export interface Status {
  ok: boolean; version: string; local: boolean; id: string; name: string; connected: boolean; port: string; sim: boolean; grbl: string;
  state: string; x: number; y: number; feed: number; s: number; laserMode: boolean; firing: boolean; alarm: string; message: string;
  travel: [number, number]; grblMaxS: number; grblMaxFeed: number; grblHoming: boolean;
  job: { name: string; lines: number; done: number; running: boolean; paused: boolean; elapsed: number; est: number; result: string; box: number[]; maxS: number; tag?: string };
}
type Reply = { ok: boolean; message?: string; [k: string]: unknown };

const PICKED = 'studio.burn.machine';
const HIDDEN = 'studio.burn.hidden';   // ids of engravers this browser does not show (Settings, the gear)
const hiddenIds = (): string[] => { try { const v = JSON.parse(localStorage.getItem(HIDDEN) || '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };
const h = (tag: string, attrs: Record<string, unknown> = {}, ...kids: (Node | string | null | false)[]) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = String(v);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, String(v));
  }
  for (const kid of kids) if (kid) e.append(kid);
  return e;
};
const ARROW = (d: string) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;

export class Engravers {
  list: Entry[] = [];
  cur: Entry | null = null;
  here: Entry | null = null;          // set when this page was opened on an engraver's own computer
  status: Status | null = null;
  offline = '';                        // why the picked engraver is not answering
  machine: Machine = { ...DEFAULT_MACHINE };
  ports: string[] = [];
  trail: { a: P2; b: P2; on: boolean }[] = [];
  step = 10;
  /** What was typed in the Go to boxes (kept while the panel redraws with each status; empty = where the head is). */
  private goX = '';
  private goY = '';
  private timer = 0;
  private last: P2 | null = null;
  private wasRunning = false;
  private fresh = true;       // no status seen yet for this engraver: a burn already under way does not pull the page into Monitor
  private busy = false;
  hiddenCount = 0;                     // engravers on the list that Settings hides in this browser
  others = new Map<string, Status | null>();   // the engravers not picked: watched too, more slowly
  private pressing = false;                     // a button in the controls is held down: do not rebuild under the finger
  private watched = new WeakSet<HTMLElement>();
  private pickerKey = '';
  outline?: (each: boolean) => P2[][];        // the art's outlines in this engraver's own mm (the page supplies it)
  traceEach = false;
  // Design or Monitor (owner: like having CAD and Print in one app). Monitor is the burn being watched:
  // progress, Pause / Resume, Stop and the trail; it opens by itself when a burn starts.
  view: 'design' | 'monitor' = 'design';
  setView(v: 'design' | 'monitor') { if (this.view !== v) { this.view = v; this.changed('view'); } }
  clearTrail() { this.trail = []; this.changed('status'); }
  /** Is the job on the engraver the one made from this sheet? (Monitor shows the art under the trail only then.) */
  sheetIsJob(): boolean { return this.matches(this.sheet?.().fp || ''); }
  // Prepare / Start: the page says what is on its sheet (a fingerprint) and how to make a job of it
  sheet?: () => { fp: string; empty: boolean };
  prepare?: () => Promise<void>;
  preparing = false;
  private sent: { id: string; fp: string; name: string; lines: number } | null = null;

  constructor(private say: (msg: string, kind?: string) => void, private changed: (what: 'status' | 'machine' | 'list' | 'picker' | 'view') => void, private visible: () => boolean) {}

  get local() { return !!(this.cur?.here && this.status?.local); }
  get bed() { return this.machine; }
  private base() { return this.cur?.here ? '/burn-api/' : `/burn-api/m/${this.cur?.id}/`; }

  async ask(path: string, method = 'GET', body?: BodyInit, base = this.base()): Promise<Reply> {
    try {
      const r = await fetch(base + path, { method, body, cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : undefined });
      const j = await r.json().catch(() => null);
      return j && typeof j === 'object' ? j : { ok: false, message: `The answer made no sense (${r.status}).` };
    } catch (e) { return { ok: false, message: 'No answer.' }; }
  }
  /** Do something on the engraver and show what it says. */
  async act(path: string, body?: string): Promise<boolean> {
    if (!this.cur) { this.say('Pick an engraver first (Machine tab).', 'err'); return false; }
    const r = await this.ask(path, 'POST', body);
    if (r.message) this.say(r.message, r.ok ? 'ok' : 'err');
    this.tick();
    return r.ok;
  }

  async start() {
    const hr = await this.ask('here', 'GET', undefined, '/burn-api/');
    this.here = hr.ok && hr.here ? { id: String(hr.id), name: String(hr.name), color: String(hr.color || '#d9a3d8'), here: true, online: true } : null;
    await this.refreshList();
    window.addEventListener('studio-burn-shown', () => { this.refreshList(); });   // Settings changed which engravers show here
    this.timer = window.setInterval(() => this.tick(), 400);
    window.setInterval(() => this.watchOthers(), 2000);
    // an engraver whose bridge has just been started lists itself with SnorbStudio: show it without a reload
    window.setInterval(() => { if (this.visible()) this.refreshList(true); }, 5000);
    this.watchOthers();
    this.tick();
  }
  /** Read the list of engravers. `quiet`: the regular look for ones that have come or gone; says nothing unless something changed. */
  async refreshList(quiet = false) {
    const r = await this.ask('machines', 'GET', undefined, '/burn-api/');
    if (quiet && !r.ok) return;
    const list: Entry[] = Array.isArray(r.machines) ? (r.machines as Entry[]).map((m) => ({ ...m })) : [];
    if (this.here) {
      const mine = list.find((m) => m.id === this.here!.id);
      if (mine) { mine.here = true; mine.online = true; mine.name = this.here.name; mine.color = this.here.color; } else list.unshift(this.here);
    }
    const all = list.length;
    list.splice(0, all, ...shownEngravers(list, hiddenIds()));
    this.hiddenCount = all - list.length;
    const key = (l: Entry[]) => l.map((m) => `${m.id}|${m.name}|${m.color}|${m.address}`).join(';');
    if (quiet && key(list) === key(this.list)) return;
    this.list = list;
    let want: string | null = null;
    try { want = localStorage.getItem(PICKED); } catch { /* ignore */ }
    const keep = this.cur && list.find((m) => m.id === this.cur!.id);
    this.pick((keep || (this.here && list.find((m) => m.here)) || list.find((m) => m.id === want) || list[0] || null)?.id || null, false);
    this.changed('list');
  }
  pick(id: string | null, remember = true) {
    const e = this.list.find((m) => m.id === id) || null;
    const same = e && this.cur && e.id === this.cur.id;
    this.cur = e;
    if (!same) { this.goX = ''; this.goY = ''; }      // another engraver: the Go to boxes start at its head
    if (remember && e) { try { localStorage.setItem(PICKED, e.id); } catch { /* ignore */ } }
    if (!same) { this.status = null; this.offline = ''; this.trail = []; this.last = null; this.wasRunning = false; this.fresh = true; this.view = 'design'; this.machine = { ...DEFAULT_MACHINE, ...(e ? { id: e.id, name: e.name, color: e.color } : {}) }; this.loadMachine(); }
    this.changed('list');
  }
  async loadMachine() {
    if (!this.cur) { this.changed('machine'); return; }
    const id = this.cur.id, r = await this.ask('machine');
    if (this.cur?.id !== id) return;
    if (r.ok && r.machine) { this.machine = { ...DEFAULT_MACHINE, ...(r.machine as Machine) }; this.ports = (r.ports as string[]) || []; }
    this.changed('machine');
  }
  async tick() {
    if (!this.cur || this.busy || !this.visible()) return;
    this.busy = true;
    const id = this.cur.id, r = await this.ask('status');
    this.busy = false;
    if (this.cur?.id !== id) return;
    if (!r.ok) { this.status = null; this.offline = r.message || 'Not answering.'; this.changed('status'); return; }
    const st = r as unknown as Status;
    const first = !this.status;
    this.offline = ''; this.status = st;
    if (first) this.loadMachine();
    // the trail: where the head has been, bold where the laser was on
    // Kept only for a burn (not for jogging or tracing), and shown only in Monitor.
    const began = st.job.running && !this.wasRunning, burning = st.job.running || st.job.paused || this.wasRunning;
    // Monitor opens by itself when a burn starts while this page is watching; one found already running
    // shows as In progress, and the person switches when they want to.
    const open = began && !this.fresh; this.fresh = false;
    if (began) this.trail = [];
    if (open) this.view = 'monitor';
    this.wasRunning = st.job.running;
    const at = fromMachine(this.machine, [st.x, st.y]);
    if (st.connected && burning && this.last && (Math.abs(at[0] - this.last[0]) > 0.02 || Math.abs(at[1] - this.last[1]) > 0.02)) {
      this.trail.push({ a: this.last, b: at, on: st.s > 0 });
      if (this.trail.length > 6000) this.trail.splice(0, 1000);
    }
    this.last = st.connected ? at : null;
    this.changed(open ? 'view' : 'status');
  }
  private baseOf(e: Entry) { return e.here ? '/burn-api/' : `/burn-api/m/${e.id}/`; }
  /** Keep an eye on the engravers that are not the picked one, so all of them can be seen (and stopped) from one place. */
  async watchOthers() {
    if (!this.visible()) return;
    await Promise.all(this.list.filter((e) => e.id !== this.cur?.id).map(async (e) => {
      const r = await this.ask('status', 'GET', undefined, this.baseOf(e));
      this.others.set(e.id, r.ok ? (r as unknown as Status) : null);
      e.online = r.ok;
    }));
    this.changed('status');
  }
  /** One line about an engraver: what it is doing. */
  brief(s: Status | null | undefined): { text: string; pct: number; cls: string } {
    if (!s) return { text: 'not answering', pct: 0, cls: 'error' };
    if (!s.connected) return { text: 'not connected', pct: 0, cls: 'error' };
    const j = s.job, pct = j.lines ? Math.round(j.done / j.lines * 100) : 0;
    if (j.paused) return { text: `paused ${pct}%`, pct, cls: 'paused' };
    if (j.running) return { text: `burning ${pct}%`, pct, cls: 'printing' };
    if (s.state === 'Alarm') return { text: 'alarm', pct: 0, cls: 'error' };
    if (s.state === 'Idle') return { text: 'ready', pct: j.result ? pct : 0, cls: 'ready' };
    return { text: s.state === 'Hold' ? 'holding' : s.state === 'Home' ? 'homing' : 'moving', pct: 0, cls: 'printing' };
  }
  private statusOf(e: Entry) { return e.id === this.cur?.id ? this.status : this.others.get(e.id); }
  /** Pause or Stop an engraver that is not the picked one. */
  async actOn(e: Entry, path: string) {
    const r = await this.ask(path, 'POST', undefined, this.baseOf(e));
    this.say(`${e.name}: ${r.message || (r.ok ? 'done.' : 'no answer.')}`, r.ok ? 'ok' : 'err');
    this.watchOthers();
  }

  /** Where the head is, on the bed as drawn; null when not known. */
  head(): P2 | null { const s = this.status; return s && s.connected ? fromMachine(this.machine, [s.x, s.y]) : null; }
  /** Send a finished job to the picked engraver (works from anywhere; starting it does not). */
  async sendJob(name: string, gcode: string, seconds: number, fp = ''): Promise<boolean> {
    if (!this.cur) { this.say('Pick an engraver first (Machine tab).', 'err'); return false; }
    const id = this.cur.id;
    const r = await this.ask(`job?name=${encodeURIComponent(name)}&est=${Math.round(seconds)}&tag=${fp}`, 'POST', gcode);
    if (!r.ok) this.say(r.message || 'The engraver would not take it.', 'err');
    await this.tick();
    // an older bridge does not hand the mark back: remember here what was sent
    if (r.ok && this.status && this.cur?.id === id) this.sent = { id, fp, name: this.status.job.name, lines: this.status.job.lines };
    return r.ok;
  }
  /** Is the job loaded on the engraver the one made from what is on this sheet? */
  private matches(fp: string): boolean {
    const j = this.status?.job;
    if (!j || !j.lines || !fp) return false;
    if (j.tag) return j.tag === fp;
    return !!this.sent && this.sent.id === this.cur?.id && this.sent.fp === fp && this.sent.name === j.name && this.sent.lines === j.lines;
  }
  private async doPrepare() {
    if (this.preparing || !this.prepare) return;
    this.preparing = true; this.changed('status');
    await new Promise((r) => setTimeout(r, 30));
    try { await this.prepare(); } finally { this.preparing = false; this.changed('status'); }
  }

  // ------------------------------------------------------------------ the picker in the bar

  /** The same pills as SnorbPrint's printer picker: name in its colour, then what it is doing. */
  renderPicker(host: HTMLElement) {
    host.replaceChildren();
    host.classList.add('printer-pick');
    if (!this.list.length) { host.append(h('button', { title: 'No engraver has been added yet', onclick: () => this.openTab?.() }, h('b', {}, 'No engraver'))); return; }
    for (const m of this.list) {
      const br = this.brief(this.statusOf(m));
      const b = h('button', { class: this.cur?.id === m.id ? 'active' : '', title: `${m.name}${m.here ? ' (this computer)' : ''}: ${br.text}. Click to work with it.`,
        onclick: () => this.pick(m.id) }, h('b', {}, m.name), h('span', { class: `st ${br.cls}` }, br.text));
      b.style.setProperty('--pc', m.color || '#d9a3d8');
      host.append(b);
    }
  }
  openTab?: () => void;

  // ------------------------------------------------------------------ the controls (where SnorbCAD has its 3D view)

  renderControls(host: HTMLElement) {
    if (!this.watched.has(host)) {
      this.watched.add(host);
      host.addEventListener('pointerdown', () => { this.pressing = true; });
      window.addEventListener('pointerup', () => { if (this.pressing) { this.pressing = false; setTimeout(() => this.changed('status'), 60); } });
    }
    if (this.pressing) return;      // rebuilding now would swallow the click (it matters most for Stop)
    if (document.activeElement instanceof HTMLInputElement && host.contains(document.activeElement)) return;   // typing where to send the head
    // on the Go button (Tab from Y lands there): redraw, then put the cursor back on the new one, so Return still sends
    const onGo = document.activeElement instanceof HTMLElement && host.contains(document.activeElement) && document.activeElement.id === 'bn-gobtn';
    if (this.view === 'monitor' && this.cur && this.status) this.renderMonitor(host); else this.renderOne(host);
    this.renderOthers(host);
    if (onGo) host.querySelector<HTMLButtonElement>('#bn-gobtn:not(:disabled)')?.focus();
    const key = this.list.map((e) => e.id + this.brief(this.statusOf(e)).text + (e.id === this.cur?.id)).join('|');
    if (key !== this.pickerKey) { this.pickerKey = key; this.changed('picker'); }
  }
  /** Monitor: the burn being watched. Only Pause / Resume and Stop, progress, and the trail's Clear. */
  private renderMonitor(host: HTMLElement) {
    const s = this.status!, m = this.machine, local = this.local, j = s.job;
    host.replaceChildren();
    const state = !s.connected ? 'Not connected' : j.paused ? 'Paused' : j.running ? 'Burning' : s.state === 'Alarm' ? 'Alarm' : j.result ? j.result.replace(/\.$/, '') : s.state === 'Idle' ? 'Ready' : s.state;
    const cls = !s.connected || s.state === 'Alarm' ? 'error' : j.paused || s.state === 'Hold' ? 'paused' : j.running ? 'printing' : 'ready';
    const head = h('div', { class: 'bn-head' }, h('i', { class: 'bn-dot' }), h('b', {}, m.name), s.sim ? h('span', { class: 'bn-sim' }, 'pretend') : null, h('span', { class: `pill ${cls}` }, state));
    (head.firstChild as HTMLElement).style.background = m.color;
    host.append(head);
    const active = j.running || j.paused, pct = j.lines && (active || j.result) ? Math.round(j.done / j.lines * 100) : 0;
    const left = active && j.est > j.elapsed ? j.est - j.elapsed : 0;
    const bar = h('div', { class: 'bn-bar' }, h('i', {})); (bar.firstChild as HTMLElement).style.width = `${pct}%`;
    const row = (k: string, v: string) => h('div', {}, h('span', {}, k), h('b', {}, v));
    host.append(h('div', { class: 'bn-mon-job' }, h('div', { class: 'bn-mon-name' }, j.name || 'Nothing loaded'), h('div', { class: 'bn-mon-pct' }, `${pct}%`), bar,
      h('div', { class: 'bn-sum' },
        row('Time so far', j.elapsed ? clock(j.elapsed) : '–'),
        row('Time left', left ? `about ${clock(left)}` : active ? 'nearly done' : '–'),
        row('Head', s.connected ? `X ${s.x.toFixed(1)}  Y ${s.y.toFixed(1)}` : '–'),
        row('Laser', s.connected ? `${Math.round(s.s / (m.maxS || 1000) * 100)}%` : '–'))));
    const b = (label: string, tip: string, on: boolean, fn: () => void, c: string) => h('button', { class: `bn-b ${c}`, title: tip, disabled: !on, onclick: fn }, label);
    host.append(h('div', { class: 'bn-run two' },
      j.paused ? b('Resume', local ? 'Carry on with the burn' : `Resume is pressed at ${m.name}'s own computer`, local && s.connected, () => this.act('resume'), 'go')
        : b('Pause', 'Pause: the laser goes out and the head waits. Works from anywhere', s.connected && j.running, () => this.act('pause'), 'warn'),
      b('Stop', 'Stop now: the laser goes out and the job is dropped. Works from anywhere', s.connected, () => this.act('stop'), 'stop')));
    host.append(h('div', { class: 'bn-mon-foot' },
      h('button', { class: 'btn sm ghost', title: 'Wipe the lines that show where the head has been', disabled: !this.trail.length, onclick: () => this.clearTrail() }, 'Clear trail'),
      h('button', { class: 'btn sm ghost', title: 'Back to the drawing tools', onclick: () => this.setView('design') }, 'Back to Design')));
    const notes: string[] = [];
    if (s.message) notes.push(s.message);
    if (j.paused && !local) notes.push(`Paused. Resume is pressed at ${m.name}'s own computer.`);
    if (!active && !j.result) notes.push('No burn is running. One shows here by itself when it starts.');
    else if (!active && !this.sheetIsJob()) notes.push('The burn was made from a different design than the one open here, so only its trail is shown.');
    for (const n of notes) host.append(h('p', { class: 'ds-note bn-note' }, n));
  }
  /** The other engravers, under the picked one's controls: progress, Pause and Stop without switching. */
  private renderOthers(host: HTMLElement) {
    const rest = this.list.filter((e) => e.id !== this.cur?.id);
    if (!rest.length) return;
    const box = h('div', { class: 'bn-others' }, h('div', { class: 'bn-others-h' }, rest.length === 1 ? 'The other engraver' : 'The other engravers'));
    for (const e of rest) {
      const s = this.others.get(e.id), b = this.brief(s);
      const dot = h('i', { class: `bn-dot${s ? '' : ' off'}` }); dot.style.background = e.color || '#d9a3d8';
      const bar = h('div', { class: 'bn-bar' }, h('i', {})); (bar.firstChild as HTMLElement).style.width = `${b.pct}%`;
      box.append(h('div', { class: 'bn-other' },
        h('button', { class: 'bn-other-name', title: `Work with ${e.name}`, onclick: () => this.pick(e.id) }, dot, h('b', {}, e.name), h('span', {}, s?.job.running || s?.job.paused ? `${s.job.name}: ${b.text}` : b.text)),
        h('button', { class: 'bn-b warn', title: `Pause ${e.name}: the laser goes out and the head waits`, disabled: !(s && s.connected && s.job.running && !s.job.paused), onclick: () => this.actOn(e, 'pause') }, 'Pause'),
        h('button', { class: 'bn-b stop', title: `Stop ${e.name} now`, disabled: !(s && s.connected), onclick: () => this.actOn(e, 'stop') }, 'Stop'),
        bar));
    }
    host.append(box);
  }
  /** Where the head is (typing a spot to go to is in the controls: Go to). */
  private posBox(): HTMLElement {
    const s = this.status;
    if (!s || !s.connected) return h('span', { class: 'bn-pos' });
    return h('span', { class: 'bn-pos', title: "Where the head is, counted from the engraver's zero corner (mm)" }, `X ${s.x.toFixed(1)}  Y ${s.y.toFixed(1)}`);
  }
  /** Go to (above Fire): type X, Tab, type Y, Tab lands on Go, Return sends the head there (owner, 2026-12-15).
   *  Only on the engraver's own computer, and the bridge refuses it from anywhere else too. */
  private goRow(on: boolean, tipOff: string): HTMLElement {
    const s = this.status!;
    const tip = "Type a spot (mm, counted from the engraver's zero corner), Tab to Go and press Return";
    const box = (axis: 'x' | 'y') => {
      const typed = axis === 'x' ? this.goX : this.goY;
      const i = h('input', { class: 'bn-go', id: `bn-go${axis}`, inputmode: 'decimal', value: typed || (axis === 'x' ? s.x : s.y).toFixed(1), disabled: !on, title: on ? tip : tipOff }) as HTMLInputElement;
      i.addEventListener('focus', () => i.select());
      i.addEventListener('input', () => { if (axis === 'x') this.goX = i.value; else this.goY = i.value; });
      i.addEventListener('keydown', (ev) => {
        const k = (ev as KeyboardEvent).key;
        if (k === 'Escape') { if (axis === 'x') this.goX = ''; else this.goY = ''; i.value = (axis === 'x' ? s.x : s.y).toFixed(1); i.blur(); }
        else if (k === 'Enter') {
          ev.preventDefault();
          // Return in X goes on to Y; in Y it sends the head
          if (axis === 'x') { const y = i.parentElement?.parentElement?.querySelector<HTMLInputElement>('#bn-goy'); y?.focus(); } else send();
        }
      });
      return i;
    };
    const x = box('x'), y = box('y');
    const send = () => {
      const vx = parseFloat(x.value.replace(',', '.')), vy = parseFloat(y.value.replace(',', '.'));
      if (!isFinite(vx) || !isFinite(vy)) { this.say('Type a number in both X and Y.', 'err'); return; }
      this.goX = x.value; this.goY = y.value;
      this.act(`move?x=${vx}&y=${vy}`);
    };
    const go = h('button', { class: 'bn-b bn-gobtn', id: 'bn-gobtn', 'data-tabstop': '', disabled: !on, title: on ? 'Send the head to X, Y (laser off)' : tipOff, onclick: send }, 'Go');
    return h('div', { class: 'bn-goto' }, h('label', {}, 'X', x), h('label', {}, 'Y', y), go);
  }
  /** The one check before a burn (owner, 2026-12-15: Frame and Trace outline were the same thing, and a frame
   *  with the laser off shows nothing): the laser faint, round what is on the sheet, whether it has been
   *  prepared yet or not. Only with an empty sheet and a job already loaded does it go round that job. */
  async trace() {
    let paths = this.outline?.(this.traceEach) || [];
    const b = this.status?.job.box;
    if (!paths.length && this.status && this.status.job.lines > 0 && b && b.length === 4) paths = [[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]]];
    if (!paths.length) { this.say('There is nothing on the sheet to trace.', 'err'); return; }
    await this.act('trace', paths.map((p) => p.map(([x, y]) => `${fmt(x)},${fmt(y)}`).join(' ')).join('\n'));
  }
  private renderOne(host: HTMLElement) {
    const s = this.status, m = this.machine, local = this.local;
    host.replaceChildren();
    if (!this.cur) {
      host.append(h('div', { class: 'bn-empty' }, h('b', {}, 'No engraver yet'), h('span', {}, 'Add one in the Machine tab below. You can design without one; the bed is shown at 400 × 400 mm until then.')));
      return;
    }
    const state = !s ? 'Not answering' : !s.connected ? 'Not connected' : s.job.paused ? 'Paused' : s.state === 'Run' ? (s.job.running ? 'Burning' : 'Moving') : s.state === 'Hold' ? 'Holding' : s.state === 'Jog' ? 'Moving' : s.state === 'Home' ? 'Homing' : s.state;
    const cls = !s || !s.connected || s.state === 'Alarm' || s.state === 'Not answering' ? 'error' : s.job.paused || s.state === 'Hold' ? 'paused' : s.state === 'Idle' ? 'ready' : 'printing';
    const head = h('div', { class: 'bn-head' }, h('i', { class: 'bn-dot' }), h('b', {}, m.name), s?.sim ? h('span', { class: 'bn-sim', title: 'This is the pretend engraver built into the bridge (port SIM): nothing real moves' }, 'pretend') : null,
      h('span', { class: `pill ${cls}` }, state), this.posBox());
    (head.firstChild as HTMLElement).style.background = m.color;
    host.append(head);
    if (!s) { host.append(h('p', { class: 'ds-note ds-warn' }, this.offline || 'Waiting for the engraver…')); return; }

    const idle = s.connected && s.state === 'Idle' && !s.job.running;
    const only = 'Only on the engraver’s own computer';
    const btn = (label: string | Node, tip: string, on: boolean, fn: () => void, cls2 = '') => {
      const b = h('button', { class: `bn-b ${cls2}`, title: on ? tip : (local ? tip : `${tip}. ${only}.`), disabled: !on, onclick: fn }, label);
      return b;
    };
    const svgb = (d: string) => { const sp = document.createElement('span'); sp.innerHTML = ARROW(d); return sp.firstChild as Node; };
    const jog = (dx: number, dy: number) => () => this.act(`move?dx=${dx * this.step * (m.origin.endsWith('right') ? -1 : 1)}&dy=${dy * this.step * (m.origin.startsWith('front') ? -1 : 1)}`);
    const canMove = local && (idle || s.state === 'Jog');
    // arrows move the head the way it looks on the sheet (up = toward the back of the bed)
    const pad = h('div', { class: 'bn-pad' },
      h('span'), btn(svgb('M12 19V5M5 12l7-7 7 7'), `Back ${this.step} mm`, canMove, jog(0, -1)), h('span'),
      btn(svgb('M19 12H5M12 5l-7 7 7 7'), `Left ${this.step} mm`, canMove, jog(-1, 0)),
      btn(svgb('M4 11l8-7 8 7M6 10v9h12v-9'), m.homing ? 'Home: find the switches' : 'Go to zero', local && s.connected && !s.job.running && (m.homing ? s.state === 'Idle' || s.state === 'Alarm' : idle), () => this.act(m.homing ? 'home' : `move?x=${m.edgeX}&y=${m.edgeY}`)),
      btn(svgb('M5 12h14M12 5l7 7-7 7'), `Right ${this.step} mm`, canMove, jog(1, 0)),
      h('span'), btn(svgb('M12 5v14M5 12l7 7 7-7'), `Forward ${this.step} mm`, canMove, jog(0, 1)), h('span'));
    const steps = h('div', { class: 'ds-seg bn-steps', title: 'How far each arrow press moves the head' },
      ...[0.1, 1, 10, 50].map((v) => h('button', { class: this.step === v ? 'active' : '', onclick: () => { this.step = v; this.changed('status'); } }, `${v}`)));
    const side = h('div', { class: 'bn-side-btns' }, steps,
      m.homing ? null : btn('Set zero here', 'Call the spot the head is on zero (for an engraver with no homing switches: move the head to its zero corner first)', local && idle, () => this.act('zero')),
      this.goRow(local && idle, local ? 'The head can be sent once the engraver is idle' : `Go to a spot. ${only}.`),
      btn(s.firing ? 'Laser off' : 'Fire', `Light the laser faintly (${fmt(m.firePct)}%) to see where it points; it goes out by itself after 15 seconds`, local && (idle || s.firing), () => this.act(`fire?on=${s.firing ? 0 : 1}`), s.firing ? 'hot' : ''),
      s.state === 'Alarm' ? btn('Unlock', 'Clear the alarm', local, () => this.act('unlock'), 'warn') : null);
    host.append(h('div', { class: 'bn-move' }, pad, side));
    host.append(h('div', { class: 'bn-trace' },
      btn('Trace outline', `Check where the burn will land before burning: the laser goes round the art faintly (${fmt(Math.min(5, m.firePct))}%), round what is selected, or everything on the sheet if nothing is. Prepared or not makes no difference`, local && idle && s.laserMode, () => this.trace()),
      h('div', { class: 'ds-seg', title: 'One box round all of it, or round each object in turn' },
        h('button', { class: this.traceEach ? '' : 'active', onclick: () => { this.traceEach = false; this.changed('status'); } }, 'Whole art'),
        h('button', { class: this.traceEach ? 'active' : '', onclick: () => { this.traceEach = true; this.changed('status'); } }, 'Each object'))));

    // the job
    const j = s.job, pct = j.lines ? Math.round(j.done / j.lines * 100) : 0;
    const left = j.running && j.est > 0 ? Math.max(0, j.est - j.elapsed) : 0;
    const jobLine = !j.name ? 'Nothing prepared yet.' : j.running ? `${pct}%${left ? ` · about ${clock(left)} left` : ` · ${clock(j.elapsed)}`}` : j.result ? `${j.result} ${j.elapsed ? clock(j.elapsed) : ''}` : `Ready${j.est ? ` · about ${clock(j.est)}` : ''}`;
    const bar = h('div', { class: 'bn-bar' }, h('i', {})); (bar.firstChild as HTMLElement).style.width = `${j.running || j.result ? pct : 0}%`;
    host.append(h('div', { class: 'bn-job' }, h('div', { class: 'bn-jobname' }, h('b', {}, j.name || 'Job'), h('span', {}, jobLine)), bar));
    // what was prepared: how long, how big, where on the bed, the strongest the laser goes
    if (j.lines > 0 && !j.running && !j.paused && j.box && j.box.length === 4) {
      const bw = j.box[2] - j.box[0], bh = j.box[3] - j.box[1];
      const row = (k: string, v: string) => h('div', {}, h('span', {}, k), h('b', {}, v));
      host.append(h('div', { class: 'bn-sum' },
        row('Time', j.est ? `about ${clock(j.est)}` : 'not known'),
        row('Size', `${bw.toFixed(1)} × ${bh.toFixed(1)} mm`),
        row('Corner at', `X ${j.box[0].toFixed(1)}  Y ${j.box[1].toFixed(1)}`),
        row('Top power', `${Math.round(j.maxS / (m.maxS || 1000) * 100)}%`)));
    }
    // One button: Prepare makes the job from the sheet and loads it on the engraver (from anywhere); once what
    // is loaded is what is on the sheet it turns into Start (only at the engraver). Change the sheet and it is Prepare again.
    const sh = this.sheet?.() || { fp: '', empty: true };
    const ready = this.matches(sh.fp), loaded = j.lines > 0;
    const other = loaded && !ready && !sh.empty && !j.running && !j.paused;     // something else is loaded, and there is art here too
    const goBtn = j.paused ? btn('Resume', 'Carry on with the burn', local && s.connected, () => this.act('resume'), 'go')
      : j.running ? btn('In progress', `"${j.name}" is burning on ${m.name}. Click to watch it in Monitor`, true, () => this.setView('monitor'), 'go prep')
      : this.preparing ? btn('Preparing…', 'Working out the job', false, () => undefined, 'go')
      : ready || (loaded && sh.empty) ? btn('Start', `Start burning "${j.name}"`, local && idle, () => this.act('start'), 'go')
      : (() => { const b = btn('Prepare', 'Work out the job from what is on the sheet and load it on this engraver. Nothing moves yet; the button then becomes Start', s.connected && idle && !sh.empty, () => this.doPrepare(), 'go prep'); if (sh.empty) b.title = 'Put something on the sheet first'; else if (s.connected && idle) b.title = b.title.replace(`. ${only}.`, ''); return b; })();
    host.append(h('div', { class: 'bn-run' },
      goBtn,
      btn('Pause', 'Pause: the laser goes out and the head waits. Works from anywhere', s.connected && j.running && !j.paused, () => this.act('pause'), 'warn'),
      btn('Stop', 'Stop now: the laser goes out and the job is dropped. Works from anywhere', s.connected, () => this.act('stop'), 'stop')));
    if (other) host.append(h('p', { class: 'ds-note bn-note bn-loaded' }, `"${j.name}" is loaded on the engraver, and it is not what is on this sheet. `,
      local ? h('button', { class: 'btn sm ghost', disabled: !idle, title: 'Burn the job that is loaded, as it is', onclick: () => this.act('start') }, 'Start it as it is') : 'Prepare replaces it.'));
    else if (ready && !j.running && !j.paused && !local) host.append(h('p', { class: 'ds-note bn-note' }, `Prepared and loaded. Start is pressed at ${m.name}.`));
    const notes: string[] = [];
    if (!s.connected) notes.push(local ? 'Not connected to the engraver. Connect in the Machine tab.' : 'The bridge is running but not connected to the engraver.');
    else if (!s.laserMode) notes.push('Laser mode is off on this engraver. Burns will not start until it is turned on (Machine tab).');
    if (s.message) notes.push(s.message);
    if (!local) notes.push(this.cur.here ? 'Open this page at localhost to start burns and move the head.' : `Watching from here. To start a burn or move the head, use SnorbBurn on ${m.name}'s own computer (the address its bridge window shows).`);
    for (const n of notes) host.append(h('p', { class: 'ds-note bn-note' }, n));
  }

  // ------------------------------------------------------------------ the Machine tab

  renderMachine(host: HTMLElement, units: { L: (mm: number) => number; from: (v: number) => number; name: string }) {
    const s = this.status, m = this.machine, local = this.local;
    host.replaceChildren();
    host.append(h('div', { class: 'ds-h' }, 'Engravers'));
    const list = h('div', { class: 'bn-mlist' });
    for (const e of this.list) {
      const row = h('div', { class: `bn-mrow${this.cur?.id === e.id ? ' active' : ''}` },
        h('button', { class: 'bn-mpick', onclick: () => this.pick(e.id) }, h('i', { class: `bn-dot${e.online === false ? ' off' : ''}` }), h('b', {}, e.name),
          h('span', {}, e.here ? 'this computer' : e.online === false ? 'not answering' : e.address || '')),
        e.here ? null : h('button', { class: 'bn-mdel', title: 'Take it off the list (its own settings stay on its computer)', onclick: async () => {
          if (!confirm(`Take ${e.name} off the list?`)) return;
          const r = await this.ask(`machines/${e.id}`, 'DELETE', undefined, '/burn-api/'); this.say(r.message || '', r.ok ? 'ok' : 'err'); this.refreshList();
        } }, '✕'));
      ((row.firstChild as HTMLElement).firstChild as HTMLElement).style.background = e.color || '#d9a3d8';
      list.append(row);
    }
    if (!this.list.length) list.append(h('p', { class: 'ds-note' }, 'None yet. Start the SnorbBurn bridge on the engraver’s computer; its window shows the address to type here.'));
    if (this.hiddenCount) list.append(h('p', { class: 'ds-note' }, `${this.hiddenCount} more engraver${this.hiddenCount > 1 ? 's are' : ' is'} hidden on this computer. Settings (the gear) brings ${this.hiddenCount > 1 ? 'them' : 'it'} back.`));
    host.append(list);
    const addr = h('input', { class: 'bn-addr', placeholder: 'computer name or address', spellcheck: 'false' }) as HTMLInputElement;
    const add = async () => {
      if (!addr.value.trim()) return;
      const r = await this.ask('machines', 'PUT', JSON.stringify({ address: addr.value.trim() }), '/burn-api/');
      this.say(r.message || '', r.ok ? 'ok' : 'err');
      if (r.ok) { addr.value = ''; await this.refreshList(); this.pick(String(r.id)); }
    };
    addr.addEventListener('keydown', (ev) => { if ((ev as KeyboardEvent).key === 'Enter') add(); });
    host.append(h('div', { class: 'bn-add' }, addr, h('button', { class: 'btn sm', onclick: add }, 'Add engraver')));
    if (!this.cur) return;

    host.append(h('div', { class: 'ds-h' }, `${m.name}: settings`));
    if (!s) { host.append(h('p', { class: 'ds-note ds-warn' }, this.offline || 'Waiting for the engraver…')); return; }
    host.append(h('p', { class: 'ds-note' }, local ? 'Kept on this computer, with this engraver.' : `Kept on ${m.name}'s own computer. They can only be changed there.`));
    const draft: Record<string, string | number> = {};
    const save = async () => {
      if (!Object.keys(draft).length) return;
      const r = await this.ask('machine', 'PUT', JSON.stringify(draft));
      this.say(r.message || '', r.ok ? 'ok' : 'err');
      if (r.ok && r.machine) { this.machine = { ...DEFAULT_MACHINE, ...(r.machine as Machine) }; if (this.cur) { this.cur.name = this.machine.name; this.cur.color = this.machine.color; } }
      this.changed('machine'); this.changed('list');
    };
    const field = (label: string, key: keyof Machine, unit: string, tip: string, len = false) => {
      const inp = h('input', { value: len ? `${+units.L(m[key] as number).toFixed(units.name === 'in' ? 3 : 1)}` : String(m[key]), disabled: !local, inputmode: 'decimal' }) as HTMLInputElement;
      inp.addEventListener('change', () => { const v = parseFloat(inp.value); if (isFinite(v)) { draft[key] = len ? units.from(v) : v; save(); } });
      return h('label', { class: 'ds-field', title: tip }, h('span', {}, label), inp, h('i', {}, unit));
    };
    const name = h('input', { value: m.name, disabled: !local, spellcheck: 'false' }) as HTMLInputElement;
    name.addEventListener('change', () => { draft.name = name.value; save(); });
    const color = h('input', { type: 'color', value: m.color, disabled: !local, class: 'bn-color' }) as HTMLInputElement;
    color.addEventListener('change', () => { draft.color = color.value; save(); });
    host.append(h('label', { class: 'ds-field ds-text' }, h('span', {}, 'Name'), name), h('label', { class: 'ds-field ds-text' }, h('span', {}, 'Colour'), color));
    host.append(field('Bed width', 'width', units.name, 'How far the head travels left to right', true), field('Bed depth', 'height', units.name, 'How far the head travels front to back', true));
    // the zero corner, as you stand in front of the engraver
    const corner = h('div', { class: 'bn-corner', title: 'Which corner the engraver counts from (its 0, 0), as you stand in front of it' });
    for (const o of ['rear-left', 'rear-right', 'front-left', 'front-right'] as const) {
      corner.append(h('button', { class: m.origin === o ? 'active' : '', disabled: !local, onclick: () => { draft.origin = o; save(); } }, o.replace('-', ' ')));
    }
    host.append(h('div', { class: 'ds-field ds-field-wide' }, h('span', {}, 'Zero corner (home position)'), corner));
    const homing = h('input', { type: 'checkbox', disabled: !local }) as HTMLInputElement; homing.checked = !!m.homing;
    homing.addEventListener('change', () => { draft.homing = homing.checked ? 1 : 0; save(); });
    host.append(h('label', { class: 'bn-check', title: 'Tick this if the engraver has switches it can find its zero corner with. Without them, move the head to the corner yourself and press Set zero here.' }, homing, 'Has homing switches'));
    host.append(field('Top power (S)', 'maxS', '', 'The number the engraver takes as 100% power (GRBL setting $30)'),
      field('Top speed', 'maxFeed', 'mm/min', 'Nothing is sent faster than this'), field('Move speed', 'jogFeed', 'mm/min', 'For the arrow buttons and framing'),
      field('Test fire', 'firePct', '%', 'How faint the Fire button is (never more than 5%)'),
      field('Keep clear, X', 'edgeX', 'mm', 'How close the head may come to the zero corner, side to side. Where the head rests after homing is the usual number: on some engravers zero itself is on the switch'),
      field('Keep clear, Y', 'edgeY', 'mm', 'How close the head may come to the zero corner, front to back'));
    // what the engraver itself reports
    if (s.connected && s.travel[0] > 0) {
      const differs = Math.abs(s.travel[0] - m.width) > 0.5 || Math.abs(s.travel[1] - m.height) > 0.5 || (s.grblMaxS > 0 && s.grblMaxS !== m.maxS);
      host.append(h('p', { class: `ds-note${differs ? ' ds-warn' : ''}` }, `The engraver itself reports: travel ${fmt(s.travel[0])} × ${fmt(s.travel[1])} mm, top power S${fmt(s.grblMaxS)}, top speed ${fmt(s.grblMaxFeed)} mm/min, homing ${s.grblHoming ? 'on' : 'off'}, GRBL ${s.grbl}.`));
      if (differs && local) host.append(h('div', { class: 'ds-btnrow' }, h('button', { class: 'btn sm', onclick: () => { Object.assign(draft, { width: s.travel[0], height: s.travel[1], maxS: s.grblMaxS || m.maxS, maxFeed: s.grblMaxFeed || m.maxFeed, homing: s.grblHoming ? 1 : 0 }); save(); } }, 'Use what the engraver reports')));
    }

    host.append(h('div', { class: 'ds-h' }, 'Connection'));
    const port = h('select', { disabled: !local || s.connected }) as HTMLSelectElement;
    const ports = this.ports.includes(m.port) || !m.port ? this.ports : [m.port, ...this.ports];
    port.append(h('option', { value: '' }, 'Pick the COM port…'), ...ports.map((p) => { const o = h('option', { value: p }, p === 'SIM' ? 'SIM (pretend engraver)' : p) as HTMLOptionElement; o.selected = p === m.port; return o; }));
    port.addEventListener('change', () => { draft.port = port.value; save(); });
    host.append(h('label', { class: 'ds-field' }, h('span', {}, 'COM port'), port), field('Baud rate', 'baud', '', 'Almost always 115200'));
    host.append(h('div', { class: 'ds-btnrow' },
      s.connected ? h('button', { class: 'btn sm', disabled: !local || s.job.running, onclick: () => this.act('disconnect') }, 'Disconnect')
        : h('button', { class: 'btn sm primary', disabled: !local || !m.port, onclick: () => this.act('connect') }, 'Connect'),
      local ? h('button', { class: 'btn sm ghost', onclick: () => this.loadMachine() }, 'Look for ports again') : null,
      s.connected && !s.laserMode && local ? h('button', { class: 'btn sm', onclick: () => this.act('lasermode') }, 'Turn laser mode on') : null));
    host.append(h('p', { class: 'ds-note' }, s.connected ? `Connected on ${s.port}${s.sim ? ' (the pretend engraver: nothing real moves)' : ''}. Bridge ${s.version}.` : `Not connected. Bridge ${s.version}.`));
  }
}
