// Opponent book moves and opening practice. Pure: runs in Node.
//
// Free play: while the game has never left the book, the opponent picks a book move
// at random, weighted by `lines` (variety instead of the same game every time).
// Practice: the player picks a named line and a colour. The opponent plays the
// line's next move while the game is on the line's path; after the target (the
// line's last position) it plays book moves inside the target's subtree, then
// Stockfish once out of book.
import { pickBookMove, bookKey, shortName } from './openings.js';
import { stillInBook } from './phase.js';
import { sanLabel } from './notation.js';
import { mv, fenAfterMove } from './tokens.js';
import { uciToSan, START_FEN } from './game.js';
import { lineFrames } from './line.js';

/**
 * @typedef {import('./openings.js').Book} Book
 * @typedef {{ index: number, eco: string, name: string, uci: string[] }} BookLine
 * @typedef {{ startFen: string, history: import('./game.js').HistoryEntry[] }} GameLike
 */

const isPrefix = (short, long) => short.length <= long.length && short.every((m, i) => m === long[i]);
const movesOf = (game) => game.history.map((h) => h.uci);
const fenOf = (game) => (game.history.length ? game.history.at(-1).fenAfter : game.startFen);
const fromStart = (game) => bookKey(game.startFen) === bookKey(START_FEN);

/**
 * The opponent's move in practice mode, or null (then: free-play rules / Stockfish).
 * @param {Book} book
 * @param {BookLine} line
 * @param {GameLike} game
 * @param {() => number} [rand]
 * @returns {{ uci: string, source: 'path' | 'book' } | null}
 */
export function practiceReply(book, line, game, rand = Math.random) {
  if (!fromStart(game)) return null;
  const moves = movesOf(game);
  const path = line.uci;
  if (moves.length < path.length) return isPrefix(moves, path) ? { uci: path[moves.length], source: 'path' } : null;
  // At or past the target: book moves inside its subtree, while the game stays in book.
  if (!isPrefix(path, moves) || !stillInBook(book, game, path.length)) return null;
  const m = pickBookMove(book, fenOf(game), rand);
  return m ? { uci: m.uci, source: 'book' } : null;
}

/**
 * Whether the game is still on the line's path or has reached / passed its target.
 * @param {BookLine} line
 * @param {GameLike} game
 */
export function practiceStatus(line, game) {
  const moves = movesOf(game);
  const path = line.uci;
  if (moves.length < path.length) return isPrefix(moves, path) ? 'on-path' : 'off-path';
  return isPrefix(path, moves) ? 'reached' : 'off-path';
}

/**
 * The player's move at `ply` left the practice line before its target: what the line
 * continues with. Null if the move follows the line (or the line was already left).
 * @param {BookLine} line
 * @param {GameLike} game
 * @param {number} ply
 */
export function practiceDeviation(line, game, ply) {
  const path = line.uci;
  const moves = movesOf(game);
  if (!fromStart(game)) return null; // lines are paths from the standard start
  if (ply >= path.length || ply >= moves.length || !isPrefix(moves.slice(0, ply), path)) return null;
  if (moves[ply] === path[ply]) return null;
  const h = game.history[ply];
  const san = uciToSan(h.fenBefore, path[ply]);
  return {
    name: line.name,
    uci: path[ply],
    san,
    color: h.color,
    played: h.san,
    fen: h.fenBefore,
    text: `You left the ${line.name} line here: it continues with ${sanLabel(san, h.color)}.`,
    // The same with the continuation as a move token (tap: its arrow on the board).
    marked: `You left the ${line.name} line here: it continues with ${mv(san, h.color, path[ply])}.`,
  };
}

/**
 * A line to follow from the current position: the game's moves so far, then the
 * book's route to the end of named line `index`. Practice steering (practiceReply,
 * practiceDeviation, bookHints) then works on it unchanged. Null when the line can't
 * be reached from here.
 * @param {Book} book
 * @param {GameLike} game
 * @param {number} index
 * @returns {BookLine | null}
 */
export function followLine(book, game, index) {
  const route = book.routeTo(fenOf(game), index);
  if (!route || !fromStart(game)) return null;
  const l = book.line(index);
  return { index, eco: l.eco, name: l.name, uci: [...movesOf(game), ...route] };
}

/**
 * The opponent's book move, if any: practice steering first (unless the player chose
 * "Play on" after leaving the line), then free-play book moves when enabled.
 * @param {{ book: Book | null, game: GameLike, practice?: { line: BookLine, offPath: boolean } | null,
 *           opponentBook: boolean, rand?: () => number }} o
 * @returns {{ uci: string, source: 'path' | 'book' } | null}
 */
