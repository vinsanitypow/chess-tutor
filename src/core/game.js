// A small immutable game wrapper over chessops. Pure: runs in Node.
import { Chess } from 'chessops/chess';
import { parseFen, makeFen, INITIAL_FEN } from 'chessops/fen';
import { makeSanAndPlay, makeSan } from 'chessops/san';
import { chessgroundDests } from 'chessops/compat';
import { parseUci, makeUci, makeSquare, parseSquare } from 'chessops/util';

/**
 * @typedef {'white' | 'black'} Color
 * @typedef {'playing' | 'checkmate' | 'stalemate' | 'insufficient' | 'fivefold' | 'seventy-five-move'
 *   | 'threefold' | 'fifty-move'} Status
 *   'threefold' and 'fifty-move' only once the player has claimed the draw (see claimDraw).
 * @typedef {'threefold' | 'fifty-move'} DrawClaim
 * @typedef {{ uci: string, san: string, fenBefore: string, fenAfter: string, color: Color }} HistoryEntry
 * @typedef {{
 *   startFen: string,
 *   pos: import('chessops/chess').Chess,
 *   history: HistoryEntry[],
 *   repetitions: Map<string, number>,
 *   vacated: { white: string[], black: string[] },
 *   claimed?: DrawClaim,
 * }} Game
 *   `vacated`: the minor-piece starting squares each side has ever left (see MINOR_START).
 */

export const START_FEN = INITIAL_FEN;

/** Starting squares of each side's minor pieces. */
export const MINOR_START = {
  white: { knight: ['b1', 'g1'], bishop: ['c1', 'f1'] },
  black: { knight: ['b8', 'g8'], bishop: ['c8', 'f8'] },
};

/** Start squares that don't hold their original kind of piece (for custom starts). */
function emptyStarts(pos, color) {
  const out = [];
  for (const role of /** @type {const} */ (['knight', 'bishop'])) {
    for (const sq of MINOR_START[color][role]) {
      const p = pos.board.get(parseSquare(sq));
      if (!p || p.color !== color || p.role !== role) out.push(sq);
    }
  }
  return out;
}

/** Position key for repetition: FEN without the move clocks. */
const positionKey = (pos) => makeFen(pos.toSetup(), { epd: true });

/**
 * @param {string} [fenStr]
 * @returns {Game}
 */
export function newGame(fenStr = START_FEN) {
  const setup = parseFen(fenStr).unwrap();
  const pos = Chess.fromSetup(setup).unwrap();
  return {
    startFen: makeFen(pos.toSetup()),
    pos,
    history: [],
    repetitions: new Map([[positionKey(pos), 1]]),
    vacated: { white: emptyStarts(pos, 'white'), black: emptyStarts(pos, 'black') },
  };
}

/**
 * The game's moves in UCI, for `position … moves …` (so the engine sees repetitions).
 * @param {Game} game
 * @param {number} [plies]  only the first `plies` moves
 */
export const ucis = (game, plies = game.history.length) => game.history.slice(0, plies).map((h) => h.uci);

/** @param {Game} game */
export const fen = (game) => makeFen(game.pos.toSetup());

/** @param {Game} game @returns {Color} */
export const turn = (game) => game.pos.turn;

/** @param {Game} game */
export const isCheck = (game) => game.pos.isCheck();

/** @param {Game} game */
export const lastMove = (game) => game.history[game.history.length - 1];

/**
 * Legal destinations in chessground's format (Map<from, to[]>). Empty once the
 * game is over (including draws by repetition / move count, which chessops doesn't know).
 * @param {Game} game
 */
export function legalDests(game) {
  if (status(game) !== 'playing') return new Map();
  return chessgroundDests(game.pos);
}

/**
 * Turn a UCI string into a legal chessops move, normalised so that:
 * - castling is the king's two-square move (e1g1), even if given as king-takes-rook (e1h1);
 * - a pawn move to the last rank without a piece letter auto-promotes to a queen.
 * Throws on illegal or unparsable moves.
 * @param {import('chessops/chess').Chess} pos
 * @param {string} uci
 */
export function toLegalMove(pos, uci) {
  const move = parseUci(uci);
  if (!move || !('from' in move)) throw new Error(`Illegal move: ${uci}`);
  const piece = pos.board.get(move.from);
  if (!piece || piece.color !== pos.turn) throw new Error(`Illegal move: ${uci}`);
  // Castling given as king-onto-own-rook: rewrite to the king's real destination.
  if (piece.role === 'king') {
    const target = pos.board.get(move.to);
    if (target && target.color === pos.turn && target.role === 'rook') {
      const rank = move.from >> 3;
      move.to = rank * 8 + (move.to > move.from ? 6 : 2);
    }
  }
  if (piece.role === 'pawn' && !move.promotion) {
    const lastRank = pos.turn === 'white' ? 7 : 0;
    if (move.to >> 3 === lastRank) move.promotion = 'queen'; // auto-queen (no promotion picker yet)
  }
  if (!pos.isLegal(move)) throw new Error(`Illegal move: ${uci}`);
  return move;
}

