// Opening ideas: what a move prepares or makes possible (a fianchetto, a pawn break, a
// retreat square …), detected from the position before and after it and, for the
// "prepares X" ideas, backed by what the named book lines actually play next. Pure: runs
// in Node.
//
// moveIdeas() returns idea facts (plain data: squares, roles, moves); ideaTexts() turns
// them into short sentences with tokens (core/tokens.js). Every square and move a text
// names is a field of its idea, so the grounding test can check them like any feedback.
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { attacks as pieceAttacks, between, knightAttacks, bishopAttacks, pawnAttacks } from 'chessops/attacks';
import { makeSquare, makeUci, parseSquare, opposite } from 'chessops/util';
import { toLegalMove } from './game.js';
import { see } from './see.js';
import { VALUES, moveFacts } from './facts.js';
import { sq, mv } from './tokens.js';

/**
 * @typedef {'white' | 'black'} Color
 * @typedef {{ lines: number, hits: number, level: 'most' | 'often' | null, move: { san: string, uci: string, color: Color } }} Evidence
 */

/** Idea ids, most important first: when several fire, the first ones are shown. */
export const IDEA_ORDER = [
  'gambit', 'wing-for-center', 'fianchetto-prep', 'fianchetto', 'break-prep', 'prevents', 'pin',
  'bishop-before-pawns', 'tempo', 'retreat-square', 'pawn-chain', 'castle-prep', 'space',
];
/** Ideas shown at most for one move. */
export const IDEAS_SHOWN = 2;
/** Book evidence: share of the book lines from here that play the prepared move. */
export const EVIDENCE_MOST = 0.7;
export const EVIDENCE_OFTEN = 0.4;
/** Own moves looked at for the book evidence ("…Bg7 follows within 3 moves"). */
export const EVIDENCE_MOVES = 3;

/**
 * The wording level for book evidence: 'most' (≥ 70% of the lines), 'often' (40–69%),
 * else null (the idea is stated without a book clause). No lines: null.
 * @param {{ lines: number, hits: number }} r
 */
export function evidenceLevel(r) {
  if (!r?.lines) return null;
  const share = r.hits / r.lines;
  return share >= EVIDENCE_MOST ? 'most' : share >= EVIDENCE_OFTEN ? 'often' : null;
}

const toPos = (fen) => Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
const fileOf = (s) => s & 7;
const rankOf = (s) => s >> 3;
const attackersOf = (pos, s, color) => pos.kingAttackers(s, color, pos.board.occupied);

/** SEE on `to` if the piece on `from` stood there instead (no legality check). */
function seeAfterHop(pos, from, to) {
  const p = pos.clone();
  p.board.set(to, p.board.take(from));
  return see(p, to);
}

/** The position with `color` to move (no en passant), for "what could they play here". */
function withTurn(pos, color) {
  const p = pos.clone();
  p.turn = color;
  p.epSquare = undefined;
  return p;
}

/**
 * Book lines from here at least this many, and fewer than EVIDENCE_RARE of them play the
 * prepared move: then it is no idea anyone pursues here ("Prepares c4" after Bb3 in the
 * Ruy Lopez is true by SEE and still beside the point), and it isn't stated.
 */
export const EVIDENCE_NONE_LINES = 3;
export const EVIDENCE_RARE = 0.1;

/** Book evidence for a prepared move (UCI) of `color`, from the position after its move. */
function evidence(ctx, move) {
  if (!ctx.book || !ctx.book.isBook(ctx.after)) return null;
  const r = ctx.book.followRate(ctx.after, [move.uci], EVIDENCE_MOVES);
  return { ...r, level: evidenceLevel(r), move };
}
/** The book says nobody plays it: drop the idea. */
const bookAgainst = (ev) => Boolean(ev && ev.lines >= EVIDENCE_NONE_LINES && ev.hits / ev.lines < EVIDENCE_RARE);

// ---------- detectors ----------

/** Pawn steps that prepare a fianchetto, and where the bishop goes. */
const FIANCHETTO_PREP = {
  white: { b3: { home: 'c1', to: 'b2', toward: ['e5', 'g7'] }, g3: { home: 'f1', to: 'g2', toward: ['d5', 'b7'] } },
  black: { b6: { home: 'c8', to: 'b7', toward: ['e4', 'g2'] }, g6: { home: 'f8', to: 'g7', toward: ['d4', 'b2'] } },
};

