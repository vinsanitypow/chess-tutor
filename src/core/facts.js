// The fact extractor: everything the tutor may say about a move, computed from the
// position (chessops attack sets) and the analyst's output. Pure: runs in Node.
//
// Static facts *propose* (en prise, hanging, missed win). Material claims are only
// marked `confirmed` when the engine's principal variation agrees.
import { Chess } from 'chessops/chess';
import { parseFen, makeFen } from 'chessops/fen';
import { SquareSet } from 'chessops/squareSet';
import { attacks as pieceAttacks } from 'chessops/attacks';
import { makeSan } from 'chessops/san';
import { makeSquare, makeUci, opposite, parseSquare, squareFile, kingCastlesTo, rookCastlesTo } from 'chessops/util';
import { toLegalMove, MINOR_START } from './game.js';
import { see } from './see.js';
import { SHOW_PLIES } from './line.js';

export { see };
import { bestScore, moveRank, scoreWinPct, winLoss, classify, terminalScore, LOSS_INACCURACY } from './assess.js';

/**
 * @typedef {'white' | 'black'} Color
 * @typedef {'pawn' | 'knight' | 'bishop' | 'rook' | 'queen' | 'king'} Role
 * @typedef {{ square: string, role: Role }} PieceRef
 * @typedef {import('./uci.js').InfoLine} InfoLine
 * @typedef {{ before?: Record<number, InfoLine> | null, after?: Record<number, InfoLine> | null }} Analysis
 *   Analyst lines keyed by multipv, scores relative to the side to move (as the engine sends them).
 * @typedef {{ vacated?: { white: string[], black: string[] } }} FactOptions
 *   `vacated`: minor-piece starting squares each side has ever left before this move
 *   (core/game.js tracks it). Without it, development is judged from the board alone.
 */

/** Piece values. The king is infinite for threat logic. */
export const VALUES = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: Infinity };

/** Plies of a PV used to confirm material claims and to show a refutation. */
export const PV_PLIES = 4;


const SIDE_NAME = { h: 'kingside', a: 'queenside' };

// ---------- position helpers ----------

/** @param {string | Chess} p */
function toPos(p) {
  if (typeof p !== 'string') return p.clone();
  return Chess.fromSetup(parseFen(p).unwrap()).unwrap();
}

/** @param {string | number} sq */
const sqNum = (sq) => (typeof sq === 'number' ? sq : parseSquare(sq));

/** Pieces of `color` attacking `square`. */
const attackersOf = (pos, square, color) => pos.kingAttackers(square, color, pos.board.occupied);

const names = (set) => [...set].map(makeSquare);

/**
 * En-prise test by static exchange evaluation: the opponent nets material by
 * starting a capture sequence on `square` (see core/see.js). Ignores pins, so it
 * is only a candidate. Kings are never "en prise" (an attacked king is check).
 * @param {string | Chess} posOrFen
 * @param {string | number} square
 */
export function enPrise(posOrFen, square) {
  const pos = typeof posOrFen === 'string' ? toPos(posOrFen) : posOrFen;
  const sq = sqNum(square);
  const piece = pos.board.get(sq);
  if (!piece || piece.role === 'king') return false;
  return see(pos, sq) > 0;
}

/** Squares of `color`'s pieces except the king. */
const nonKing = (pos, color) => pos.board[color].diff(pos.board.king);

function developedCount(pos, color) {
  let n = 0;
  for (const role of /** @type {const} */ (['knight', 'bishop'])) {
    for (const sq of pos.board.pieces(color, role)) {
      if (!MINOR_START[color][role].includes(makeSquare(sq))) n++;
    }
  }
  return n;
}

/**
 * The first undeveloped bishop of `mover` that had no legal move before and has
 * one after (as if `mover` were to move again).
 * @param {Chess} before
 * @param {Chess} after
 * @param {Color} mover
 * @param {string[] | undefined} vacated
 */
function freedBishop(before, after, mover, vacated) {
  const again = after.clone();
  again.turn = mover;
  again.epSquare = undefined;
  for (const sq of before.board.pieces(mover, 'bishop')) {
    const name = makeSquare(sq);
    if (!MINOR_START[mover].bishop.includes(name) || vacated?.includes(name)) continue;
    if (before.dests(sq).isEmpty() && !again.dests(sq).isEmpty()) return { square: name, role: 'bishop' };
  }
  return null;
}

/**
 * Mate-in-N for `pov` in a White-POV score (N in `pov`'s moves; 0 = already mated
 * the opponent), or null if `pov` has no forced mate.
 * @param {import('./assess.js').WhiteScore} score
 * @param {Color} pov
 */
export function mateFor(score, pov) {
  if (!score) return null;
  if (score.terminal === 'checkmate') return score.winner === pov ? 0 : null;
  if (!('mate' in score) || score.mate === 0) return null;
  return score.mate > 0 === (pov === 'white') ? Math.abs(score.mate) : null;
}

