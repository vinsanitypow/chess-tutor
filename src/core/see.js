// Static exchange evaluation (SEE). Pure: runs in Node.
//
// see(pos, square) answers: if the side that does NOT own the piece on `square`
// starts capturing there, how much material does it net? Both sides recapture
// with their least valuable attacker and either side may stop when going on
// would lose. Attackers are recomputed after every capture from the updated
// occupancy, so x-rays (a rook behind a rook, a queen behind a bishop) join in.
// Pins are ignored: a material claim reaches the player only when the
// engine's line confirms it (see facts.js).
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { bishopAttacks, rookAttacks, knightAttacks, kingAttacks, pawnAttacks } from 'chessops/attacks';
import { opposite, parseSquare } from 'chessops/util';

/** Exchange values. The king is large but finite so the arithmetic stays sane. */
const SEE_VALUES = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 1000 };
const ORDER = /** @type {const} */ (['pawn', 'knight', 'bishop', 'rook', 'queen', 'king']);

/**
 * Pieces of `color` attacking `square`, given the occupancy `occ` (pieces removed
 * from `occ` no longer attack or block).
 * @param {import('chessops/board').Board} board
 * @param {number} square
 * @param {'white' | 'black'} color
 * @param {import('chessops/squareSet').SquareSet} occ
 */
export function attackersWithOcc(board, square, color, occ) {
  return board[color].intersect(occ).intersect(
    rookAttacks(square, occ)
      .intersect(board.rooksAndQueens())
      .union(bishopAttacks(square, occ).intersect(board.bishopsAndQueens()))
      .union(knightAttacks(square).intersect(board.knight))
      .union(kingAttacks(square).intersect(board.king))
      .union(pawnAttacks(opposite(color), square).intersect(board.pawn)),
  );
}

/** The least valuable attacker of `color` on `square`, or null. */
function leastValuable(board, square, color, occ) {
  const att = attackersWithOcc(board, square, color, occ);
  if (att.isEmpty()) return null;
  for (const role of ORDER) {
    const s = att.intersect(board[role]).first();
    if (s !== undefined) {
      // A king may only capture if nothing of the other side would then attack it.
      if (role === 'king' && !attackersWithOcc(board, square, opposite(color), occ.without(s)).isEmpty()) return null;
      return { square: s, role };
    }
  }
  return null;
}

/**
 * Net material (pawn units) the attacking side wins by starting a capture sequence
 * on `square`. 0 if the square is empty or not attacked; negative if the first
 * capture itself loses material (e.g. a queen taking a defended pawn).
 * @param {string | Chess} posOrFen
 * @param {string | number} square
 */
export function see(posOrFen, square) {
  const pos = typeof posOrFen === 'string' ? Chess.fromSetup(parseFen(posOrFen).unwrap()).unwrap() : posOrFen;
  const sq = typeof square === 'number' ? square : parseSquare(square);
  const board = pos.board;
  const target = board.get(sq);
  if (!target) return 0;
  let side = opposite(target.color);
  let occ = board.occupied;
  let attacker = leastValuable(board, sq, side, occ);
  if (!attacker) return 0;

  // gain[d]: material balance for the side making capture d, if the sequence stopped there.
  const gain = [SEE_VALUES[target.role]];
  let d = 0;
  for (;;) {
    d++;
    gain[d] = SEE_VALUES[attacker.role] - gain[d - 1]; // speculative: if the capturer gets taken
    occ = occ.without(attacker.square);
    side = opposite(side);
    attacker = leastValuable(board, sq, side, occ);
    if (!attacker) break;
  }
  // Negamax back up the list; the last entry is speculative and is skipped.
  while (--d) gain[d - 1] = -Math.max(-gain[d - 1], gain[d]);
  return gain[0] || 0; // no -0
}
