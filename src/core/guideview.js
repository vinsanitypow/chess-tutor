// The Guide panel: what the bottom panel shows on the player's turn during the opening.
// Pure: built from the game, the opening book and the authored guides, as a card
// (core/cards.js) the panel pages like any other. In this order, as fits:
//   1. why the opponent played their last move: the guide's note for it (under "Guide"),
//      else the ideas the move carries (core/ideas.js);
//   2. the player's book moves (up to 3), each with the line it leads to (tap: preview);
//   3. when there is nothing for 1, the guide's plans for the player's side, one per page
//      (not while the player is in check or has a piece en prise: no long-term plans then).
// In practice, the target opening's overview comes first until the player's first move.
import { openingPhase, currentName, PHASE_MAX_MOVE } from './phase.js';
import { distinctLabel } from './openings.js';
import { sanLabel } from './notation.js';
import { finalizeTexts, segsOf, fenAfterMove } from './tokens.js';
import { moveIdeas, ideaTexts } from './ideas.js';
import { gameNames, markGuideText, guideChunks, noteFens } from './guides.js';
import { sideLabel } from './openings.js';
import { undefended } from './overlays.js';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';

/** Book moves offered on the panel at most. */
export const GUIDE_OPTIONS = 3;

const moveNo = (fen) => Number(fen.split(' ')[5]) || 1;

/**
 * An authored text as card items: the first under the "Guide" label (and a heading), the
 * rest continuing it (`cont`), one chunk of sentences each, so a long note pages.
 */
export function guideItems(kind, heading, text, fens, side, extra = {}) {
  return guideChunks(text).map((chunk, i) => ({
    kind,
    ...(i === 0 ? { badge: 'Guide', heading, ...extra } : { cont: true }),
    texts: [markGuideText(chunk, fens, side)],
  }));
}
const fenOf = (game) => (game.history.length ? game.history.at(-1).fenAfter : game.startFen);

/**
 * Whether the Guide panel applies: the player's turn while the opening phase is on, or
 * (a system like the London, often out of book early) up to move 12 in a game whose
 * opening has a guide.
 * @param {import('./openings.js').Book | null} book
 * @param {import('./guides.js').Guides | null} guides
 * @param {{ startFen: string, history: any[] }} game
 */
export function guideActive(book, guides, game) {
  if (!book) return false;
  if (openingPhase(book, game).on) return true;
  return Boolean(guides && moveNo(fenOf(game)) <= PHASE_MAX_MOVE && guides.forNames(gameNames(book, game)));
}

/** Whether the player can think about plans: not in check, no piece en prise by SEE. */
function calm(fen, you) {
  const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
  if (pos.turn === you && pos.isCheck()) return false;
  return !undefended(fen).some((u) => u.color === you);
}

/**
 * The book move's line to preview and its label: the position's own name if it has one,
 * else the most popular named line further down.
 * @param {import('./openings.js').Book} book
 * @param {string} fen  the position after the book move
 * @param {string | null} current
 */
function leadsOf(book, fen, current) {
  const own = book.nameAt(fen);
  if (own) {
    const li = book.linesThrough(fen).find((x) => book.line(x.index).name === own.name && book.line(x.index).uci.length === x.ply);
    const line = li ? book.line(li.index) : book.lineByName(own.name);
    if (line && book.routeTo(fen, line.index)) return { name: distinctLabel(own.name, current), full: own.name, index: line.index };
  }
  const g = book.leadsTo(fen, 1, current)[0];
  return g ? { name: distinctLabel(g.target.name, current), full: g.target.name, index: g.target.index } : null;
}

/**
 * The Guide panel as a card, or null when it doesn't apply (or has nothing to say).
 * @param {{
 *   book: import('./openings.js').Book | null,
 *   guides: import('./guides.js').Guides | null,
 *   game: { startFen: string, history: any[] },
 *   you: 'white' | 'black',
 *   note?: string,                 // "You predicted …" after the opponent's reply
 *   overview?: { title: string, text: string } | null,   // practice: shown before the first move
 *   lines?: Record<number, { pv: string[] }> | null,   // the analyst's lines before their last move
 * }} o
 */
export function guideCard({ book, guides, game, you, note = '', overview = null, lines = null }) {
  if (!guideActive(book, guides, game)) return null;
  const fen = fenOf(game);
  const names = gameNames(book, game);
  const guide = guides?.forNames(names) ?? null;
  const items = [];
  if (note) items.push({ kind: 'note', cls: 'said', texts: [note] });
  if (overview) items.push(...guideItems('guide', 'Overview', overview.text, [fen], you));

  // 1. Why they played their last move.
  let why = false;
  const last = game.history.at(-1);
  if (last && last.color !== you) {
    const label = `Why ${sanLabel(last.san, last.color, moveNo(last.fenBefore))}`;
    const hit = guides?.noteFor(game, game.history.length - 1, names);
    if (hit) {
      items.push(...guideItems('guide', label, hit.note.text, noteFens(game, game.history.length - 1), last.color));
      why = true;
    } else {
      const ideas = ideaTexts(moveIdeas(last.fenBefore, last.uci, { book, lines }), you);
      if (ideas.length) {
        items.push({ kind: 'idea', heading: label, texts: ideas });
        why = true;
      }
    }
  }

  // 2. The player's book moves and where each leads.
  const current = currentName(book.lookup(game));
  const options = book
    .bookMoves(fen)
    .slice(0, GUIDE_OPTIONS)
    .map((m) => {
      const after = fenAfterMove(fen, m.uci);
      const to = after ? leadsOf(book, after, current) : null;
      return to ? { label: sanLabel(m.san, you), uci: m.uci, name: to.name, full: to.full, index: to.index } : null;
    })
    .filter(Boolean);
  if (options.length) items.push({ kind: 'options', heading: 'Your options', texts: [], options });

  // 3. The plan, when nothing explains their move and nothing is burning.
  if (!why && guide && calm(fen, you)) {
    for (const plan of guide.plans[you] ?? []) items.push(...guideItems('plan', 'Plan', plan, [fen], you, { pageBreak: true }));
  }
  if (!items.some((it) => it.kind !== 'note')) return null;

  const segs = {};
  const done = finalizeTexts(items, segs);
  return {
    kind: 'guide',
    // The foot says whose move it is; the head names the guide (or the opening).
    title: guide?.title ?? (current ? sideLabel(current) : 'Opening'),
    sub: '',
    accent: 'guide',
    items: done.map((it) => ({ ...it, segs: it.texts.map((t) => segsOf(t, segs)) })),
    shapes: [],
    lines: {},
    fens: { after: fen, before: last?.fenBefore ?? null },
    autoplay: null,
    last: 'guide',
    guide: guide?.id ?? null,
  };
}
