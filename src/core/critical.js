// "Critical moment" detection for the ask-only-when-it-matters setting. Decided
// BEFORE the player moves, from the "before" analysis and the board only, so being
// asked never gives away that the move just played was a mistake. Pure.
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { makeSquare } from 'chessops/util';
import { normalizeScore } from './uci.js';
import { scoreWinPct } from './assess.js';
import { enPrise } from './facts.js';

/** Win-% by which the best move must beat the second best for a moment to be critical. */
export const CRITICAL_GAP = 10;

/**
 * @param {string | Chess} posBefore  the position the player is about to move in
 * @param {Record<number, import('./uci.js').InfoLine> | null | undefined} beforeLines
 *   analyst lines for that position (side to move POV), keyed by multipv
 * @returns {{ critical: boolean, gap: number | null, enPrise: { square: string, role: string }[] }}
 */
export function criticalMoment(posBefore, beforeLines) {
  const pos = typeof posBefore === 'string' ? Chess.fromSetup(parseFen(posBefore).unwrap()).unwrap() : posBefore;
  const me = pos.turn;
  let gap = null;
  if (beforeLines?.[1] && beforeLines?.[2]) {
    const w = (l) => scoreWinPct(normalizeScore(l.score, me), me);
    gap = Math.round((w(beforeLines[1]) - w(beforeLines[2])) * 10) / 10;
  }
  const loose = [];
  for (const sq of pos.board[me].diff(pos.board.king)) {
    if (enPrise(pos, sq)) loose.push({ square: makeSquare(sq), role: pos.board.getRole(sq) });
  }
  return { critical: (gap !== null && gap >= CRITICAL_GAP) || loose.length > 0, gap, enPrise: loose };
}
