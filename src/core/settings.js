// Coaching settings: defaults, validation of stored values, and which questions to
// ask for a move. Pure (the UI keeps them in localStorage).

/**
 * @typedef {{
 *   askWhy: boolean,
 *   askPrediction: boolean,
 *   when: 'every' | 'critical',
 *   skill: number,       // opponent Skill Level 0–20
 *   debug: boolean,      // show the engine analysis panel
 *   mode: 'free' | 'practice',   // free play, or practice an opening (core/practice.js)
 *   opponentBook: boolean,       // the opponent plays book moves while in book
 *   bookHints: boolean,          // arrows for the player's book moves
 *   showNextMove: boolean,       // a dashed arrow for the next move of a followed line
 * }} Settings
 */

/** @type {Settings} */
export const DEFAULT_SETTINGS = Object.freeze({
  askWhy: true, askPrediction: true, when: 'every', skill: 5, debug: false,
  mode: 'free', opponentBook: true, bookHints: false, showNextMove: true,
});

export const SETTINGS_KEY = 'chess-tutor:settings:v1';

/**
 * Settings from a stored JSON string (or anything else): unknown or invalid values
 * fall back to the defaults.
 * @param {unknown} raw
 * @returns {Settings}
 */
export function parseSettings(raw) {
  let o = raw;
  if (typeof raw === 'string') {
    try {
      o = JSON.parse(raw);
    } catch {
      o = null;
    }
  }
  const s = { ...DEFAULT_SETTINGS };
  if (!o || typeof o !== 'object') return s;
  for (const k of /** @type {const} */ (['askWhy', 'askPrediction', 'debug', 'opponentBook', 'bookHints', 'showNextMove'])) {
    if (typeof o[k] === 'boolean') s[k] = o[k];
  }
  if (o.when === 'every' || o.when === 'critical') s.when = o.when;
  if (o.mode === 'free' || o.mode === 'practice') s.mode = o.mode;
  if (Number.isInteger(o.skill) && o.skill >= 0 && o.skill <= 20) s.skill = o.skill;
  return s;
}

/**
 * Which questions to ask after the player's move.
 * @param {Settings} settings
 * @param {boolean | null} critical  the critical-moment verdict (decided before the
 *   move); only needed when `when` is 'critical'
 * @returns {{ why: boolean, predict: boolean, critical: boolean }}
 *   `critical`: show the "critical moment" badge
 */
export function questionsFor(settings, critical) {
  const gate = settings.when === 'every' || Boolean(critical);
  const why = gate && settings.askWhy;
  const predict = gate && settings.askPrediction;
  return { why, predict, critical: settings.when === 'critical' && Boolean(critical) && (why || predict) };
}

/** The last practiced opening and colour (localStorage). */
export const PRACTICE_KEY = 'chess-tutor:practice:v1';

/**
 * The stored practice choice, or null if missing or invalid. The line is stored by
 * name (stable across data updates); the caller checks that the book still has it.
 * @param {unknown} raw
 * @returns {{ name: string, color: 'white' | 'black' } | null}
 */
export function parsePractice(raw) {
  let o = raw;
  if (typeof raw === 'string') {
    try {
      o = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!o || typeof o !== 'object' || typeof o.name !== 'string' || !o.name) return null;
  if (o.color !== 'white' && o.color !== 'black') return null;
  return { name: o.name, color: o.color };
}