function fianchettoPrep(c) {
  if (c.role !== 'pawn' || c.mv.to - c.mv.from !== (c.mover === 'white' ? 8 : -8)) return null;
  const spec = FIANCHETTO_PREP[c.mover][makeSquare(c.mv.to)];
  if (!spec) return null;
  const b = c.after.board.get(parseSquare(spec.home));
  if (b?.role !== 'bishop' || b.color !== c.mover || c.after.board.occupied.has(parseSquare(spec.to))) return null;
  const bishop = { san: `B${spec.to}`, uci: `${spec.home}${spec.to}`, color: c.mover, from: spec.home, to: spec.to };
  const ev = evidence(c, bishop);
  if (bookAgainst(ev)) return null;
  return { id: 'fianchetto-prep', color: c.mover, pawn: { san: c.san, uci: c.uci, square: makeSquare(c.mv.to) }, bishop, toward: spec.toward, evidence: ev };
}

/** Fianchetto squares: the pawn in front, the long diagonal's step away from the corner, its central square. */
const FIANCHETTO = {
  white: { g2: { pawn: 'g3', step: 7, key: 'd5' }, b2: { pawn: 'b3', step: 9, key: 'e5' } },
  black: { g7: { pawn: 'g6', step: -9, key: 'd4' }, b7: { pawn: 'b6', step: -7, key: 'e4' } },
};

function fianchetto(c) {
  if (c.role !== 'bishop') return null;
  const to = makeSquare(c.mv.to);
  const spec = FIANCHETTO[c.mover][to];
  if (!spec) return null;
  const p = c.after.board.get(parseSquare(spec.pawn));
  if (p?.role !== 'pawn' || p.color !== c.mover) return null;
  // The first enemy unit down the diagonal (own pieces in between are looked through).
  let target = null;
  for (let s = c.mv.to + spec.step, i = 0; i < 6; s += spec.step, i++) {
    const q = c.after.board.get(s);
    if (q && q.color === c.enemy) {
      target = { square: makeSquare(s), role: q.role };
      break;
    }
  }
  return { id: 'fianchetto', color: c.mover, square: to, role: 'bishop', pawn: spec.pawn, target, key: spec.key };
}

function wingForCenter(c) {
  const f = fileOf(c.mv.from);
  const t = fileOf(c.mv.to);
  if (c.role !== 'pawn' || (f !== 2 && f !== 5) || (t !== 3 && t !== 4) || c.captured?.role !== 'pawn') return null;
  // A trade only if they can take back; a free pawn is just a pawn won.
  if (attackersOf(c.after, c.mv.to, c.enemy).isEmpty()) return null;
  const center = (color) => [...c.after.board.pieces(color, 'pawn')].filter((s) => s !== c.mv.to && (fileOf(s) === 3 || fileOf(s) === 4)).length;
  return { id: 'wing-for-center', color: c.mover, role: 'pawn', square: makeSquare(c.mv.to), mine: center(c.mover), theirs: center(c.enemy) };
}

/** Squares a pawn break lands on (either side); it must meet an enemy pawn there. */
const BREAKS = ['d4', 'd5', 'e4', 'e5', 'c4', 'c5', 'f4', 'f5', 'b4', 'b5'];
const BREAK_ORDER = ['d', 'e', 'c', 'f', 'b'];

/** One- and two-square pushes of the pawn on `s` with a free path in `pos`. */
function pushes(pos, s, color) {
  const dir = color === 'white' ? 8 : -8;
  const one = s + dir;
  if (one < 0 || one > 63 || pos.board.occupied.has(one)) return [];
  const out = [one];
  if (rankOf(s) === (color === 'white' ? 1 : 6) && !pos.board.occupied.has(one + dir)) out.push(one + dir);
  return out;
}

