// Wiring: game state (core) ⇄ engines ⇄ UI.
//
// Move loop: player moves → analyst starts at once → (critical-moments
// mode: decide from the "before" analysis whether to ask at all) → "Why?" (tap one
// tag) → "What will they play?" prediction on the board (goes in on release, after a
// 2-second undo bar) → feedback card (bad moves lead with Why; lines can be played on
// the board) → Continue (or tap the board) → opponent replies → the "You predicted …"
// line. Skip goes straight to the reply. Undo / Try again take moves back.
import './style.css';
import * as G from './core/game.js';
import { normalizeScore } from './core/uci.js';
import { bestScore, terminalScore, winLoss, moveRank, classify } from './core/assess.js';
import { moveFacts, factsSummary } from './core/facts.js';
import { gradeTags, missed, validateTags } from './core/grade.js';
import { buildFeedback, predictionFeedback, withPrediction, withPractice } from './core/feedback.js';
import { gradePrediction, matchPrediction, PREDICTION_DEPTH, PREDICTION_MOVETIME } from './core/predict.js';
import { sanLabel } from './core/notation.js';
import { snapshot, restore, GAME_KEY } from './core/saved.js';
import { registerServiceWorker } from './pwa/register.js';
import { criticalMoment } from './core/critical.js';
import { parseSettings, questionsFor, SETTINGS_KEY, parsePractice, PRACTICE_KEY } from './core/settings.js';
import { lazyBook } from './core/openings.js';
import { openingPhase, openingFacts, currentOpening, opponentLeftBook } from './core/phase.js';
import { bookReply, bookHints, practiceDeviation, practiceStatus } from './core/practice.js';
import { lineFrames, numberedMoves } from './core/line.js';
import { Engine } from './engine/engine.js';
import { createBoard } from './ui/board.js';
import { renderStatus, renderMoves, renderPanel } from './ui/views.js';
import { renderCoach } from './ui/coach.js';
import { renderSettings } from './ui/settings.js';
import { renderLinePlayer } from './ui/lineplayer.js';
import { renderPicker, resetPicker } from './ui/picker.js';

/** Analyst limits: the search stops at whichever is reached first (verified in Node). */
const ANALYST_DEPTH = 14;
const ANALYST_MOVETIME = 1500;
const ANALYST_MULTIPV = 3;
/** Opponent thinking time per move, ms. */
const OPPONENT_MOVETIME = 500;
/** How long the "Your guess: … · Undo" bar stays before the guess goes in, ms. */
const GUESS_UNDO_MS = 2000;
/** Line player: autoplay pace, ms per move. */
const LINE_STEP_MS = 700;
/** Pause before the opponent's book move, ms (an instant reply feels abrupt). */
const BOOK_MOVE_DELAY = 350;

const $ = (id) => document.getElementById(id);
const els = {
  board: $('board'),
  status: $('status'),
  note: $('predict-note'),
  coach: $('coach'),
  claim: $('claim-draw'),
  moves: $('moves'),
  panel: $('panel'),
  analysis: $('analysis'),
  newGame: $('new-game'),
  color: $('color'),
  gear: $('settings-toggle'),
  settings: $('settings'),
  linePlayer: $('line-player'),
  undo: $('undo'),
  tryAgain: $('try-again'),
  openingName: $('opening-name'),
  changeOpening: $('change-opening'),
  picker: $('picker'),
};

/**
 * The opening book (public/openings.json), loaded once on first use. Null if it
 * can't be loaded: the app then plays on without opening features.
 */
const loadBook = lazyBook(async () => {
  bookTiming.startedAt = performance.now();
  const res = await fetch('./openings.json');
  if (!res.ok) throw new Error(`openings.json: HTTP ${res.status}`);
  const data = await res.json();
  bookTiming.fetchParseMs = Math.round(performance.now() - bookTiming.startedAt);
  return data;
});
/** How long the book's first load took: fetch + JSON parse, and with the index built. */
const bookTiming = { startedAt: 0, fetchParseMs: null, totalMs: null };
const getBook = () =>
  loadBook().then((book) => {
    if (book && bookTiming.totalMs === null) {
      bookTiming.totalMs = Math.round(performance.now() - bookTiming.startedAt);
      console.info(`Opening book: ${book.size} positions; fetch + parse ${bookTiming.fetchParseMs} ms, ready in ${bookTiming.totalMs} ms`);
    }
    return book;
  });

const analyst = new Engine('analyst');
const opponent = new Engine('opponent');

