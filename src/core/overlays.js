// Board overlays (the layers button): who controls which square, which pieces are en
// prise, the analyst's top moves. Pure data from the position and the engine lines;
// the UI turns it into chessground square classes and shapes. Overlays never change a
// grade and never count as a question.
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { makeSquare, opposite } from 'chessops/util';
import { SquareSet } from 'chessops/squareSet';
import { see } from './see.js';

/** @typedef {'white' | 'black'} Color */

/** The overlays, their defaults, and which can be toggled. */
export const OVERLAYS = [
  { key: 'control', label: 'Your control', note: 'Dots on every square your pieces attack; darker = attacked twice or more.', def: false },
  { key: 'map', label: 'Control map', note: 'Green where you have more attackers, red where they do.', def: false },
  { key: 'undefended', label: 'Undefended pieces', note: 'A ring on pieces that can be won: red yours, orange theirs.', def: true },
  { key: 'engineAfter', label: 'Engine arrows after my move', note: 'Stockfish’s top 3 for the position you just left, kept while you think about your next move.', def: false },
  { key: 'hint', label: 'Hint mode: engine arrows before I move', note: 'Shows Stockfish’s top 3 for your move. This skips the thinking: moves played with it on are marked as hinted.', def: false },
  { key: 'threats', label: 'Threats', note: 'Coming soon.', def: false, disabled: true },
];

export const LAYERS_KEY = 'chess-tutor:layers:v1';

/** @typedef {{ control: boolean, map: boolean, undefended: boolean, engineAfter: boolean, hint: boolean }} Layers */

/**
 * Layer toggles from a stored JSON string: unknown values fall back to the defaults.
 * @param {unknown} raw
 * @returns {Layers}
 */
export function parseLayers(raw) {
  let o = raw;
  if (typeof raw === 'string') {
    try {
      o = JSON.parse(raw);
    } catch {
      o = null;
    }
  }
  const out = /** @type {any} */ ({});
  for (const x of OVERLAYS) {
    if (x.disabled) continue;
    out[x.key] = o && typeof o === 'object' && typeof o[x.key] === 'boolean' ? o[x.key] : x.def;
  }
  return out;
}

const toPos = (fen) => Chess.fromSetup(parseFen(fen).unwrap()).unwrap();

/**
 * Attackers per square for both sides (`kingAttackers` on the current occupancy, the
 * attack sets the fact sheet uses). `net` = `color`'s attackers minus the other side's.
 * @param {string} fen
 * @param {Color} color  "you"
 * @returns {Record<string, { mine: number, theirs: number, net: number }>}  every square
 */
export function controlMap(fen, color) {
  const pos = toPos(fen);
  const occ = pos.board.occupied;
  const out = {};
  for (const s of SquareSet.full()) {
    const mine = pos.kingAttackers(s, color, occ).size();
    const theirs = pos.kingAttackers(s, opposite(color), occ).size();
    out[makeSquare(s)] = { mine, theirs, net: mine - theirs };
  }
  return out;
}

/**
 * Pieces en prise by static exchange evaluation (core/see.js), both sides: the other
 * side nets material by starting captures there. Kings are never listed. Like every
 * SEE fact, pins are ignored.
 * @param {string} fen
 * @returns {{ square: string, color: Color, role: string, gain: number }[]}
 */
export function undefended(fen) {
  const pos = toPos(fen);
  const out = [];
  for (const s of pos.board.occupied.diff(pos.board.king)) {
    const gain = see(pos, s);
    if (gain > 0) {
      const p = pos.board.get(s);
      out.push({ square: makeSquare(s), color: p.color, role: p.role, gain });
    }
  }
  return out;
}

/**
 * The analyst's top moves as arrows, thicker for the better ones.
 * @param {Record<number, { pv: string[] }> | null | undefined} lines  keyed by multipv
 * @param {string} brush
 */
export function engineArrows(lines, brush = 'engine') {
  if (!lines) return [];
  const WIDTH = [14, 9, 6];
  return Object.keys(lines)
    .map(Number)
    .sort((a, b) => a - b)
    .slice(0, 3)
    .map((k) => lines[k]?.pv?.[0])
    .map((uci, i) => uci && { orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush, modifiers: { lineWidth: WIDTH[i] } })
    .filter(Boolean);
}

/**
 * What the overlays draw for a position: square classes (chessground highlight.custom)
 * and shapes (drawn below the pieces). `engine`: arrows from engineArrows, when a layer
 * that shows them is on.
 * @param {string} fen
 * @param {Color} you
 * @param {Partial<Layers>} layers
 * @returns {{ classes: Record<string, string>, shapes: object[] }}
 */
export function overlayView(fen, you, layers) {
  const classes = {};
  const add = (sq, c) => (classes[sq] = classes[sq] ? `${classes[sq]} ${c}` : c);
  if (layers.control || layers.map) {
    const m = controlMap(fen, you);
    for (const [sq, c] of Object.entries(m)) {
      if (layers.map && c.net) add(sq, `${c.net > 0 ? 'ov-own' : 'ov-their'}${Math.min(2, Math.abs(c.net))}`);
      if (layers.control && c.mine) add(sq, c.mine >= 2 ? 'ov-dot2' : 'ov-dot1');
    }
  }
  const shapes = [];
  if (layers.undefended) {
    for (const u of undefended(fen)) shapes.push({ orig: u.square, brush: u.color === you ? 'ovMine' : 'ovTheirs' });
  }
  return { classes, shapes };
}
