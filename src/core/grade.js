// Grading the player's reason tags against the fact sheet, and picking what they
// missed. Pure: runs in Node.

/** Easy-tier tags, in display order. One is picked per move (single-select). */
export const TAGS = ['develop', 'king-safety', 'win-material', 'trade', 'attack', 'defend', 'escape', 'check', 'gut'];

/** The picker's chips during the opening phase (plus "More…", which shows TAGS). */
export const OPENING_TAGS = ['center', 'develop', 'prepare-castling', 'follow-opening', 'gut'];

/** Every tag the player can pick. */
export const ALL_TAGS = [...new Set([...OPENING_TAGS, ...TAGS])];

export const TAG_LABELS = {
  center: 'Center',
  'prepare-castling': 'Prepare castling',
  'follow-opening': 'Follow the opening',
  develop: 'Develop',
  'king-safety': 'King safety',
  'win-material': 'Win material',
  trade: 'Trade',
  attack: 'Attack',
  defend: 'Defend',
  escape: 'Escape',
  check: 'Check',
  gut: 'Gut feeling',
};

/** Exchanges off by at most this many points still count as a "partly" trade. */
export const TRADE_SLACK = 2;

/**
 * @typedef {'confirmed' | 'partly' | 'not-true' | 'n/a'} Grade
 * @typedef {{ tag: string, grade: Grade, fact: { kind: string, [k: string]: any } }} TagGrade
 */

/**
 * Why a tag selection is invalid, or null if it is fine. Tags are single-select:
 * exactly one per move (the array shape is kept for the move record).
 * @param {string[]} tags
 */
export function validateTags(tags) {
  if (!Array.isArray(tags) || tags.length === 0) return 'Pick a reason.';
  if (tags.length > 1) return 'Pick one reason.';
  if (!ALL_TAGS.includes(tags[0])) return `Unknown reason: ${tags[0]}`;
  return null;
}

const g = (tag, grade, fact) => ({ tag, grade, fact });
const ref = ({ square, role }) => ({ square, role });