/**
 * @typedef {{
 *   fen: string, uci: string, san: string,
 *   tags: string[] | null, skipped: boolean,
 *   grades: import('./core/grade.js').TagGrade[] | null,
 *   facts: ReturnType<typeof factsSummary> | null,
 *   classification: string | null,
 *   asked: { why: boolean, predict: boolean, critical: boolean } | null,
 *   prediction: { uci: string | null, san: string | null, grade: string, rank: number | null } | null,
 *   opponentActual: { uci: string, san: string, matchedPrediction: boolean, undone?: boolean } | null,
 *   ply: number,        // index of the move in the game's history
 *   attempt: number,    // 1, or 2+ after Try again at the same ply (stats use attempt 1)
 *   retried: boolean,   // Try again was used on this attempt
 *   undone: boolean,    // taken back by Undo during normal play
 * }} MoveRecord
 */

/**
 * @typedef {{
 *   record: MoveRecord, factsP: Promise<any>, afterP: Promise<any>, gameId: number,
 *   move: G.HistoryEntry, gameAfter: G.Game,
 *   questions: { why: boolean, predict: boolean, critical: boolean },
 *   tags: string[] | null,
 *   guess: { uci: string, san: string, color: G.Color } | null,
 *   guessP: Promise<any> | null,
 * }} Pending
 */

const state = {
  game: G.newGame(),
  /**
   * Line player: a line from the card shown on the board (input locked).
   * @type {null | { kind: string, frames: import('./core/line.js').Frame[],
   *   caption: import('./core/line.js').CaptionMove[], index: number, playing: boolean, timer: any }}
   */
  line: null,
  /** After Try again: the ply being retried and the attempt that was taken back. */
  retry: /** @type {{ ply: number, attempt: number } | null} */ (null),
  playerColor: /** @type {'white'|'black'} */ ('white'),
  gameId: 0,
  /** False while engines load or reset for a new game: board locked. */
  ready: false,
  error: '',
  settings: loadSettings(),
  settingsOpen: false,
  /**
   * Analyses keyed by "plies:FEN" (cleared each game). An entry remembers whether its
   * search has finished, so an undo can drop the ones its cancel will spoil.
   * @type {Map<string, { promise: Promise<any>, settled: boolean, result: any }>}
   */
  cache: new Map(),
  /** Panel data for the player's most recent move (debug panel). */
  panel: null,
  /** Coaching stage for the player's last move; null when nothing is pending. */
  stage: /** @type {'deciding' | 'tags' | 'predict' | 'checking' | 'feedback' | null} */ (null),
  /** @type {Pending | null} */
  pending: null,
  feedback: null,
  /** "You predicted …Nf6, and they played …Nf6 ✓" after the opponent's reply. */
  note: '',
  /** True while the opponent engine is choosing a move. */
  thinking: false,
  /** Every player move this game (saved with the game, see saveGame). */
  records: /** @type {MoveRecord[]} */ ([]),
  /** @type {import('./core/openings.js').Book | null} */
  book: null,
  /**
   * Practice mode: the line being practised. `offPath`: the player left it and chose
   * Play on (free play from there).
   * @type {null | { line: { index: number, eco: string, name: string, uci: string[] }, color: 'white' | 'black', offPath: boolean }}
   */
  practice: null,
  /** The last practised opening and colour (localStorage). */
  practiceChoice: loadPractice(),
  pickerOpen: false,
  /** Book hint arrows are on the board. */
  hintsShown: false,
};

const board = createBoard(els.board, {
  onMove: onBoardMove,
  // A practice deviation needs an explicit Try again / Play on.
  onTap: () => state.stage === 'feedback' && !state.line && !state.feedback?.practice && onContinue(),
});

// ---------- settings ----------

function loadSettings() {
  try {
    return parseSettings(localStorage.getItem(SETTINGS_KEY));
  } catch {
    return parseSettings(null); // storage blocked (private mode etc.)
  }
}

function loadPractice() {
  try {
    return parsePractice(localStorage.getItem(PRACTICE_KEY));
  } catch {
    return null;
  }
}

function onSettingsChange(patch) {
  const modeBefore = state.settings.mode;
  state.settings = parseSettings({ ...state.settings, ...patch });
  if (patch.debug) els.analysis.open = true;
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  } catch {
    /* not persisted, still applied */
  }
  if (state.settings.mode !== modeBefore) {
    if (state.settings.mode === 'free') {
      state.practice = null; // this game goes on as free play
      state.pickerOpen = false;
    } else if (state.practiceChoice && state.book?.lineByName(state.practiceChoice.name)) {
      state.settingsOpen = false;
      return newGame();
    } else {
      openPicker();
    }
  }
  render();
}

// ---------- practice: picking an opening ----------

