// Tappable squares and moves in feedback text. Templates wrap every square and move they
// name in a small inline marker (sq / mv below); finalizeTexts() turns a marked text into
// its plain text (what tests and screen readers read) plus a list of segments: plain
// text, square tokens and move tokens. The UI draws tokens as chips; tapping one draws
// the cue computed here (squareCue / tokenShapes), from the same attack helper the
// sentences count with, so the picture and the words agree. Pure: runs in Node.
import { Chess } from 'chessops/chess';
import { parseFen, makeFen } from 'chessops/fen';
import { makeSquare, parseSquare, opposite } from 'chessops/util';
import { toLegalMove } from './game.js';
import { sanLabel, otherColor } from './notation.js';

/**
 * @typedef {'white' | 'black'} Color
 * @typedef {{ t: 'text', s: string }} TextSeg
 * @typedef {{ t: 'sq', s: string, sq: string, side: Color | null, at: string | null,
 *   att: string[] | null, def: string[] | null }} SquareSeg
 *   `side`: whose unit (or square) the sentence is about: its defenders are that side's
 *   pieces, its attackers the other side's. `at`: which position ('before', 'after',
 *   'reply'; default 'after'). `att` / `def`: given by the facts (a hypothetical
 *   position, e.g. a pawn break), else computed from the position.
 * @typedef {{ t: 'mv', s: string, uci: string }} MoveSeg
 * @typedef {TextSeg | SquareSeg | MoveSeg} Seg
 */

const OPEN = '';
const MID = '';
const CLOSE = '';
const MARK_RE = /([^]*)([^]*)/g;

const list = (xs) => (xs ? xs.join('.') : '-');
const unlist = (s) => (s === '-' ? null : s ? s.split('.') : []);

/**
 * A square in a template: "e4" (or `label`), tappable.
 * @param {string} square
 * @param {{ side?: Color | null, at?: string, att?: string[], def?: string[], label?: string }} [o]
 */
export function sq(square, o = {}) {
  if (!square) return square;
  const payload = ['s', square, o.side ?? '', o.at ?? '', list(o.att), list(o.def)].join(';');
  return `${OPEN}${payload}${MID}${o.label ?? square}${CLOSE}`;
}

/**
 * A move in a template, labelled as chess notation ("…Nf6", "12.Nf3"), tappable when its
 * UCI is known.
 * @param {string} san
 * @param {Color} color
 * @param {string | null | undefined} uci
 * @param {number} [moveNo]
 */
export function mv(san, color, uci, moveNo) {
  const label = sanLabel(san, color, moveNo);
  return uci ? `${OPEN}m;${uci}${MID}${label}${CLOSE}` : label;
}

/** A run of moves (sides alternate), each tappable: "…Kd7 Nxa8 …Kc6". */
export function mvSeq(sans, firstColor, ucis = []) {
  return sans.map((s, i) => mv(s, i % 2 === 0 ? firstColor : otherColor(firstColor), ucis[i])).join(' ');
}

/** Whether a string carries markers. */
export const isMarked = (s) => typeof s === 'string' && s.includes(OPEN);

/** The text without markers. */
export const plain = (s) => (typeof s === 'string' ? s.replace(MARK_RE, '$2') : s);

/**
 * A marked text as segments.
 * @param {string} s
 * @returns {Seg[]}
 */
export function parseSegs(s) {
  const out = [];
  let last = 0;
  for (const m of s.matchAll(MARK_RE)) {
    if (m.index > last) out.push({ t: 'text', s: s.slice(last, m.index) });
    const f = m[1].split(';');
    if (f[0] === 'm') out.push({ t: 'mv', s: m[2], uci: f[1] });
    else out.push({ t: 'sq', s: m[2], sq: f[1], side: /** @type {any} */ (f[2] || null), at: f[3] || null, att: unlist(f[4]), def: unlist(f[5]) });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ t: 'text', s: s.slice(last) });
  return out;
}