/** @type {Record<string, (f: any) => TagGrade>} */
const GRADERS = {
  develop(f) {
    const { move, development } = f;
    if (development.developed) return g('develop', 'confirmed', { kind: 'developed', role: move.role, from: move.from, to: move.to });
    if (move.castle) return g('develop', 'partly', { kind: 'castled-rook', rookFrom: move.castle.rookFrom, rookTo: move.castle.rookTo });
    if (move.role === 'rook' && move.openFile) return g('develop', 'partly', { kind: 'rook-open-file', from: move.from, to: move.to });
    if (development.opensBishop) return g('develop', 'partly', { kind: 'opens-diagonal', ...ref(development.opensBishop) });
    if (move.role === 'knight' || move.role === 'bishop') {
      return g('develop', 'not-true', { kind: 'already-developed', role: move.role, from: move.from });
    }
    return g('develop', 'not-true', { kind: 'no-development', role: move.role });
  },

  'king-safety'(f) {
    const { move, king } = f;
    if (king.castled) return g('king-safety', 'confirmed', { kind: 'castled', side: move.castle.side, to: move.to });
    if (king.wasInCheck) return g('king-safety', 'partly', { kind: 'out-of-check', role: move.role });
    if (king.kingMoved) return g('king-safety', 'not-true', { kind: 'king-walk', from: move.from, to: move.to, rightsLost: king.rightsLost });
    return g('king-safety', 'not-true', { kind: 'king-unchanged', square: king.square });
  },

  'win-material'(f) {
    const { move } = f;
    const c = move.capture;
    const cls = f.engine && !f.engine.decided ? f.engine.classification : null;
    const capFact = c && { role: move.role, captured: c.role, square: c.square, free: c.free };
    // A capture that nets material by SEE.
    if (c?.kind === 'winning') return g('win-material', 'confirmed', { kind: 'capture-winning', ...capFact });
    // A sacrifice: the static exchange loses, but the engine still likes the move.
    if (c?.kind === 'losing' && (cls === 'best' || cls === 'good')) {
      return g('win-material', 'confirmed', { kind: 'capture-sacrifice', ...capFact, classification: cls });
    }
    // The engine's best line after the move nets material for the player.
    const line = f.engine?.line;
    if (line && line.material > 0) {
      return g('win-material', 'confirmed', { kind: 'line-wins', captures: line.captures, color: move.color, san: line.san, uci: line.uci ?? [] });
    }
    const real = f.attacks.filter((a) => a.real && a.role !== 'king');
    if (real.length) return g('win-material', 'partly', { kind: 'attack-no-gain', targets: real.map(ref), engine: Boolean(line) });
    if (c?.kind === 'even') return g('win-material', 'not-true', { kind: 'capture-even-only', ...capFact });
    if (c?.kind === 'losing') return g('win-material', 'not-true', { kind: 'capture-losing', ...capFact });
    return g('win-material', 'not-true', { kind: 'no-gain' });
  },

  trade(f) {
    const { move, tradeOffer } = f;
    const c = move.capture;
    // A king can't be taken back, so its captures are never exchanges.
    if (c && move.role === 'king') return g('trade', 'not-true', { kind: 'king-capture', captured: c.role, square: c.square });
    if (c) {
      const capFact = { role: move.role, captured: c.role, square: c.square, net: c.net };
      if (c.net === 0) return g('trade', 'confirmed', { kind: 'trade-even', ...capFact });
      if (Math.abs(c.net) <= TRADE_SLACK) return g('trade', 'partly', { kind: 'trade-close', ...capFact });
      return g('trade', 'not-true', { kind: 'trade-uneven', ...capFact });
    }
    if (tradeOffer) return g('trade', 'confirmed', { kind: 'trade-offered', ...tradeOffer });
    // Pawn tension is no offered trade, but the player did create an even pawn exchange.
    if (f.pawnTension) return g('trade', 'partly', { kind: 'pawn-tension', square: f.pawnTension.square, theirSquare: f.pawnTension.theirSquare });
    return g('trade', 'not-true', { kind: 'no-trade' });
  },

  attack(f) {
    const real = f.attacks.filter((a) => a.real);
    if (f.fork) return g('attack', 'confirmed', { kind: 'fork', targets: f.fork.targets });
    if (real.length) return g('attack', 'confirmed', { kind: 'real-attack', targets: real.map(ref) });
    if (f.attacks.length) return g('attack', 'partly', { kind: 'nominal-attack', targets: f.attacks.map(ref) });
    return g('attack', 'not-true', { kind: 'no-attack' });
  },

  defend(f) {
    const { saved, defended, threatenedBefore } = f.defence;
    if (saved.length) return g('defend', 'confirmed', { kind: 'saved', pieces: saved.map(ref) });
    if (defended.length) {
      const d = defended.find((x) => x.threatened) ?? defended[0];
      return g('defend', 'partly', {
        kind: d.threatened ? 'defender-still-threatened' : 'defender-unthreatened',
        pieces: [ref(d)],
      });
    }
    if (threatenedBefore.length) return g('defend', 'not-true', { kind: 'not-saved', pieces: threatenedBefore.map(ref) });
    return g('defend', 'not-true', { kind: 'nothing-threatened' });
  },

  escape(f) {
    const e = f.escape;
    const base = { role: e.role, from: e.from, to: e.to };
    if (e.escaped) return g('escape', 'confirmed', { kind: 'escaped', ...base });
    if ((e.wasEnPrise || e.wasAttacked) && e.enPriseAfter) return g('escape', 'partly', { kind: 'still-en-prise', ...base });
    if (e.wasAttacked) return g('escape', 'not-true', { kind: 'was-protected', ...base });
    return g('escape', 'not-true', { kind: 'not-threatened', ...base });
  },

  check(f) {
    if (f.move.check) return g('check', 'confirmed', { kind: 'check', san: f.move.san, uci: f.move.uci, mate: f.move.mate });
    return g('check', 'not-true', { kind: 'no-check' });
  },

  gut() {
    return g('gut', 'n/a', { kind: 'gut' });
  },

  // ---------- opening phase ----------

  center(f) {
    const c = f.center;
    const role = f.move.role;
    if (c.occupies) return g('center', 'confirmed', { kind: 'center-occupy', role, square: c.occupies, gained: c.gained });
    if (c.gained.length) return g('center', 'confirmed', { kind: 'center-control', gained: c.gained });
    if (c.ring.length) return g('center', 'partly', { kind: 'center-ring', ring: c.ring });
    return g('center', 'not-true', { kind: 'no-center' });
  },

  'prepare-castling'(f) {
    const c = f.castlePrep;
    if (c.castled) return g('prepare-castling', 'confirmed', { kind: 'castled', side: c.side, to: f.move.to });
    const cl = c.cleared[0];
    if (cl && !cl.remaining.length) return g('prepare-castling', 'confirmed', { kind: 'castle-clear', ...cl });
    if (cl) return g('prepare-castling', 'partly', { kind: 'castle-partly', ...cl });
    if (!c.rights) return g('prepare-castling', 'not-true', { kind: 'castle-no-rights' });
    return g('prepare-castling', 'not-true', { kind: 'castle-not-cleared' });
  },

  'follow-opening'(f) {
    const o = f.opening;
    if (!o || !o.phase) return g('follow-opening', 'not-true', { kind: 'no-book' });
    // A chosen line (practice, or one the player picked): book moves off it are partly.
    if (o.inBook && o.following && !o.following.on) {
      return g('follow-opening', 'partly', { kind: 'follow-off', target: o.following.short, now: o.short });
    }
    if (o.inBook && o.following) return g('follow-opening', 'confirmed', { kind: 'follow-on', name: o.following.name });
    if (o.inBook) return g('follow-opening', 'confirmed', { kind: 'book', name: o.name, eco: o.eco });
    return g('follow-opening', 'not-true', { kind: 'not-book', bookMoves: o.bookMoves, color: o.color });
  },
};

