// Screw holes: sizes for the common printed-part screws, and what each kind
// of hole needs (clearance, tapped, heat-set insert, counterbore,
// countersink, nut trap, and a drilled hole for the CNC). All mm. Nothing here touches the DOM or OpenCASCADE.

export type HoleKind = 'clear' | 'tap' | 'insert' | 'cbore' | 'csk' | 'nut' | 'shaft' | 'drill';
export type HoleFit = 'close' | 'normal' | 'loose';

export interface HoleSpec {
  size: string;          // a key of SCREWS, or 'custom'
  kind: HoleKind;
  fit: HoleFit;          // clearance class (clear, cbore, csk, nut)
  d: number;             // the bore Ø actually used (custom size, or worked out from the table)
  headD: number;         // counterbore / countersink Ø at the surface
  headDepth: number;     // counterbore depth
  nutAF: number;         // nut trap: across the flats
  nutDepth: number;      // nut trap: how deep
  nutRot: number;        // nut trap: turned, degrees
  insertLen: number;     // heat-set insert length (the hole goes this deep plus a little)
  flats?: 1 | 2;         // shaft: one flat (a D) or two (a double D)
  flatAF?: number;       // shaft: across the flat(s): one flat, flat to the far side; two, flat to flat
}

/** Common motor and knob shafts with flats (size keys for the shaft kind). */
export interface Shaft { label: string; d: number; flats: 1 | 2; af: number }
export const SHAFTS: Record<string, Shaft> = {
  s3d:  { label: '3 mm D (N20 gearmotor)',        d: 3,    flats: 1, af: 2.5 },
  s5d:  { label: '5 mm D (NEMA 17 stepper)',       d: 5,    flats: 1, af: 4.5 },
  s5dd: { label: '5 mm double D (28BYJ-48 stepper)', d: 5,  flats: 2, af: 3 },
  s6d:  { label: '6 mm D (pots, knobs)',            d: 6,    flats: 1, af: 4.5 },
  s635d: { label: '¼" D (NEMA 23 stepper)',         d: 6.35, flats: 1, af: 5.8 },
  s8d:  { label: '8 mm D (NEMA 23 stepper)',        d: 8,    flats: 1, af: 7.5 },
};
export const SHAFT_ORDER = ['s3d', 's5d', 's5dd', 's6d', 's635d', 's8d'];

/**
 * Drill: a hole the CNC makes by plunging the bit straight down, so the hole
 * is the bit's own size (no printer fit). Common bit sizes; SnorbCAM picks
 * the bit of that size from the job's bits.
 */
export interface Drill { label: string; d: number }
export const DRILLS: Record<string, Drill> = {
  d1_16: { label: '1/16"', d: 1.5875 }, d3_32: { label: '3/32"', d: 2.38125 }, d1_8: { label: '1/8"', d: 3.175 },
  d5_32: { label: '5/32"', d: 3.96875 }, d3_16: { label: '3/16"', d: 4.7625 }, d7_32: { label: '7/32"', d: 5.55625 },
  d1_4: { label: '1/4"', d: 6.35 }, d5_16: { label: '5/16"', d: 7.9375 }, d3_8: { label: '3/8"', d: 9.525 },
  d7_16: { label: '7/16"', d: 11.1125 }, d1_2: { label: '1/2"', d: 12.7 },
  dm3: { label: '3 mm', d: 3 }, dm4: { label: '4 mm', d: 4 }, dm5: { label: '5 mm', d: 5 }, dm6: { label: '6 mm', d: 6 },
  dm8: { label: '8 mm', d: 8 }, dm10: { label: '10 mm', d: 10 }, dm12: { label: '12 mm', d: 12 },
};
export const DRILL_ORDER = ['d1_16', 'd3_32', 'd1_8', 'd5_32', 'd3_16', 'd7_32', 'd1_4', 'd5_16', 'd3_8', 'd7_16', 'd1_2', 'dm3', 'dm4', 'dm5', 'dm6', 'dm8', 'dm10', 'dm12'];

/** The size key in `order` (of `table`) nearest a diameter. */
export function nearestSize<T extends { d: number }>(table: Record<string, T>, order: string[], d: number): string {
  return order.reduce((a, c) => (Math.abs(table[c].d - d) < Math.abs(table[a].d - d) ? c : a), order[0]);
}

export interface Screw {
  label: string;
  d: number;                         // nominal major Ø
  clear: [number, number, number];   // close, normal, loose clearance Ø
  tap: number;                       // pilot for the screw to cut its own thread in plastic
  insert: [number, number] | null;   // heat-set insert hole Ø, insert length
  cbore: [number, number];           // socket-head counterbore Ø, depth
  csk: number;                       // flat-head (90°) countersink Ø at the surface
  nut: [number, number];             // hex nut across flats, thickness
}

