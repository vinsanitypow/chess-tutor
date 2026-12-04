// The opening phase of a game: while it lasts, moves are checked against the opening
// book (core/openings.js). Pure: everything is recomputed from the game's history, so
// undo and try-again need no extra bookkeeping.
//
// The phase lasts while the game is in book, up to move 12 at most. Once a move leaves
// the book (either side) or a move of move 13 is played, it is over for the rest of
// the game, even if a later position is in the book again.
import { groupOf, displayName, shortName } from './openings.js';
import { sanLabel } from './notation.js';

/** The last move number of the opening phase. */
export const PHASE_MAX_MOVE = 12;
/** Book moves listed when the player leaves the book. */
export const BOOK_CHOICES = 3;

/** @typedef {import('./openings.js').Book} Book */
/** @typedef {{ startFen: string, history: import('./game.js').HistoryEntry[] }} GameLike */

const moveNo = (fen) => Number(fen.split(' ')[5]) || 1;


/**
 * Where the opening phase stands after the game's moves.
 * @param {Book | null} book
 * @param {GameLike} game
 * @returns {{
 *   startInBook: boolean,
 *   on: boolean,      // the next move is still in the phase
 *   end: null | { ply: number, reason: 'left-book' | 'move-limit', color: 'white' | 'black',
 *                 uci: string, san: string, moveNo: number },
 * }}
 */
export function openingPhase(book, game) {
  const startInBook = Boolean(book?.isBook(game.startFen));
  if (!startInBook) return { startInBook, on: false, end: null };
  for (let i = 0; i < game.history.length; i++) {
    const h = game.history[i];
    const n = moveNo(h.fenBefore);
    const base = { ply: i, color: h.color, uci: h.uci, san: h.san, moveNo: n };
    if (n > PHASE_MAX_MOVE) return { startInBook, on: false, end: { ...base, reason: 'move-limit' } };
    if (!book.isBook(h.fenAfter)) return { startInBook, on: false, end: { ...base, reason: 'left-book' } };
  }
  const next = game.history.length ? game.history.at(-1).fenAfter : game.startFen;
  // The next move would be past move 12: the phase ends with it (not before).
  return { startInBook, on: moveNo(next) <= PHASE_MAX_MOVE, end: null };
}

/**
 * The game's opening name to show above the board while the phase is on, else null.
 * @param {Book | null} book
 * @param {GameLike} game
 */
export function currentOpening(book, game) {
  if (!book || !openingPhase(book, game).on) return null;
  return book.lookup(game);
}

/** Number of named lines offered when the player chooses a line to follow. */
export const FOLLOW_CHOICES = 6;

const isPrefix = (short, long) => short.length <= long.length && short.every((m, i) => m === long[i]);

/**
 * Whether the game's first `plies` moves keep to a followed line: on its path before
 * its target, or inside the book below the target after it.
 * @param {Book} book
 * @param {GameLike} game
 * @param {{ uci: string[] }} line  the path from the start
 * @param {number} plies
 */
export function onFollowedLine(book, game, line, plies) {
  const moves = game.history.slice(0, plies).map((h) => h.uci);
  if (moves.length <= line.uci.length) return isPrefix(moves, line.uci);
  return isPrefix(line.uci, moves) && game.history.slice(line.uci.length, plies).every((h) => book.isBook(h.fenAfter));
}

/**
 * The opening facts of the player's move at `ply` (the last move of `game`), for the
 * fact sheet (moveFacts opts.opening). Null when the phase was already over before
 * the move and didn't end on the opponent's previous move.
 * @param {Book | null} book
 * @param {GameLike} game  the game up to and including the move
 * @param {number} ply
 * @param {{ name: string, uci: string[] } | null} [follow]  the line the player was
 *   following before this move (practice or a chosen line), if any
 */
