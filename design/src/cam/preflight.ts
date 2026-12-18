// SnorbCAM: preflight. Before a job goes to SnorbCut, look for what would
// hurt the machine, the work or a screw: a cut that runs over a target (where
// a screw will be), parts or targets off the sheet, cuts that were skipped.
// Stops must be fixed; warnings may be sent anyway.

import { IN, Job, P2, SCREW_CLEAR, layersOf, placedBox, placer, pointIn, nesting } from './job.js';
import { Cut, Plan } from './toolpath.js';
import { Entry } from './sequence.js';

export interface Issue {
  level: 'stop' | 'warn';
  text: string;
  keys: string[];        // the cuts (and targets, as "setup:" + id) it is about, to select them
}

/** How near a point comes to a polyline. */
function distTo(p: P2, pts: P2[], closed: boolean): number {
  if (pts.length === 1) return Math.hypot(pts[0][0] - p[0], pts[0][1] - p[1]);
  let best = Infinity;
  const n = pts.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    const k = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(a[0] + dx * k - p[0], a[1] + dy * k - p[1]));
  }
  return best;
}

/** How near the edge of the bit comes to a point anywhere along a cut (≤ 0: it passes over it). */
export function bitGap(c: Cut, p: P2): number {
  let best = Infinity;
  for (const t of c.tracks) best = Math.min(best, distTo(p, t.pts, t.closed));
  return best - c.bit.dia / 2;
}

export function preflight(job: Job, plan: Plan, entries: Entry[]): Issue[] {
  const out: Issue[] = [];
  const fmt = (mm: number) => (job.units === 'in' ? `${+(mm / IN).toFixed(3)}"` : `${+mm.toFixed(1)} mm`);
  const clear = job.screwClear ?? SCREW_CLEAR;
  const targets = plan.cuts.filter((c) => c.target);
  const work = plan.cuts.filter((c) => !c.target);

  // a cut that runs over a screw
  for (const t of targets) {
    for (const c of work) {
      const g = bitGap(c, t.target!);
      if (g < clear) out.push({ level: 'stop', keys: [t.key, c.key],
        text: `${c.label} runs ${g <= 0 ? 'right over' : `${fmt(g)} from`} ${t.label}, where a screw goes (keep ${fmt(clear)} clear). Move the target or the part.` });
    }
  }
  // two targets on top of each other
  for (let i = 0; i < targets.length; i++) for (let j = i + 1; j < targets.length; j++) {
    const a = targets[i].target!, b = targets[j].target!;
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < clear) out.push({ level: 'warn', keys: [targets[i].key, targets[j].key], text: `${targets[i].label} and ${targets[j].label} are very close together.` });
  }
  // targets off the sheet, or inside a finished part (that leaves a screw hole in it)
  const outers = job.placed.flatMap((pl) => {
    const part = job.parts.find((p) => p.id === pl.part);
    if (!part) return [];
    const T = placer(part, pl);
    const par = nesting(part.contours);
    return part.contours.filter((c, i) => c.closed && par[i] < 0 && c.op.kind === 'outside').map((c) => ({ name: part.name, pts: c.pts.map(T) }));
  });
  for (const t of targets) {
    const [x, y] = t.target!;
    if (x < 0 || y < 0 || x > job.sheet.w || y > job.sheet.h) out.push({ level: 'stop', keys: [t.key], text: `${t.label} is off the sheet.` });
    const inside = outers.find((o) => pointIn([x, y], o.pts));
    if (inside) out.push({ level: 'warn', keys: [t.key], text: `${t.label} is inside ${inside.name}: the screw will leave a hole in the finished part.` });
  }
  // parts off the sheet
  for (const pl of job.placed) {
    const part = job.parts.find((p) => p.id === pl.part);
    if (!part) continue;
    const [x0, y0, x1, y1] = placedBox(part, pl);
    if (x0 < -1e-6 || y0 < -1e-6 || x1 > job.sheet.w + 1e-6 || y1 > job.sheet.h + 1e-6) out.push({ level: 'stop', keys: part.contours.map((c) => `${pl.id}:${c.id}`), text: `${part.name} hangs off the edge of the sheet.` });
  }
  // cuts that couldn't be made, and the planner's other worries
  for (const w of plan.warnings) out.push({ level: /skipped/.test(w) ? 'stop' : 'warn', keys: [], text: w });
  // deeper than the sheet by more than a little (into the spoilboard)
  for (const c of work) {
    const bottom = c.levels[c.levels.length - 1];
    if (-bottom > job.sheet.t + 0.05 * IN) out.push({ level: 'warn', keys: [c.key], text: `${c.label} goes ${fmt(-bottom - job.sheet.t)} into the spoilboard.` });
  }
  // a part already cut free
  for (const e of entries) if (e.t === 'cut' && e.warn) out.push({ level: 'warn', keys: [e.cut.key], text: `${e.cut.label}: ${e.warn}` });
  // a layer switched off that still has cuts set up on it
  for (const l of layersOf(job)) {
    if (l.cut) continue;
    const n = job.parts.reduce((a, p) => a + p.contours.filter((c) => c.layer === l.id && c.op.kind !== 'none').length, 0) + (job.targets || []).filter((t) => t.layer === l.id).length;
    if (n) out.push({ level: 'warn', keys: [], text: `Layer "${l.name}" is switched off: its ${n} cut${n === 1 ? '' : 's'} won't run.` });
  }
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'stop' ? -1 : 1));
}