/**
 * Play a principal variation (up to `plies` moves) and record SAN, captures and
 * net material for `pov`. `track` lists squares whose pieces are followed through
 * the line, so we can tell whether a particular piece gets captured.
 * @param {Chess} pos  position the PV starts from (not modified)
 * @param {string[]} pv
 * @param {Color} pov
 * @param {number[]} [track]
 */
export function playLine(pos, pv, pov, plies = PV_PLIES, track = []) {
  const p = pos.clone();
  const where = new Map(track.map((sq) => [sq, sq])); // original square -> current square
  const line = { uci: [], san: [], captures: [], material: 0, hits: new Map() };
  for (const uci of pv.slice(0, plies)) {
    let move;
    try {
      move = toLegalMove(p, uci);
    } catch {
      break; // stale or illegal PV move: stop here
    }
    const color = p.turn;
    const piece = p.board.get(move.from);
    let capSq = move.to;
    let captured = p.board.get(move.to);
    if (piece.role === 'pawn' && !captured && move.to === p.epSquare) {
      capSq = move.to + (color === 'white' ? -8 : 8);
      captured = p.board.get(capSq);
    }
    if (captured && captured.color === color) captured = undefined; // castling notation
    const san = makeSan(p, move);
    const sign = color === pov ? 1 : -1;
    if (captured) {
      line.captures.push({ color, role: captured.role, square: makeSquare(capSq), san, ply: line.san.length });
      line.material += sign * VALUES[captured.role];
      for (const [orig, cur] of where) {
        if (cur === capSq) {
          line.hits.set(orig, { by: color, san, uci: makeUci(move), ply: line.san.length });
          where.delete(orig);
        }
      }
    }
    if (move.promotion) line.material += sign * (VALUES[move.promotion] - VALUES.pawn);
    for (const [orig, cur] of where) if (cur === move.from) where.set(orig, move.to);
    line.uci.push(makeUci(move));
    line.san.push(san);
    p.play(move);
  }
  return line;
}

// ---------- opening-phase facts (center, castling preparation) ----------

/** The four central squares, and the ring around them (c3–f3–f6–c6). */
export const CENTER = ['d4', 'd5', 'e4', 'e5'];
export const CENTER_RING = ['c3', 'd3', 'e3', 'f3', 'c4', 'f4', 'c5', 'f5', 'c6', 'd6', 'e6', 'f6'];

/**
 * Center control: squares where the mover's attacker count went up, and whether the
 * moved piece now stands on a central square without being en prise.
 * @param {Chess} before
 * @param {Chess} after
 * @param {Color} mover
 * @param {import('chessops/types').NormalMove} mv
 */
function centerFacts(before, after, mover, mv) {
  const gained = (squares) =>
    squares.filter((s) => attackersOf(after, parseSquare(s), mover).size() > attackersOf(before, parseSquare(s), mover).size());
  const to = makeSquare(mv.to);
  const onCenter = CENTER.includes(to) && after.board.get(mv.to)?.color === mover;
  return {
    gained: gained(CENTER),
    ring: gained(CENTER_RING),
    occupies: onCenter && !enPrise(after, mv.to) ? to : null,
  };
}

/**
 * Castling preparation: for each side where the mover can still castle, whether the
 * move emptied a square between king and rook, and which squares still block.
 * @param {Chess} before
 * @param {Chess} after
 * @param {Color} mover
 * @param {import('chessops/types').NormalMove} mv
 * @param {Role} role  the moved piece
 * @param {object | null} castle
 */
function castlePrepFacts(before, after, mover, mv, role, castle) {
  const sides = [];
  let rights = false;
  for (const side of /** @type {const} */ (['h', 'a'])) {
    if (before.castles.rook[mover][side] === undefined) continue;
    rights = true;
    const path = before.castles.path[mover][side];
    if (!path.has(mv.from) || after.castles.rook[mover][side] === undefined) continue;
    const remaining = names(path.intersect(after.board.occupied));
    sides.push({ side: SIDE_NAME[side], from: makeSquare(mv.from), role, remaining });
  }
  // Clearing a side completely beats clearing part of one.
  sides.sort((a, b) => a.remaining.length - b.remaining.length);
  return { castled: Boolean(castle), side: castle?.side ?? null, rights, cleared: sides };
}

// ---------- effects: what the moved piece does from its new square ----------

/** Effect kinds, most important first (the order tag lines and "Better was" use). */
export const EFFECT_ORDER = ['defends-threatened', 'stops-break', 'guards', 'attacks', 'defends', 'center', 'castle', 'opens'];

/** SEE on `to` after a hypothetical move of the piece on `from` to `to` (no legality check). */
function seeAfterHop(pos, from, to) {
  const p = pos.clone();
  const piece = p.board.take(from);
  p.board.set(to, piece);
  return see(p, to);
}