// ISO 273 clearances; socket heads ISO 4762; flat heads ISO 10642 / 7046;
// hex nuts ISO 4032; inserts per the common (Ruthex/CNC Kitchen) sizes.
export const SCREWS: Record<string, Screw> = {
  M2:   { label: 'M2',   d: 2,   clear: [2.2, 2.4, 2.6],   tap: 1.7, insert: [3.2, 3.0], cbore: [4.4, 2.2],  csk: 4.0,  nut: [4.0, 1.6] },
  M2_5: { label: 'M2.5', d: 2.5, clear: [2.7, 2.9, 3.1],   tap: 2.1, insert: [3.6, 4.0], cbore: [5.2, 2.7],  csk: 4.9,  nut: [5.0, 2.0] },
  M3:   { label: 'M3',   d: 3,   clear: [3.2, 3.4, 3.6],   tap: 2.5, insert: [4.0, 5.7], cbore: [6.0, 3.2],  csk: 6.7,  nut: [5.5, 2.4] },
  M4:   { label: 'M4',   d: 4,   clear: [4.3, 4.5, 4.8],   tap: 3.3, insert: [5.6, 8.1], cbore: [7.6, 4.2],  csk: 9.0,  nut: [7.0, 3.2] },
  M5:   { label: 'M5',   d: 5,   clear: [5.3, 5.5, 5.8],   tap: 4.2, insert: [6.4, 9.5], cbore: [9.2, 5.2],  csk: 11.2, nut: [8.0, 4.7] },
  M6:   { label: 'M6',   d: 6,   clear: [6.4, 6.6, 7.0],   tap: 5.0, insert: [8.0, 12.7], cbore: [11.0, 6.2], csk: 13.4, nut: [10.0, 5.2] },
  n4:   { label: '#4',   d: 2.84, clear: [3.0, 3.3, 3.6],  tap: 2.3, insert: [4.0, 4.8], cbore: [5.8, 3.0],  csk: 5.7,  nut: [6.35, 2.4] },
  n6:   { label: '#6',   d: 3.51, clear: [3.7, 4.0, 4.3],  tap: 2.8, insert: [4.8, 5.7], cbore: [6.9, 3.7],  csk: 7.1,  nut: [7.94, 2.8] },
  n8:   { label: '#8',   d: 4.17, clear: [4.4, 4.6, 5.0],  tap: 3.4, insert: [5.6, 6.4], cbore: [8.1, 4.4],  csk: 8.4,  nut: [8.73, 3.2] },
  q20:  { label: '¼"',   d: 6.35, clear: [6.6, 6.9, 7.3],  tap: 5.3, insert: [8.0, 12.7], cbore: [11.4, 6.5], csk: 13.0, nut: [11.11, 5.6] },
};
export const SCREW_ORDER = ['M2', 'M2_5', 'M3', 'M4', 'M5', 'M6', 'n4', 'n6', 'n8', 'q20'];

export const KIND_LABEL: Record<HoleKind, string> = {
  clear: 'Clearance', tap: 'Tapped', insert: 'Heat-set insert', cbore: 'Counterbore', csk: 'Countersink', nut: 'Nut trap', shaft: 'D shaft', drill: 'Drill',
};

