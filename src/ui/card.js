// A feedback card in the bottom panel, split into pages that fit it. The headline
// strip stays on every page; tapping the card (or ›) turns the page, ‹ goes back,
// dots show where you are, and the last page carries Next / Continue. While a line
// plays, its controls replace the card's buttons. Paging is computed from the
// measured panel (core/pager.js), so a tall phone shows more per page.
// Squares and moves in the text are tokens (core/tokens.js): tapping one draws its cue
// on the board; the squares of the page on screen get a faint tint (main.js reads them
// with cardPageSquares).
import { paginate } from '../core/pager.js';
import { segSquares } from '../core/tokens.js';
import { segsHtml } from './tokens.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * @param {HTMLElement} el  the panel
 * @param {Extract<import('./panel.js').PanelView, { mode: 'card' }>} v
 * @param {Record<string, (...args: any[]) => void>} h
 */
export function renderCard(el, v, h) {
  el._h = h;
  el._v = v;
  if (el._card !== v.card) build(el, v);
  const avail = el._body.clientHeight;
  if (avail !== el._avail) repaginate(el, avail);
  const pageKey = JSON.stringify([el._page, el._pages, v.chosen]);
  if (el._pageKey !== pageKey) {
    el._pageKey = pageKey;
    drawPage(el);
  } else markActive(el);
  const head = v.line ? v.line.title : v.card.sub;
  if (el._sub.textContent !== head) el._sub.textContent = head;
  const footKey = JSON.stringify([el._page, el._pages.length, v.line, v.card.last, v.status]);
  if (el._footKey !== footKey) {
    el._footKey = footKey;
    drawFoot(el);
  }
}

/** Turn to the next page. False when already on the last one. */
export function cardNextPage(el) {
  if (!el._card || !el._pages || el._page >= el._pages.length - 1) return false;
  turn(el, 1);
  return true;
}

function turn(el, d) {
  el._page = Math.max(0, Math.min(el._pages.length - 1, el._page + d));
  // A tapped token belongs to its page: main.js clears it and renders.
  if (el._h.onPageTurn) el._h.onPageTurn();
  else renderCard(el, el._v, el._h);
}

/** The squares the page on screen names (for their faint tint); [] without a card. */
export function cardPageSquares(el) {
  return el._card && el._pageSquares ? el._pageSquares : [];
}

function build(el, v) {
  const c = v.card;
  el._card = c;
  el._page = 0;
  el._avail = null;
  el._pageKey = null;
  el._footKey = null;
  const mark = c.mark ? `<span class="mark">${esc(c.mark)}</span>` : '';
  el.innerHTML = `
    <div class="card acc-${esc(c.accent)}">
      <div class="card-head"><strong>${esc(c.title)}</strong>${mark}<span class="sub"></span></div>
      <div class="card-body" role="button" tabindex="-1" aria-label="Next page"></div>
      <div class="card-foot"></div>
    </div>`;
  el._body = el.querySelector('.card-body');
  el._foot = el.querySelector('.card-foot');
  el._sub = el.querySelector('.sub');
  // Tapping the card (not one of its buttons) turns the page.
  el._body.addEventListener('click', (ev) => {
    const t = /** @type {HTMLElement} */ (ev.target);
    const b = t.closest('button');
    if (!b) return cardNextPage(el);
    if (b.dataset.tok) el._h.onToken?.(el._toks[Number(b.dataset.tok)], el._card.fens ?? {});
    else if (b.dataset.line) el._h.onShowLine(b.dataset.line);
    else if (b.dataset.follow) el._h.onFollow(Number(b.dataset.follow), b.dataset.name);
    else if (b.dataset.option) el._h.onOption?.(Number(b.dataset.option), b.dataset.uci);
  });
  el._foot.addEventListener('click', (ev) => {
    const b = /** @type {HTMLElement} */ (ev.target).closest('button');
    if (!b) return;
    const act = b.dataset.act;
    const h = el._h;
    if (act === 'prev') turn(el, -1);
    else if (act === 'next') turn(el, 1);
    else if (act === 'primary') h.onPrimary();
    else if (act === 'try-again') h.onTryAgain();
    else if (act === 'play-on') h.onPlayOn();
    else if (act === 'lp-prev') h.onLinePrev();
    else if (act === 'lp-next') h.onLineNext();
    else if (act === 'lp-play') h.onLinePlay();
    else if (act === 'lp-exit') h.onLineExit();
  });
}

/** Measure every item at the page's width and split them into pages. */
function repaginate(el, avail) {
  const items = el._card.items;
  const firstShown = el._pages?.[el._page]?.[0] ?? 0;
  const m = document.createElement('div');
  m.className = 'card-page card-measure';
  m.innerHTML = items.map((it) => itemHtml(it, el._v.chosen, [])).join('');
  el._body.append(m);
  const heights = [...m.children].map((c) => /** @type {HTMLElement} */ (c).offsetHeight);
  const gap = parseFloat(getComputedStyle(m).rowGap) || 0;
  m.remove();
  el._avail = avail;
  const breaks = items.flatMap((it, i) => (it.pageBreak ? [i] : []));
  el._pages = paginate(heights, avail, gap, { firstMax: el._card.firstMax ?? null, breaks, cont: items.map((it) => Boolean(it.cont)) });
  // Keep the item the player was reading on screen.
  el._page = Math.max(0, el._pages.findIndex((p) => p.includes(firstShown)));
}