/**
 * What the move changes for the moved piece (for castling: the rook), as facts the
 * tag lines can report instead of restating the move. Only what changed because of
 * this move counts. Sorted by EFFECT_ORDER.
 * - defends: an own unit the piece now defends and didn't before: `threatened` when
 *   the unit was attacked or en prise by SEE before the move, else only a unit that
 *   had no defender and stands past the player's second rank;
 * - stops-break: an enemy pawn break (a push of one or two squares, path free now, to
 *   a central square or one where the pawn would hit a player's pawn) where SEE would
 *   now lose the pawn, and didn't before the move;
 * - guards: an empty square an enemy knight or bishop could jump to and hit an own
 *   unit from, which this piece now covers so that the jump would lose it by SEE;
 * - attacks: a new attack by this piece (existing attack facts, kings left out);
 * - center: central squares (d4 d5 e4 e5) the piece newly covers, empty ones only;
 * - castle: the move cleared the last square between king and rook on a side;
 * - opens: another own bishop, rook or queen sees at least 2 more squares through
 *   the square the piece left.
 * @param {Chess} before
 * @param {Chess} after
 * @param {Color} mover
 * @param {import('chessops/types').NormalMove} mv
 * @param {object | null} castle
 * @param {any[]} attackList  the move's attack facts
 * @param {ReturnType<typeof castlePrepFacts>} castlePrep
 */
function effectFacts(before, after, mover, mv, castle, attackList, castlePrep) {
  const enemy = opposite(mover);
  const at = castle ? parseSquare(castle.rookTo) : mv.to;
  const from = castle ? parseSquare(castle.rookFrom) : mv.from;
  const roleBefore = castle ? 'rook' : before.board.getRole(mv.from);
  const role = castle ? 'rook' : (mv.promotion ?? roleBefore);
  const reachAfter = pieceAttacks({ color: mover, role }, at, after.board.occupied);
  const reachBefore = pieceAttacks({ color: mover, role: roleBefore }, from, before.board.occupied);
  const fresh = reachAfter.diff(reachBefore);
  const list = [];
  const atName = makeSquare(at);

  // defends
  for (const sq of fresh.intersect(after.board[mover]).diff(after.board.king)) {
    if (sq === at) continue;
    const threatened = enPrise(before, sq) || !attackersOf(before, sq, enemy).isEmpty();
    // A plain new defender only matters for a unit that had none and stands out in
    // the open (past the player's second rank): not for the queen on d1 or a2.
    const rank = sq >> 3;
    const advanced = mover === 'white' ? rank >= 2 : rank <= 5;
    if (!threatened && (!advanced || !attackersOf(before, sq, mover).isEmpty())) continue;
    list.push({ kind: threatened ? 'defends-threatened' : 'defends', square: makeSquare(sq), role: after.board.getRole(sq), threatened });
  }

  // stops a pawn break
  if (role !== 'king') {
    const dir = enemy === 'white' ? 8 : -8;
    const startRank = enemy === 'white' ? 1 : 6;
    for (const psq of after.board.pieces(enemy, 'pawn')) {
      const one = psq + dir;
      if (one < 0 || one > 63 || after.board.occupied.has(one)) continue;
      const pushes = [one];
      if (psq >> 3 === startRank && !after.board.occupied.has(one + dir)) pushes.push(one + dir);
      for (const to of pushes) {
        if (to >> 3 === 0 || to >> 3 === 7) continue; // promotions: another story
        if (!fresh.has(to)) continue; // this piece must be part of why the push now fails
        // A break: the pawn lands in the center or would hit one of the player's pawns.
        const hits = pieceAttacks({ color: enemy, role: 'pawn' }, to, after.board.occupied).intersect(after.board.pieces(mover, 'pawn'));
        if (!CENTER.includes(makeSquare(to)) && hits.isEmpty()) continue;
        if (seeAfterHop(after, psq, to) <= 0 || seeAfterHop(before, psq, to) > 0) continue;
        const p = after.clone();
        p.board.set(to, p.board.take(psq));
        const sq = makeSquare(to);
        list.push({
          kind: 'stops-break', square: sq, san: sq, color: enemy, role: 'pawn',
          attackers: attackersOf(p, to, mover).size(), defenders: attackersOf(p, to, enemy).size(),
          // The same attackers by square (the board cue shows them as arrows).
          attackedBy: names(attackersOf(p, to, mover)), defendedBy: names(attackersOf(p, to, enemy)),
          from: makeSquare(psq),
        });
      }
    }
  }

  // guards an entry square
  for (const esq of after.board[enemy].intersect(after.board.knight.union(after.board.bishop))) {
    const ep = after.board.get(esq);
    const hitsNow = pieceAttacks(ep, esq, after.board.occupied);
    for (const s of pieceAttacks(ep, esq, after.board.occupied)) {
      if (s === from || after.board.occupied.has(s) || !fresh.has(s)) continue;
      const occ = after.board.occupied.without(esq).with(s);
      const targets = [...pieceAttacks(ep, s, occ).intersect(after.board[mover]).diff(after.board.king).diff(hitsNow)];
      if (!targets.length) continue;
      if (seeAfterHop(after, esq, s) <= 0 || seeAfterHop(before, esq, s) > 0) continue;
      const t = targets.sort((a, b) => VALUES[after.board.getRole(b)] - VALUES[after.board.getRole(a)])[0];
      list.push({
        kind: 'guards', square: makeSquare(s),
        piece: { square: makeSquare(esq), role: ep.role },
        target: { square: makeSquare(t), role: after.board.getRole(t) },
      });
    }
  }

  // attacks (this piece's own, not discovered ones)
  for (const a of attackList) {
    if (a.role === 'king' || !a.by.includes(atName)) continue;
    list.push({ kind: 'attacks', square: a.square, role: a.role, real: a.real });
  }

  // center
  const center = CENTER.filter((s) => fresh.has(parseSquare(s)) && !after.board.occupied.has(parseSquare(s)));
  if (center.length) list.push({ kind: 'center', squares: center });

  // castling preparation
  const cl = castlePrep.cleared[0];
  if (!castle && cl && !cl.remaining.length) list.push({ kind: 'castle', side: cl.side });

  // opens a line for another piece
  if (!castle) {
    const sliders = after.board[mover].intersect(after.board.bishopsAndQueens().union(after.board.rooksAndQueens()));
    const opened = [];
    for (const sq of sliders) {
      if (sq === at) continue;
      const p = after.board.get(sq);
      const b = pieceAttacks(p, sq, before.board.occupied);
      if (!b.has(from)) continue;
      const gained = pieceAttacks(p, sq, after.board.occupied).diff(b);
      if (gained.size() < 2) continue;
      const line = squareFile(sq) === squareFile(from) ? 'file' : sq >> 3 === from >> 3 ? 'rank' : 'diagonal';
      opened.push({ kind: 'opens', square: makeSquare(sq), role: p.role, line, file: makeSquare(from)[0] });
    }
    opened.sort((a, b) => VALUES[a.role] - VALUES[b.role]);
    list.push(...opened);
  }

  list.sort((a, b) => EFFECT_ORDER.indexOf(a.kind) - EFFECT_ORDER.indexOf(b.kind));
  return { square: atName, role, list };
}

