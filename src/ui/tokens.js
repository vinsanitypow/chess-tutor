// Text segments (core/tokens.js) as HTML: plain text, and squares / moves as tappable
// chips. The chip's tap area is taller than its look (see .tok in style.css).

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * @param {import('../core/tokens.js').Seg[]} segs
 * @param {any[]} toks  registry: each token is pushed, its button carries the index
 */
export function segsHtml(segs, toks) {
  return segs
    .map((s) => {
      if (s.t === 'text') return esc(s.s);
      toks.push(s);
      const what = s.t === 'sq' ? `Show ${s.sq} on the board` : `Show the move ${s.s} on the board`;
      return `<button type="button" class="tok tok-${s.t}" data-tok="${toks.length - 1}" aria-label="${esc(what)}">${esc(s.s)}</button>`;
    })
    .join('');
}