/**
 * Replace every marked string in a plain object tree (arrays and plain objects) by its
 * plain text, and collect the segments of each in `segs` (keyed by the plain text).
 * Returns the new tree; the input isn't modified.
 * @template T
 * @param {T} tree
 * @param {Record<string, Seg[]>} segs
 * @returns {T}
 */
export function finalizeTexts(tree, segs) {
  const walk = (v) => {
    if (typeof v === 'string') {
      if (!isMarked(v)) return v;
      const p = plain(v);
      segs[p] = parseSegs(v);
      return p;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      const o = {};
      for (const [k, x] of Object.entries(v)) o[k] = walk(x);
      return o;
    }
    return v;
  };
  return walk(tree);
}

/** Segments of a plain text from a `segs` table (one text segment if it has none). */
export const segsOf = (text, segs) => segs?.[text] ?? [{ t: 'text', s: text }];

// ---------- cues ----------

const toPos = (fen) => Chess.fromSetup(parseFen(fen).unwrap()).unwrap();

/** The position after `uci` from `fen` (null if the move isn't legal there). */
export function fenAfterMove(fen, uci) {
  if (!fen || !uci) return null;
  try {
    const p = toPos(fen);
    p.play(toLegalMove(p, uci));
    return makeFen(p.toSetup());
  } catch {
    return null;
  }
}

/**
 * Who attacks and who defends a square: the pieces of `side` that attack it are its
 * defenders, the other side's its attackers (the same attack sets the fact sheet counts
 * with: chessops `kingAttackers` on the current occupancy). `side` defaults to the owner
 * of the piece on the square.
 * @param {string} fen
 * @param {string} square
 * @param {Color | null} [side]
 * @returns {{ side: Color | null, attackers: string[], defenders: string[] }}
 */
export function squareCue(fen, square, side = null) {
  const pos = toPos(fen);
  const s = parseSquare(square);
  const owner = side ?? pos.board.get(s)?.color ?? null;
  if (!owner) return { side: null, attackers: [], defenders: [] };
  const occ = pos.board.occupied;
  const names = (set) => [...set].map(makeSquare);
  return {
    side: owner,
    attackers: names(pos.kingAttackers(s, opposite(owner), occ)),
    defenders: names(pos.kingAttackers(s, owner, occ)),
  };
}

/**
 * The board shapes for a tapped token: a square's ring plus attacker arrows (red) and
 * defender arrows (green) into it; a move's arrow (blue). `fens`: the positions a card
 * talks about ({ before, after, reply }).
 * @param {Seg} tok
 * @param {Record<string, string | null | undefined>} fens
 * @returns {{ shapes: object[], squares: string[], cue: ReturnType<typeof squareCue> | null }}
 */
export function tokenShapes(tok, fens = {}) {
  if (tok.t === 'mv') {
    const from = tok.uci.slice(0, 2);
    const to = tok.uci.slice(2, 4);
    return { shapes: [{ orig: from, dest: to, brush: 'blue' }], squares: [from, to], cue: null };
  }
  if (tok.t !== 'sq') return { shapes: [], squares: [], cue: null };
  let cue;
  if (tok.att || tok.def) cue = { side: tok.side, attackers: tok.att ?? [], defenders: tok.def ?? [] };
  else {
    const fen = fens[tok.at ?? 'after'] ?? fens.after;
    cue = fen ? squareCue(fen, tok.sq, tok.side) : { side: tok.side, attackers: [], defenders: [] };
  }
  const shapes = [
    { orig: tok.sq, brush: 'tokRing' },
    ...cue.attackers.map((a) => ({ orig: a, dest: tok.sq, brush: 'red' })),
    ...cue.defenders.map((d) => ({ orig: d, dest: tok.sq, brush: 'green' })),
  ];
  return { shapes, squares: [tok.sq], cue };
}

/** The squares a set of segments names (for the faint tint of a card page). */
export function segSquares(segs) {
  const out = new Set();
  for (const s of segs) {
    if (s.t === 'sq') out.add(s.sq);
    else if (s.t === 'mv') out.add(s.uci.slice(2, 4));
  }
  return [...out];
}
