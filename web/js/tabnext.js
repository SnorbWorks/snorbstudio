// Tab and Shift-Tab go from one typing box to the next in every Snorb app (owner, 2026-12-15: "click in
// the X field, make a change, press tab and have it put me in the Y field").
// Without this the cursor got lost: many number boxes rebuild the panel around them when their number
// changes, so the box Tab was heading for is gone by the time it gets there. So: note which box comes
// next, let the change happen, then put the cursor in that box (found again by its id, its field name,
// or its place on the page) with its number selected, ready to type over. Buttons in between are
// skipped (Tab is for going from number to number), except a button marked data-tabstop, such as
// SnorbBurn's Go after its X and Y boxes: Tab lands on it and Return presses it.

const TYPED = 'input:not([type]), input[type=text], input[type=number], input[type=search], input[type=email], input[type=url], input[type=tel], input[type=password]';
const FIELD = `${TYPED}, select, textarea, button[data-tabstop]`;

function fields() {
  return [...document.querySelectorAll(FIELD)].filter((e) => !e.disabled && !e.readOnly && e.tabIndex >= 0
    && e.offsetParent !== null && getComputedStyle(e).visibility !== 'hidden');
}

function find(want) {
  if (want.id) { const e = document.getElementById(want.id); if (e && e.matches(FIELD)) return e; }
  const list = fields();
  if (want.f) {
    // the same field name can be in two places (the row above the sheet and the side panel): take the nearer
    const same = list.map((e, i) => [e, i]).filter(([e]) => e.dataset.f === want.f);
    if (same.length) return same.sort((a, b) => Math.abs(a[1] - want.at) - Math.abs(b[1] - want.at))[0][0];
  }
  return list[want.at] || null;
}

function land(e) {
  e.focus({ preventScroll: false });
  if (e.select && e.matches(TYPED)) { try { e.select(); } catch (err) { /* number boxes in some browsers */ } }
}

export function initTabNext() {
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Tab' || ev.altKey || ev.ctrlKey || ev.metaKey || ev.defaultPrevented) return;
    const from = document.activeElement;
    if (!(from instanceof HTMLInputElement) || !from.matches(TYPED)) return;
    const list = fields();
    const i = list.indexOf(from);
    const at = i + (ev.shiftKey ? -1 : 1);
    if (i < 0 || at < 0 || at >= list.length) return;          // the first or last box: the browser does as usual
    const next = list[at];
    // only within the same dialog, or the same page outside any dialog
    const box = (e) => e.closest('.ds-modal, #modal, .bn-modal, [role="dialog"]');
    if (box(next) !== box(from)) return;
    ev.preventDefault();
    const want = { id: next.id, f: next.dataset.f, at };
    from.blur();                         // the number goes in now (its change runs, and may rebuild the panel)
    let e = next.isConnected ? next : find(want);
    if (e) land(e);
    // some panels rebuild a moment later: if the cursor got thrown out again, put it back
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body && document.activeElement.isConnected) return;
      e = find(want);
      if (e) land(e);
    });
  }, true);
}
