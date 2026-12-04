// Opening picker for practice mode: a search box over every opening name, results
// grouped by family, and the player's colour. Shows what core/openings.js search()
// returns; computes no chess facts.

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Results shown at most (type more to narrow down), and per family when several match. */
const MAX_RESULTS = 60;
const PER_FAMILY = 8;

/**
 * @param {HTMLElement} el
 * @param {{ open: boolean, book: import('../core/openings.js').Book | null,
 *           current: { name: string, color: 'white' | 'black' } | null,
 *           guides?: import('../core/guides.js').Guides | null }} s
 *   `guides`: openings with an authored guide get a "Guide" badge
 * @param {{ onPick: (name: string, color: 'white' | 'black') => void, onClose: () => void }} h
 */
export function renderPicker(el, s, h) {
  el.hidden = !s.open;
  if (!s.open) return;
  if (!el._built) build(el, h);
  el._book = s.book;
  if (el._guides !== (s.guides ?? null) && el._shown) {
    el._guides = s.guides ?? null;
    results(el, h); // the guides arrived after the list was drawn
  }
  el._guides = s.guides ?? null;
  if (!el._shown) {
    // Opening the picker: start from the current choice.
    el._shown = true;
    const color = s.current?.color ?? 'black';
    el.querySelector(`[name="pick-color"][value="${color}"]`).checked = true;
    el._search.value = '';
    results(el, h);
  }
}

/** Call when the picker closes, so it starts fresh next time. */
export function resetPicker(el) {
  el._shown = false;
}

function build(el, h) {
  el.innerHTML = `
    <div class="picker-head"><strong>Practice an opening</strong><button type="button" data-act="close">Close</button></div>
    <div class="picker-color" role="radiogroup" aria-label="Your colour">
      <span>I play</span>
      <label><input type="radio" name="pick-color" value="white"> White</label>
      <label><input type="radio" name="pick-color" value="black"> Black</label>
    </div>
    <input type="search" placeholder="Search openings, e.g. Najdorf" aria-label="Search openings" autocomplete="off" autocapitalize="off" spellcheck="false" />
    <div class="results" aria-live="polite"></div>`;
  // The overlay's results scroll inside it; the page itself never does.
  el._search = el.querySelector('input[type="search"]');
  el._results = el.querySelector('.results');
  el._search.addEventListener('input', () => results(el, h));
  el.querySelector('[data-act="close"]').addEventListener('click', h.onClose);
  el._results.addEventListener('click', (ev) => {
    const b = /** @type {HTMLElement} */ (ev.target).closest('[data-name]');
    if (!b) return;
    const color = el.querySelector('[name="pick-color"]:checked')?.value === 'white' ? 'white' : 'black';
    h.onPick(b.dataset.name, color);
  });
  el._built = true;
}

function results(el, h) {
  const book = el._book;
  if (!book) {
    el._results.innerHTML = '<p class="muted">Loading openings…</p>';
    return;
  }
  const q = el._search.value;
  if (!q.trim()) {
    el._results.innerHTML = '<p class="muted">Type part of a name (Sicilian, Najdorf, Italian, London…).</p>';
    return;
  }
  const fams = book.search(q);
  const total = fams.reduce((n, f) => n + f.lines.length, 0);
  // Every family is listed; with several, each shows its first few names.
  const cap = fams.length > 1 ? PER_FAMILY : MAX_RESULTS;
  let shownTotal = 0;
  const parts = fams.map((f) => {
    const shown = f.lines.slice(0, cap);
    shownTotal += shown.length;
    const rest = f.lines.length - shown.length;
    return (
      `<div class="family">${esc(f.family)} <span class="muted">(${f.lines.length})</span></div>` +
      shown
        .map((l) => `<button type="button" class="result" data-name="${esc(l.name)}"><span class="eco">${esc(l.eco)}</span>${esc(l.name)}${el._guides?.forName(l.name) ? ' <span class="badge-guide">Guide</span>' : ''}</button>`)
        .join('') +
      (rest > 0 ? `<p class="muted more-in">${rest} more. Type more to narrow it down.</p>` : '')
    );
  });
  const more = shownTotal < total ? `<p class="muted">Showing ${shownTotal} of ${total}.</p>` : '';
  el._results.innerHTML = total ? more + parts.join('') : '<p class="muted">No opening matches.</p>';
}
