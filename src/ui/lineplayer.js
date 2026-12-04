// Line player controls and caption (under the board). Shows what main.js hands it;
// the frames and move numbers come from core/line.js.

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * @param {HTMLElement} el
 * @param {{ title: string, caption: import('../core/line.js').CaptionMove[], index: number, playing: boolean } | null} s
 *   `index`: moves shown so far (0 = the line's start position)
 * @param {{ onPrev: () => void, onNext: () => void, onPlay: () => void, onExit: () => void }} h
 */
export function renderLinePlayer(el, s, h) {
  if (!s) {
    el.hidden = true;
    el._key = null;
    return;
  }
  el.hidden = false;
  if (!el._built) build(el, h);
  const key = JSON.stringify([s.title, s.caption, s.index, s.playing]);
  if (el._key === key) return;
  el._key = key;
  const f = el._f;
  f.title.textContent = s.title;
  f.caption.innerHTML = s.caption
    .map((m, i) => {
      const text = `${m.num}${esc(m.san)}`;
      return i === s.index - 1 ? `<b class="cur">${text}</b>` : `<span>${text}</span>`;
    })
    .join(' ');
  f.prev.disabled = s.index === 0;
  f.next.disabled = s.index >= s.caption.length;
  f.play.textContent = s.playing ? '⏸' : '⏵';
  f.play.setAttribute('aria-label', s.playing ? 'Pause' : s.index >= s.caption.length ? 'Replay' : 'Play');
}

function build(el, h) {
  el.innerHTML = `
    <div class="lp-head"><span class="lp-title"></span></div>
    <div class="lp-caption" aria-live="polite"></div>
    <div class="lp-controls">
      <button type="button" data-lp="prev" aria-label="Previous move">◀</button>
      <button type="button" data-lp="play" aria-label="Play">⏵</button>
      <button type="button" data-lp="next" aria-label="Next move">▶</button>
      <button type="button" data-lp="exit" class="lp-exit">Exit</button>
    </div>`;
  const q = (s) => el.querySelector(s);
  el._f = { title: q('.lp-title'), caption: q('.lp-caption'), prev: q('[data-lp="prev"]'), next: q('[data-lp="next"]'), play: q('[data-lp="play"]') };
  q('[data-lp="prev"]').addEventListener('click', h.onPrev);
  q('[data-lp="next"]').addEventListener('click', h.onNext);
  q('[data-lp="play"]').addEventListener('click', h.onPlay);
  q('[data-lp="exit"]').addEventListener('click', h.onExit);
  el._built = true;
}
