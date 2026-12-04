// The bottom panel: it shows one thing at a time (the status, the "why?" chips, the
// line picker, the "what will they play?" prompt, or a card). Renders what main.js
// hands it; computes no chess facts. The card view lives in ui/card.js.
import { TAGS, OPENING_TAGS, TAG_LABELS } from '../core/grade.js';
import { sanLabel } from '../core/notation.js';
import { renderCard } from './card.js';
import { segsHtml } from './tokens.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * @typedef {{ mode: 'status', text: string, over: boolean, error: boolean, note: string, claim: boolean, newGame: boolean }
 *   | { mode: 'wait', text: string, critical: boolean }
 *   | { mode: 'tags', san: string, critical: boolean, openingTags: boolean }
 *   | { mode: 'linepick', choices: { label: string, name: string, index: number }[], search: boolean }
 *   | { mode: 'predict', opponent: 'white' | 'black', guess: { san: string, color: 'white' | 'black' } | null, critical: boolean }
 *   | { mode: 'card', card: import('../core/cards.js').Card, index: number, count: number,
 *       line: null | { title: string, index: number, length: number, playing: boolean }, chosen: string | null,
 *       status?: string, activeTok?: any }
 *   | { mode: 'preview', name: string, short: string, segs: import('../core/tokens.js').Seg[] | null, more: boolean,
 *       playing: boolean, atStart: boolean, atEnd: boolean, activeTok?: any }} PanelView
 *   (`status`: whose move it is, on a passive card; `activeTok`: the tapped token)
 */

/**
 * @param {HTMLElement} el
 * @param {PanelView} v
 * @param {Record<string, (...args: any[]) => void>} h
 */
export function renderPanel(el, v, h) {
  if (v.mode === 'card') {
    el._key = null;
    return renderCard(el, v, h);
  }
  el._card = null;
  // Re-render only when something shown changes: background renders (analysis
  // arriving) must not rebuild the chips under the player's finger.
  const key = JSON.stringify({ ...v, activeTok: undefined, on: v.activeTok ? JSON.stringify(v.activeTok) : null });
  if (el._key === key) return;
  // A new question starts with the short list of chips.
  if (v.mode !== 'tags' || el._tagsFor !== v.san) el._more = false;
  el._tagsFor = v.mode === 'tags' ? v.san : null;
  el._key = key;
  VIEWS[v.mode](el, v, h);
}

const badge = (v) => (v.critical ? '<div class="badge">Critical moment</div>' : '');