// ---------- the fact sheet ----------

/**
 * Static facts for one move (no engine).
 * @param {Chess} before
 * @param {string} uciMove
 */
function staticFacts(before, uciMove, opts = {}) {
  const mover = before.turn;
  const enemy = opposite(mover);
  const mv = toLegalMove(before, uciMove);
  const piece = before.board.get(mv.from);
  const uci = makeUci(mv);
  const san = makeSan(before, mv);
  const after = before.clone();
  after.play(mv);
  const roleAfter = mv.promotion ?? piece.role;

  // --- castling ---
  let castle = null;
  if (piece.role === 'king' && Math.abs(mv.to - mv.from) === 2) {
    const side = mv.to > mv.from ? 'h' : 'a';
    castle = {
      side: SIDE_NAME[side],
      rookFrom: makeSquare(before.castles.rook[mover][side]),
      rookTo: makeSquare(rookCastlesTo(mover, side)),
      kingTo: makeSquare(kingCastlesTo(mover, side)),
      role: 'rook',
    };
  }
  const rookTo = castle ? parseSquare(castle.rookTo) : undefined;
  const rookFrom = castle ? parseSquare(castle.rookFrom) : undefined;
  /** Where a piece now on `sq` stood before the move. */
  const origin = (sq) => (sq === mv.to ? mv.from : sq === rookTo ? rookFrom : sq);

  // --- capture ---
  let capSq = mv.to;
  let target = before.board.get(mv.to);
  if (piece.role === 'pawn' && !target && mv.to === before.epSquare) {
    capSq = mv.to + (mover === 'white' ? -8 : 8);
    target = before.board.get(capSq);
  }
  let capture = null;
  if (target && target.color === enemy) {
    const capVal = VALUES[target.role];
    const attacked = !attackersOf(after, mv.to, enemy).isEmpty();
    // Net of the exchange for the mover, by SEE: what we took minus what the
    // opponent nets by recapturing (they won't recapture at a loss).
    const net = capVal - Math.max(0, see(after, mv.to));
    const kind = net > 0 ? 'winning' : net === 0 ? 'even' : 'losing';
    capture = { role: target.role, square: makeSquare(capSq), value: capVal, kind, net, free: !attacked };
  }

  // --- offered trade (pieces only): the moved piece stands where an equal-value
  // enemy piece attacks it, and the exchange there is even by SEE ---
  let tradeOffer = null;
  /** A pawn move into an even pawn exchange option: pawn tension, not an offer. */
  let pawnTension = null;
  if (!capture && piece.role !== 'king' && !castle) {
    const theirs = [...attackersOf(after, mv.to, enemy)].find((s) => VALUES[after.board.getRole(s)] === VALUES[roleAfter]);
    if (theirs !== undefined && see(after, mv.to) === 0) {
      const offer = { role: roleAfter, square: makeSquare(mv.to), theirRole: after.board.getRole(theirs), theirSquare: makeSquare(theirs) };
      if (roleAfter === 'pawn') pawnTension = { square: offer.square, theirSquare: offer.theirSquare, role: 'pawn' };
      else tradeOffer = offer;
    }
  }

  // --- move ---
  const move = {
    color: mover,
    role: piece.role,
    from: makeSquare(mv.from),
    to: makeSquare(mv.to),
    uci,
    san,
    capture,
    promotion: mv.promotion ?? null,
    castle,
    check: after.isCheck(),
    mate: after.isCheckmate(),
    openFile:
      piece.role === 'rook' && !castle
        ? after.board.pawn.intersect(SquareSet.fromFile(squareFile(mv.to))).isEmpty()
        : false,
  };

  // --- development ---
  // With the game's history, a piece counts as developed the first time it leaves
  // its starting square only: going back and out again doesn't count twice.
  const minors = MINOR_START[mover][piece.role];
  const vacated = opts.vacated?.[mover];
  const leavesStart = Boolean(minors && minors.includes(move.from));
  const developed = leavesStart && !(vacated && vacated.includes(move.from));
  const devBefore = vacated ? vacated.length : developedCount(before, mover);
  const development = {
    developed,
    roles: ['knight', 'bishop'], // the pieces that count as developing
    before: devBefore,
    after: vacated ? devBefore + (developed ? 1 : 0) : developedCount(after, mover),
    // A pawn move that frees a bishop still on its starting square (0 legal moves → ≥ 1).
    opensBishop: piece.role === 'pawn' ? freedBishop(before, after, mover, vacated) : null,
  };

  // --- king ---
  const rightsLost = [];
  for (const side of /** @type {const} */ (['h', 'a'])) {
    if (before.castles.rook[mover][side] !== undefined && after.castles.rook[mover][side] === undefined) {
      rightsLost.push(SIDE_NAME[side]);
    }
  }
  const king = {
    role: 'king',
    square: makeSquare(after.board.kingOf(mover)),
    castled: Boolean(castle),
    kingMoved: piece.role === 'king' && !castle,
    wasInCheck: before.isCheck(),
    rightsLost,
  };

  // --- attacks on enemy pieces ---
  const attacks = [];
  for (const sq of after.board[enemy]) {
    const attAfter = attackersOf(after, sq, mover);
    if (attAfter.isEmpty()) continue;
    const role = after.board.getRole(sq);
    const isKing = role === 'king';
    const attBefore = attackersOf(before, sq, mover);
    const realAfter = isKing || enPrise(after, sq);
    const realBefore = !isKing && enPrise(before, sq);
    if (!attBefore.isEmpty() && (realBefore || !realAfter)) continue; // nothing new
    const fresh = attAfter.diff(attBefore);
    attacks.push({
      square: makeSquare(sq),
      role,
      value: VALUES[role],
      real: realAfter,
      by: names(fresh.isEmpty() ? attAfter : fresh),
      discovered: !fresh.isEmpty() && !fresh.has(mv.to),
    });
  }
  attacks.sort((a, b) => b.value - a.value);
  const realAttacks = attacks.filter((a) => a.real);
  const fork = realAttacks.length >= 2 ? { targets: realAttacks.map(({ square, role }) => ({ square, role })) } : null;

  // --- own pieces: defence and left en prise ---
  const saved = [];
  const defended = [];
  const threatenedBefore = [];
  for (const sq of nonKing(before, mover)) {
    if (sq !== mv.from && (!castle || sq !== rookFrom) && enPrise(before, sq)) {
      threatenedBefore.push({ square: makeSquare(sq), role: before.board.getRole(sq) });
    }
  }
  const hanging = [];
  for (const sq of nonKing(after, mover)) {
    const role = after.board.getRole(sq);
    const from = origin(sq);
    const wasEnPrise = enPrise(before, from);
    const isEnPrise = enPrise(after, sq);
    if (isEnPrise) {
      hanging.push({
        square: makeSquare(sq),
        role,
        value: VALUES[role],
        status: wasEnPrise ? 'ignored' : 'new',
        attackers: names(attackersOf(after, sq, enemy)),
        defenders: attackersOf(after, sq, mover).size(),
        confirmed: false,
      });
    }
    if (from !== sq) continue; // the moved piece(s) are handled by `escape`
    if (wasEnPrise && !isEnPrise) saved.push({ square: makeSquare(sq), role });
    const dBefore = attackersOf(before, sq, mover).size();
    const dAfter = attackersOf(after, sq, mover).size();
    if (dAfter > dBefore) {
      defended.push({ square: makeSquare(sq), role, before: dBefore, after: dAfter, threatened: wasEnPrise, safe: !isEnPrise });
    }
  }

  // --- escape (the moved piece) ---
  const isKingMove = piece.role === 'king';
  const escape = {
    role: piece.role,
    from: move.from,
    to: move.to,
    wasEnPrise: isKingMove ? before.isCheck() : enPrise(before, mv.from),
    wasAttacked: isKingMove ? before.isCheck() : !attackersOf(before, mv.from, enemy).isEmpty(),
    enPriseAfter: isKingMove ? false : enPrise(after, mv.to),
  };
  escape.escaped = escape.wasEnPrise && !escape.enPriseAfter;

  // --- missed wins: enemy pieces en prise before that weren't captured ---
  const missedWins = [];
  for (const sq of nonKing(before, enemy)) {
    if (sq === capSq && capture) continue;
    if (enPrise(before, sq)) {
      const role = before.board.getRole(sq);
      missedWins.push({ square: makeSquare(sq), role, value: VALUES[role], confirmed: false });
    }
  }

  const castlePrep = castlePrepFacts(before, after, mover, mv, piece.role, castle);
  const effects = effectFacts(before, after, mover, mv, castle, attacks, castlePrep);

  return {
    facts: {
      fen: '',
      move,
      effects,
      tradeOffer,
      pawnTension,
      center: centerFacts(before, after, mover, mv),
      castlePrep,
      development,
      king,
      attacks,
      fork,
      defence: { saved, defended, threatenedBefore },
      escape,
      hanging,
      missedWins,
    },
    after,
  };
}