function openPicker() {
  state.pickerOpen = true;
  state.settingsOpen = false;
  render();
  getBook().then((book) => {
    state.book = book;
    render();
  });
  els.picker.scrollIntoView?.({ block: 'nearest' });
  els.picker.querySelector('input[type="search"]')?.focus();
}

function closePicker() {
  state.pickerOpen = false;
  resetPicker(els.picker);
  render();
}

function onPickOpening(name, color) {
  state.practiceChoice = { name, color };
  try {
    localStorage.setItem(PRACTICE_KEY, JSON.stringify(state.practiceChoice));
  } catch {
    /* not persisted */
  }
  if (state.settings.mode !== 'practice') {
    state.settings = parseSettings({ ...state.settings, mode: 'practice' });
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
    } catch {
      /* not persisted */
    }
  }
  closePicker();
  newGame();
}

// ---------- rendering ----------

function render() {
  const g = state.game;
  const last = G.lastMove(g);
  const status = G.status(g);
  const turn = G.turn(g);
  const playersTurn =
    state.ready && !state.stage && status === 'playing' && turn === state.playerColor && !state.error;
  // Prediction mode: the player moves one of the opponent's pieces (it is their turn).
  const guessing = state.stage === 'predict' && !state.pending?.guess;
  const L = state.line;
  if (L) {
    // Line player: show the frame, input locked.
    const fr = L.frames[L.index];
    board.update({
      fen: fr.fen,
      orientation: state.playerColor,
      turnColor: fr.turn,
      dests: new Map(),
      lastMove: fr.lastMove,
      check: fr.check,
      movableColor: undefined,
    });
  } else {
    board.update({
      fen: G.fen(g),
      orientation: state.playerColor,
      turnColor: turn,
      dests: G.legalDests(g),
      lastMove: last ? [last.uci.slice(0, 2), last.uci.slice(2, 4)] : undefined,
      check: G.isCheck(g),
      movableColor: playersTurn || guessing ? turn : undefined,
    });
  }
  renderLinePlayer(
    els.linePlayer,
    L && { title: L.title, caption: L.caption, index: L.index, playing: L.playing },
    { onPrev: () => stepLine(-1), onNext: () => stepLine(1), onPlay: toggleLinePlay, onExit: exitLine },
  );
  els.undo.disabled = !canUndo();
  els.tryAgain.disabled = !canTryAgain();
  renderStatus(els.status, {
    status,
    turn,
    check: G.isCheck(g),
    playerColor: state.playerColor,
    winner: G.winner(g),
    error: state.error,
    notice: state.ready ? '' : 'Loading engines…',
    waiting: Boolean(state.stage),
  });
  els.note.textContent = state.note;
  els.note.hidden = !state.note;
  // Book hints: arrows for the player's book moves while it is their turn.
  const hints = playersTurn && !L && state.settings.bookHints ? bookHints(state.book, g, state.practice) : [];
  if (hints.length || state.hintsShown) {
    board.setShapes(hints);
    state.hintsShown = hints.length > 0;
  }
  renderOpeningName();
  const p = state.pending;
  renderCoach(
    els.coach,
    {
      stage: state.stage,
      san: p ? sanLabel(p.record.san, p.move.color) : undefined,
      feedback: state.feedback,
      critical: Boolean(p?.questions?.critical),
      guess: p?.guess ?? null,
      opponent: G.turn(state.game),
      openingTags: Boolean(p?.openingTags),
    },
    { onTag, onSkip, onContinue, onUndoGuess, onNotSure, onShowLine: (kind) => startLine(kind), onTryAgain, onPlayOn },
  );
  els.changeOpening.hidden = state.settings.mode !== 'practice';
  renderPicker(els.picker, { open: state.pickerOpen, book: state.book, current: state.practiceChoice }, { onPick: onPickOpening, onClose: closePicker });
  els.claim.hidden = !(state.ready && !state.thinking && state.stage !== 'checking' && G.claimable(g));
  renderMoves(els.moves, g.history, Number(g.startFen.split(' ')[5]) || 1);
  els.analysis.hidden = !state.settings.debug;
  renderPanel(els.panel, state.panel);
  els.settings.hidden = !state.settingsOpen;
  els.gear.setAttribute('aria-expanded', String(state.settingsOpen));
  renderSettings(els.settings, state.settings, onSettingsChange);
}