/** A hole spec with every size worked out from the screw table (custom keeps its own Ø). */
export function holeFromTable(size: string, kind: HoleKind, fit: HoleFit = 'normal', keep?: Partial<HoleSpec>): HoleSpec {
  if (kind === 'shaft') {
    // a shaft: its own sizes (a preset, or what it was: a screw's size as a plain round shaft to start)
    const sh = SHAFTS[size];
    const d = sh ? sh.d : keep?.d ?? 5;
    const flats = sh ? sh.flats : keep?.flats ?? 1;
    const af = sh ? sh.af : keep?.flatAF && keep.flatAF < d ? keep.flatAF : +(d * 0.9).toFixed(2);
    return { size: sh ? size : 'custom', kind, fit, d, headD: keep?.headD ?? d * 1.8, headDepth: keep?.headDepth ?? d,
      nutAF: keep?.nutAF ?? d * 1.7, nutDepth: keep?.nutDepth ?? d * 0.8, nutRot: keep?.nutRot ?? 0, insertLen: keep?.insertLen ?? d * 1.6, flats, flatAF: af };
  }
  if (kind === 'drill') {
    // a drill: the bit's size (a preset, or what it was)
    const dr = DRILLS[size];
    const d = dr ? dr.d : keep?.d ?? 6.35;
    return { size: dr ? size : 'custom', kind, fit, d, headD: keep?.headD ?? d * 1.8, headDepth: keep?.headDepth ?? d,
      nutAF: keep?.nutAF ?? d * 1.7, nutDepth: keep?.nutDepth ?? d * 0.8, nutRot: keep?.nutRot ?? 0, insertLen: keep?.insertLen ?? d * 1.6 };
  }
  const s = SCREWS[size];
  const fi = fit === 'close' ? 0 : fit === 'loose' ? 2 : 1;
  if (!s) {
    const d = keep?.d ?? 3.4;
    return { size: 'custom', kind, fit, d, headD: keep?.headD ?? d * 1.8, headDepth: keep?.headDepth ?? d,
      nutAF: keep?.nutAF ?? d * 1.7, nutDepth: keep?.nutDepth ?? d * 0.8, nutRot: keep?.nutRot ?? 0, insertLen: keep?.insertLen ?? d * 1.6 };
  }
  const d = kind === 'tap' ? s.tap : kind === 'insert' && s.insert ? s.insert[0] : s.clear[fi];
  return {
    size, kind, fit, d,
    headD: kind === 'csk' ? s.csk + 0.2 : s.cbore[0],
    headDepth: s.cbore[1],
    nutAF: s.nut[0], nutDepth: s.nut[1] + 0.3, nutRot: keep?.nutRot ?? 0,
    insertLen: s.insert ? s.insert[1] : s.d * 1.6,
  };
}

export function defaultHole(): HoleSpec { return holeFromTable('M3', 'clear', 'normal'); }

/** The widest the hole gets at any depth (for its box on the sheet). */
export function holeOuterD(h: HoleSpec, fit = 0): number {
  if (h.kind === 'cbore' || h.kind === 'csk') return h.headD + fit;
  if (h.kind === 'nut') return (h.nutAF + fit) / Math.cos(Math.PI / 6);
  return h.d + fit;
}

/** A short name: "M3 clearance", "M3 heat-set insert". */
export function holeLabel(h: HoleSpec): string {
  if (h.kind === 'shaft') return `Ø${+h.d.toFixed(2)} ${h.flats === 2 ? 'double D' : 'D'} shaft`;
  if (h.kind === 'drill') return `${DRILLS[h.size]?.label ?? `Ø${+h.d.toFixed(2)}`} drill`;
  const size = SCREWS[h.size]?.label ?? `Ø${+h.d.toFixed(2)}`;
  return `${size} ${KIND_LABEL[h.kind].toLowerCase()}`;
}

/** The hexagon of a nut trap, corners round (cu, cv). */
export function hexPoints(cu: number, cv: number, af: number, rotDeg: number): [number, number][] {
  const R = af / 2 / Math.cos(Math.PI / 6);
  const a0 = (rotDeg * Math.PI) / 180;
  return Array.from({ length: 6 }, (_, k) => [cu + R * Math.cos(a0 + (k * Math.PI) / 3), cv + R * Math.sin(a0 + (k * Math.PI) / 3)] as [number, number]);
}

/**
 * A D shaft's outline round (cu, cv): a circle of radius R with one flat
 * (on the −u side, `af` from the far side) or two (`af` apart), turned rotDeg.
 * fit grows it all evenly.
 */
export function shaftPoints(cu: number, cv: number, h: HoleSpec, fit = 0, segs = 48): [number, number][] {
  const R = (h.d + fit) / 2;
  const af = Math.min((h.flatAF ?? h.d) + fit, h.d + fit);
  const two = h.flats === 2;
  const c = two ? af / 2 : af - R;              // the flat(s) this far from the centre
  const pts: [number, number][] = [];
  const arc = (a0: number, a1: number) => {
    const n = Math.max(2, Math.ceil((segs * (a1 - a0)) / (2 * Math.PI)));
    for (let i = 0; i <= n; i++) { const a = a0 + ((a1 - a0) * i) / n; pts.push([R * Math.cos(a), R * Math.sin(a)]); }
  };
  if (!(c > -R && c < R)) arc(0, 2 * Math.PI * (1 - 1 / segs));      // no flat that fits: round
  else if (!two) { const p = Math.acos(-c / R); arc(-p, p); }       // all of it right of x = −c
  else { const p = Math.acos(c / R); arc(p, Math.PI - p); arc(Math.PI + p, 2 * Math.PI - p); }
  const a = ((h.nutRot || 0) * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
  return pts.map(([x, y]) => [cu + x * ca - y * sa, cv + x * sa + y * ca] as [number, number]);
}