export function bookReply({ book, game, practice = null, opponentBook, rand = Math.random }) {
  if (!book) return null;
  if (practice && !practice.offPath) {
    const r = practiceReply(book, practice.line, game, rand);
    if (r || practiceStatus(practice.line, game) !== 'off-path') return r;
  }
  if (!opponentBook || !stillInBook(book, game)) return null;
  const m = pickBookMove(book, fenOf(game), rand);
  return m ? { uci: m.uci, source: 'book' } : null;
}

/**
 * Arrows for the player's book moves (book hints). In practice, on the path, only the
 * line's next move.
 * @param {Book | null} book
 * @param {GameLike} game
 * @param {{ line: BookLine, offPath: boolean } | null} [practice]
 * @returns {{ orig: string, dest: string, brush: string }[]}
 */
export function bookHints(book, game, practice = null) {
  if (!book || !stillInBook(book, game)) return [];
  const arrow = (uci, brush) => ({ orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush });
  if (practice && !practice.offPath && practiceStatus(practice.line, game) === 'on-path') {
    return [arrow(practice.line.uci[game.history.length], 'green')];
  }
  return book.bookMoves(fenOf(game)).slice(0, 3).map((m, i) => arrow(m.uci, i === 0 ? 'green' : 'paleGreen'));
}

/** Plies a preview plays at most ("…and continues" after that). */
export const PREVIEW_PLIES = 12;
/** Opponent moves a preview's cooperation sentence names at most. */
const NEEDS_MAX = 3;

/**
 * A preview of named line `index` from the current position: the book's route to its
 * end (the moves still needed), the first PREVIEW_PLIES of them for the line player, and
 * the opponent's moves the line needs. Captures (recaptures, mostly) are left out of
 * that sentence: the opponent's real choices are the quiet moves. Null when the line
 * can't be reached from here.
 * "The Dragon needs White to play 2.Nf3, 3.d4 and 5.Nc3. Your opponent will steer there
 * if you follow it."
 * @param {Book} book
 * @param {GameLike} game
 * @param {number} index
 * @param {'white' | 'black'} you
 * @param {string | null} [first]  a book move to go through first (an option on the Guide
 *   panel previews the line from that move, not from whichever move reaches it soonest)
 */
export function previewLine(book, game, index, you, first = null) {
  if (!fromStart(game)) return null;
  const start = fenOf(game);
  let route = book.routeTo(start, index);
  if (first) {
    const next = fenAfterMove(start, first);
    const rest = next ? book.routeTo(next, index) : null;
    route = rest ? [first, ...rest] : route;
  }
  if (!route) return null;
  const l = book.line(index);
  const all = lineFrames(start, route, route.length);
  const parts = start.split(' ');
  let color = parts[1] === 'b' ? 'black' : 'white';
  let n = Number(parts[5]) || 1;
  const needs = [];
  all.san.forEach((san, i) => {
    if (color !== you && !san.includes('x')) needs.push({ uci: all.uci[i], san, color, moveNo: n });
    if (color === 'black') n++;
    color = color === 'white' ? 'black' : 'white';
  });
  const short = shortName(l.name);
  const them = you === 'white' ? 'Black' : 'White';
  const named = needs.slice(0, NEEDS_MAX).map((m) => mv(m.san, m.color, m.uci, m.moveNo));
  const list = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named.join('');
  const coop = needs.length
    ? `The ${short} needs ${them} to play ${list}${needs.length > NEEDS_MAX ? ' (and more)' : ''}. Your opponent will steer there if you follow it.`
    : null;
  return {
    index,
    name: l.name,
    short,
    start,
    uci: all.uci.slice(0, PREVIEW_PLIES),
    san: all.san.slice(0, PREVIEW_PLIES),
    total: all.uci.length,
    more: all.uci.length > PREVIEW_PLIES,
    needs,
    /** Marked text (core/tokens.js): the opponent's moves are tappable. */
    coop,
  };
}

/**
 * The player's next move in a followed (or practised) line, for the next-move arrow:
 * the path's next move while on it, else (at or past its target, still in book) the
 * most popular book move, which stays inside the target's subtree. Null when it isn't
 * the player's turn, the line was left, or the book has nothing.
 * @param {Book | null} book
 * @param {GameLike} game
 * @param {{ line: BookLine, offPath: boolean, color: 'white' | 'black' } | null} practice
 */
export function nextLineMove(book, game, practice) {
  if (!book || !practice || practice.offPath || !fromStart(game)) return null;
  const turn = fenOf(game).split(' ')[1] === 'b' ? 'black' : 'white';
  if (turn !== practice.color) return null;
  const st = practiceStatus(practice.line, game);
  if (st === 'on-path') return practice.line.uci[game.history.length];
  if (st !== 'reached' || !stillInBook(book, game, practice.line.uci.length)) return null;
  return book.bookMoves(fenOf(game))[0]?.uci ?? null;
}