export function openingFacts(book, game, ply, follow = null) {
  if (!book) return null;
  const phase = openingPhase(book, game);
  if (!phase.startInBook) return null;
  const h = game.history[ply];
  const end = phase.end;
  const player = h.color;
  // The phase covers this move unless it ended earlier, or ends with it by move limit.
  const inPhase = !end || end.ply > ply || (end.ply === ply && end.reason === 'left-book');
  const summary = end && (end.ply === ply || end.ply === ply - 1) ? phaseSummary(book, game, end, player) : null;
  if (!inPhase) return summary ? { phase: false, inBook: false, summary } : null;

  const leaves = end?.ply === ply;
  const after = book.lookup(game, ply + 1);
  const before = book.lookup(game, ply);
  const base = { phase: true, color: player, san: h.san, uci: h.uci, from: h.uci.slice(0, 2), to: h.uci.slice(2, 4), summary };
  // The followed line before this move: does the move keep to it?
  const following =
    follow && onFollowedLine(book, game, follow, ply)
      ? { name: follow.name, short: shortName(follow.name), on: onFollowedLine(book, game, follow, ply + 1) }
      : null;
  if (!leaves) {
    const leads = book.leadsTo(h.fenAfter, FOLLOW_CHOICES, after?.name ?? null);
    return {
      ...base,
      inBook: true,
      name: displayName(after),
      // The position's own name (any move order) for "leaves the Najdorf for the
      // Scheveningen": here the position matters, not how the game got there.
      short: (() => {
        const n = book.nameAt(h.fenAfter) ?? after;
        return n ? shortName(n.name) : null;
      })(),
      eco: after?.eco ?? null,
      following,
      leadsTo: leads.slice(0, 3).map((g) => g.label),
      // Lines the player can choose to follow from here (label, and the line to steer to).
      choices: leads.map((g) => ({ label: g.label, name: g.target.name, index: g.target.index })),
      bookMoves: book.bookMoves(h.fenBefore).slice(0, BOOK_CHOICES).map(({ uci, san }) => ({ uci, san })),
    };
  }
  return {
    ...base,
    inBook: false,
    following,
    lastNamed: displayName(before),
    eco: before?.eco ?? null,
    bookMoves: book.bookMoves(h.fenBefore).slice(0, BOOK_CHOICES).map(({ uci, san }) => ({ uci, san, fen: h.fenBefore })),
  };
}

/**
 * The end-of-phase summary for the player: how long they followed which opening.
 * @param {Book} book
 * @param {GameLike} game
 * @param {NonNullable<ReturnType<typeof openingPhase>['end']>} end
 * @param {'white' | 'black'} player
 */
export function phaseSummary(book, game, end, player) {
  const named = book.lookup(game, end.ply);
  const followed = game.history.slice(0, end.ply).filter((h) => h.color === player).length;
  const by = end.reason === 'move-limit' ? 'limit' : end.color === player ? 'player' : 'opponent';
  const fenBefore = game.history[end.ply].fenBefore;
  return {
    by,
    name: named?.name ?? null,
    // Family and variation ("Sicilian Defense: Najdorf Variation"): a bare variation
    // word ("Normal", "Modern") says too little on its own.
    label: named ? groupOf(named.name) : null,
    followed,
    moveNo: end.moveNo,
    san: end.san,
    color: end.color,
    bookMoves: by === 'player' ? book.bookMoves(fenBefore).slice(0, 2).map(({ uci, san }) => ({ uci, san })) : [],
    maxMove: PHASE_MAX_MOVE,
  };
}

/**
 * "Your opponent left the book with …h5." when the opponent's move at `ply` ended the
 * phase by leaving the book; else null.
 * @param {Book | null} book
 * @param {GameLike} game
 * @param {number} ply
 */
export function opponentLeftBook(book, game, ply) {
  if (!book) return null;
  const end = openingPhase(book, game).end;
  if (!end || end.ply !== ply || end.reason !== 'left-book') return null;
  return { san: end.san, color: end.color, text: `Your opponent left the book with ${sanLabel(end.san, end.color)}.` };
}

/**
 * Whether every position from `fromPly` on is in the book (the game hasn't left it).
 * @param {Book} book
 * @param {GameLike} game
 * @param {number} [fromPly]
 */
export function stillInBook(book, game, fromPly = 0) {
  if (fromPly === 0 && !book.isBook(game.startFen)) return false;
  return game.history.slice(fromPly).every((h) => book.isBook(h.fenAfter));
}
