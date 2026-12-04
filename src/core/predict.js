// The prediction step: the player guesses the opponent's reply; we grade the guess
// against the analyst's top replies and, where it helps, say why the best reply is
// strong. Every reason comes from moveFacts. Pure: runs in Node.
import { Chess } from 'chessops/chess';
import { parseFen, makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { makeUci, opposite } from 'chessops/util';
import { toLegalMove } from './game.js';
import { moveFacts } from './facts.js';
import { moveRank, LOSS_BLUNDER } from './assess.js';
import { lineFrames } from './line.js';
import { sanLabel } from './notation.js';

/**
 * @typedef {import('./uci.js').InfoLine} InfoLine
 * @typedef {'best' | 'top3' | 'other' | 'none' | 'ungraded'} PredictionGrade
 *   'ungraded': a guess was made but there is no analysis to grade it against.
 */

/** Opponent's win-% drop (vs their best) that makes a predicted move "a mistake for them". */
export const PREDICTION_MISTAKE = LOSS_BLUNDER;

/** Limits for the extra short analysis of the predicted move. */
export const PREDICTION_DEPTH = 10;
export const PREDICTION_MOVETIME = 500;

/** @param {string | Chess} p */
function toPos(p) {
  if (typeof p !== 'string') return p.clone();
  return Chess.fromSetup(parseFen(p).unwrap()).unwrap();
}

/** Normalised UCI + SAN for a move in `pos`, or null if it isn't legal. */
function legal(pos, uci) {
  try {
    const mv = toLegalMove(pos, uci);
    return { uci: makeUci(mv), san: makeSan(pos, mv) };
  } catch {
    return null;
  }
}

/**
 * Why a reply is strong, from its static facts, in the "missed" priority order:
 * it takes something, it creates a fork, it gives check, it creates a real attack.
 * Null if none of these hold (then no sentence is shown).
 * @param {ReturnType<typeof moveFacts>} f  facts of the reply (the opponent is the mover)
 */
export function replyReason(f) {
  const m = f.move;
  if (m.capture) return { kind: 'takes', san: m.san, role: m.capture.role, square: m.capture.square };
  if (f.fork) return { kind: 'fork', san: m.san, targets: f.fork.targets };
  if (m.check) return { kind: 'check', san: m.san, mate: m.mate };
  const real = f.attacks.filter((a) => a.real && a.role !== 'king');
  if (real.length) return { kind: 'attack', san: m.san, targets: real.slice(0, 2).map(({ square, role }) => ({ square, role })) };
  return null;
}

/**
 * Why the predicted move would be a mistake for the opponent, from the facts of
 * that move with both analyses. Null if the facts don't say (the sentence then
 * stops after "a mistake for them").
 * @param {ReturnType<typeof moveFacts>} f
 */
function mistakeReason(f) {
  const h = f.hanging.find((x) => x.confirmed);
  if (h) return { kind: 'hanging', role: h.role, square: h.square, captureSan: h.captureSan, captureUci: h.captureUci };
  const r = f.engine?.refutation;
  if (r?.mated) return { kind: 'mated' };
  if (r && r.material < 0) return { kind: 'material', captures: r.captures, color: f.move.color };
  return null;
}

/**
 * Grade the player's guess of the opponent's reply.
 * @param {string | null} predictedUci  null = "Not sure"
 * @param {Record<number, InfoLine> | null | undefined} afterAnalysis  analyst lines for
 *   `posAfter` (the opponent to move), keyed by multipv
 * @param {string | Chess} posAfter  the position after the player's move
 * @param {Record<number, InfoLine> | null} [predictedAnalysis]  short analysis of the
 *   position after the predicted move (the player to move); enables the "mistake" branch
 */
export function gradePrediction(predictedUci, afterAnalysis, posAfter, predictedAnalysis = null) {
  const pos = toPos(posAfter);
  const opp = pos.turn;
  const player = opposite(opp);
  const guess = predictedUci ? legal(pos, predictedUci) : null;
  const top = afterAnalysis?.[1] ? legal(pos, afterAnalysis[1].pv[0]) : null;

  /** Everything the prediction texts may name (the grounding test reads this). */
  const facts = { best: null, predicted: null };
  const out = {
    grade: /** @type {PredictionGrade} */ ('none'),
    uci: guess?.uci ?? null,
    san: guess?.san ?? null,
    /** The opponent's colour (the side the guess is for), for move labels. */
    color: opp,
    rank: /** @type {number | null} */ (null),
    best: top,
    /** The opponent's best reply and its continuation, for the line player. */
    line: null,
    reason: null,
    mistake: null,
    facts,
  };
  if (!guess) return out;
  if (!top) return { ...out, grade: 'ungraded' };
  const start = makeFen(pos.toSetup());
  const { uci, san } = lineFrames(start, afterAnalysis[1].pv);
  out.line = { start, uci, san };

  const rank = moveRank(afterAnalysis, guess.uci);
  out.rank = rank || null;
  out.grade = rank === 1 ? 'best' : rank ? 'top3' : 'other';
  if (out.grade === 'best') return out;

  // Why the best reply is strong (static facts of that move).
  facts.best = moveFacts(pos, top.uci);
  out.reason = replyReason(facts.best);

  // Would the guess be a mistake for them? Needs the short analysis of the guess.
  if (predictedAnalysis !== null) {
    facts.predicted = moveFacts(pos, guess.uci, { before: afterAnalysis, after: predictedAnalysis });
    const e = facts.predicted.engine;
    if (e && e.loss >= PREDICTION_MISTAKE) {
      out.mistake = { loss: e.loss, reason: mistakeReason(facts.predicted) };
    }
  }
  return out;
}

/**
 * Whether the opponent's real move matched the guess, for the move-list line, with
 * the line their reply follows in the opening phase ("(book: Two Knights Defense)").
 * @param {{ uci: string | null, san: string | null } | null} prediction
 * @param {{ uci: string, san: string }} actual
 * @param {'white' | 'black'} color  the opponent's colour
 * @param {{ inBook: boolean, name: string | null } | null} [book]  the reply's book
 *   status (core/phase.js moveBookStatus), or null outside the opening phase
 */
export function matchPrediction(prediction, actual, color, book = null) {
  const matchedPrediction = Boolean(prediction?.uci) && prediction.uci === actual.uci;
  const note = book ? (book.inBook ? (book.name ? ` (book: ${book.name})` : ' (book)') : ' (out of book)') : '';
  let text = null;
  if (prediction?.uci) {
    const head = `You predicted ${sanLabel(prediction.san, color)}, and they played ${sanLabel(actual.san, color)}${note}`;
    text = matchedPrediction ? `${head} ✓` : `${head}.`;
  }
  const out = { uci: actual.uci, san: actual.san, matchedPrediction, text };
  // The line the reply follows, kept in the record (opening phase only).
  return book ? { ...out, book: book.inBook ? book.name : null } : out;
}