function breakPrep(c) {
  const found = [];
  for (const s of c.after.board.pieces(c.mover, 'pawn')) {
    if (s === c.mv.to) continue; // the pawn that just moved
    for (const to of pushes(c.after, s, c.mover)) {
      const name = makeSquare(to);
      if (!BREAKS.includes(name)) continue;
      // A break meets an enemy pawn: it attacks one there, or one attacks it.
      const theirPawns = c.after.board.pieces(c.enemy, 'pawn');
      if (pawnAttacks(c.mover, to).intersect(theirPawns).isEmpty() && pawnAttacks(c.enemy, to).intersect(theirPawns).isEmpty()) continue;
      if (seeAfterHop(c.after, s, to) > 0) continue; // still loses the pawn
      const was = c.before.board.get(s);
      const before = was?.role === 'pawn' && was.color === c.mover && pushes(c.before, s, c.mover).includes(to) && seeAfterHop(c.before, s, to) <= 0;
      if (before) continue; // it was already safe: nothing prepared
      found.push({ from: makeSquare(s), to: name });
    }
  }
  found.sort((a, b) => BREAK_ORDER.indexOf(a.to[0]) - BREAK_ORDER.indexOf(b.to[0]));
  for (const b of found) {
    const push = { san: b.to, uci: `${b.from}${b.to}`, color: c.mover, from: b.from, square: b.to };
    const ev = evidence(c, push);
    if (!bookAgainst(ev)) return { id: 'break-prep', color: c.mover, push, evidence: ev };
  }
  return null;
}

/**
 * Enemy moves that were good before this move and now lose the piece by SEE or are no
 * longer legal: a bishop check, a bishop pin on a knight, a knight jump that attacks a
 * unit. Captures are left out (another story).
 */
function prevents(c) {
  // After a check every other move is illegal: nothing to say about what it stops.
  if (c.after.isCheck()) return null;
  // Only moves the opponent was really considering count.
  const real = candidateMoves(c);
  if (!real.size) return null;
  const bt = withTurn(c.before, c.enemy);
  const out = [];
  const seen = new Set();
  const ownKing = c.before.board.kingOf(c.mover);
  const pinTargets = c.before.board[c.mover].intersect(c.before.board.king.union(c.before.board.queen));
  for (const from of c.before.board[c.enemy].intersect(c.before.board.bishop.union(c.before.board.knight))) {
    if (from === c.mv.to) continue; // the player just took it
    const piece = c.before.board.get(from);
    for (const to of bt.dests(from)) {
      if (c.before.board.occupied.has(to)) continue;
      const occ = c.before.board.occupied.without(from).with(to);
      let kind = null;
      if (piece.role === 'bishop') {
        const reach = bishopAttacks(to, occ);
        if (ownKing !== undefined && reach.has(ownKing)) kind = 'check';
        else {
          for (const k of reach.intersect(c.before.board.pieces(c.mover, 'knight'))) {
            const behind = bishopAttacks(to, occ.without(k)).intersect(pinTargets);
            if ([...behind].some((t) => between(to, t).has(k))) kind = 'pin';
          }
        }
      } else {
        const fresh = knightAttacks(to).diff(knightAttacks(from)).intersect(c.before.board[c.mover]);
        if (!fresh.isEmpty()) kind = 'attack';
      }
      if (!kind) continue;
      if (!real.has(`${makeSquare(from)}${makeSquare(to)}`)) continue;
      // A unit put on the square changes the move into a capture: another story.
      if (c.after.board.occupied.has(to)) continue;
      if (seeAfterHop(bt, from, to) > 0) continue; // it wasn't good before either
      const stillLegal = c.after.board.get(from)?.role === piece.role && c.after.dests(from).has(to);
      if (stillLegal && seeAfterHop(c.after, from, to) <= 0) continue;
      const letter = piece.role === 'bishop' ? 'B' : 'N';
      const san = `${letter}${makeSquare(to)}${kind === 'check' ? '+' : ''}`;
      if (seen.has(san)) continue;
      seen.add(san);
      out.push({ san, uci: `${makeSquare(from)}${makeSquare(to)}`, color: c.enemy, kind, role: piece.role, square: makeSquare(to) });
    }
  }
  if (!out.length) return null;
  const rank = { check: 0, pin: 1, attack: 2 };
  out.sort((a, b) => rank[a.kind] - rank[b.kind]);
  return { id: 'prevents', color: c.mover, moves: out.slice(0, 2) };
}

/**
 * The opponent's real candidate moves before the move (UCI): their next two moves in the
 * named book lines through the position, and their moves in the analyst's top 3 lines
 * (first four plies).
 */
function candidateMoves(c) {
  const out = new Set();
  if (c.book) {
    for (const { index, ply } of c.book.linesThrough(c.before)) {
      const ucis = c.book.line(index).uci;
      for (const k of [ply + 1, ply + 3]) if (ucis[k]) out.add(ucis[k]);
    }
  }
  for (const n of [1, 2, 3]) {
    const pv = c.lines?.[n]?.pv ?? [];
    for (const k of [1, 3]) if (pv[k]) out.add(pv[k]);
  }
  return out;
}