/**
 * Grade each tag against the facts.
 * @param {string[]} tags
 * @param {ReturnType<typeof import('./facts.js').moveFacts>} facts
 * @returns {TagGrade[]}
 */
export function gradeTags(tags, facts) {
  const err = validateTags(tags);
  if (err) throw new Error(err);
  return tags.map((t) => GRADERS[t](facts));
}

/** Most notable facts first. */
export const MISSED_LIMIT = 3;

/**
 * Up to 3 notable facts the player didn't tag, in priority order.
 * Only confirmed facts: material claims need the engine's agreement.
 * @param {ReturnType<typeof import('./facts.js').moveFacts>} facts
 * @param {string[]} tags
 */
export function missed(facts, tags = []) {
  const has = (t) => tags.includes(t);
  const out = [];
  for (const h of facts.hanging) {
    if (h.confirmed && h.status === 'new') out.push({ kind: 'hanging-new', ...pick(h) });
  }
  for (const h of facts.hanging) {
    if (h.confirmed && h.status === 'ignored') out.push({ kind: 'hanging-ignored', ...pick(h) });
  }
  for (const m of facts.missedWins) {
    if (m.confirmed) out.push({ kind: 'missed-win', square: m.square, role: m.role, winSan: m.winSan, winUci: m.winUci, firstSan: m.firstSan, firstUci: m.firstUci });
  }
  const forkHasKing = facts.fork?.targets.some((t) => t.role === 'king');
  if (facts.fork && !has('attack')) out.push({ kind: 'fork', targets: facts.fork.targets });
  if (facts.move.check && !has('check') && !(forkHasKing && !has('attack'))) {
    out.push({ kind: 'check', san: facts.move.san, uci: facts.move.uci, mate: facts.move.mate });
  }
  const c = facts.move.capture;
  if (c?.kind === 'winning' && !has('win-material')) out.push({ kind: 'capture', role: c.role, square: c.square });
  if (c?.kind === 'even' && !has('trade') && !has('win-material')) out.push({ kind: 'trade', role: facts.move.role, captured: c.role, square: c.square });
  if (!facts.fork && !has('attack')) {
    const real = facts.attacks.filter((a) => a.real && a.role !== 'king');
    if (real.length) out.push({ kind: 'attack', targets: real.map(ref) });
  }
  if (!facts.king.castled && facts.king.rightsLost.length && !has('king-safety')) {
    out.push({ kind: 'castling-rights', role: facts.move.role, from: facts.move.from, sides: facts.king.rightsLost });
  }
  return out.slice(0, MISSED_LIMIT);

  function pick(h) {
    return { square: h.square, role: h.role, captureSan: h.captureSan, captureUci: h.captureUci };
  }
}
