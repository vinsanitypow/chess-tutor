// Parsing of Stockfish's UCI text output. Pure: no Worker, no DOM.

/**
 * @typedef {{ cp: number } | { mate: number }} Score
 *   Engine score. `mate: n` means mate in n moves (n > 0: the side the score is
 *   relative to mates; n < 0: it gets mated). `mate: 0` means the side to move
 *   is already checkmated.
 * @typedef {{ depth: number, multipv: number, score: Score, pv: string[] }} InfoLine
 * @typedef {'white' | 'black'} Color
 */

/**
 * Parse an `info` line that carries a score and a principal variation.
 * Returns null for anything else (`info string`, `currmove`, score-only lines
 * such as `info depth 0 score mate 0`) and for `lowerbound`/`upperbound`
 * scores, which are provisional aspiration-window results, not final values.
 * @param {string} line
 * @returns {InfoLine | null}
 */
export function parseInfo(line) {
  const t = line.trim().split(/\s+/);
  if (t[0] !== 'info') return null;
  let depth;
  let multipv = 1;
  let score;
  let pv;
  for (let i = 1; i < t.length; i++) {
    switch (t[i]) {
      case 'string':
        return null;
      case 'depth':
        depth = Number(t[++i]);
        break;
      case 'multipv':
        multipv = Number(t[++i]);
        break;
      case 'score': {
        const kind = t[++i];
        const value = Number(t[++i]);
        if (kind === 'cp') score = { cp: value };
        else if (kind === 'mate') score = { mate: value };
        if (t[i + 1] === 'lowerbound' || t[i + 1] === 'upperbound') return null;
        break;
      }
      case 'pv':
        pv = t.slice(i + 1);
        i = t.length;
        break;
    }
  }
  if (!Number.isFinite(depth) || !score || !pv || pv.length === 0) return null;
  return { depth, multipv, score, pv };
}

/**
 * Parse a `bestmove` line. `bestmove (none)` (no legal moves) gives
 * `{ bestmove: null }`.
 * @param {string} line
 * @returns {{ bestmove: string | null, ponder?: string } | null}
 */
export function parseBestMove(line) {
  const t = line.trim().split(/\s+/);
  if (t[0] !== 'bestmove' || t.length < 2) return null;
  const bestmove = t[1] === '(none)' ? null : t[1];
  const result = { bestmove };
  if (t[2] === 'ponder' && t[3]) result.ponder = t[3];
  return result;
}

/**
 * Convert a score reported from the side to move's point of view into
 * White's point of view.
 * @param {Score} score
 * @param {Color} sideToMove
 * @returns {Score}
 */
export function normalizeScore(score, sideToMove) {
  if (sideToMove === 'white') return { ...score };
  if ('cp' in score) return { cp: -score.cp || 0 };
  return { mate: -score.mate || 0 };
}

/**
 * Format a (White-POV) score: "+0.35", "-1.20", "0.00", "M3", "-M2".
 * @param {Score} score
 * @returns {string}
 */
export function scoreToText(score) {
  if ('mate' in score) return score.mate < 0 ? `-M${-score.mate}` : `M${score.mate}`;
  const pawns = score.cp / 100;
  if (score.cp === 0) return '0.00';
  return (pawns > 0 ? '+' : '') + pawns.toFixed(2);
}

/** The standard start position (UCI `startpos`). */
export const STARTPOS_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/**
 * The UCI `position` command for a game: the start position plus the moves played,
 * so the engine can see repetitions. `position startpos …` for the standard start.
 * @param {string} startFen
 * @param {string[]} [moves]  UCI moves from the start
 */
export function positionCommand(startFen, moves = []) {
  const base = startFen === STARTPOS_FEN ? 'position startpos' : `position fen ${startFen}`;
  return moves.length ? `${base} moves ${moves.join(' ')}` : base;
}