/** The moved bishop, rook or queen now pins an enemy piece to its king or to a more valuable piece. */
function pin(c) {
  if (!['bishop', 'rook', 'queen'].includes(c.role)) return null;
  const at = c.mv.to;
  const piece = { color: c.mover, role: c.role };
  const occ = c.after.board.occupied;
  // Pieces only: a pawn "pinned" to a knight says nothing.
  for (const p of pieceAttacks(piece, at, occ).intersect(c.after.board[c.enemy]).diff(c.after.board.king).diff(c.after.board.pawn)) {
    const pr = c.after.board.getRole(p);
    const behind = pieceAttacks(piece, at, occ.without(p)).intersect(c.after.board[c.enemy]);
    for (const t of behind) {
      if (t === p || !between(at, t).has(p)) continue;
      const tr = c.after.board.getRole(t);
      if (tr !== 'king' && VALUES[tr] <= VALUES[pr]) continue;
      return { id: 'pin', color: c.mover, pinned: { square: makeSquare(p), role: pr }, to: { square: makeSquare(t), role: tr } };
    }
  }
  return null;
}

const QUEEN_BISHOP = { white: 'c1', black: 'c8' };
const E_PAWN = { white: { home: 'e2', step: 'e3' }, black: { home: 'e7', step: 'e6' } };

function bishopBeforePawns(c) {
  if (c.role !== 'bishop' || makeSquare(c.mv.from) !== QUEEN_BISHOP[c.mover]) return null;
  const e = E_PAWN[c.mover];
  const p = c.after.board.get(parseSquare(e.home));
  if (p?.role !== 'pawn' || p.color !== c.mover) return null;
  const pawn = { san: e.step, uci: `${e.home}${e.step}`, color: c.mover };
  const ev = evidence(c, pawn);
  // Only when the book usually goes on with e3 (…e6): then the bishop really is out first.
  if (!ev?.level) return null;
  return { id: 'bishop-before-pawns', color: c.mover, role: 'bishop', pawnRole: 'pawn', pawn, evidence: ev };
}

function tempo(c) {
  if (!c.f.development.developed) return null;
  const at = makeSquare(c.mv.to);
  if (c.f.move.check) return { id: 'tempo', color: c.mover, check: true, square: at };
  const a = c.f.attacks.find((x) => x.real && x.role !== 'king' && x.by.includes(at) && !x.discovered);
  return a ? { id: 'tempo', color: c.mover, check: false, square: at, target: { square: a.square, role: a.role } } : null;
}

const RETREAT_PAWN = { white: { a2: 'a3', h2: 'h3' }, black: { a7: 'a6', h7: 'h6' } };
const BISHOP_HOMES = ['c1', 'f1', 'c8', 'f8'];

function retreatSquare(c) {
  if (c.role !== 'pawn' || RETREAT_PAWN[c.mover][makeSquare(c.mv.from)] !== makeSquare(c.mv.to)) return null;
  const v = c.mv.from;
  for (const b of c.after.board.pieces(c.mover, 'bishop')) {
    if (BISHOP_HOMES.includes(makeSquare(b))) continue;
    if (bishopAttacks(b, c.after.board.occupied).has(v)) return { id: 'retreat-square', color: c.mover, role: 'bishop', bishop: makeSquare(b), square: makeSquare(v) };
  }
  return null;
}