function drawPage(el) {
  const items = el._card.items;
  const idx = el._pages[el._page] ?? [];
  el._toks = [];
  el._body.innerHTML = `<div class="card-page">${idx.map((i) => itemHtml(items[i], el._v.chosen, el._toks)).join('')}</div>`;
  el._pageSquares = segSquares(idx.flatMap((i) => (items[i].segs ?? []).flat()));
  markActive(el);
}

/** Show which token is tapped (`v.activeTok`, the segment object). */
function markActive(el) {
  el._body.querySelectorAll('[data-tok]').forEach((b) => b.classList.toggle('on', el._toks[Number(b.dataset.tok)] === el._v.activeTok));
}

/**
 * @param {import('../core/cards.js').CardItem} it
 * @param {string | null} chosen
 * @param {any[]} toks  token registry for this page (button data-tok = index)
 */
function itemHtml(it, chosen, toks) {
  const cls = `item item-${it.kind}${it.cls ? ` ${it.cls}` : ''}${it.cont ? ' cont' : ''}`;
  let body;
  if (it.leads) {
    body =
      `<p>${esc(it.leads.prefix)}</p><div class="choices">` +
      it.leads.choices
        .map((c) => `<button type="button" class="chip${c.name === chosen ? ' on' : ''}" data-follow="${c.index}" data-name="${esc(c.name)}" title="Follow: ${esc(c.name)}">${esc(c.label)}</button>`)
        .join('') +
      '</div>';
  } else {
    body = it.texts.map((t, i) => `<p>${i === 0 && it.label ? `<b>${esc(it.label)}:</b>` : ''}${it.segs?.[i] ? segsHtml(it.segs[i], toks) : esc(t)}</p>`).join('');
  }
  if (it.heading) body = `<p class="item-head">${esc(it.heading)}</p>${body}`;
  if (it.badge) body = `<span class="item-badge">${esc(it.badge)}</span>${body}`;
  if (it.options) {
    // Book moves to choose from, each with the line it leads to (tap: preview it).
    body += `<div class="options">${it.options
      .map((o) => `<button type="button" class="option" data-option="${o.index}" data-uci="${esc(o.uci)}"><b>${esc(o.label)}</b>${o.name ? ` <span>${esc(o.name)}</span>` : ''}</button>`)
      .join('')}</div>`;
  }
  const btns = [
    it.line ? `<button type="button" class="show-line" data-line="${esc(it.line)}">Show line</button>` : '',
    ...(it.book ?? []).map((b) => `<button type="button" class="show-line" data-line="${esc(b.kind)}">Show ${esc(b.label)}</button>`),
  ].filter(Boolean);
  return `<div class="${cls}">${body}${btns.length ? `<div class="item-btns">${btns.join('')}</div>` : ''}</div>`;
}

function drawFoot(el) {
  const v = el._v;
  const L = v.line;
  if (L) {
    el._foot.innerHTML = `
      <div class="lp">
        <button type="button" data-act="lp-prev" aria-label="Previous move" ${L.index === 0 ? 'disabled' : ''}>◀</button>
        <button type="button" data-act="lp-play" aria-label="${L.playing ? 'Pause' : 'Play'}">${L.playing ? '⏸' : '⏵'}</button>
        <button type="button" data-act="lp-next" aria-label="Next move" ${L.index >= L.length ? 'disabled' : ''}>▶</button>
        <button type="button" data-act="lp-exit" class="lp-exit">Exit</button>
      </div>`;
    return;
  }
  const n = el._pages.length;
  const p = el._page;
  const last = p >= n - 1;
  const deviation = v.card.last === 'deviation';
  const dots = n > 1 ? `<span class="dots" aria-label="Page ${p + 1} of ${n}">${Array.from({ length: n }, (_, i) => `<i class="${i === p ? 'on' : ''}"></i>`).join('')}</span>` : '';
  const prev = n > 1 ? `<button type="button" class="nav" data-act="prev" aria-label="Previous page" ${p === 0 ? 'disabled' : ''}>‹</button>` : '';
  if (v.card.last === 'passive' || v.card.last === 'guide') {
    // Shown while the game goes on (the Guide panel: on the player's turn): no Continue;
    // the player's next move replaces it.
    const next = n > 1 ? `<button type="button" class="nav" data-act="next" aria-label="Next page" ${last ? 'disabled' : ''}>›</button>` : '';
    el._foot.innerHTML = `<span class="foot-status">${esc(v.status ?? '')}</span><span class="spacer"></span>${prev}${dots}${next}`;
    return;
  }
  let end;
  if (!last) end = '<button type="button" class="nav" data-act="next" aria-label="Next page">›</button>';
  else if (deviation) end = '<button type="button" class="btn" data-act="play-on">Play on</button>';
  else end = `<button type="button" class="btn primary" data-act="primary">${v.card.last === 'next' ? 'Next' : 'Continue'}</button>`;
  el._foot.innerHTML = `
    <button type="button" class="btn${deviation ? ' primary' : ''}" data-act="try-again">Try again</button>
    <span class="spacer"></span>${prev}${dots}${end}`;
}