const VIEWS = {
  status(el, v, h) {
    el.innerHTML = `
      <p class="p-text strong${v.over ? ' over' : ''}${v.error ? ' error' : ''}">${esc(v.text)}</p>
      ${v.note ? `<p class="p-note">${esc(v.note)}</p>` : ''}
      <div class="btn-row">
        ${v.claim ? '<button type="button" class="btn" data-act="claim">Claim draw</button>' : ''}
        ${v.newGame ? '<button type="button" class="btn primary" data-act="new-game">New game</button>' : ''}
      </div>`;
    el.querySelector('[data-act="claim"]')?.addEventListener('click', h.onClaim);
    el.querySelector('[data-act="new-game"]')?.addEventListener('click', h.onNewGame);
  },

  wait(el, v) {
    el.innerHTML = `${badge(v)}<p class="p-text muted">${esc(v.text)}</p>`;
  },

  tags(el, v, h) {
    // Single-select: tapping a chip submits it. In the opening phase the opening chips
    // come first; "More…" adds the normal ones.
    const list = v.openingTags ? (el._more ? [...OPENING_TAGS, ...TAGS.filter((t) => !OPENING_TAGS.includes(t))] : OPENING_TAGS) : TAGS;
    const more = v.openingTags && !el._more ? '<button type="button" class="chip ghost" data-act="more">More…</button>' : '';
    el.innerHTML = `
      ${badge(v)}
      <div class="q-row">
        <p class="q">Why did you play <strong>${esc(v.san)}</strong>?</p>
        <button type="button" class="chip plain" data-act="skip">Skip</button>
      </div>
      <div class="chips">
        ${list.map((t) => `<button type="button" class="chip" data-tag="${t}">${esc(TAG_LABELS[t])}</button>`).join('')}
        ${more}
      </div>`;
    el.querySelectorAll('[data-tag]').forEach((b) => b.addEventListener('click', () => h.onTag(b.dataset.tag)));
    el.querySelector('[data-act="skip"]').addEventListener('click', h.onSkip);
    el.querySelector('[data-act="more"]')?.addEventListener('click', () => {
      el._more = true;
      VIEWS.tags(el, v, h);
    });
  },

  linepick(el, v, h) {
    el.innerHTML = `
      <p class="q">Which line do you want to follow?</p>
      <div class="chips">
        ${v.choices.map((c) => `<button type="button" class="chip" data-follow="${c.index}" title="${esc(c.name)}">${esc(c.label)}</button>`).join('')}
        ${v.search ? '<button type="button" class="chip ghost" data-act="search">Search…</button>' : ''}
        <button type="button" class="chip plain" data-act="none">No specific line</button>
      </div>`;
    // On a small phone the least popular choices go first (Search… still finds them),
    // so the panel never needs to scroll.
    const chips = [...el.querySelectorAll('[data-follow]')];
    while (chips.length > 1 && el.scrollHeight > el.clientHeight) chips.pop().remove();
    el.querySelectorAll('[data-follow]').forEach((b) => b.addEventListener('click', () => h.onFollowPick(Number(b.dataset.follow))));
    el.querySelector('[data-act="search"]')?.addEventListener('click', h.onFollowSearch);
    el.querySelector('[data-act="none"]').addEventListener('click', h.onFollowNone);
  },

  /**
   * A named line on the board before the player decides to follow it. It starts at its
   * first move (an arrow on the position) and doesn't play on its own: ‹ › step, ⏵ plays.
   */
  preview(el, v, h) {
    const toks = [];
    el.innerHTML = `
      <p class="q">Preview: <strong title="${esc(v.name)}">${esc(v.short)}</strong></p>
      ${v.segs ? `<p class="p-note pv-coop">${segsHtml(v.segs, toks)}</p>` : ''}
      ${v.more ? '<p class="p-note muted">The line shows its first 12 moves …and continues.</p>' : ''}
      <div class="btn-row pv-row">
        <button type="button" class="btn" data-act="back">Back</button>
        <span class="lp pv-steps">
          <button type="button" data-act="prev" aria-label="Previous move" ${v.atStart ? 'disabled' : ''}>‹</button>
          <button type="button" data-act="play" aria-label="${v.playing ? 'Pause' : 'Play'}">${v.playing ? '⏸' : '⏵'}</button>
          <button type="button" data-act="next" aria-label="Next move" ${v.atEnd ? 'disabled' : ''}>›</button>
        </span>
        <button type="button" class="btn primary" data-act="follow">Follow</button>
      </div>`;
    el.querySelectorAll('[data-tok]').forEach((b) => {
      const t = toks[Number(/** @type {HTMLElement} */ (b).dataset.tok)];
      b.classList.toggle('on', Boolean(v.activeTok) && JSON.stringify(t) === JSON.stringify(v.activeTok));
      b.addEventListener('click', () => h.onToken(t, {}));
    });
    el.querySelector('[data-act="back"]').addEventListener('click', h.onPreviewBack);
    el.querySelector('[data-act="prev"]').addEventListener('click', h.onLinePrev);
    el.querySelector('[data-act="next"]').addEventListener('click', h.onLineNext);
    el.querySelector('[data-act="play"]').addEventListener('click', h.onLinePlay);
    el.querySelector('[data-act="follow"]').addEventListener('click', h.onPreviewFollow);
  },

  predict(el, v, h) {
    const g = v.guess;
    if (g) {
      // Misclick guard: the guess goes in when this bar closes (2 s).
      el.innerHTML = `
        ${badge(v)}
        <div class="guess-bar">
          <span>Your guess: <strong>${esc(sanLabel(g.san, g.color))}</strong></span>
          <button type="button" class="btn" data-act="undo-guess">Undo</button>
          <span class="guess-timer" aria-hidden="true"></span>
        </div>`;
      el.querySelector('[data-act="undo-guess"]').addEventListener('click', h.onUndoGuess);
      return;
    }
    el.innerHTML = `
      ${badge(v)}
      <p class="q">What will your opponent play? <span class="muted">Move one of the ${esc(v.opponent)} pieces.</span></p>
      <div class="btn-row"><button type="button" class="btn" data-act="unsure">Not sure</button></div>`;
    el.querySelector('[data-act="unsure"]').addEventListener('click', h.onNotSure);
  },
};