/**
 * Score of a finished position (White POV), or null if the game goes on.
 * Only what the position alone decides: checkmate, stalemate, insufficient material.
 * @param {Chess} pos
 */
function positionTerminal(pos) {
  if (pos.isCheckmate()) return terminalScore('checkmate', pos.turn);
  if (pos.isStalemate() || pos.isInsufficientMaterial()) return terminalScore('stalemate', pos.turn);
  return null;
}

/**
 * The fact sheet for one move. Pure.
 * @param {string | Chess} posBefore  FEN or chessops position (not modified)
 * @param {string} uciMove
 * @param {Analysis} [analysis]
 * @param {FactOptions} [opts]
 */
export function moveFacts(posBefore, uciMove, analysis, opts = {}) {
  const before = toPos(posBefore);
  const mover = before.turn;
  const enemy = opposite(mover);
  const { facts, after } = staticFacts(before, uciMove, opts);
  facts.fen = makeFen(before.toSetup());
  // Book facts for the opening phase (core/openings.js openingFacts), computed by the
  // caller from the game's history.
  facts.opening = opts.opening ?? null;
  facts.engine = null;
  facts.best = null;

  const beforeLines = analysis?.before;
  if (!beforeLines?.[1]) return facts;
  const evalBefore = bestScore(beforeLines, mover);
  const evalAfter = positionTerminal(after) ?? (analysis.after?.[1] ? bestScore(analysis.after, enemy) : null);
  if (!evalAfter) return facts;

  const loss = winLoss(evalBefore, evalAfter, mover);
  const rank = moveRank(beforeLines, facts.move.uci);
  const classification = classify(loss, rank);
  const bestPv = beforeLines[1].pv;
  const bestUci = bestPv[0];

  // Best line from the position before: does it win material, and whose pieces?
  const bestLine = playLine(before, bestPv, mover, PV_PLIES, facts.missedWins.map((m) => parseSquare(m.square)));
  // Refutation: the opponent's best line after the move.
  const replyPv = analysis.after?.[1]?.pv ?? [];
  const replyLine = playLine(after, replyPv, mover, PV_PLIES, facts.hanging.map((h) => parseSquare(h.square)));
  // Net material from the position before the move to the end of the shown line,
  // so a capture the player made counts against what they then lose.
  const netLine = playLine(before, [facts.move.uci, ...replyLine.uci], mover, PV_PLIES + 1);
  // The same over a longer stretch of the PV (the "Why" chain's material step).
  const netLong = playLine(before, [facts.move.uci, ...replyPv], mover, LONG_PLIES + 1);
  // What the line player shows.
  const replyShow = playLine(after, replyPv, mover, SHOW_PLIES);
  const bestShow = playLine(before, bestPv, mover, SHOW_PLIES);

  const winBefore = scoreWinPct(evalBefore, mover);
  const winAfter = scoreWinPct(evalAfter, mover);
  // Decided game: the result is already clear before the move. Labels are only
  // shown if the move throws a won game out of the "decided" band.
  const decided = winBefore <= DECIDED_LOW || winBefore >= DECIDED_HIGH;
  const crossed = winBefore >= DECIDED_HIGH && winAfter < DECIDED_HIGH;

  facts.engine = {
    evalBefore: { score: evalBefore, winPct: round1(winBefore) },
    evalAfter: { score: evalAfter, winPct: round1(winAfter) },
    loss: round1(loss),
    classification,
    rank,
    bestUci,
    bestSan: bestLine.san[0] ?? null,
    decided: decided && !crossed,
    // Forced mates for the mover, in moves: before the move (best play) and after it.
    mate: { before: mateFor(evalBefore, mover), after: mateFor(evalAfter, mover) },
    // The opponent's best line after the move, net material counted from before it
    // (PV_PLIES of the reply). Used by the win-material grade.
    line: { material: netLine.material, captures: netLine.captures, san: replyLine.san, uci: replyLine.uci },
    refutation:
      classification !== 'best' && classification !== 'good' && replyLine.san.length
        ? {
            replyUci: replyLine.uci[0],
            replySan: replyLine.san[0],
            line: replyLine.san,
            lineUci: replyLine.uci,
            material: netLine.material,
            captures: netLine.captures,
            mated: scoreWinPct(evalAfter, mover) === 0 && 'mate' in evalAfter,
            // Up to LONG_PLIES of the reply PV, counted from before the move.
            long: { material: netLong.material, captures: netLong.captures, plies: netLong.san.length - 1 },
            // The line player's copy (SHOW_PLIES), from the position after the move.
            show: { start: makeFen(after.toSetup()), uci: replyShow.uci, san: replyShow.san },
            // What the reply itself does (the "Why" chain's second step).
            reply: replyFacts(after, replyLine.uci[0], replyPv, netLong, { before, moved: parseSquare(facts.move.to), role: facts.move.role }),
          }
        : null,
  };

  // --- confirmation rule ---
  const significant = loss >= LOSS_INACCURACY;
  for (const h of facts.hanging) {
    const hit = replyLine.hits.get(parseSquare(h.square));
    if (significant && hit && hit.by === enemy) {
      h.confirmed = true;
      h.captureSan = hit.san;
      h.captureUci = hit.uci;
    }
  }
  for (const m of facts.missedWins) {
    const hit = bestLine.hits.get(parseSquare(m.square));
    if (significant && bestLine.material > 0 && hit && hit.by === mover) {
      m.confirmed = true;
      m.winSan = hit.san;
      m.winUci = hit.uci;
      // The capture may come later in the line: then the line starts with this move.
      m.firstSan = hit.ply === 0 ? null : bestLine.san[0];
      m.firstUci = hit.ply === 0 ? null : bestLine.uci[0];
    }
  }

  // --- the better move, described with the same vocabulary ---
  if (bestUci && bestUci !== facts.move.uci) {
    const { facts: bf } = staticFacts(before, bestUci, opts);
    facts.best = {
      uci: bf.move.uci,
      san: bf.move.san,
      move: bf.move,
      development: bf.development,
      king: bf.king,
      attacks: bf.attacks,
      fork: bf.fork,
      saved: bf.defence.saved,
      escape: bf.escape,
      effects: bf.effects,
      line: bestLine.san,
      material: bestLine.material,
      captures: bestLine.captures,
      mates: scoreWinPct(evalBefore, mover) === 100 && 'mate' in evalBefore,
      show: { start: facts.fen, uci: bestShow.uci, san: bestShow.san },
    };
  }
  return facts;
}

