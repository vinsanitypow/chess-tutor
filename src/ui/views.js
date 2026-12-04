// Plain DOM rendering for the status line, move list and the debug analysis panel.
// Receives already-computed data; computes no chess facts.
import { scoreToText } from '../core/uci.js';

const STATUS_TEXT = {
  checkmate: 'Checkmate',
  stalemate: 'Draw by stalemate',
  insufficient: 'Draw by insufficient material',
  'fifty-move': 'Draw claimed (fifty-move rule)',
  threefold: 'Draw claimed (threefold repetition)',
  fivefold: 'Draw by fivefold repetition',
  'seventy-five-move': 'Draw by the 75-move rule',
};

const cap = (c) => c[0].toUpperCase() + c.slice(1);

/**
 * The status line: whose move, check, the result, a notice or an error.
 * @param {{ status: string, turn: 'white'|'black', check: boolean, playerColor: 'white'|'black',
 *           winner?: 'white'|'black', error?: string, notice?: string, waiting?: boolean }} s
 * @returns {{ text: string, over: boolean, error: boolean }}
 */
export function statusText(s) {
  let text;
  if (s.error) text = s.error;
  else if (s.notice) text = s.notice;
  else if (s.status !== 'playing') {
    text = STATUS_TEXT[s.status] ?? s.status;
    if (s.winner) text += ` — ${cap(s.winner)} wins${s.winner === s.playerColor ? ' (you)' : ''}`;
  } else {
    const who = s.turn === s.playerColor ? 'your move' : s.waiting ? 'Stockfish is waiting' : 'Stockfish is thinking…';
    text = `${cap(s.turn)} to move · ${who}`;
    if (s.check) text = `Check! ${text}`;
  }
  return { text, over: !s.error && !s.notice && s.status !== 'playing', error: Boolean(s.error) };
}

/**
 * @param {HTMLElement} el
 * @param {{ san: string, color: 'white'|'black', uci?: string }[]} history
 * @param {number} startFullmove  fullmove number of the first entry
 */
export function renderMoves(el, history, startFullmove = 1) {
  el.replaceChildren();
  let n = startFullmove;
  let row;
  history.forEach((h, i) => {
    if (h.color === 'white' || i === 0) {
      row = document.createElement('li');
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = `${n}.`;
      row.append(num);
      if (h.color === 'black') row.append(cell('…'));
      el.append(row);
      n++;
    }
    row.append(cell(h.san, i === history.length - 1, h.uci));
  });
  if (el.parentElement) el.parentElement.scrollTop = el.parentElement.scrollHeight;

  // Each move is a token: tapping it shows the move on the board (main.js listens).
  function cell(text, last = false, uci = null) {
    const s = document.createElement(uci ? 'button' : 'span');
    s.className = `${last ? 'mv last' : 'mv'}${uci ? ' tok tok-mv' : ''}`;
    if (uci) {
      /** @type {HTMLButtonElement} */ (s).type = 'button';
      s.dataset.mv = uci;
      s.setAttribute('aria-label', `Show the move ${text} on the board`);
    }
    s.textContent = text;
    return s;
  }
}

/** White-POV score text, including finished games. */
export function formatScore(score) {
  if (!score) return '—';
  if (score.terminal === 'checkmate') return score.winner === 'white' ? '# (1-0)' : '# (0-1)';
  if (score.terminal === 'draw') return '0.00 (draw)';
  return scoreToText(score);
}

/**
 * @typedef {{
 *   label: string,                 // e.g. "12.Nf3" / "12…Nf6" (sanLabel)
 *   pending: boolean,
 *   cancelled?: boolean,
 *   before?: object, after?: object,  // White-POV scores
 *   top?: { san: string, score: object, played: boolean }[],
 *   loss?: number,                 // win-% lost, mover's side
 *   classification?: string,
 *   rank?: number,                 // 0 = not in top 3
 * }} PanelData
 */

/**
 * @param {HTMLElement} el
 * @param {PanelData | null} d
 */
export function renderAnalysis(el, d) {
  if (!d) {
    el.innerHTML = '<p class="muted">Make a move to see the analysis.</p>';
    return;
  }
  const rows = [];
  rows.push(`<div class="move-label">${esc(d.label)}</div>`);
  if (d.cancelled) {
    rows.push('<p class="muted">Analysis cancelled.</p>');
  } else {
    rows.push(row('Eval before', d.before ? formatScore(d.before) : spinner()));
    if (d.top) {
      const items = d.top
        .map((t, i) => `<li class="${t.played ? 'played' : ''}">${i + 1}. ${esc(t.san)} <span class="muted">${formatScore(t.score)}</span></li>`)
        .join('');
      rows.push(`<div class="row"><span>Top moves</span><ol class="top">${items}</ol></div>`);
    }
    rows.push(row('Eval after', d.after ? formatScore(d.after) : spinner()));
    if (d.loss !== undefined) {
      const cls = { blunder: 'bad', mistake: 'bad', inaccuracy: 'warn' }[d.classification] ?? 'good';
      rows.push(row('Win% loss', `<span class="${cls}">${d.loss.toFixed(1)} (${esc(d.classification)})</span>`));
      rows.push(row('In top 3?', d.rank ? `yes (#${d.rank})` : 'no'));
    }
  }
  el.innerHTML = rows.join('');

  function row(k, v) {
    return `<div class="row"><span>${k}</span><span>${v}</span></div>`;
  }
  function spinner() {
    return '<span class="muted">analysing…</span>';
  }
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
