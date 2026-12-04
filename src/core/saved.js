// The in-progress game, kept in localStorage so it survives closing the app (and the
// reload after an update). Pure: the UI decides when to save and does the storage.
//
// Saved only at stable points (no coaching pending): a player move whose card was
// never finished is not in the snapshot, so on resume the player simply plays it again.
// The game is rebuilt by replaying the move list (repetitions, vacated squares), as
// Undo does. A finished game is not resumed.
import { replay, status } from './game.js';

export const GAME_KEY = 'chess-tutor:game:v1';

/**
 * @typedef {{
 *   v: 1,
 *   startFen: string,
 *   moves: string[],
 *   playerColor: 'white' | 'black',
 *   records: object[],
 *   retry: { ply: number, attempt: number } | null,
 *   practice: { name: string, color: 'white' | 'black', offPath: boolean, follow?: boolean, uci?: string[] } | null,
 *   meta?: { id: string, startedAt: string } | null,
 * }} SavedGame
 *   `meta`: the game's archive id and start time (core/archive.js), so a resumed game
 *   is archived as the same game.
 *   `practice.follow`: a line chosen mid-game; its `uci` path (the game's moves, then
 *   the book's route) is kept, since it is not the line's own move order.
 */

/**
 * The snapshot to store.
 * @param {{ game: import('./game.js').Game, playerColor: 'white' | 'black', records: object[],
 *   retry: { ply: number, attempt: number } | null,
 *   practice: { line: { name: string, uci: string[] }, color: 'white' | 'black', offPath: boolean, follow?: boolean } | null }} s
 * @returns {SavedGame}
 */
export function snapshot(s) {
  return {
    v: 1,
    startFen: s.game.startFen,
    moves: s.game.history.map((h) => h.uci),
    playerColor: s.playerColor,
    records: s.records,
    retry: s.retry,
    meta: s.meta ?? null,
    practice: s.practice
      ? {
          name: s.practice.line.name,
          color: s.practice.color,
          offPath: s.practice.offPath,
          ...(s.practice.follow ? { follow: true, uci: s.practice.line.uci } : {}),
        }
      : null,
  };
}

const isColor = (c) => c === 'white' || c === 'black';

/**
 * Parse and replay a stored snapshot. Null if it is missing, malformed, illegal, or
 * the game is already over.
 * @param {string | null} raw
 * @returns {null | (SavedGame & { game: import('./game.js').Game })}
 */
export function restore(raw) {
  let s;
  try {
    s = typeof raw === 'string' ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
  if (!s || s.v !== 1 || typeof s.startFen !== 'string' || !Array.isArray(s.moves) || !isColor(s.playerColor)) return null;
  if (!s.moves.every((m) => typeof m === 'string')) return null;
  let game;
  try {
    game = replay(s.startFen, s.moves);
  } catch {
    return null;
  }
  if (status(game) !== 'playing') return null;
  const records = Array.isArray(s.records) ? s.records.filter((r) => r && typeof r === 'object' && r.ply < s.moves.length) : [];
  const retry = s.retry && Number.isInteger(s.retry.ply) && Number.isInteger(s.retry.attempt) ? s.retry : null;
  const p = s.practice;
  let practice = p && typeof p.name === 'string' && isColor(p.color) ? { name: p.name, color: p.color, offPath: Boolean(p.offPath) } : null;
  if (practice && p.follow) {
    practice = Array.isArray(p.uci) && p.uci.every((m) => typeof m === 'string') ? { ...practice, follow: true, uci: p.uci } : null;
  }
  const meta = s.meta && typeof s.meta.id === 'string' && typeof s.meta.startedAt === 'string' ? { id: s.meta.id, startedAt: s.meta.startedAt } : null;
  return { v: 1, startFen: game.startFen, moves: s.moves, playerColor: s.playerColor, records, retry, practice, meta, game };
}
