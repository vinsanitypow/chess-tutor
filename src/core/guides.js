// Authored opening guides: short primer notes for a few openings (data/guides/*.yaml,
// built into public/guides.json by scripts/build-guides.mjs). Pure: runs in Node.
//
// A guide has an overview, plans per side and notes. A note is attached either
// - `at` an exact line (SAN): it matches that line, and any game that reaches the same
//   position with the same last move (a transposition), or
// - `when` a side plays a move (SAN) while the game's opening name contains the guide's
//   `family_match` (for setups like the London, played in many orders), and only when
//   its `requires` conditions hold in the position before the move ("white bishop on
//   f4", "no white bishop on c1").
// Guide texts are written for the app; squares and moves in them become tokens here, the
// same tappable chips as the feedback (core/tokens.js).
import { Chess } from 'chessops/chess';
import { parseFen, makeFen } from 'chessops/fen';
import { parseSan, makeSan } from 'chessops/san';
import { makeUci } from 'chessops/util';
import { bookKey, pgnToUci } from './openings.js';
import { replay, START_FEN, toLegalMove } from './game.js';
import { sq, mv } from './tokens.js';
import { PHASE_MAX_MOVE } from './phase.js';

export const GUIDES_VERSION = 1;
/** Book plies searched from a note's position for the moves its text names. */
export const VERIFY_PLIES = 6;

/**
 * @typedef {'white' | 'black'} Color
 * @typedef {{ at: string, uci: string[], key: string, last: string, color: Color, text: string }
 *   | { when: { side: Color, move: string }, requires: Requirement[], text: string }} Note
 * @typedef {{ color: Color, role: string, square: string, absent: boolean }} Requirement
 * @typedef {{ id: string, title: string, family_match: string, main_side: Color, system: boolean,
 *   overview: string, plans: { white: string[], black: string[] }, notes: Note[] }} Guide
 */

const toPos = (fen) => Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
/** Folded YAML text: one line, single spaces. */
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const moveNo = (fen) => Number(fen.split(' ')[5]) || 1;

/**
 * Turn parsed guide files into the JSON the app loads: texts cleaned, `at` lines as UCI
 * with the book key of their final position. An `at` line that isn't legal is dropped
 * and reported in `problems`.
 * @param {any[]} raws  parsed YAML documents
 * @returns {{ data: { version: number, guides: Guide[] }, problems: string[] }}
 */
export function compileGuides(raws) {
  const problems = [];
  const guides = raws.map((g) => {
    const notes = [];
    for (const n of g.notes ?? []) {
      const text = clean(n.text);
      if (n.at) {
        let uci;
        try {
          uci = pgnToUci(n.at);
        } catch (err) {
          problems.push(`${g.id}: "${n.at}" is not a legal line (${err.message})`);
          continue;
        }
        const game = replay(START_FEN, uci);
        const last = game.history.at(-1);
        notes.push({ at: clean(n.at), uci, key: bookKey(last.fenAfter), last: last.uci, color: last.color, text });
      } else if (n.when?.side && n.when?.move) {
        const requires = [];
        for (const raw of [].concat(n.requires ?? [])) {
          const q = parseRequirement(raw);
          if (q) requires.push(q);
          else problems.push(`${g.id}: when ${n.when.side} plays ${n.when.move}: can't read the condition "${raw}"`);
        }
        notes.push({ when: { side: n.when.side, move: String(n.when.move) }, requires, text });
      } else problems.push(`${g.id}: a note has neither "at" nor "when"`);
    }
    return {
      id: g.id,
      title: clean(g.title),
      family_match: g.family_match,
      main_side: g.main_side,
      system: Boolean(g.system),
      overview: clean(g.overview),
      plans: { white: (g.plans?.white ?? []).map(clean), black: (g.plans?.black ?? []).map(clean) },
      notes,
    };
  });
  return { data: { version: GUIDES_VERSION, guides }, problems };
}