/** A pawn triangle (two pawns supporting one in the d/e files) or a diagonal chain of 3+ through the center. */
function pawnChain(c) {
  if (c.role !== 'pawn') return null;
  const pawns = c.after.board.pieces(c.mover, 'pawn');
  const supports = (a, b) => pawnAttacks(c.mover, a).has(b);
  const fwd = c.mover === 'white' ? 8 : -8;
  // A triangle first (two pawns backing one), then a diagonal chain.
  for (const h of pawns) {
    if (fileOf(h) !== 3 && fileOf(h) !== 4) continue;
    const backers = [...pawns].filter((q) => supports(q, h));
    if (backers.length < 2 || !(h === c.mv.to || backers.includes(c.mv.to))) continue;
    const sqs = [backers[0], h, backers[1]].sort((a, b) => fileOf(a) - fileOf(b)).map(makeSquare);
    return { id: 'pawn-chain', color: c.mover, role: 'pawn', shape: 'triangle', squares: sqs, head: makeSquare(h) };
  }
  // Diagonal chains: from a pawn nothing supports in that direction, follow the support.
  for (const df of [-1, 1]) {
    for (const s of pawns) {
      const prev = s - fwd - df;
      if (fileOf(s) - df >= 0 && fileOf(s) - df <= 7 && pawns.has(prev) && supports(prev, s)) continue;
      const chain = [s];
      let cur = s;
      while (fileOf(cur) + df >= 0 && fileOf(cur) + df <= 7 && pawns.has(cur + fwd + df) && supports(cur, cur + fwd + df)) {
        cur = cur + fwd + df;
        chain.push(cur);
      }
      if (chain.length >= 3 && chain.includes(c.mv.to) && chain.some((x) => fileOf(x) === 3 || fileOf(x) === 4)) {
        const sqs = chain.map(makeSquare);
        return { id: 'pawn-chain', color: c.mover, role: 'pawn', shape: 'chain', squares: sqs, head: sqs.at(-1) };
      }
    }
  }
  return null;
}

function castlePrep(c) {
  const x = c.f.effects?.list.find((e) => e.kind === 'castle');
  return x ? { id: 'castle-prep', color: c.mover, side: x.side } : null;
}

function space(c) {
  if (c.role !== 'pawn' || rankOf(c.mv.to) !== (c.mover === 'white' ? 4 : 3)) return null;
  if (attackersOf(c.after, c.mv.to, c.mover).isEmpty() || see(c.after, c.mv.to) > 0) return null;
  const f = fileOf(c.mv.to);
  return { id: 'space', color: c.mover, square: makeSquare(c.mv.to), wing: f <= 2 ? 'queenside' : f >= 5 ? 'kingside' : 'center' };
}

function gambit(c) {
  const e = c.f.engine;
  if (!e || !c.f.opening?.inBook || !['best', 'good'].includes(e.classification)) return null;
  let role = null;
  if (c.f.move.capture?.kind === 'losing' || (c.role !== 'king' && c.f.escape.enPriseAfter)) role = c.f.move.promotion ?? c.role;
  else role = c.f.hanging.find((h) => h.status === 'new')?.role ?? null;
  return role ? { id: 'gambit', color: c.mover, role, classification: e.classification } : null;
}

const DETECTORS = [gambit, wingForCenter, fianchettoPrep, fianchetto, breakPrep, prevents, pin, bishopBeforePawns, tempo, retreatSquare, pawnChain, castlePrep, space];

/**
 * The opening ideas of a move, most important first (IDEA_ORDER).
 * @param {string} fenBefore
 * @param {string} uci
 * @param {{ book?: import('./openings.js').Book | null, facts?: ReturnType<typeof moveFacts> | null }} [o]
 *   `facts`: the move's fact sheet (for the engine verdict, attacks, castling); computed
 *   statically when missing.
 */
export function moveIdeas(fenBefore, uci, { book = null, facts = null, lines = null } = {}) {
  const before = toPos(fenBefore);
  const m = toLegalMove(before, uci);
  const mover = before.turn;
  const piece = before.board.get(m.from);
  const after = before.clone();
  after.play(m);
  let captured = before.board.get(m.to);
  if (!captured && piece.role === 'pawn' && m.to === before.epSquare) captured = { role: 'pawn', color: opposite(mover) };
  if (captured?.color === mover) captured = undefined; // castling
  const c = {
    before, after, mv: m, mover, enemy: opposite(mover), role: piece.role, captured,
    uci: makeUci(m), san: makeSan(before, m), book, lines,
    f: facts ?? moveFacts(fenBefore, uci),
  };
  const out = [];
  for (const d of DETECTORS) {
    const x = d(c);
    if (x) out.push(x);
  }
  return out.sort((a, b) => IDEA_ORDER.indexOf(a.id) - IDEA_ORDER.indexOf(b.id));
}

// ---------- texts ----------

const countOf = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const article = (role) => (role === 'queen' ? 'the queen' : `a ${role}`);
const at = (s, side) => sq(s, { at: 'after', side });
const move = (m) => mv(m.san, m.color, m.uci);
const listOf = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** The book clause of a "prepares X" idea, or ''. */
function evidenceText(ev) {
  if (ev?.level === 'most') return ` In most book lines from here, ${move(ev.move)} follows.`;
  if (ev?.level === 'often') return ` Often followed by ${move(ev.move)}.`;
  return '';
}

