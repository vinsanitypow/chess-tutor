// The sheet behind the strip: the opening ticker in full, where the position can go
// ("Continues as" and "Can transpose to", each name tappable to follow it), then the
// move list (rendered by views.js). Renders what main.js hands it; no chess logic.

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * @param {HTMLElement} el  the sheet's opening section
 * @param {{ ticker: ReturnType<typeof import('../core/phase.js').tickerLine>, chosen: string | null,
 *   sides: { you: { name: string } | null, them: { name: string } | null } | null }} v
 *   `sides`: each side's opening, shown here when the top bar is busy with a followed line
 * @param {{ onFollow: (index: number, name: string) => void, onMove: (uci: string) => void }} h
 */
export function renderSheet(el, v, h) {
  const tk = v.ticker;
  const key = JSON.stringify([tk?.full, tk?.continues, tk?.transposes, v.chosen, v.sides]);
  if (el._key === key) return;
  el._key = key;
  if (!tk) {
    el.innerHTML = '';
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const sides = v.sides
    ? `<p class="sheet-sides"><span>You: <b>${esc(v.sides.you?.name ?? '—')}</b></span><span>Them: <b>${esc(v.sides.them?.name ?? '—')}</b></span></p>`
    : '';
  // The ticker's move is a token: tap it to see it on the board.
  const rest = tk.text.startsWith(tk.move) ? tk.text.slice(tk.move.length) : ` ${tk.text}`;
  const tkHtml = tk.uci
    ? `<button type="button" class="tok tok-mv" data-mv="${esc(tk.uci)}" aria-label="Show the move ${esc(tk.move)} on the board">${esc(tk.move)}</button>${esc(rest)}`
    : esc(tk.text);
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
    ${sides}
    <p class="sheet-tk">${tkHtml}</p>
    ${group('Continues as', tk.continues)}
    ${group('Can transpose to', tk.transposes)}
    ${tk.continues.length || tk.transposes.length ? '<p class="muted sheet-hint">Tap a name to preview that line on the board; tap the followed one to stop.</p>' : ''}`;
  el.querySelector('[data-mv]')?.addEventListener('click', () => h.onMove(/** @type {HTMLElement} */ (el.querySelector('[data-mv]')).dataset.mv));
  el.querySelectorAll('[data-follow]').forEach((b) =>
    b.addEventListener('click', () => h.onFollow(Number(/** @type {HTMLElement} */ (b).dataset.follow), /** @type {HTMLElement} */ (b).dataset.name)),
  );
}