/** "white bishop on f4" / "no white bishop on c1" as a condition, or null. */
export function parseRequirement(raw) {
  const m = /^(no )?(white|black) (king|queen|rook|bishop|knight|pawn) on ([a-h][1-8])$/.exec(String(raw).trim());
  return m ? { absent: Boolean(m[1]), color: m[2], role: m[3], square: m[4] } : null;
}

/** Whether every condition of a note holds in a position. */
export function requirementsHold(requires, fen) {
  if (!requires?.length) return true;
  const board = toPos(fen).board;
  return requires.every((q) => {
    const p = board.get(squareIndex(q.square));
    const there = Boolean(p && p.color === q.color && p.role === q.role);
    return q.absent ? !there : there;
  });
}

/**
 * The UCI of a `when` note's move in a position (before the move), when that side is to
 * move, the move is legal and the note's conditions hold; else null.
 * @param {string} fen
 * @param {Extract<Note, { when: any }>} note
 */
export function whenMoveUci(fen, note) {
  if (toPos(fen).turn !== note.when.side || !requirementsHold(note.requires, fen)) return null;
  return sanUci(fen, note.when.move);
}

/**
 * The opening names a game goes by at `plies` moves (for `when` notes and the guide of
 * the game): the move-order name, a deeper name reached by transposition, and each
 * side's name.
 * @param {import('./openings.js').Book | null} book
 * @param {{ startFen: string, history: any[] }} game
 * @param {number} [plies]
 */
export function gameNames(book, game, plies = game.history.length) {
  if (!book) return [];
  const n = book.lookup(game, plies);
  const s = book.sideNames(game, plies);
  return [n?.name, n?.deeper?.name, s.white?.name, s.black?.name].filter(Boolean);
}

/**
 * Wrap the JSON with the queries.
 * @param {{ version: number, guides: Guide[] }} data
 */
export function createGuides(data) {
  if (data?.version !== GUIDES_VERSION) throw new Error('Unknown guides format');
  const list = data.guides;
  const matches = (g, names) => names.some((n) => n.includes(g.family_match));
  return {
    list,
    /** The guide whose family_match one of the names contains, or null. @param {string[]} names */
    forNames: (names) => list.find((g) => matches(g, names)) ?? null,
    /** The guide for one opening name (the practice picker's "Guide" badge). @param {string} name */
    forName: (name) => list.find((g) => name.includes(g.family_match)) ?? null,
    /**
     * The note for the move at `ply`: an `at` note on the exact line first, then one on
     * the same position reached with the same last move; else a `when` note of the
     * guide the game is in (its names at that move), up to move 12.
     * @param {{ startFen: string, history: { fenBefore: string, fenAfter: string, uci: string, color: Color }[] }} game
     * @param {number} ply
     * @param {string[]} names  the game's opening names after the move (gameNames)
     * @returns {{ guide: Guide, note: Note } | null}
     */
    noteFor(game, ply, names) {
      const h = game.history[ply];
      if (!h) return null;
      const key = bookKey(h.fenAfter);
      const order = game.history.slice(0, ply + 1).map((x) => x.uci).join(' ');
      const fromStart = bookKey(game.startFen) === bookKey(START_FEN);
      let byPos = null;
      for (const g of list) {
        for (const n of g.notes) {
          if (!('at' in n) || n.key !== key || n.last !== h.uci) continue;
          if (fromStart && n.uci.join(' ') === order) return { guide: g, note: n };
          byPos ??= { guide: g, note: n };
        }
      }
      if (byPos) return byPos;
      if (moveNo(h.fenBefore) > PHASE_MAX_MOVE) return null;
      const g = list.find((x) => matches(x, names));
      if (!g) return null;
      for (const n of g.notes) {
        if (!('when' in n) || n.when.side !== h.color) continue;
        if (whenMoveUci(h.fenBefore, n) === h.uci) return { guide: g, note: n };
      }
      return null;
    },
  };
}

/** @typedef {ReturnType<typeof createGuides>} Guides */