/** The opening name above the board while the opening phase is on (and the practice line). */
function renderOpeningName() {
  const op = currentOpening(state.book, state.game);
  const pr = state.practice;
  const practiceLine = pr
    ? `<span class="practice-tag">Practice: ${esc(pr.line.name)} · you play ${pr.color}${pr.offPath ? ' · free play now' : ''}</span>`
    : '';
  const html = (op ? `<span class="eco">${esc(op.eco)}</span>${esc(op.name)}` : '') + practiceLine;
  if (els.openingName._html !== html) {
    els.openingName._html = html;
    els.openingName.innerHTML = html;
  }
  els.openingName.hidden = !html;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// ---------- analysis ----------

/**
 * Analyse the position after the first `plies` moves of `game`, once per game; later
 * calls share the same promise. The engine gets the start position plus the moves,
 * so it can see repetitions.
 * @param {G.Game} game
 * @param {number} plies
 */
function analyse(game, plies) {
  const fen = plies === game.history.length ? G.fen(game) : game.history[plies].fenBefore;
  const key = `${plies}:${fen}`;
  if (!state.cache.has(key)) {
    const entry = { promise: null, settled: false, result: null };
    entry.promise = analyst
      .analyse({
        fen: game.startFen,
        moves: G.ucis(game, plies),
        depth: ANALYST_DEPTH,
        movetime: ANALYST_MOVETIME,
        multipv: ANALYST_MULTIPV,
      })
      .then((r) => {
        entry.settled = true;
        entry.result = r;
        return r;
      });
    state.cache.set(key, entry);
  }
  return state.cache.get(key).promise;
}

/** Drop analyses that a cancel spoils: searches still running or queued, and cancelled ones. */
function purgeCache() {
  for (const [key, entry] of state.cache) {
    if (!entry.settled || !entry.result) state.cache.delete(key);
  }
}

/** Pre-analyse the current position if the player is about to move ("before" eval). */
function prefetchBefore() {
  const g = state.game;
  if (G.status(g) === 'playing' && G.turn(g) === state.playerColor) analyse(g, g.history.length);
}

/**
 * Both analyses for the last move of `gameAfter` (before + after). A finished
 * position needs no after-analysis: moveFacts scores checkmate / stalemate itself.
 * @param {G.Game} gameAfter
 */
function moveAnalyses(gameAfter) {
  const n = gameAfter.history.length;
  const over = G.status(gameAfter) !== 'playing';
  return [analyse(gameAfter, n - 1), over ? Promise.resolve({ lines: {} }) : analyse(gameAfter, n)];
}

/**
 * The fact sheet for a move, once the analyst is done (static-only if analysis was cancelled).
 * @param {G.HistoryEntry} move
 * @param {[Promise<any>, Promise<any>]} analyses
 * @param {G.Game['vacated']} vacated  starting squares left before this move
 * @param {ReturnType<typeof openingFacts>} opening  the move's book facts (opening phase)
 */
async function factsFor(move, analyses, vacated, opening) {
  const [before, after] = await Promise.all(analyses);
  const analysis = before && after ? { before: before.lines, after: after.lines } : undefined;
  return moveFacts(move.fenBefore, move.uci, analysis, { vacated, opening });
}

/**
 * Debug panel for the player's move. The data object is captured per move, so a
 * late result can only ever update its own move.
 * @param {G.HistoryEntry} move
 * @param {G.Game} gameAfter
 * @param {[Promise<any>, Promise<any>]} analyses
 */
async function analysePlayerMove(move, gameAfter, [beforeP, afterP]) {
  const gameId = state.gameId;
  const fullmove = move.fenBefore.split(' ')[5];
  const data = { label: sanLabel(move.san, move.color, fullmove), pending: true };
  state.panel = data;
  render();

  const mover = move.color;
  const afterTurn = G.turn(gameAfter);
  const terminal = terminalScore(G.status(gameAfter), afterTurn);

  const before = await beforeP;
  if (gameId !== state.gameId) return;
  if (!before) return finish({ cancelled: true });
  data.before = bestScore(before.lines, mover);
  data.top = Object.values(before.lines).map((line) => ({
    san: G.uciToSan(move.fenBefore, line.pv[0]),
    score: normalizeScore(line.score, mover),
    played: line.pv[0] === move.uci,
  }));
  data.rank = moveRank(before.lines, move.uci);
  if (state.panel === data) render();

  const after = terminal ? null : await afterP;
  if (gameId !== state.gameId) return;
  if (!terminal && !after) return finish({ cancelled: true });
  data.after = terminal ?? bestScore(after.lines, afterTurn);
  if (data.before && data.after) {
    data.loss = winLoss(data.before, data.after, mover);
    data.classification = classify(data.loss, data.rank);
  }
  finish({});

  function finish(extra) {
    Object.assign(data, extra, { pending: false });
    if (state.panel === data) render();
  }
}

// ---------- the coaching loop ----------

function onBoardMove(orig, dest) {
  if (state.stage === 'predict') return onGuess(orig, dest);
  const prev = state.game;
  let next;
  try {
    next = G.play(prev, orig + dest);
  } catch (err) {
    console.warn(err);
    render(); // snap the board back
    return;
  }
  state.game = next;
  state.note = '';
  const move = G.lastMove(next);
  const ply = prev.history.length;
  // After Try again, the new move is the next attempt of the same ply.
  const attempt = state.retry?.ply === ply ? state.retry.attempt + 1 : 1;
  state.retry = null;
  /** @type {MoveRecord} */
  const record = {
    fen: move.fenBefore, uci: move.uci, san: move.san,
    tags: null, skipped: false, grades: null, facts: null, classification: null,
    asked: null, prediction: null, opponentActual: null,
    ply, attempt, retried: false, undone: false,
  };
  state.records.push(record);
  // The analyst starts on the new position at once (the "before" was prefetched).
  const analyses = moveAnalyses(next);
  const book = state.book;
  const factsP = factsFor(move, analyses, prev.vacated, openingFacts(book, next, ply));
  factsP.catch(fail);
  const pr = state.practice;
  /** @type {Pending} */
  const p = {
    record, factsP, afterP: analyses[1], gameId: state.gameId, move, gameAfter: next,
    questions: { why: false, predict: false, critical: false }, tags: null, guess: null, guessP: null, guessTimer: null,
    // The opening chips while the opening phase was on before this move.
    openingTags: Boolean(book && openingPhase(book, prev).on),
    // Practice: the player left the chosen line before its target.
    deviation: pr && !pr.offPath ? practiceDeviation(pr.line, next, ply) : null,
  };
  state.pending = p;
  state.feedback = null;
  board.setShapes([]);
  analysePlayerMove(move, next, analyses);
  decideQuestions(p, analyses[0]);
}

/**
 * Which questions to ask for this move. In critical-moments mode this waits for the
 * "before" analysis only (never the "after"), so being asked gives nothing away.
 */
async function decideQuestions(p, beforeP) {
  const settings = state.settings;
  const gameOver = G.status(p.gameAfter) !== 'playing';
  let critical = null;
  if (settings.when === 'critical') {
    state.stage = 'deciding';
    render();
    const before = await beforeP.catch(() => null);
    if (state.pending !== p) return;
    critical = criticalMoment(p.move.fenBefore, before?.lines).critical;
  }
  const q = questionsFor(settings, critical);
  // Nothing to predict once the game is over.
  p.questions = { ...q, predict: q.predict && !gameOver };
  p.record.asked = p.questions;
  if (p.questions.why) state.stage = 'tags';
  else if (p.questions.predict) state.stage = 'predict';
  else if (p.deviation) return showCard(p); // a practice deviation is always shown
  else return silentSkip(p);
  render();
}

/** Tapping a tag submits it (single-select). */
function onTag(tag) {
  const p = state.pending;
  if (state.stage !== 'tags' || !p || validateTags([tag])) return;
  p.tags = [tag];
  if (p.questions.predict) {
    state.stage = 'predict';
    render();
  } else showCard(p);
}

// --- prediction mode ---

function onGuess(orig, dest) {
  const p = state.pending;
  if (!p || p.guess) return render();
  const fen = G.fen(p.gameAfter);
  const uci = G.normalizeUci(fen, orig + dest);
  if (!uci) return render(); // not legal: snap back
  p.guess = { uci, san: G.uciToSan(fen, uci), color: G.turn(p.gameAfter) };
  // One short extra search of the guessed move, for "would be a mistake for them".
  p.guessP = analyst
    .analyse({
      fen: p.gameAfter.startFen,
      moves: [...G.ucis(p.gameAfter), uci],
      depth: PREDICTION_DEPTH,
      movetime: PREDICTION_MOVETIME,
      multipv: 1,
    })
    .catch(() => null);
  // The guess goes in when the undo bar closes; after that it is final.
  const guess = p.guess;
  p.guessTimer = setTimeout(() => {
    if (state.pending === p && state.stage === 'predict' && p.guess === guess) showCard(p);
  }, GUESS_UNDO_MS);
  render(); // the board returns to the real position
  board.setShapes([{ orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush: 'blue' }]);
}

/** The undo bar's Undo: back to prediction mode. */
function onUndoGuess() {
  const p = state.pending;
  if (state.stage !== 'predict' || !p?.guess) return;
  clearTimeout(p.guessTimer);
  p.guess = null;
  p.guessP = null; // its result, if it comes, is ignored
  board.setShapes([]);
  render();
}

function onNotSure() {
  const p = state.pending;
  if (state.stage !== 'predict' || !p || p.guess) return;
  p.guess = null;
  p.guessP = null;
  board.setShapes([]);
  showCard(p);
}

// --- the card ---

/** Resolve now if `promise` has already settled, else give up (undefined). */
const ifReady = (promise) => Promise.race([promise, Promise.resolve(undefined)]);

async function showCard(p) {
  state.stage = 'checking';
  render();
  let facts;
  let after;
  try {
    [facts, after] = await Promise.all([p.factsP, p.afterP]);
  } catch (err) {
    return fail(err);
  }
  if (state.pending !== p) return; // new game or draw claim meanwhile
  const tags = p.tags ?? [];
  const grades = tags.length ? gradeTags(tags, facts) : [];
  let fb = buildFeedback(facts, grades, missed(facts, tags));
  Object.assign(p.record, {
    tags: p.tags,
    grades: p.tags ? grades : null,
    facts: factsSummary(facts),
    classification: facts.engine?.classification ?? null,
  });
  if (p.questions.predict) {
    // The extra search of the guess is used only if it has already finished.
    const guessed = p.guessP ? await ifReady(p.guessP) : undefined;
    const pred = gradePrediction(p.guess?.uci ?? null, after?.lines, p.move.fenAfter, guessed ? guessed.lines : null);
    p.record.prediction = { uci: pred.uci, san: pred.san, grade: pred.grade, rank: pred.rank };
    fb = withPrediction(fb, predictionFeedback(pred));
  }
  if (state.pending !== p) return;
  if (p.deviation) fb = withPractice(fb, p.deviation, state.practice?.line.uci.slice(p.record.ply) ?? []);
  state.feedback = fb;
  state.stage = 'feedback';
  board.setShapes(fb.shapes);
  render();
  // Mistakes and blunders: the refutation plays once on its own.
  if (fb.autoplay) startLine(fb.autoplay, { autoplay: true });
}

/** Record facts and grade once the analysis lands, without showing anything. */
function logFacts(p) {
  p.factsP
    .then((facts) => {
      p.record.facts = factsSummary(facts);
      p.record.classification = facts.engine?.classification ?? null;
    })
    .catch(() => {});
}

function onSkip() {
  const p = state.pending;
  if (state.stage !== 'tags' || !p) return;
  p.record.skipped = true;
  if (p.deviation) {
    // Skip skips the questions, not the practice card.
    p.questions = { ...p.questions, predict: false };
    return showCard(p);
  }
  logFacts(p);
  endCoaching();
  opponentTurn();
}

/** No question this move (settings / not a critical moment): play on at once. */
function silentSkip(p) {
  logFacts(p);
  endCoaching();
  opponentTurn();
}

function onContinue() {
  if (state.stage !== 'feedback') return;
  endCoaching();
  opponentTurn();
}

/** Practice deviation: keep the move and go on as free play. */
function onPlayOn() {
  if (state.stage !== 'feedback') return;
  if (state.practice) state.practice.offPath = true;
  onContinue();
}

function endCoaching() {
  stopLine();
  if (state.pending) clearTimeout(state.pending.guessTimer);
  state.stage = null;
  state.pending = null;
  state.feedback = null;
  board.setShapes([]);
  saveGame();
  render();
}

// ---------- saved game ----------

/**
 * Keep the game in localStorage at stable points (no coaching pending), so closing the
 * app or reloading for an update resumes it. A finished game is dropped.
 */
function saveGame() {
  if (!state.ready || state.stage) return;
  try {
    if (G.status(state.game) !== 'playing') localStorage.removeItem(GAME_KEY);
    else localStorage.setItem(GAME_KEY, JSON.stringify(snapshot(state)));
  } catch {
    /* storage blocked or full: the game just isn't kept */
  }
}

function loadSavedGame() {
  try {
    return restore(localStorage.getItem(GAME_KEY));
  } catch {
    return null;
  }
}

// ---------- line player ----------

const LINE_TITLES = {
  refutation: 'Stockfish’s line after your move',
  better: 'The better move and its line',
  reply: 'Their best reply and its line',
};
// Book moves (book0…) and the practice line carry their own title.

/**
 * Show one of the card's lines on the board (core/line.js frames). Input is locked
 * until Exit or Continue, which return the board to the real position.
 * @param {string} kind  'refutation' | 'better' | 'reply'
 */
function startLine(kind, { autoplay = false } = {}) {
  const L = state.feedback?.lines?.[kind];
  if (state.stage !== 'feedback' || !L) return;
  stopLine();
  const { frames, san } = lineFrames(L.start, L.uci);
  if (frames.length < 2) return;
  const title = LINE_TITLES[kind] ?? L.title ?? 'Line';
  state.line = { kind, title, frames, caption: numberedMoves(L.start, san), index: 0, playing: false, timer: null };
  board.setShapes([]);
  if (autoplay) playLine();
  render();
}

function stepLine(d) {
  const L = state.line;
  if (!L) return;
  pauseLine();
  L.index = Math.max(0, Math.min(L.frames.length - 1, L.index + d));
  render();
}

function playLine() {
  const L = state.line;
  if (!L) return;
  if (L.index >= L.frames.length - 1) L.index = 0; // replay from the start
  L.playing = true;
  L.timer = setInterval(() => {
    if (state.line !== L) return clearInterval(L.timer);
    L.index++;
    if (L.index >= L.frames.length - 1) pauseLine();
    render();
  }, LINE_STEP_MS);
}

function pauseLine() {
  const L = state.line;
  if (!L) return;
  clearInterval(L.timer);
  L.playing = false;
}

function toggleLinePlay() {
  if (!state.line) return;
  if (state.line.playing) pauseLine();
  else playLine();
  render();
}

/** Leave the line player without rendering. */
function stopLine() {
  pauseLine();
  state.line = null;
}

/** Exit: back to the real position and the card's arrows. */
function exitLine() {
  if (!state.line) return;
  stopLine();
  board.setShapes(state.feedback?.shapes ?? []);
  render();
}

// ---------- undo / try again ----------

/** Index of the player's last move in the history, or -1. */
function lastPlayerPly(game) {
  for (let i = game.history.length - 1; i >= 0; i--) if (game.history[i].color === state.playerColor) return i;
  return -1;
}

/** Undo: the misclick fix before a tag is chosen, or a full move pair in normal play. */
function canUndo() {
  if (!state.ready || state.line || state.error) return false;
  const s = state.stage;
  if (s === 'deciding' || s === 'tags') return true;
  if (s === 'predict') return !state.pending?.guess;
  if (s) return false; // checking / feedback: Try again is the action there
  return lastPlayerPly(state.game) >= 0;
}

// Also while a line plays: taking the move back stops the line.
const canTryAgain = () => state.ready && state.stage === 'feedback';

function onUndo() {
  if (!canUndo()) return;
  const p = state.pending;
  if (p) {
    // Misclick fix: the move never happened, no record is kept.
    const i = state.records.indexOf(p.record);
    if (i >= 0) state.records.splice(i, 1);
    if (p.record.attempt > 1) state.retry = { ply: p.record.ply, attempt: p.record.attempt - 1 };
    return takeBack(1);
  }
  // Normal play: the opponent's reply (if it came) and the player's last move.
  const ply = lastPlayerPly(state.game);
  const rec = state.records.findLast((r) => r.ply === ply && !r.undone && !r.retried);
  if (rec) {
    rec.undone = true;
    if (rec.opponentActual) rec.opponentActual.undone = true;
  }
  takeBack(state.game.history.length - ply);
}

/** Try again (card shown): take the move back; the record keeps this attempt. */
function onTryAgain() {
  const p = state.pending;
  if (!canTryAgain() || !p) return;
  p.record.retried = true;
  state.retry = { ply: p.record.ply, attempt: p.record.attempt };
  takeBack(1);
}

/**
 * Take back `n` moves: stop every search, rebuild the game by replaying the move
 * list (repetitions and vacated squares included), and analyse the position again.
 */
function takeBack(n) {
  analyst.cancel();
  opponent.cancel();
  purgeCache();
  state.thinking = false;
  state.note = '';
  state.panel = null;
  state.game = G.undo(state.game, n);
  // Back on the practice line: practice steering again.
  if (state.practice && practiceStatus(state.practice.line, state.game) !== 'off-path') state.practice.offPath = false;
  endCoaching();
  prefetchBefore();
}

function onClaimDraw() {
  if (!G.claimable(state.game) || state.thinking) return;
  state.game = G.claimDraw(state.game);
  endCoaching();
}

// ---------- game flow ----------

async function opponentTurn() {
  const g = state.game;
  if (G.status(g) !== 'playing' || G.turn(g) === state.playerColor) return;
  state.thinking = true;
  render();
  let reply;
  try {
    // Book first (practice steering, or free-play book moves), else Stockfish.
    const book = state.book ?? (state.book = await getBook());
    const fromBook = state.game === g ? bookReply({ book, game: g, practice: state.practice, opponentBook: state.settings.opponentBook }) : null;
    if (fromBook) {
      await new Promise((r) => setTimeout(r, BOOK_MOVE_DELAY));
      reply = { bestmove: fromBook.uci, book: fromBook.source };
    } else {
      reply = await opponent.bestMove({
        fen: g.startFen,
        moves: G.ucis(g),
        movetime: OPPONENT_MOVETIME,
        skill: state.settings.skill,
      });
    }
  } catch (err) {
    return fail(err);
  } finally {
    if (state.game === g) state.thinking = false;
  }
  // New game started, or the game changed some other way meanwhile.
  if (state.game !== g || !reply?.bestmove) return render();
  try {
    state.game = G.play(state.game, reply.bestmove);
  } catch (err) {
    return fail(err);
  }
  // Compare with the player's prediction for this reply, if they made one.
  const last = G.lastMove(state.game);
  const rec = state.records.at(-1);
  const notes = [];
  if (rec?.prediction) {
    const { text, ...actual } = matchPrediction(rec.prediction, last, last.color);
    rec.opponentActual = actual;
    if (text) notes.push(text);
  }
  // "Your opponent left the book with …h5."
  const left = opponentLeftBook(state.book, state.game, state.game.history.length - 1);
  if (left) notes.push(left.text);
  state.note = notes.join(' ');
  saveGame();
  render();
  prefetchBefore();
}

/**
 * Start a new game, or resume a saved one (`saved`, from core/saved.js restore).
 * @param {ReturnType<typeof restore>} [saved]
 */
async function newGame(saved = null) {
  state.gameId++;
  const loadId = state.gameId;
  // The book is needed for practice (and for the opponent's first book move).
  const book = state.book ?? (state.book = await getBook());
  if (loadId !== state.gameId) return;
  if (saved) {
    const line = saved.practice ? book?.lineByName(saved.practice.name) : null;
    state.practice = line ? { line, color: saved.practice.color, offPath: saved.practice.offPath } : null;
    els.color.value = saved.playerColor;
  } else {
    // Practice mode restarts the chosen opening with its colour.
    const line = state.settings.mode === 'practice' && state.practiceChoice ? book?.lineByName(state.practiceChoice.name) : null;
    state.practice = line ? { line, color: state.practiceChoice.color, offPath: false } : null;
    if (state.practice) els.color.value = state.practice.color;
    else if (state.settings.mode === 'practice') openPicker();
  }
  state.playerColor = els.color.value === 'black' ? 'black' : 'white';
  state.game = saved ? saved.game : G.newGame();
  state.cache = new Map();
  state.panel = null;
  state.records = saved ? saved.records : [];
  state.retry = saved ? saved.retry : null;
  state.note = saved ? 'Resumed your last game.' : '';
  state.thinking = false;
  state.ready = false;
  endCoaching();
  const gameId = state.gameId;
  await Promise.all([analyst.newGame(), opponent.newGame()]);
  if (gameId !== state.gameId) return; // New game clicked again meanwhile
  state.ready = true;
  saveGame();
  render();
  prefetchBefore();
  opponentTurn();
}

function fail(err) {
  console.error(err);
  state.error = `Engine error: ${err.message ?? err}`;
  render();
}

// ---------- controls ----------

els.newGame.addEventListener('click', () => newGame());
els.changeOpening.addEventListener('click', openPicker);
els.claim.addEventListener('click', onClaimDraw);
els.undo.addEventListener('click', onUndo);
els.tryAgain.addEventListener('click', onTryAgain);
els.gear.addEventListener('click', () => {
  state.settingsOpen = !state.settingsOpen;
  render();
});

// Dev-only handle for headless checks (not in production builds).
if (import.meta.env.DEV) {
  window.__tutor = {
    state, G, render, board, bookTiming, newGame,
    onBoardMove, onTag, onSkip, onContinue, onNotSure, onTryAgain, onPlayOn, onPickOpening, openPicker, startLine,
  };
}

// ---------- start ----------

// Offline + install (production builds only; dev serves fresh files).
if (import.meta.env.PROD) {
  registerServiceWorker({
    onUpdate(apply) {
      const banner = $('update-banner');
      banner.hidden = false;
      banner.onclick = () => {
        banner.disabled = true;
        apply();
      };
    },
  });
}

els.newGame.disabled = true;
render();
// The first game needs the book: load it while the engines start.
getBook().then((book) => {
  state.book = book;
  render();
});
Promise.all([analyst.init(), opponent.init()])
  .then(() => {
    els.newGame.disabled = false;
    return newGame(loadSavedGame());
  })
  .catch(fail);
