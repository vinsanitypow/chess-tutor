// Pure helpers that turn analyst output into scores, win chances and a move grade.
// Moves are graded on win-probability loss (the Lichess approach), not centipawns:
// centipawns are kept for display only.
import { normalizeScore } from './uci.js';

/**
 * @typedef {import('./uci.js').Score} Score
 * @typedef {import('./uci.js').InfoLine} InfoLine
 * @typedef {'white' | 'black'} Color
 * @typedef {Score & { terminal?: 'checkmate' | 'draw', winner?: Color }} WhiteScore
 *   A score from White's point of view. For a finished game, `terminal` is set
 *   (checkmate: `mate: 0` plus `winner`; draws: `cp: 0`).
 * @typedef {'best' | 'good' | 'inaccuracy' | 'mistake' | 'blunder'} Classification
 */

/** Win% curve slope (Lichess). */
export const WIN_PCT_K = 0.00368208;

/** Win-% loss thresholds: below INACCURACY is good, then inaccuracy, mistake, blunder. */
export const LOSS_INACCURACY = 5;
export const LOSS_MISTAKE = 10;
export const LOSS_BLUNDER = 15;

/**
 * Win chance (0–100) for a centipawn score from that side's point of view.
 * @param {number} cp
 */
export function winPct(cp) {
  return 50 + 50 * (2 / (1 + Math.exp(-WIN_PCT_K * cp)) - 1);
}

/**
 * Win chance (0–100) of `pov` for a White-POV score. Any forced mate counts as
 * 100 (or 0), however long: a shorter mate costs nothing.
 * @param {WhiteScore} score
 * @param {Color} pov
 */
export function scoreWinPct(score, pov) {
  const sign = pov === 'white' ? 1 : -1;
  if (score.terminal === 'checkmate') return score.winner === pov ? 100 : 0;
  if ('mate' in score) {
    // mate 0 without `terminal` shouldn't happen; treat it as "White is mated".
    const whiteMates = score.mate > 0;
    return whiteMates === (pov === 'white') ? 100 : 0;
  }
  return winPct(sign * score.cp);
}

/**
 * Win-% the mover lost with their move (0 or more; gains from search noise count as 0).
 * @param {WhiteScore} before  eval before the move (White POV)
 * @param {WhiteScore} after   eval after the move (White POV)
 * @param {Color} mover
 */
export function winLoss(before, after, mover) {
  return Math.max(0, scoreWinPct(before, mover) - scoreWinPct(after, mover));
}

/**
 * Grade a move. The engine's top move is always "best", whatever the noise.
 * @param {number} loss  win-% loss
 * @param {number} rank  1-based rank among the analyst's lines, 0 if not there
 * @returns {Classification}
 */
export function classify(loss, rank) {
  if (rank === 1) return 'best';
  if (loss < LOSS_INACCURACY) return 'good';
  if (loss < LOSS_MISTAKE) return 'inaccuracy';
  if (loss < LOSS_BLUNDER) return 'mistake';
  return 'blunder';
}

/**
 * Score of a position where the game is over, from White's point of view.
 * Stockfish gives no usable line for these (`info depth 0 score mate 0`).
 * @param {string} status  core/game.js status
 * @param {Color} sideToMove
 * @returns {WhiteScore | null} null while the game is still being played
 */
export function terminalScore(status, sideToMove) {
  if (status === 'playing') return null;
  if (status === 'checkmate') {
    return { mate: 0, terminal: 'checkmate', winner: sideToMove === 'white' ? 'black' : 'white' };
  }
  return { cp: 0, terminal: 'draw' };
}

/**
 * The best line's score, from White's point of view.
 * @param {Record<number, InfoLine>} lines  keyed by multipv
 * @param {Color} sideToMove
 * @returns {WhiteScore | null}
 */
export function bestScore(lines, sideToMove) {
  const first = lines[1];
  return first ? normalizeScore(first.score, sideToMove) : null;
}

/**
 * Rank (1-based) of a move among the analyst's lines, or 0 if it isn't one of them.
 * @param {Record<number, InfoLine>} lines
 * @param {string} uci  normalised UCI (castling as e1g1)
 */
export function moveRank(lines, uci) {
  for (const [k, line] of Object.entries(lines)) {
    if (line.pv[0] === uci) return Number(k);
  }
  return 0;
}