/** The UCI of a SAN move in a position (with `color` to move if given), or null. */
function sanUci(fen, san, color = null) {
  try {
    const pos = toPos(fen);
    if (color && pos.turn !== color) {
      pos.turn = color;
      pos.epSquare = undefined;
    }
    const clean = san.replace(/[+#]$/, '');
    const m = parseSan(pos, clean);
    if (m) return makeUci(toLegalMove(pos, makeUci(m)));
    return ambiguousUci(pos, clean);
  } catch {
    return null;
  }
}

const ROLE = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight' };

/**
 * A piece move written without the disambiguation SAN needs ("Nb5" when both knights can
 * go there): the first legal move of that piece type to that square, or null.
 */
function ambiguousUci(pos, san) {
  const m = /^([KQRBN])x?([a-h][1-8])$/.exec(san);
  if (!m) return null;
  const to = squareIndex(m[2]);
  for (const from of pos.board.pieces(pos.turn, ROLE[m[1]])) {
    if (pos.dests(from).has(to)) return makeUci({ from, to });
  }
  return null;
}

// ---------- chunks ----------

/** A guide text's chunks hold about this many characters (whole sentences). */
export const CHUNK_CHARS = 150;

/**
 * A guide text split into chunks of whole sentences (about CHUNK_CHARS each), so the
 * panel can page a long note like any other card instead of cutting it off.
 * @param {string} text
 * @returns {string[]}
 */
export function guideChunks(text) {
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z…0-9])/);
  const out = [];
  for (const s of sentences) {
    if (out.length && out.at(-1).length + 1 + s.length <= CHUNK_CHARS) out[out.length - 1] += ` ${s}`;
    else out.push(s);
  }
  return out;
}

// ---------- tokens ----------

/**
 * Moves and squares in guide text: a move after "…" is Black's, a piece move, a pawn
 * capture or castling without it is White's; a bare square ("e3", "d5") is a square.
 */