/** Plies of the refutation PV counted for the "Why" chain's net-material step. */
export const LONG_PLIES = 8;

/**
 * What the opponent's reply does, from its static facts (the reply's mover is the
 * opponent, so its attacks are on the player's pieces). For each real attack on a
 * non-king piece:
 * - `trapped`: the piece has no safe square (see noSafeSquare);
 * - `lost`: the piece is captured in the PV (LONG_PLIES), and after cancelling
 *   equal-value trades (counted from before the player's move) the player is still
 *   down a piece of that kind: "a knight for a pawn" is lost, a knight for a knight
 *   or a bishop is not;
 * - `blockedBy`: the player's moved piece stands on a square that, before the move,
 *   was a safe retreat (by SEE) for the attacked piece; only set when it is trapped.
 * Kings in a fork are kept as targets.
 * @param {Chess} after  the position after the player's move
 * @param {string} replyUci
 * @param {string[]} pv  the refutation PV (reply first)
 * @param {{ material: number, captures: { color: Color, role: Role }[] }} net  the PV played
 *   from before the player's move (LONG_PLIES): net material for the player and captures
 * @param {{ before: Chess, moved: number, role: Role }} ctx  the position before the
 *   player's move, where the moved piece now stands, and its role
 */
function replyFacts(after, replyUci, pv, net, ctx) {
  let res;
  try {
    res = staticFacts(after, replyUci);
  } catch {
    return null;
  }
  const { facts: rf, after: pos } = res;
  const lineLoses = net.material < 0;
  const playerMoves = pv.filter((_, i) => i % 2 === 1); // the player's moves in the PV
  const real = rf.attacks.filter((a) => a.real && a.role !== 'king');
  const player = opposite(after.turn);
  const tracked = playLine(after, pv, player, LONG_PLIES, real.map((a) => parseSquare(a.square)));
  const attacks = real.map(({ square, role }) => {
    const sq = parseSquare(square);
    const trapped = noSafeSquare(pos, sq, playerMoves, lineLoses);
    const hit = tracked.hits.get(sq);
    const lost = Boolean(hit && hit.by !== player && lineLoses && netLosses(net.captures, player).includes(role));
    const blockedBy =
      trapped && sq !== ctx.moved && wasSafeRetreat(ctx.before, sq, ctx.moved) && pos.board.get(ctx.moved)?.color === player
        ? { square: makeSquare(ctx.moved), role: pos.board.getRole(ctx.moved) }
        : null;
    return { square, role, trapped, lost, blockedBy };
  });
  return {
    uci: rf.move.uci,
    san: rf.move.san,
    role: rf.move.role,
    from: rf.move.from,
    to: rf.move.to,
    check: rf.move.check,
    mate: rf.move.mate,
    capture: rf.move.capture ? { role: rf.move.capture.role, square: rf.move.capture.square } : null,
    fork: rf.fork ? rf.fork.targets : null,
    attacks,
  };
}