/**
 * One idea as a sentence (marked: squares and moves are tokens). `reader`: the player's
 * colour, so an opponent's idea says "their bishop" and "you have to".
 * @param {any} x
 * @param {Color} reader
 */
export function ideaText(x, reader) {
  const own = x.color === reader;
  const your = own ? 'your' : 'their';
  const other = own ? 'they have' : 'you have';
  switch (x.id) {
    case 'gambit':
      return `A gambit: gives ${article(x.role)}, and Stockfish rates it as sound.`;
    case 'wing-for-center':
      return `Trades a wing pawn for a center pawn: ${own ? 'you' : 'they'} keep ${countOf(x.mine, 'center pawn')} to ${own ? 'their' : 'your'} ${x.theirs}.`;
    case 'fianchetto-prep':
      return `${move({ ...x.pawn, color: x.color })} prepares ${move(x.bishop)}: a fianchetto on the long diagonal toward ${at(x.toward[0], x.color)} and ${at(x.toward[1], x.color)}.${evidenceText(x.evidence)}`;
    case 'fianchetto':
      return `The bishop on ${at(x.square)} now controls the long diagonal, aiming at ${x.target ? `the ${x.target.role} on ${at(x.target.square)}` : at(x.key, x.color)}.`;
    case 'break-prep':
      return `Prepares ${move(x.push)}: it would now be defended enough.${evidenceText(x.evidence)}`;
    case 'prevents':
      return `Stops ${listOf(x.moves.map(move))}.`;
    case 'pin':
      return `Pins the ${x.pinned.role} on ${at(x.pinned.square)} to the ${x.to.role === 'king' ? 'king' : `${x.to.role} on ${at(x.to.square)}`}.`;
    case 'bishop-before-pawns':
      return `Develops the bishop before ${move(x.pawn)}, so it won’t be shut in behind ${your} pawns.`;
    case 'tempo':
      return x.check
        ? `Develops with check, so ${other} to answer it.`
        : `Develops with gain of time: ${other} to deal with the attack on ${at(x.target.square)}.`;
    case 'retreat-square':
      return `Gives ${your} bishop on ${at(x.bishop)} a retreat on ${at(x.square, x.color)}.`;
    case 'pawn-chain':
      return `Forms a pawn ${x.shape} ${x.squares.map((s) => at(s)).join('–')} that supports ${at(x.head)}.`;
    case 'castle-prep':
      return `Clears the way to castle ${x.side}.`;
    case 'space':
      return `Gains space ${x.wing === 'center' ? 'in the center' : `on the ${x.wing}`}.`;
  }
  return null;
}

/**
 * The top ideas of a move as sentences (marked), at most `n`.
 * @param {any[]} ideas  from moveIdeas
 * @param {Color} reader
 * @param {number} [n]
 * @returns {string[]}
 */
export function ideaTexts(ideas, reader, n = IDEAS_SHOWN) {
  return (ideas ?? []).slice(0, n).map((x) => ideaText(x, reader)).filter(Boolean);
}

/**
 * Words a guide note uses when it already explains an idea, so the card doesn't say it
 * twice. A rough match on the note's text, by idea.
 */
export const NOTE_COVERS = {
  gambit: /gambit|gives a pawn|sacrific/i,
  'wing-for-center': /center pawn|wing pawn|key trade/i,
  'fianchetto-prep': /fianchetto|long diagonal/i,
  fianchetto: /fianchetto|long diagonal/i,
  'break-prep': /prepares|break/i,
  prevents: /\bstops\b|takes [a-h][1-8] (away )?from|\bprevents?\b|can['’]t/i,
  pin: /\bpins?\b|pressures? the knight/i,
  'bishop-before-pawns': /before e3|before …e6|shut in|blocks it in/i,
  tempo: /with (an )?attack|with check|gain of time|attacks [a-h][1-8]/i,
  'retreat-square': /retreat/i,
  'pawn-chain': /triangle|chain|supports? d4|supports? d5/i,
  'castle-prep': /castl/i,
  space: /space/i,
};

/** The ideas a guide note doesn't already cover. */
export const uncovered = (ideas, note) => (note ? ideas.filter((x) => !NOTE_COVERS[x.id]?.test(note)) : ideas);
