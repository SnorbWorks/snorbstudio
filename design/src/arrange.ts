// Align and distribute, as plain sums on spans along one direction.
// No state here, so the tests can check the numbers.

export type Span = [number, number];          // low edge, high edge
export type DistBy = 'centre' | 'gap';

const mid = (s: Span) => (s[0] + s[1]) / 2;

/**
 * How far to move each span (same order as given) to distribute them.
 * by 'centre': centre to centre; by 'gap': the space between one's high edge
 * and the next one's low edge. step undefined = evenly between the two
 * outermost (they stay put, needs 3 or more); a step = that spacing exactly,
 * from the lowest one (it stays put, needs 2 or more).
 */
export function distributeDeltas(spans: Span[], by: DistBy, step?: number): number[] {
  const n = spans.length;
  const out = spans.map(() => 0);
  if (n < (step === undefined ? 3 : 2)) return out;
  const order = spans.map((s, i) => i).sort((a, b) => mid(spans[a]) - mid(spans[b]) || a - b);
  const first = spans[order[0]], last = spans[order[n - 1]];
  if (by === 'centre') {
    const s = step ?? (mid(last) - mid(first)) / (n - 1);
    order.forEach((i, k) => { out[i] = mid(first) + s * k - mid(spans[i]); });
  } else {
    const widths = order.map((i) => spans[i][1] - spans[i][0]);
    const g = step ?? (last[1] - first[0] - widths.reduce((a, w) => a + w, 0)) / (n - 1);
    let at = first[0];
    order.forEach((i, k) => { out[i] = at - spans[i][0]; at += widths[k] + g; });
  }
  return out;
}

export type AlignHow = 'left' | 'hcenter' | 'right' | 'top' | 'vmiddle' | 'bottom';

/** How far to move a span to line it up with [lo, hi]. */
export function alignDelta(s: Span, how: AlignHow, lo: number, hi: number): number {
  if (how === 'left' || how === 'bottom') return lo - s[0];
  if (how === 'right' || how === 'top') return hi - s[1];
  return (lo + hi) / 2 - mid(s);
}