/**
 * The player's pieces lost in a line after cancelling equal-value trades.
 * @param {{ color: Color, role: Role }[]} captures  `color`: the capturing side
 * @param {Color} player
 */
function netLosses(captures, player) {
  const lost = captures.filter((c) => c.color !== player).map((c) => c.role);
  for (const c of captures) {
    if (c.color !== player) continue;
    const i = lost.findIndex((r) => VALUES[r] === VALUES[c.role]); // B for N counts as even
    if (i >= 0) lost.splice(i, 1);
  }
  return lost;
}

/**
 * Whether, in `before` (side to move = the piece's owner), the piece on `from` could
 * legally move to `to` and not be en prise there.
 * @param {Chess} before
 * @param {number} from
 * @param {number} to
 */
function wasSafeRetreat(before, from, to) {
  const piece = before.board.get(from);
  if (!piece || piece.role === 'pawn' || piece.color !== before.turn || !before.dests(from).has(to)) return false;
  const p2 = before.clone();
  p2.play({ from, to });
  return !enPrise(p2, to);
}

/**
 * True when every legal move of the piece on `sq` (side to move) either lands it en
 * prise by SEE, or is one of the player's moves in a PV that loses material. Taking
 * something worth at least as much counts as safe. A piece with no legal move at
 * all has no safe square either.
 * @param {Chess} pos
 * @param {number} sq
 * @param {string[]} pvMoves  the player's moves in the refutation PV (UCI)
 * @param {boolean} lineLoses
 */
