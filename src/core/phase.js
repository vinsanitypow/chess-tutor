// The opening phase of a game: while it lasts, moves are checked against the opening
// book (core/openings.js). Pure: everything is recomputed from the game's history, so
// undo and try-again need no extra bookkeeping.
//
// The phase lasts while the game is in book, up to move 12 at most. Once a move leaves
// the book (either side) or a move of move 13 is played, it is over for the rest of
// the game, even if a later position is in the book again.
import { groupOf, displayName, shortName, sideLabel } from './openings.js';
import { sanLabel } from './notation.js';
import { play } from './game.js';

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

/**
 * The opening each side is playing (book.sideNames), with short labels for the top bar,
 * while the opening phase is on; null otherwise. `you` / `them`: by the player's colour.
 * @param {Book | null} book
 * @param {GameLike} game
 * @param {'white' | 'black'} you
 */
export function sideOpenings(book, game, you) {
  if (!book || !openingPhase(book, game).on) return null;
  const n = book.sideNames(game);
  const side = (x) => (x ? { name: x.name, eco: x.eco, label: sideLabel(x.name), ply: x.ply, transposed: x.transposed } : null);
  const them = you === 'white' ? 'black' : 'white';
  return { you: side(n[you]), them: side(n[them]), white: side(n.white), black: side(n.black) };
}

/** Number of named lines offered when the player chooses a line to follow. */
export const FOLLOW_CHOICES = 6;
/** Names per line on the card ("Continues as", "Can still transpose to"). */
export const CARD_NAMES = 3;

/**
 * Transpositions are only offered from this move on: in the first two moves nearly every
 * family is still reachable, and naming them says nothing.
 */
export const TRANSPOSE_FROM_MOVE = 3;
/** The reach of a position after a move with move number `n`: no transpositions before move 3. */
const reachAfter = (book, fen, current, n) => {
  const r = book.reach(fen, current);
  return n < TRANSPOSE_FROM_MOVE ? { ...r, transposes: [] } : r;
};

/** The opening the game is in now: the deeper transposition name if there is one. */
export const currentName = (n) => n?.deeper?.name ?? n?.name ?? null;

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
    const reach = reachAfter(book, h.fenAfter, currentName(after), moveNo(h.fenBefore));
    const pick = (g) => ({ label: g.label, name: g.target.name, index: g.target.index });
    return {
      ...base,
      inBook: true,
      name: displayName(after),
      // The opening the game is in now (a deeper transposition counts), for "Fits the …".
      current: currentName(after),
      // A short label for the book headline ("📖 Classical Sicilian"): the position's own
      // name (any move order) first, so the headline names what is on the board.
      label: (() => {
        const n = book.nameAt(h.fenAfter)?.name ?? currentName(after);
        return n ? sideLabel(n) : null;
      })(),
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
      choices: leads.map(pick),
      // The same subtree split in two (the card and the ticker sheet): lines of this
      // opening, and other families reachable within a few book moves by another order.
      continues: reach.continues.slice(0, CARD_NAMES).map(pick),
      transposes: reach.transposes.slice(0, CARD_NAMES).map(pick),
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
    uci: end.uci,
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

/**
 * The opening ticker: one line on the last move (either side) while the opening phase
 * covers it, else null (the strip then shows the last move pair).
 * "2…e6 · Book · French Defense", "2…h5 · Out of book (last: Dutch Defense)". On the
 * opponent's moves (with `you` given) it says what they are playing: "5…a6 · Book ·
 * they're playing the Najdorf", with `changed` when this move made their name.
 * `transposes` / `continues`: where the position can go (book.reach), for the sheet;
 * `count`: the number of other families it can still transpose into ("⇄ 2").
 * @param {Book | null} book
 * @param {GameLike} game
 */
export function tickerLine(book, game, you = null) {
  if (!book || !game.history.length) return null;
  const phase = openingPhase(book, game);
  if (!phase.startInBook) return null;
  const last = game.history.length - 1;
  const end = phase.end;
  // The move that left the book still gets its line; anything after the phase doesn't.
  if (end && !(end.ply === last && end.reason === 'left-book')) return null;
  const h = game.history[last];
  const move = sanLabel(h.san, h.color, moveNo(h.fenBefore));
  const uci = h.uci;
  if (!book.isBook(h.fenAfter)) {
    const before = book.lookup(game, last);
    const text = `${move} · Out of book${before ? ` (last: ${displayName(before)})` : ''}`;
    return { kind: 'out', color: h.color, move, uci, name: before ? displayName(before) : null, text, full: text, count: 0, continues: [], transposes: [], theirs: null, changed: false };
  }
  const now = book.lookup(game);
  const name = displayName(now);
  const r = reachAfter(book, h.fenAfter, currentName(now), moveNo(h.fenBefore));
  const pick = (g) => ({ label: g.label, name: g.target.name, index: g.target.index });
  // The opponent's move: what they are playing (the name their moves made).
  const theirs = you && h.color !== you ? book.sideNames(game)[h.color] : null;
  const text = theirs
    ? `${move} · Book · they’re playing the ${sideLabel(theirs.name)}`
    : name
      ? `${move} · Book · ${name}`
      : `${move} · Book`;
  const count = r.transposes.length;
  return {
    kind: 'book', color: h.color, move, uci, name, text,
    theirs: theirs ? { name: theirs.name, label: sideLabel(theirs.name) } : null,
    changed: Boolean(theirs && theirs.ply === game.history.length),
    full: count ? `${text} ⇄ ${count}` : text,
    count,
    continues: r.continues.map(pick),
    transposes: r.transposes.map(pick),
  };
}

/**
 * Book status of the move at `ply` while the opening phase was on before it (else
 * null): in book with the line's name, or out of book.
 * @param {Book | null} book
 * @param {GameLike} game
 * @param {number} [ply]
 */
export function moveBookStatus(book, game, ply = game.history.length - 1) {
  if (!book || ply < 0 || ply >= game.history.length) return null;
  if (!openingPhase(book, { startFen: game.startFen, history: game.history.slice(0, ply) }).on) return null;
  const h = game.history[ply];
  const base = { san: h.san, color: h.color, uci: h.uci };
  if (!book.isBook(h.fenAfter)) return { ...base, inBook: false, name: null, short: null };
  const n = book.lookup(game, ply + 1);
  const name = currentName(n);
  return { ...base, inBook: true, name, short: name ? shortName(name) : null };
}

/**
 * Book status of the moves the prediction card names: the guess and the best reply,
 * from the position after the player's move. Null outside the opening phase.
 * @param {Book | null} book
 * @param {import('./game.js').Game} gameAfter  the game after the player's move
 * @param {string | null} guessUci
 * @param {string | null} bestUci
 */
export function predictionBook(book, gameAfter, guessUci, bestUci) {
  if (!book || !openingPhase(book, gameAfter).on) return null;
  const status = (uci) => {
    if (!uci) return null;
    try {
      return moveBookStatus(book, play(gameAfter, uci));
    } catch {
      return null;
    }
  };
  return { guess: status(guessUci), best: status(bestUci) };
}
