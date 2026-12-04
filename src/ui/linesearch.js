// "Search…" in the line picker: every named line the game can still reach from the
// position after the player's move (core/openings.js searchFrom), by family. Tapping
// one makes it the line to follow. Computes no chess facts.

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Results shown at most, and per family when several match. */
const MAX_RESULTS = 60;
const PER_FAMILY = 8;

/**
 * @param {HTMLElement} el
 * @param {{ open: boolean, search: ((q: string) => { family: string, lines: { index: number, eco: string, name: string }[] }[]) | null }} s
 * @param {{ onPick: (index: number) => void, onClose: () => void }} h
 */
export function renderLineSearch(el, s, h) {
  el.hidden = !s.open;
  if (!s.open) {
    el._shown = false;
    return;
  }
  if (!el._built) build(el);
  el._s = s;
  el._h = h;
  if (!el._shown) {
    el._shown = true;
    el._input.value = '';
    results(el);
    el._input.focus();
  }
}

function build(el) {
  el.innerHTML = `
    <div class="picker-head"><strong>Choose a line to follow</strong><button type="button" data-act="close">Close</button></div>
    <input type="search" placeholder="Search names, e.g. Najdorf" aria-label="Search lines" autocomplete="off" autocapitalize="off" spellcheck="false" />
    <div class="results" aria-live="polite"></div>`;
  el._input = el.querySelector('input');
  el._results = el.querySelector('.results');
  el._input.addEventListener('input', () => results(el));
  el.querySelector('[data-act="close"]').addEventListener('click', () => el._h.onClose());
  el._results.addEventListener('click', (ev) => {
    const b = /** @type {HTMLElement} */ (ev.target).closest('[data-index]');
    if (b) el._h.onPick(Number(b.dataset.index));
  });
  el._built = true;
}

function results(el) {
  const search = el._s.search;
  if (!search) {
    el._results.innerHTML = '<p class="muted">Loading openings…</p>';
    return;
  }
  const fams = search(el._input.value);
  const total = fams.reduce((n, f) => n + f.lines.length, 0);
  const cap = fams.length > 1 ? PER_FAMILY : MAX_RESULTS;
  const parts = fams.map((f) => {
    const shown = f.lines.slice(0, cap);
    const rest = f.lines.length - shown.length;
    return (
      `<div class="family">${esc(f.family)} <span class="muted">(${f.lines.length})</span></div>` +
      shown.map((l) => `<button type="button" class="result" data-index="${l.index}"><span class="eco">${esc(l.eco)}</span>${esc(l.name)}</button>`).join('') +
      (rest > 0 ? `<p class="muted">${rest} more. Type to narrow it down.</p>` : '')
    );
  });
  el._results.innerHTML = total ? parts.join('') : '<p class="muted">No line from here matches.</p>';
}