/**
 * Play a move given as UCI. Returns a new game; the input is not modified.
 * @param {Game} game
 * @param {string} uci
 * @returns {Game}
 */
export function play(game, uci) {
  if (status(game) !== 'playing') throw new Error(`Game is over (${status(game)})`);
  const pos = game.pos.clone();
  const move = toLegalMove(pos, uci);
  const fenBefore = makeFen(pos.toSetup());
  const color = pos.turn;
  const normalizedUci = makeUci(move);
  const from = makeSquare(move.from);
  const role = pos.board.getRole(move.from);
  const starts = MINOR_START[color][role];
  const vacated =
    starts?.includes(from) && !game.vacated[color].includes(from)
      ? { ...game.vacated, [color]: [...game.vacated[color], from] }
      : game.vacated;
  const san = makeSanAndPlay(pos, move);
  const key = positionKey(pos);
  const repetitions = new Map(game.repetitions);
  repetitions.set(key, (repetitions.get(key) ?? 0) + 1);
  return {
    startFen: game.startFen,
    pos,
    history: [
      ...game.history,
      { uci: normalizedUci, san, fenBefore, fenAfter: makeFen(pos.toSetup()), color },
    ],
    repetitions,
    vacated,
  };
}

/**
 * Rebuild a game from its start position and a move list (UCI). Repetition counts
 * and vacated squares come out exactly as if the moves had been played one by one.
 * @param {string} startFen
 * @param {string[]} moves
 * @returns {Game}
 */
export function replay(startFen, moves) {
  return moves.reduce(play, newGame(startFen));
}

/**
 * Take back the last `n` moves by replaying the rest from the start (so nothing of
 * the taken-back moves survives: repetitions, vacated squares, a draw claim).
 * @param {Game} game
 * @param {number} n
 * @returns {Game}
 */
export function undo(game, n = 1) {
  if (!Number.isInteger(n) || n < 0 || n > game.history.length) throw new Error(`Cannot take back ${n} moves`);
  return replay(game.startFen, ucis(game, game.history.length - n));
}

/**
 * Game status under FIDE rules. Fivefold repetition and the 75-move rule end
 * the game automatically; threefold and fifty-move only end it once claimed
 * (see claimable / claimDraw). Checkmate on the 150th half-move still wins.
 * @param {Game} game
 * @returns {Status}
 */
export function status(game) {
  const pos = game.pos;
  if (pos.isCheckmate()) return 'checkmate';
  if (pos.isStalemate()) return 'stalemate';
  if (pos.isInsufficientMaterial()) return 'insufficient';
  if ((game.repetitions.get(positionKey(pos)) ?? 0) >= 5) return 'fivefold';
  if (pos.halfmoves >= 150) return 'seventy-five-move';
  if (game.claimed) return game.claimed;
  return 'playing';
}

/**
 * Whether a draw can be claimed in the current position (the game goes on until
 * someone claims). Only the player claims; the opponent never does.
 * @param {Game} game
 * @returns {DrawClaim | null}
 */
export function claimable(game) {
  if (status(game) !== 'playing') return null;
  if ((game.repetitions.get(positionKey(game.pos)) ?? 0) >= 3) return 'threefold';
  if (game.pos.halfmoves >= 100) return 'fifty-move';
  return null;
}

/**
 * Claim a draw. Returns a new, finished game; throws if no draw is claimable.
 * @param {Game} game
 * @returns {Game}
 */
export function claimDraw(game) {
  const claim = claimable(game);
  if (!claim) throw new Error('No draw to claim');
  return { ...game, claimed: claim };
}

/**
 * The winner, if the game ended in checkmate.
 * @param {Game} game
 * @returns {Color | undefined}
 */
export function winner(game) {
  return game.pos.isCheckmate() ? (game.pos.turn === 'white' ? 'black' : 'white') : undefined;
}

/**
 * SAN for a UCI move in a given FEN (e.g. an engine's suggestion), without playing it.
 * Returns the UCI string unchanged if it isn't legal there.
 * @param {string} fenStr
 * @param {string} uci
 */
export function uciToSan(fenStr, uci) {
  const pos = Chess.fromSetup(parseFen(fenStr).unwrap()).unwrap();
  try {
    return makeSan(pos, toLegalMove(pos, uci));
  } catch {
    return uci;
  }
}

/**
 * Normalise a UCI move for comparison with engine output (castling as e1g1,
 * auto-queen). Returns null if illegal.
 * @param {string} fenStr
 * @param {string} uci
 */
export function normalizeUci(fenStr, uci) {
  const pos = Chess.fromSetup(parseFen(fenStr).unwrap()).unwrap();
  try {
    return makeUci(toLegalMove(pos, uci));
  } catch {
    return null;
  }
}

