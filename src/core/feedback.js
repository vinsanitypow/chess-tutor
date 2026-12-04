// Template feedback: turns a fact sheet + tag grades + missed facts into short
// sentences and board shapes. Every square, piece and move named here comes from
// the fact sheet (enforced by test/feedback.test.js). Pure: runs in Node.
import { scoreToText } from './uci.js';
import { TAG_LABELS } from './grade.js';
import { fasterMate } from './facts.js';
import { LOSS_MISTAKE } from './assess.js';
import { sanLabel, otherColor } from './notation.js';
import { sq, mv, mvSeq, plain, finalizeTexts, fenAfterMove } from './tokens.js';
import { ideaTexts, uncovered } from './ideas.js';

const MARK = { confirmed: '✓', partly: '~', 'not-true': '✗', 'n/a': '' };

export const CLASS_LABELS = {
  best: 'Best move',
  good: 'Good move',
  inaccuracy: 'Inaccuracy',
  mistake: 'Mistake',
  blunder: 'Blunder',
};

const SEVERITY = { best: 0, good: 0, inaccuracy: 1, mistake: 2, blunder: 3 };

// ---------- phrase helpers ----------

const NUMBER = ['', 'a', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
const ROLE_ORDER = ['queen', 'rook', 'bishop', 'knight', 'pawn'];

/**
 * Name a group of pieces with the right article: "the queen" (there is normally one),
 * "a pawn", "two pawns"; with `owner` set, "your queen", "your two pawns".
 * Pieces with a named square use enemyAt / ownAt instead ("the rook on a8").
 * @param {string[]} roles
 * @param {string | null} [owner]  e.g. 'your'
 */
function pieces(roles, owner = null) {
  const counts = new Map();
  for (const r of roles) counts.set(r, (counts.get(r) ?? 0) + 1);
  const parts = [...counts]
    .sort(([a], [b]) => ROLE_ORDER.indexOf(a) - ROLE_ORDER.indexOf(b))
    .map(([role, n]) => {
      const noun = n === 1 ? role : `${role}s`;
      if (owner) return `${owner} ${n === 1 ? '' : `${NUMBER[n] ?? n} `}${noun}`;
      if (n === 1) return role === 'queen' ? 'the queen' : `a ${role}`;
      return `${NUMBER[n] ?? n} ${noun}`;
    });
  return list(parts);
}
// Squares are tokens (core/tokens.js); `at`: the position the sentence is about.
const enemyAt = (p, at) => `the ${p.role} on ${sq(p.square, { at })}`;
const ownAt = (p, at) => `your ${p.role} on ${sq(p.square, { at })}`;
const ownAtPos = ownAt;
/** A list of squares as tokens. */
const sqs = (xs, o) => xs.map((x) => sq(x, o));

/** "a, b and c" */
function list(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** "a, b or c" */
function orList(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`;
}

/** Book moves as "…Nf6" / "Nf3" (chess notation: Black's moves get "…"). */
const bookSans = (moves, color) => moves.map((m) => mv(m.san, color, m.uci));
const movesWord = (n) => (n === 1 ? '1 move' : `${n} moves`);

/**
 * Describe what one side gained in a line: "a knight", "the queen for a knight".
 * `captures` are line captures; `side` is the colour whose gains we describe.
 * With `owner`, the gained pieces are named as theirs: "your queen for a pawn".
 */
function describeGain(captures, side, owner = null) {
  const mine = captures.filter((c) => c.color === side).map((c) => c.role);
  const theirs = captures.filter((c) => c.color !== side).map((c) => c.role);
  // Cancel like-for-like trades.
  for (let i = mine.length - 1; i >= 0; i--) {
    const j = theirs.indexOf(mine[i]);
    if (j >= 0) {
      theirs.splice(j, 1);
      mine.splice(i, 1);
    }
  }
  if (!mine.length) return null;
  const won = pieces(mine, owner);
  return theirs.length ? `${won} for ${pieces(theirs)}` : won;
}

const pct = (x) => `${Math.round(x)}%`;
/** "Nxd4", or "Nc3 and then Bxc4" when the capture comes later in the best line (`color`: the player). */
const winWith = (m, color) => (m.firstSan ? `${mv(m.firstSan, color, m.firstUci)} and then ${mv(m.winSan, color, m.winUci)}` : mv(m.winSan, color, m.winUci));
const points = (n) => (Math.abs(n) === 1 ? 'one point' : `${NUMBER[Math.abs(n)] ?? Math.abs(n)} points`);


function scoreText(score) {
  if (!score) return '—';
  if (score.terminal === 'checkmate') return score.winner === 'white' ? '1-0' : '0-1';
  if (score.terminal === 'draw') return '½-½';
  return scoreToText(score);
}

// ---------- effects (what a move does, never what it is) ----------

const TIMES = ['not', 'once', 'twice', 'three times', 'four times'];
const times = (n) => TIMES[n] ?? `${n} times`;

/** A stopped pawn break as a square token whose cue is the break's attackers and defenders. */
const breakTok = (b) =>
  sq(b.square, { side: b.color, att: b.attackedBy ?? [], def: b.defendedBy ?? [], label: sanLabel(b.san, b.color), at: b.at });

/** One effect as a verb phrase ("covers e5 and d4"), or null. `x.at` / `x.mover`: token context. */
function effectPhrase(x) {
  switch (x.kind) {
    case 'defends-threatened':
    case 'defends':
      return `defends your ${x.role} on ${sq(x.square, { at: x.at })}`;
    case 'stops-break':
      return `makes ${breakTok(x)} harder`;
    case 'guards':
      // SEE says the jump loses the piece, not that it is illegal: "can't safely".
      return `covers ${sq(x.square, { side: x.mover, at: x.at })}, so their ${x.piece.role} can’t safely ${x.piece.role === 'knight' ? 'jump' : 'go'} there to hit ${sq(x.target.square, { at: x.at })}`;
    case 'attacks':
      return x.real ? `attacks the ${x.role} on ${sq(x.square, { at: x.at })}` : `puts pressure on the ${x.role} on ${sq(x.square, { at: x.at })}`;
    case 'center':
      return x.squares.length ? `covers ${list(sqs(x.squares, { side: x.mover, at: x.at }))}` : null;
    case 'castle':
      return `clears the way to castle ${x.side}`;
    case 'opens':
      return `opens the ${x.line === 'diagonal' ? 'diagonal' : x.line === 'file' ? `${x.file}-file` : 'rank'} for your ${x.role} on ${sq(x.square, { at: x.at })}`;
  }
  return null;
}

/**
 * The top `n` effects (core/facts.js effects, already in priority order), minus the
 * kinds in `skip`. A central square named by a stopped break isn't repeated as
 * "covers". `ctx`: the tokens' position ('after' the player's move, 'best' for the
 * better move) and the mover.
 */
function topEffects(fx, n = 2, skip = [], ctx = {}) {
  if (!fx) return [];
  const out = [];
  const named = new Set();
  for (const e of fx.list) {
    if (skip.includes(e.kind)) continue;
    let x = { ...e, at: ctx.at, mover: ctx.mover };
    if (e.kind === 'center') x = { ...x, squares: e.squares.filter((q) => !named.has(q)) };
    const phrase = effectPhrase(x);
    if (!phrase) continue;
    if (e.kind === 'stops-break' || e.kind === 'guards') named.add(e.square);
    out.push({ effect: e, phrase });
    if (out.length >= n) break;
  }
  return out;
}

/** "…d5 would be attacked twice and defended once." for a stopped break among `top`. */
function breakDetail(top) {
  const b = top.find((t) => t.effect.kind === 'stops-break')?.effect;
  if (!b) return '';
  const def = b.defenders ? `defended ${times(b.defenders)}` : 'not defended';
  return ` ${breakTok(b)} would be attacked ${times(b.attackers)} and ${def}.`;
}

/** "covers e5 and d4, and clears the way to castle kingside" */
const joinEffects = (top) => top.map((t) => t.phrase).join(top.some((t) => plain(t.phrase).includes(',')) ? ', and ' : ' and ');
/** The effects context of the player's move. */
const own = (f) => ({ at: 'after', mover: f.move.color });

// ---------- tag lines ----------

/** @type {Record<string, (fact: any, facts: any) => string>} */
const TAG_TEXT = {
  // develop
  developed: (x, f) => {
    const top = topEffects(f.effects, 2, [], own(f));
    if (!top.length) return `the ${x.role} is out, but it doesn’t do much from ${sq(x.to)} yet.`;
    return `from ${sq(x.to)} the ${x.role} ${joinEffects(top)}.${breakDetail(top)}`;
  },
  'castled-rook': () => 'castling brings your rook toward the center, but no knight or bishop came out.',
  'rook-open-file': (x) => `on ${sq(x.to)} the rook has an open file, but no knight or bishop came out.`,
  'opens-diagonal': (x) => `this opens a diagonal for your bishop on ${sq(x.square)}, but no knight or bishop came out yet.`,
  'already-developed': (x) => `this ${x.role} was already out, so no new piece is developed.`,
  'no-development': () => 'no knight or bishop left its starting square.',
  // king safety
  castled: (x) => `your king is tucked away on ${sq(x.to)}.`,
  'out-of-check': () => 'you got out of check, which you had to do, but you haven’t castled.',
  'king-walk': (x) =>
    `your king wasn’t in danger on ${sq(x.from, { at: 'before' })}, so this doesn’t make it safer` +
    (x.rightsLost.length ? ', and now you can’t castle any more.' : '.'),
  'king-unchanged': (x) => `your king on ${sq(x.square)} didn’t move and you weren’t in check.`,
  // win material
  'capture-winning': (x) =>
    x.free
      ? `this wins the ${x.captured} on ${sq(x.square)}, and your ${x.role} can’t be taken back.`
      : `this wins the ${x.captured} on ${sq(x.square)}: the exchange there comes out in your favour.`,
  'capture-sacrifice': (x) =>
    `you gave up material on ${sq(x.square)}, but Stockfish still rates this move as ${x.classification}. The position makes up for it.`,
  'line-wins': (x) => {
    const gain = describeGain(x.captures, x.color);
    const line = mvSeq(x.san, otherColor(x.color), x.uci);
    return gain
      ? `Stockfish’s best line wins ${gain} for you: ${line}.`
      : `Stockfish’s best line comes out ahead in material for you: ${line}.`;
  },
  'attack-no-gain': (x) =>
    `you attack ${list(x.targets.slice(0, 2).map(enemyAt))}, but ${x.engine ? 'Stockfish’s best line doesn’t win material from it' : 'nothing is won yet'}.`,
  'capture-even-only': (x) => `${x.role} for ${x.captured} on ${sq(x.square)} is an even trade, not a material win.`,
  'capture-losing': (x) => `the ${x.captured} on ${sq(x.square)} is worth less than your ${x.role}, and it can be taken back.`,
  'no-gain': () => 'this move doesn’t win any material.',
  // trade
  'trade-even': (x) => `${x.role} for ${x.captured} on ${sq(x.square)}.`,
  'trade-close': (x) =>
    `${x.role} for ${x.captured} on ${sq(x.square)}, but not quite even: you come out ${points(x.net)} ${x.net > 0 ? 'ahead' : 'behind'}.`,
  'trade-uneven': (x) =>
    `${x.role} for ${x.captured} on ${sq(x.square)} is no even trade: you come out ${points(x.net)} ${x.net > 0 ? 'ahead' : 'behind'}.`,
  'trade-offered': (x) =>
    x.role === x.theirRole
      ? `you offer to trade ${x.role}s; their ${x.theirRole} on ${sq(x.theirSquare)} can take yours on ${sq(x.square)} evenly.`
      : `you offer a trade; their ${x.theirRole} on ${sq(x.theirSquare)} can take your ${x.role} on ${sq(x.square)} evenly.`,
  'pawn-tension': (x) => `this creates pawn tension; they can trade on ${sq(x.square)} if they want.`,
  'no-trade': () => 'this move doesn’t capture anything or offer a trade.',
  'king-capture': (x) => `a king can’t be taken back, so winning the ${x.captured} on ${sq(x.square)} is no trade.`,
  // attack
  fork: (x) => `you attack ${list(x.targets.map(enemyAt))} at once.`,
  'real-attack': (x) => `you now attack ${list(x.targets.slice(0, 2).map(enemyAt))}.`,
  'nominal-attack': (x) => {
    const t = x.targets.slice(0, 2);
    return `you attack ${list(t.map(enemyAt))}, but ${t.length > 1 ? 'they are' : 'it is'} protected, so nothing is threatened yet.`;
  },
  'no-attack': () => 'no new enemy piece came under attack.',
  // defend
  saved: (x) => `${list(x.pieces.map(ownAt))} ${x.pieces.length > 1 ? 'are' : 'is'} no longer in danger.`,
  'defender-unthreatened': (x) => `${ownAt(x.pieces[0])} gained a defender, but it wasn’t under threat.`,
  'defender-still-threatened': (x) => `${ownAt(x.pieces[0])} gained a defender, but a cheaper piece still attacks it.`,
  'not-saved': (x) => {
    const p = x.pieces.slice(0, 2);
    return p.length > 1
      ? `${list(p.map(ownAt))} were under threat, and this move didn’t make them safe.`
      : `${ownAt(p[0])} was under threat, and this move didn’t make it safe.`;
  },
  'nothing-threatened': () => 'nothing was under threat, and no piece gained a defender.',
  // escape
  escaped: (x, f) => {
    if (x.role === 'king') return `your king is out of check on ${sq(x.to)}.`;
    const top = topEffects(f.effects, 1, [], own(f));
    return `the ${x.role} is safe on ${sq(x.to)}${top.length ? `, and there it ${top[0].phrase}` : ''}.`;
  },
  'still-en-prise': (x) => `on ${sq(x.to)} the ${x.role} can still be taken.`,
  'was-protected': (x) => `your ${x.role} on ${sq(x.from, { at: 'before' })} was attacked but safely protected, so it wasn’t in danger.`,
  'not-threatened': (x) => `your ${x.role} on ${sq(x.from, { at: 'before' })} wasn’t under threat.`,
  // check
  check: (x, f) => (x.mate ? `${mv(x.san, f.move.color, x.uci)} is checkmate!` : `${mv(x.san, f.move.color, x.uci)} gives check.`),
  'no-check': () => 'this move doesn’t give check.',
  // gut
  gut: () => 'noted. No grade for this one, but it counts in your stats later.',
  // center
  'center-occupy': (x, f) => {
    const covers = x.gained.filter((s) => s !== x.square);
    const head = `from ${sq(x.square)} the ${x.role} holds the center${covers.length ? ` and covers ${list(sqs(covers, { side: f.move.color }))}` : ''}.`;
    const more = topEffects(f.effects, 1, ['center', 'stops-break'], own(f))[0];
    return more ? `${head} It also ${more.phrase}.` : head;
  },
  'center-control': (x, f) => `this adds control of ${list(sqs(x.gained, { side: f.move.color }))}.`,
  'center-ring': (x, f) =>
    `this move adds control of ${list(sqs(x.ring.slice(0, 3), { side: f.move.color }))} around the center, but not of the four center squares themselves.`,
  'no-center': () => 'this move adds no control of the four center squares or the squares around them.',
  // prepare castling ('castled' is shared with king safety)
  'castle-clear': (x) => `this clears the way to castle ${x.side}.`,
  'castle-partly': (x) =>
    `one more square is clear, but ${x.remaining.length > 1 ? 'pieces on' : 'a piece on'} ${list(sqs(x.remaining))} ${x.remaining.length > 1 ? 'are' : 'is'} still in the way of castling ${x.side}.`,
  'castle-no-rights': () => 'you can’t castle any more, so there is nothing to prepare.',
  'castle-not-cleared': () => 'this move doesn’t clear any square you need to castle.',
  // follow the opening
  book: (x) => (x.name ? `this move is in the book: ${x.name}.` : 'this move is in the book.'),
  'not-book': (x) =>
    x.bookMoves.length
      ? `this move isn’t in the book here; the book continued with ${orList(bookSans(x.bookMoves, x.color))}.`
      : 'this move isn’t in the book; the known lines end here.',
  'follow-on': (x) => `this keeps to your line: ${x.name}.`,
  'follow-off': (x) =>
    x.now && x.now !== x.target
      ? `that’s book, but it leaves the ${x.target} for the ${x.now}.`
      : `that’s book, but it leaves the ${x.target} line.`,
  'no-book': () => 'the opening phase is over, so there is no book line to follow.',
};

/**
 * What the move does, for a move without a tag (the question wasn't asked, or was
 * skipped): the same effects a tag line reports, as plain text with no grade.
 * "From f3 the knight covers e5 and d4." Null when the move has no effect to report.
 */
function effectsText(facts) {
  const fx = facts.effects;
  const top = topEffects(fx, 2, [], own(facts));
  if (!top.length) return null;
  return `From ${sq(fx.square)} the ${fx.role} ${joinEffects(top)}.${breakDetail(top)}`;
}

function tagLine(grade, facts) {
  const label = TAG_LABELS[grade.tag];
  const mark = MARK[grade.grade];
  const body = TAG_TEXT[grade.fact.kind](grade.fact, facts);
  return { tag: grade.tag, grade: grade.grade, label: `${label}${mark ? ` ${mark}` : ''}`, body, text: `${label}${mark ? ` ${mark}` : ''}: ${body}`, muted: false };
}

/** Upper-case the first letter of a text that may start with a token (left as it is). */
const capitalize = (t) => (/^[a-z]/.test(t) ? `${t[0].toUpperCase()}${t.slice(1)}` : t);

/**
 * The tag result on a mistake/blunder card: one muted line, no ✓/✗/~ mark.
 * "You said: develop. From d2 the knight covers e4."
 */
function mutedTagLine(grade, facts) {
  const label = TAG_LABELS[grade.tag];
  const said = label.toLowerCase();
  const body = TAG_TEXT[grade.fact.kind](grade.fact, facts);
  // Two sentences, so neither runs long on a phone.
  const text = grade.tag === 'gut' ? `You said: ${said}.` : `You said: ${said}. ${capitalize(body)}`;
  return { tag: grade.tag, grade: grade.grade, label: '', body: text, text, muted: true };
}

// ---------- missed lines ----------

/** @type {Record<string, (m: any, mover: 'white' | 'black') => { prefix: string, body: string }>} */
const MISSED_TEXT = {
  'hanging-new': (m, mover) => ({
    prefix: 'Missed',
    body: `${ownAt(m)} can now be taken, and after ${mv(m.captureSan, otherColor(mover), m.captureUci)} you lose it.`,
  }),
  'hanging-ignored': (m, mover) => ({
    prefix: 'Missed',
    body: `${ownAt(m)} was already under attack and still is: after ${mv(m.captureSan, otherColor(mover), m.captureUci)} you lose it.`,
  }),
  'missed-win': (m, mover) => ({
    prefix: 'Missed',
    body: `you could have won ${enemyAt(m, 'before')} with ${winWith(m, mover)}.`,
  }),
  fork: (m) => ({ prefix: 'Also', body: `this move attacks ${list(m.targets.map(enemyAt))} at once (a fork).` }),
  check: (m, mover) => ({ prefix: 'Also', body: m.mate ? `${mv(m.san, mover, m.uci)} is checkmate.` : `${mv(m.san, mover, m.uci)} gives check.` }),
  capture: (m) => ({ prefix: 'Also', body: `this move takes ${enemyAt(m)}.` }),
  trade: (m) => ({ prefix: 'Also', body: `this move is an even trade: your ${m.role} for the ${m.captured} on ${sq(m.square)}.` }),
  attack: (m) => ({ prefix: 'Also', body: `this move attacks ${list(m.targets.slice(0, 2).map(enemyAt))}.` }),
  'castling-rights': (m) => ({
    prefix: 'Note',
    body:
      m.role === 'king'
        ? 'your king moved, so you can no longer castle.'
        : `you can no longer castle ${list(m.sides)}.`,
  }),
};

// ---------- better move & refutation ----------

function betterText(best) {
  const reasons = [];
  if (best.mates) reasons.push('forces checkmate');
  let wins = false;
  if (!best.mates && best.material > 0) {
    const gain = describeGain(best.captures, best.move.color);
    if (gain) {
      reasons.push(`wins ${gain}`);
      wins = true;
    }
  }
  // A capture is a reason by itself, even when the line nets nothing (otherwise
  // "Better was Nxe5." would come out bare).
  const c = best.move.capture;
  if (c && !wins && !best.mates) reasons.push(`takes ${enemyAt(c, 'before')}`);
  let attackSaid = false;
  const atBest = (p) => enemyAt(p, 'best');
  if (best.fork) reasons.push(`attacks ${list(best.fork.targets.map(atBest))} at once`);
  else if (best.move.check) reasons.push('gives check');
  else {
    const real = best.attacks.filter((a) => a.real);
    if (real.length) reasons.push(`attacks ${list(real.slice(0, 2).map(atBest))}`);
    attackSaid = real.length > 0;
  }
  if (best.escape.escaped && best.move.role !== 'king') reasons.push(`gets your ${best.move.role} out of danger`);
  if (best.saved.length) reasons.push(`protects ${list(best.saved.slice(0, 2).map((p) => ownAt(p, 'best')))}`);
  if (best.king.castled) reasons.push('castles');
  // Then what the move does from its new square (the same effects as the tag lines).
  const saved = new Set(best.saved.map((p) => p.square));
  const skip = attackSaid || best.fork ? ['attacks'] : [];
  for (const t of topEffects(best.effects, 3, skip, { at: 'best', mover: best.move.color })) {
    if (reasons.length >= 2) break;
    if (t.effect.kind.startsWith('defends') && saved.has(t.effect.square)) continue;
    reasons.push(t.phrase);
  }
  if (best.development.developed && reasons.length < 2) reasons.push(`develops your ${best.move.role}`);
  const why = reasons.slice(0, 2);
  const san = mv(best.san, best.move.color, best.uci);
  return why.length ? `Better was ${san}: it ${list(why)}.` : `Better was ${san}.`;
}

function refutationText(r, engine, mover) {
  const enemy = otherColor(mover);
  const sanLine = mvSeq(r.line, enemy, r.lineUci);
  const reply = mv(r.replySan, enemy, r.replyUci);
  const head = r.line.length > 1 ? `After ${reply}, the line runs ${sanLine}` : `After ${reply}`;
  if (r.mated) return { sanLine, text: `${head}, and it leads to checkmate.` };
  if (r.material < 0) {
    // Counted from before the player's move, so "your queen for a pawn" nets out.
    const lost = describeGain(r.captures, enemy, 'your');
    if (lost) return { sanLine, text: `${head}: you lose ${lost}.` };
  }
  return {
    sanLine,
    text: `${head}: your winning chances drop from ${pct(engine.evalBefore.winPct)} to ${pct(engine.evalAfter.winPct)}.`,
  };
}

// ---------- shapes ----------

function shapeBuilder() {
  const shapes = [];
  const seen = new Set();
  const add = (s) => {
    const key = `${s.orig}${s.dest ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    shapes.push(s);
  };
  return {
    shapes,
    arrow: (uci, brush) => uci && add({ orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush }),
    circle: (square, brush) => square && add({ orig: square, brush }),
  };
}

// ---------- why (bad moves) ----------

/** The why chain's fallback text (step 5). */
export const WHY_FALLBACK = 'The problem only shows a few moves deep. Watch Stockfish’s line.';

function hangingWhy(h, enemy) {
  const s = mv(h.captureSan, enemy, h.captureUci);
  const at = sq(h.square);
  if (h.status === 'ignored') return `Your ${h.role} on ${at} was already under attack and still isn’t safe; ${s} takes it.`;
  if (!h.defenders) return `Your ${h.role} on ${at} is left undefended; ${s} takes it.`;
  return `Your ${h.role} on ${at} isn’t defended well enough; ${s} wins it.`;
}

/** Step 2: the strongest fact of the refutation's first move, or null. */
function replyWhy(rep, longLoss, enemy) {
  const s = mv(rep.san, enemy, rep.uci);
  // The reply's facts are about the position after it.
  const ownAt = (p) => ownAtPos(p, 'reply');
  if (rep.mate) return { kind: 'mate', text: `${s} is checkmate.` };
  if (rep.fork && rep.fork.length >= 2) {
    const others = rep.fork.filter((t) => t.role !== 'king');
    if (others.length < rep.fork.length) return { kind: 'check-attack', text: `${s} gives check and attacks ${list(others.slice(0, 2).map(ownAt))}.` };
    return { kind: 'fork', text: `${s} attacks ${list(rep.fork.slice(0, 2).map(ownAt))} at once.` };
  }
  const a = rep.attacks[0];
  if (a) {
    // Second clause: the player's move blocked its retreat; or it is trapped AND
    // actually lost in the line. Otherwise the attack alone.
    let text = `${s} attacks ${ownAt(a)}.`;
    if (a.blockedBy) text = `${s} attacks ${ownAt(a)}, and ${ownAt(a.blockedBy)} now blocks its retreat.`;
    else if (a.trapped && a.lost) text = `${s} attacks ${ownAt(a)}, and it has no safe square.`;
    return { kind: 'attack', square: a.square, text };
  }
  if (rep.capture && longLoss) return { kind: 'capture', text: `${s} takes ${ownAt(rep.capture)}.` };
  return null;
}

/**
 * Why a bad move is bad: the first step of the chain that matches, at most 2 lines.
 * 1 confirmed hanging piece · 2 what the refutation's first move does · 3 confirmed
 * missed win · 4 net material over the PV · 5 fallback (mistakes and blunders only).
 * When a confirmed missed win exists and the line loses the player nothing, the loss
 * IS the missed win, so step 3 is tried before step 2.
 * Null for best/good moves, decided games, and inaccuracies where nothing matches.
 * @param {ReturnType<typeof import('./facts.js').moveFacts>} facts
 * @returns {{ step: 1 | 2 | 3 | 4 | 5, kind: string, lines: string[], autoplay: boolean } | null}
 */
export function whyChain(facts) {
  return finalizeTexts(whyRaw(facts), {});
}

/** whyChain with its texts still marked (core/tokens.js). */
function whyRaw(facts) {
  const e = facts.engine;
  if (!e || e.decided) return null;
  const severity = SEVERITY[e.classification];
  if (!severity) return null;
  const enemy = otherColor(facts.move.color);
  const r = e.refutation;
  const long = r?.long;
  const lost = long && long.material < 0 ? describeGain(long.captures, enemy) : null;
  const lossLine = lost ? `Over the next few moves you lose ${lost}.` : null;
  const out = (step, kind, lines) => ({ step, kind, lines: lines.filter(Boolean).slice(0, 2), autoplay: step === 5 });

  // 1. A confirmed hanging piece (new first, then one left en prise).
  const h = facts.hanging.find((x) => x.confirmed && x.status === 'new') ?? facts.hanging.find((x) => x.confirmed);
  if (h) return { ...out(1, 'hanging', [hangingWhy(h, enemy)]), mark: { square: h.square, uci: h.captureUci, brush: 'red' } };

  const mw = facts.missedWins.find((m) => m.confirmed);
  const missedText = mw && `You could have won ${enemyAt(mw, 'before')} with ${winWith(mw, facts.move.color)} instead.`;
  const missedWhy = () => ({ ...out(3, 'missed-win', [missedText]), mark: { square: mw.square, uci: mw.firstUci ?? mw.winUci, brush: 'green' } });
  if (mw && !(long && long.material < 0)) return missedWhy();

  // 2. What the refutation's first move does.
  if (r?.reply) {
    const w = replyWhy(r.reply, Boolean(lost), enemy);
    if (w) {
      const second = r.mated && w.kind !== 'mate' ? 'Stockfish’s line ends in checkmate.' : lossLine;
      return { ...out(2, w.kind, [w.text, second]), mark: { square: w.square ?? null, uci: r.replyUci, brush: 'red' } };
    }
  }
  // 3. A confirmed missed win.
  if (mw) return missedWhy();
  // 4. Net material over the line.
  if (lossLine) return out(4, 'material', [lossLine]);
  if (r?.mated) return out(4, 'mated', ['Stockfish’s line ends in checkmate.']);
  // 5. Fallback, mistakes and blunders only.
  if (severity >= 2) return out(5, 'fallback', [WHY_FALLBACK]);
  return null;
}

// ---------- main ----------

/** The book headline: "📖 Classical Sicilian · on your line". */
function bookLabel(o) {
  const name = o.label ?? 'Book move';
  const f = o.following;
  return `📖 ${name}${f ? (f.on ? ' · on your line' : ' · off your line') : ''}`;
}

/**
 * @param {ReturnType<typeof import('./facts.js').moveFacts>} facts  with `ideas`
 *   (core/ideas.js moveIdeas) when the caller computed them
 * @param {import('./grade.js').TagGrade[]} grades
 * @param {ReturnType<typeof import('./grade.js').missed>} missedItems
 * @param {{ effects?: boolean, guide?: { texts: string[] } | null }} [o]
 *   `effects`: a move without a tag gets the line on what it does (its ideas, else its
 *   effects); `guide`: the authored guide note for this move (marked text), if any
 */
export function buildFeedback(facts, grades, missedItems, { effects = false, guide = null } = {}) {
  const e = facts.engine;
  const mover = facts.move.color;
  const decided = Boolean(e?.decided);
  const o = facts.opening;
  // A book move (opening phase) whose win% loss stays below the mistake line is graded
  // as a book move: no inaccuracy label, no Why, no better move.
  const book = Boolean(o?.phase && o.inBook && (!e || e.loss < LOSS_MISTAKE));
  const dubious = Boolean(o?.phase && o.inBook && !book);
  const severity = e && !decided && !book ? SEVERITY[e.classification] : 0;
  const sb = shapeBuilder();

  // The opening section names the line ("Fits the …"), so the headline stays short.
  // In book, the headline names the opening and, with a followed line, whether the move
  // keeps to it; the "Follow the opening" tag result is the headline then.
  const headline = book
    ? {
        classification: 'book',
        book: true,
        label: bookLabel(o),
        evalBefore: e ? scoreText(e.evalBefore.score) : '—',
        evalAfter: e ? scoreText(e.evalAfter.score) : '—',
        winBefore: e?.evalBefore.winPct ?? null,
        winAfter: e?.evalAfter.winPct ?? null,
        loss: e?.loss ?? null,
        text: bookLabel(o),
      }
    : e && decided
    ? {
        classification: e.classification,
        decided: true,
        label: 'Game decided',
        evalBefore: scoreText(e.evalBefore.score),
        evalAfter: scoreText(e.evalAfter.score),
        winBefore: e.evalBefore.winPct,
        winAfter: e.evalAfter.winPct,
        loss: e.loss,
        text: `The game is already decided (your winning chances: ${pct(e.evalBefore.winPct)}).`,
      }
    : e
    ? {
        classification: e.classification,
        label: CLASS_LABELS[e.classification],
        evalBefore: scoreText(e.evalBefore.score),
        evalAfter: scoreText(e.evalAfter.score),
        winBefore: e.evalBefore.winPct,
        winAfter: e.evalAfter.winPct,
        loss: e.loss,
        text: `${CLASS_LABELS[e.classification]}: ${mv(facts.move.san, mover, facts.move.uci)}. Your winning chances: ${pct(e.evalBefore.winPct)} → ${pct(e.evalAfter.winPct)}.`,
      }
    : { classification: null, label: 'No engine verdict', evalBefore: '—', evalAfter: '—', loss: null, text: `${mv(facts.move.san, mover, facts.move.uci)}: no engine verdict for this move.` };

  const why = book ? null : whyRaw(facts);
  // Mistakes and blunders (and inaccuracies) lead with Why; on mistakes and blunders
  // the tag result shrinks to one muted line.
  const whyFirst = severity >= 1;
  const mutedTags = severity >= 2;
  const shownGrades = book ? grades.filter((gr) => gr.tag !== 'follow-opening') : grades;
  const tagLines = shownGrades.map((gr) => {
    const line = mutedTags ? mutedTagLine(gr, facts) : tagLine(gr, facts);
    if (mutedTags) return line;
    if (gr.grade === 'confirmed' || gr.grade === 'partly') {
      const x = gr.fact;
      if (x.kind === 'fork' || x.kind === 'real-attack') {
        for (const t of x.targets) {
          const a = facts.attacks.find((at) => at.square === t.square);
          if (a) sb.arrow(`${a.by[0]}${a.square}`, 'yellow');
        }
      }
      if (x.kind === 'saved') for (const p of x.pieces) sb.circle(p.square, 'green');
      if (x.kind === 'escaped') sb.circle(x.to, 'green');
    }
    return line;
  });

  if (why?.mark) {
    sb.circle(why.mark.square, why.mark.brush);
    sb.arrow(why.mark.uci, why.mark.brush);
  }
  // Items the Why line already says are not repeated; mistake and blunder cards stay
  // on the problem (no "Also:" lines).
  // An attack the tag line already reports (its effects) isn't repeated as "Also".
  // (Likewise the effects line of a move without a tag.)
  const saysAlready = [...tagLines.filter((l) => !l.muted).map((l) => l.body), ...(effects && !grades.length ? [effectsText(facts) ?? ''] : [])];
  const tagSays = (m) =>
    (m.kind === 'attack' || m.kind === 'fork') && m.targets.every((t) => saysAlready.some((b) => plain(b).includes(`${t.role} on ${t.square}`)));
  const shown = missedItems.filter(
    (m) =>
      !tagSays(m) &&
      !(why?.step === 1 && m.kind.startsWith('hanging')) &&
      !(why?.step === 3 && m.kind === 'missed-win') &&
      // Mistake cards stay on the problem; book moves need no "Also" either.
      !((severity >= 2 || book) && MISSED_TEXT[m.kind](m, mover).prefix === 'Also'),
  );
  const missedLines = shown.map((m) => {
    const { prefix, body } = MISSED_TEXT[m.kind](m, mover);
    if (m.kind === 'hanging-new' || m.kind === 'hanging-ignored') {
      sb.circle(m.square, 'red');
      sb.arrow(m.captureUci, 'red');
    } else if (m.kind === 'missed-win') {
      sb.circle(m.square, 'green');
      sb.arrow(m.firstUci ?? m.winUci, 'green');
    } else if (m.kind === 'fork' || m.kind === 'attack') {
      for (const t of m.targets) {
        const a = facts.attacks.find((at) => at.square === t.square);
        if (a) sb.arrow(`${a.by[0]}${a.square}`, 'yellow');
      }
    }
    return { kind: m.kind, prefix, body, text: `${prefix}: ${body}` };
  });

  // What the move prepares (core/ideas.js), minus what the guide note already says. In
  // the opening phase on every card; after it, in place of the effects line. No idea: a
  // move without a tag gets its effects instead (muted on mistake cards, like the tag
  // result there).
  // Mistake and blunder cards stay on the problem: no guide note there.
  const note = severity >= 2 ? null : guide;
  const ideas = uncovered(facts.ideas ?? [], note ? note.texts.map(plain).join(' ') : null);
  const ideaShown = ideas.length && (o?.phase || (effects && !grades.length)) ? ideaTexts(ideas, mover) : [];
  const ideaLine = ideaShown.length ? { texts: ideaShown, muted: severity >= 2, ids: ideas.slice(0, ideaShown.length).map((x) => x.id) } : null;
  const fx = effects && !grades.length && !ideaLine ? effectsText(facts) : null;
  const effectsLine = fx ? { text: fx, muted: severity >= 2 } : null;

  let better = null;
  if (e && severity >= 1 && facts.best) {
    better = { san: facts.best.san, text: betterText(facts.best) };
    sb.arrow(facts.best.uci, 'green');
  }

  // When the loss is explained by a win the player passed up (and nothing of theirs
  // hangs), the opponent's line adds noise rather than insight: skip it.
  const missedWinOnly =
    facts.missedWins.some((m) => m.confirmed) && !facts.hanging.some((h) => h.confirmed);
  let refutation = null;
  if (e && severity >= 2 && e.refutation && !missedWinOnly) {
    refutation = refutationText(e.refutation, e, mover);
    sb.arrow(e.refutation.replyUci, 'red');
  }

  // Converting a won game: the engine had a forced mate and this move dropped it or
  // made it much longer.
  let faster = null;
  const fm = e && !better ? fasterMate(facts) : null;
  if (fm) {
    faster = { san: fm.san, mateIn: fm.mateIn, text: `Faster was ${mv(fm.san, mover, fm.uci)}: mate in ${fm.mateIn}.` };
    sb.arrow(fm.uci, 'green');
  }

  const opening = o ? openingSection(o, dubious, book) : null;

  // Lines the line player can show.
  const lines = {
    refutation: refutation && e.refutation.show.uci.length ? e.refutation.show : null,
    better: better && facts.best.show.uci.length ? facts.best.show : null,
    reply: null,
    ...(opening ? opening.lines : {}),
  };
  // Mistakes and blunders play the refutation once when the card opens (and the
  // fallback Why depends on it).
  const autoplay = severity >= 2 || why?.autoplay ? (lines.refutation ? 'refutation' : lines.better ? 'better' : null) : null;

  // Texts come out plain; their tokens go to `segs` (keyed by text).
  const segs = {};
  const out = finalizeTexts(
    {
      headline, why, whyFirst, tagLines, effectsLine, ideaLine, missedLines, better, refutation, faster,
      severity,
      phase: Boolean(o?.phase),
      guide: note ? { texts: note.texts } : null,
      opening: opening && opening.texts.length ? { texts: opening.texts, book: opening.book, leads: opening.leads, fit: opening.fit } : null,
      practice: null,
      prediction: null, lines, autoplay, shapes: sb.shapes,
    },
    segs,
  );
  return { ...out, segs, fens: cardFens(facts) };
}

/**
 * The positions a move card's tokens can refer to: before and after the move, after
 * the better move, after the refutation's reply.
 */
function cardFens(facts) {
  const after = fenAfterMove(facts.fen, facts.move.uci);
  return {
    before: facts.fen || null,
    after,
    best: facts.best ? fenAfterMove(facts.fen, facts.best.uci) : null,
    reply: facts.engine?.refutation ? fenAfterMove(after, facts.engine.refutation.replyUci) : null,
  };
}

// ---------- opening phase ----------

/**
 * The card's opening lines (2–3 short ones; the full lists live in the ticker sheet):
 * how the move fits (the line followed or the current opening; leaving a followed line;
 * out of book, with the book moves to show; a named line Stockfish rates poorly), the
 * other families it can still transpose to, the lines it continues as, and the
 * end-of-phase summary. Names on the transpose / continue lines can be followed.
 * @param {NonNullable<ReturnType<typeof import('./phase.js').openingFacts>>} o
 * @param {boolean} dubious  in book, but the win% loss is a mistake or worse
 * @param {boolean} [bookHeadline]  the headline already names the opening ("Fits the …" goes)
 */
function openingSection(o, dubious, bookHeadline = false) {
  const texts = [];
  const book = [];
  const lines = {};
  /** @type {{ index: number, prefix: string, choices: { label: string, name: string, index: number }[] }[]} */
  const leads = [];
  /** Whether texts[0] says how the move fits the book (it goes first on the card). */
  let fit = false;
  const named = (prefix, list) => {
    if (!list?.length) return;
    texts.push(`${prefix} ${list.map((c) => c.label).join(', ')}.`);
    leads.push({ index: texts.length - 1, prefix, choices: list });
  };
  if (o.phase && o.inBook) {
    const f = o.following;
    const n0 = texts.length;
    if (dubious) {
      texts.push(o.name ? `This is a named line (${o.name}), but Stockfish rates it poorly.` : 'This is a book line, but Stockfish rates it poorly.');
    } else {
      if (f && !f.on) texts.push(o.short && o.short !== f.short ? `Book, but leaves the ${f.short} for the ${o.short}.` : `Book, but leaves the ${f.short} line.`);
      else if (!bookHeadline) {
        if (f) texts.push(`Fits the ${f.name}.`);
        else texts.push(o.current ? `Fits the ${o.current}.` : 'In book.');
      }
      if (texts.length > n0) fit = true;
      named('Can still transpose to:', o.transposes);
      named('Continues as:', o.continues);
    }
    if (dubious) fit = true;
  }
  if (o.phase && !o.inBook) {
    fit = true;
    texts.push(o.bookMoves.length ? `Out of book: the book continued with ${orList(bookSans(o.bookMoves, o.color))}.` : 'Out of book: the known lines end here.');
    o.bookMoves.forEach((m, i) => {
      const kind = `book${i}`;
      book.push({ kind, label: sanLabel(m.san, o.color) });
      lines[kind] = { start: m.fen, uci: [m.uci], title: `Book move ${sanLabel(m.san, o.color)}` };
    });
  }
  if (o.summary) texts.push(summaryText(o.summary));
  return { texts, book, lines, leads, fit };
}

/** "Opening: you followed the Najdorf for 8 moves and left it at move 9 with …h6 (book: …e6, …e5)." */
function summaryText(x) {
  const what = x.label ? `the ${x.label}` : 'the book';
  const mvs = mv(x.san, x.color, x.uci);
  if (x.by === 'limit') return `Opening: you followed ${what} for ${movesWord(x.followed)}, in book up to move ${x.maxMove}.`;
  if (x.by === 'opponent') {
    return x.followed
      ? `Opening: you followed ${what} for ${movesWord(x.followed)}; your opponent left it at move ${x.moveNo} with ${mvs}.`
      : `Opening: your opponent left the book at move ${x.moveNo} with ${mvs}.`;
  }
  const alt = x.bookMoves.length ? ` (book: ${bookSans(x.bookMoves, x.color).join(', ')})` : '';
  return x.followed
    ? `Opening: you followed ${what} for ${movesWord(x.followed)} and left it at move ${x.moveNo} with ${mvs}${alt}.`
    : `Opening: you left the book at move ${x.moveNo} with ${mvs}${alt}.`;
}

/**
 * Practice mode: the player left the chosen line before its target. Adds the card's
 * deviation line and the line's continuation to the line player.
 * @param {ReturnType<typeof buildFeedback>} fb
 * @param {ReturnType<typeof import('./practice.js').practiceDeviation>} dev
 * @param {string[]} [rest]  the line's remaining moves from the deviation point (UCI)
 */
export function withPractice(fb, dev, rest = []) {
  if (!dev) return fb;
  const path = { start: dev.fen, uci: rest.length ? rest : [dev.uci], title: `The ${dev.name} line` };
  const shapes = [...fb.shapes, { orig: dev.uci.slice(0, 2), dest: dev.uci.slice(2, 4), brush: 'green' }];
  const segs = { ...fb.segs };
  const text = finalizeTexts(dev.marked ?? dev.text, segs);
  return { ...fb, practice: { text, name: dev.name }, lines: { ...fb.lines, path }, shapes, segs };
}

/** Every user-visible text of a feedback object (for tests and plain-text copies). */
export function feedbackTexts(fb) {
  return [
    fb.headline.text,
    ...(fb.why ? fb.why.lines : []),
    ...fb.tagLines.map((l) => l.text),
    ...(fb.effectsLine ? [fb.effectsLine.text] : []),
    ...(fb.ideaLine ? fb.ideaLine.texts : []),
    ...fb.missedLines.map((l) => l.text),
    ...(fb.better ? [fb.better.text] : []),
    ...(fb.refutation ? [fb.refutation.text] : []),
    ...(fb.faster ? [fb.faster.text] : []),
    ...(fb.opening ? fb.opening.texts : []),
    ...(fb.practice ? [fb.practice.text] : []),
    ...(fb.prediction ? fb.prediction.texts : []),
  ];
}

// ---------- prediction ----------

const PRED_MARK = { best: '✓', top3: '~', other: '✗' };

/** One sentence on why the opponent's best reply is strong (from replyReason). */
function replyReasonText(r, color, uci) {
  const opp = (san) => mv(san, color, uci);
  const yours = (p) => ownAt(p, 'reply');
  switch (r.kind) {
    case 'takes':
      return `${opp(r.san)} takes your ${r.role}.`;
    case 'fork':
      return `${opp(r.san)} attacks ${list(r.targets.map(yours))} at once.`;
    case 'check':
      return r.mate ? `${opp(r.san)} is checkmate.` : `${opp(r.san)} gives check.`;
    case 'attack':
      return `${opp(r.san)} attacks ${list(r.targets.map(yours))}.`;
  }
  return null;
}

function mistakeText(pred) {
  const head = `${mv(pred.san, pred.color, pred.uci)} would actually be a mistake for them`;
  const r = pred.mistake.reason;
  if (!r) return `${head}.`;
  if (r.kind === 'hanging') return `${head}: you could then take their ${r.role} on ${sq(r.square, { at: 'pred' })} with ${mv(r.captureSan, otherColor(pred.color), r.captureUci)}.`;
  if (r.kind === 'mated') return `${head}: it lets you force checkmate.`;
  const won = describeGain(r.captures, otherColor(r.color), 'their');
  return won ? `${head}: you would win ${won}.` : `${head}.`;
}

/**
 * The book status of the moves the prediction card names (opening phase only). Book
 * status never changes the grade; it only says which moves are known lines.
 * "…Bc5 is book (Italian Game: Giuoco Piano)." / "…Bc5 is out of book." /
 * "Best was …Nf6 (book: Two Knights Defense)." / "Both are book: the Giuoco Piano and
 * the Two Knights Defense."
 * @param {ReturnType<typeof import('./predict.js').gradePrediction>} pred
 * @param {ReturnType<typeof import('./phase.js').predictionBook>} bk
 */
function predictionBookTexts(pred, bk) {
  const g = bk?.guess;
  if (!g) return [];
  const opp = (x) => mv(x.san, pred.color, x.uci);
  const status = (x) => (x.inBook ? `${opp(x)} is book${x.name ? ` (${x.name})` : ''}.` : `${opp(x)} is out of book.`);
  if (pred.grade === 'best' || pred.grade === 'ungraded') return [status(g)];
  const b = bk.best;
  if (!b) return [status(g)];
  if (g.inBook && b.inBook && g.short && b.short) {
    return [g.short === b.short ? `Both are book (the ${g.short}).` : `Both are book: the ${g.short} and the ${b.short}.`];
  }
  const best = b.inBook ? `Best was ${opp(b)} (book${b.name ? `: ${b.name}` : ''}).` : `Best was ${opp(b)} (out of book).`;
  return [status(g), best];
}

/**
 * Feedback lines and shapes for a graded prediction (core/predict.js).
 * @param {ReturnType<typeof import('./predict.js').gradePrediction>} pred
 * @param {ReturnType<typeof import('./phase.js').predictionBook>} [book]  book status of
 *   the guess and the best reply (opening phase), or null
 */
export function predictionFeedback(pred, book = null) {
  const sb = shapeBuilder();
  const lines = [];
  const b = pred.best;
  const guess = () => mv(pred.san, pred.color, pred.uci);
  const best = () => mv(b.san, pred.color, b.uci);
  if (pred.uci) sb.arrow(pred.uci, 'blue');
  // The card's title says "Your prediction" and the mark carries the grade.
  switch (pred.grade) {
    case 'best':
      lines.push(`${guess()} is their best reply.`);
      break;
    case 'top3':
      lines.push(`${guess()} is a good reply, but the best was ${best()}.`);
      break;
    case 'other':
      lines.push(`You guessed ${guess()}. The best reply was ${best()}.`);
      break;
    case 'ungraded':
      lines.push(`${guess()}: there is no engine verdict to check it against.`);
      break;
    default:
      lines.push('Not sure (skipped).');
  }
  lines.push(...predictionBookTexts(pred, book));
  if (pred.grade === 'top3' || pred.grade === 'other') {
    sb.arrow(b.uci, 'paleBlue');
    const why = pred.reason ? replyReasonText(pred.reason, pred.color, b.uci) : null;
    if (why) lines.push(why);
    if (pred.mistake) lines.push(mistakeText(pred));
  }
  const segs = {};
  const texts = finalizeTexts(lines, segs);
  const after = pred.line?.start ?? null;
  const fens = { after, reply: b ? fenAfterMove(after, b.uci) : null, pred: pred.uci ? fenAfterMove(after, pred.uci) : null };
  return { grade: pred.grade, mark: PRED_MARK[pred.grade] ?? '', texts, line: pred.line ?? null, shapes: sb.shapes, segs, fens };
}

/**
 * The feedback with its prediction attached (the prediction gets a card of its own,
 * see core/cards.js; its shapes and line stay separate from the move card's).
 * @param {ReturnType<typeof buildFeedback>} fb
 * @param {ReturnType<typeof predictionFeedback> | null} pfb
 */
export function withPrediction(fb, pfb) {
  if (!pfb) return fb;
  return { ...fb, prediction: pfb };
}