export function noSafeSquare(pos, sq, pvMoves = [], lineLoses = false) {
  const piece = pos.board.get(sq);
  if (!piece || piece.color !== pos.turn) return false;
  for (const to of pos.dests(sq)) {
    const taken = pos.board.get(to);
    if (taken && taken.color !== piece.color && VALUES[taken.role] >= VALUES[piece.role]) return false;
    const mv = { from: sq, to };
    if (piece.role === 'pawn' && (to >> 3 === 0 || to >> 3 === 7)) mv.promotion = 'queen';
    const p2 = pos.clone();
    p2.play(mv);
    if (enPrise(p2, to)) continue;
    if (lineLoses && pvMoves.includes(makeUci(mv))) continue;
    return false;
  }
  return true;
}

const round1 = (x) => Math.round(x * 10) / 10;

/** Win% band (mover's side) inside which the game counts as already decided. */
export const DECIDED_LOW = 3;
export const DECIDED_HIGH = 97;

/**
 * Faster mate: the player had a forced mate and the move dropped it, or made it
 * at least FASTER_MATE_SLACK moves longer. Null otherwise.
 * @param {ReturnType<typeof moveFacts>} f
 */
export function fasterMate(f) {
  const e = f.engine;
  if (!e || e.rank === 1 || e.mate.before === null || !e.bestSan) return null;
  const { before, after } = e.mate;
  if (after !== null && after - (before - 1) < FASTER_MATE_SLACK) return null;
  return { san: e.bestSan, uci: e.bestUci, mateIn: before };
}
export const FASTER_MATE_SLACK = 3;

/**
 * A compact summary of a fact sheet for the per-game move log.
 * @param {ReturnType<typeof moveFacts>} f
 */
export function factsSummary(f) {
  return {
    san: f.move.san,
    capture: f.move.capture?.kind ?? null,
    check: f.move.check,
    castled: f.king.castled,
    developed: f.development.developed,
    realAttacks: f.attacks.filter((a) => a.real).length,
    fork: Boolean(f.fork),
    saved: f.defence.saved.length,
    escaped: f.escape.escaped,
    hanging: f.hanging.filter((h) => h.confirmed).map((h) => `${h.role}@${h.square}`),
    missedWins: f.missedWins.filter((m) => m.confirmed).map((m) => `${m.role}@${m.square}`),
    loss: f.engine?.loss ?? null,
    best: f.engine?.bestSan ?? null,
  };
}
