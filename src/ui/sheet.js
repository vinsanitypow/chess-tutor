// The sheet behind the strip: the opening ticker in full, where the position can go
// ("Continues as" and "Can transpose to", each name tappable to follow it), then the
// move list (rendered by views.js). Renders what main.js hands it; no chess logic.

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * @param {HTMLElement} el  the sheet's opening section
 * @param {{ ticker: ReturnType<typeof import('../core/phase.js').tickerLine>, chosen: string | null }} v
 * @param {{ onFollow: (index: number, name: string) => void }} h
 */
export function renderSheet(el, v, h) {
  const tk = v.ticker;
  const key = JSON.stringify([tk?.full, tk?.continues, tk?.transposes, v.chosen]);
  if (el._key === key) return;
  el._key = key;
  if (!tk) {
    el.innerHTML = '';
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const group = (title, list) =>
    list.length
      ? `<h3 class="sheet-h">${esc(title)}</h3><div class="choices">${list
          .map(
            (c) =>
              `<button type="button" class="chip${c.name === v.chosen ? ' on' : ''}" data-follow="${c.index}" data-name="${esc(c.name)}" title="Follow: ${esc(c.name)}">${esc(c.label)}</button>`,
          )
          .join('')}</div>`
      : '';
  el.innerHTML = `
    <p class="sheet-tk">${esc(tk.text)}</p>
    ${group('Continues as', tk.continues)}
    ${group('Can transpose to', tk.transposes)}
    ${tk.continues.length || tk.transposes.length ? '<p class="muted sheet-hint">Tap a name to follow that line; tap it again to stop.</p>' : ''}`;
  el.querySelectorAll('[data-follow]').forEach((b) =>
    b.addEventListener('click', () => h.onFollow(Number(/** @type {HTMLElement} */ (b).dataset.follow), /** @type {HTMLElement} */ (b).dataset.name)),
  );
}