const TOKEN_RE = /(…)?(O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h]x[a-h][1-8](?:=[QRBN])?[+#]?|[a-h][1-8][+#]?)(?![a-z0-9])/g;
const isPawnStep = (s) => /^[a-h][1-8][+#]?$/.test(s);

/** Every move a guide text names: { san, color, index }. Bare squares are left out. */
export function textMoves(text) {
  const out = [];
  for (const m of text.matchAll(TOKEN_RE)) {
    const black = Boolean(m[1]);
    if (!black && isPawnStep(m[2])) continue; // a square
    out.push({ san: m[2].replace(/[+#]$/, ''), color: black ? 'black' : 'white', index: m.index });
  }
  return out;
}

/**
 * A guide text with its squares and moves as tokens (marked, core/tokens.js). A move is
 * tappable when it is legal for its side in one of `fens` (the note's position, then the
 * one before its move); squares are tokens on `at` ('after').
 * @param {string} text
 * @param {string[]} fens  positions to resolve moves in, first match wins
 * @param {Color | null} [side]  whose squares an empty square's cue is about
 */
export function markGuideText(text, fens, side = null) {
  return text.replace(TOKEN_RE, (all, dots, tok) => {
    const black = Boolean(dots);
    if (!black && isPawnStep(tok)) {
      const s = tok.slice(0, 2);
      const occupied = fens[0] ? toPos(fens[0]).board.occupied.has(squareIndex(s)) : true;
      return sq(s, { at: 'after', side: occupied ? null : side }) + tok.slice(2);
    }
    const color = black ? 'black' : 'white';
    const san = tok.replace(/[+#]$/, '');
    let uci = null;
    for (const f of fens) if (f && !uci) uci = sanUci(f, san, color);
    // A move only tappable where it can be shown; the label keeps its "…" either way.
    return mv(tok, color, uci);
  });
}
/**
 * The positions a note's moves resolve in, nearest first: after the move at `ply`, before
 * it, then the earlier positions of the game (so a move the note recalls, "the London
 * against …Nf6", is still tappable).
 * @param {{ history: { fenBefore: string, fenAfter: string }[] }} game
 * @param {number} ply
 */
export function noteFens(game, ply) {
  const h = game.history.slice(0, ply + 1);
  return h.length ? [h.at(-1).fenAfter, ...h.map((x) => x.fenBefore).reverse()] : [];
}
const squareIndex = (s) => (s.charCodeAt(1) - 49) * 8 + (s.charCodeAt(0) - 97);

// ---------- verification ----------

/**
 * Check one compiled guide against the opening book:
 * 1. every `at` line's final position is in the tree;
 * 2. every move a note names (a piece move, a pawn capture, castling, or anything after
 *    "…") is legal for its side in the note's position or the one before its last move,
 *    or is played in the book within VERIFY_PLIES of the note's position. A `when` note's
 *    moves must be played somewhere in the family's named lines.
 * Returns readable problem lines (nothing is fixed here: guide wording is authored).
 * @param {Guide} guide
 * @param {import('./openings.js').Book} book
 * @returns {string[]}
 */
export function verifyGuide(guide, book) {
  const out = [];
  const familySans = familyMoves(guide, book);
  for (const n of guide.notes) {
    if ('at' in n) {
      const game = replay(START_FEN, n.uci);
      const last = game.history.at(-1);
      if (!book.isBook(last.fenAfter)) out.push(`${guide.id}: "${n.at}" ends outside the opening tree`);
      const near = bookSans(book, last.fenAfter, VERIFY_PLIES);
      // The note's own line counts too ("The London against …Nf6" names a move played).
      const played = new Set(game.history.map((h) => `${h.color}:${h.san.replace(/[+#]$/, '')}`));
      for (const m of textMoves(n.text)) {
        const legal = sanUci(last.fenAfter, m.san, m.color) || sanUci(last.fenBefore, m.san, m.color);
        if (!legal && !near.has(`${m.color}:${m.san}`) && !played.has(`${m.color}:${m.san}`)) out.push(`${guide.id}: "${n.at}": ${m.color === 'black' ? '…' : ''}${m.san} is neither legal there nor in the book within ${VERIFY_PLIES} plies`);
      }
    } else {
      const own = `${n.when.side}:${n.when.move.replace(/[+#]$/, '')}`;
      if (!familySans.has(own)) out.push(`${guide.id}: when ${n.when.side} plays ${n.when.move}: no "${guide.family_match}" line plays it`);
      for (const m of textMoves(n.text)) {
        if (!familySans.has(`${m.color}:${m.san}`)) out.push(`${guide.id}: when ${n.when.side} plays ${n.when.move}: ${m.color === 'black' ? '…' : ''}${m.san} isn't played in any "${guide.family_match}" line`);
      }
    }
  }
  return out;
}

/** "color:SAN" of every book move within `plies` of a position (breadth-first). */
function bookSans(book, fen, plies) {
  const out = new Set();
  const seen = new Set([bookKey(fen)]);
  let frontier = [fen];
  for (let d = 0; d < plies && frontier.length; d++) {
    const next = [];
    for (const f of frontier) {
      const pos = toPos(f);
      for (const m of book.bookMoves(pos)) {
        out.add(`${pos.turn}:${m.san.replace(/[+#]$/, '')}`);
        const p2 = pos.clone();
        p2.play(toLegalMove(p2, m.uci));
        const k = bookKey(p2);
        if (seen.has(k)) continue;
        seen.add(k);
        next.push(makeFen(p2.toSetup()));
      }
    }
    frontier = next;
  }
  return out;
}

/** "color:SAN" of every move in the named lines whose name contains the guide's family_match. */
function familyMoves(guide, book) {
  const out = new Set();
  for (const [, name, ucis] of book.data.lines) {
    if (!name.includes(guide.family_match) || !ucis) continue;
    const pos = Chess.default();
    for (const u of ucis.split(' ')) {
      const m = toLegalMove(pos, u);
      out.add(`${pos.turn}:${makeSan(pos, m).replace(/[+#]$/, '')}`);
      pos.play(m);
    }
  }
  return out;
}

/**
 * Lazy loading, like the opening book: `load` runs once; null if it fails (the app
 * works without guides).
 * @param {() => Promise<any>} load
 */
export function lazyGuides(load) {
  let p = null;
  return () =>
    (p ??= Promise.resolve()
      .then(load)
      .then(createGuides)
      .catch((err) => {
        console.warn('Opening guides not available:', err);
        return null;
      }));
}
