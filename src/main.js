// Wiring: game state (core) ⇄ engines ⇄ UI.
//
// Move loop: player moves → analyst starts at once → (critical-moments
// mode: decide from the "before" analysis whether to ask at all) → "Why?" (tap one
// tag; "Follow the opening" then asks which line) → "What will they play?" prediction
// on the board (goes in on release, after a 2-second undo bar) → card 1, your move
// (bad moves lead with Why; lines can be played on the board) → Next → card 2, your
// prediction → Continue → opponent replies → the "You predicted …" line.
// Feedback is always on: a move without questions (not asked, or Skip) still gets
// card 1, shown while the opponent replies and kept until the player's next move;
// only mistakes and blunders stop the game for it. Undo / Try again take moves back.
//
// Layout: one top bar, the board, a one-line strip (the opening ticker in the opening,
// else the last move pair; tap for the sheet) and one bottom panel that shows one
// thing at a time; cards page by tap (ui/card.js). Finished and abandoned games go to
// the archive (IndexedDB, core/archive.js).
import './style.css';
import * as G from './core/game.js';
import { normalizeScore } from './core/uci.js';
import { bestScore, terminalScore, winLoss, moveRank, classify } from './core/assess.js';
import { moveFacts, factsSummary } from './core/facts.js';
import { gradeTags, missed, validateTags } from './core/grade.js';
import { buildFeedback, predictionFeedback, withPrediction, withPractice } from './core/feedback.js';
import { splitCards, passiveCard, pausesGame } from './core/cards.js';
import { gradePrediction, matchPrediction, PREDICTION_DEPTH, PREDICTION_MOVETIME } from './core/predict.js';
import { sanLabel } from './core/notation.js';
import { snapshot, restore, GAME_KEY } from './core/saved.js';
import { registerServiceWorker } from './pwa/register.js';
import { criticalMoment } from './core/critical.js';
import { parseSettings, questionsFor, SETTINGS_KEY, parsePractice, PRACTICE_KEY } from './core/settings.js';
import { lazyBook, displayName } from './core/openings.js';
import { openingPhase, openingFacts, currentOpening, opponentLeftBook, tickerLine, moveBookStatus, predictionBook, sideOpenings, stillInBook } from './core/phase.js';
import { moveIdeas } from './core/ideas.js';
import { lazyGuides, gameNames, markGuideText, guideChunks, noteFens } from './core/guides.js';
import { guideCard } from './core/guideview.js';
import { gameRecord, exportGames, idbStore, memoryStore, newGameId, newMoveRecord } from './core/archive.js';
import { bookReply, bookHints, practiceDeviation, practiceStatus, followLine, previewLine, nextLineMove, PREVIEW_PLIES } from './core/practice.js';
import { overlayView, engineArrows, parseLayers, LAYERS_KEY } from './core/overlays.js';
import { tokenShapes, parseSegs } from './core/tokens.js';
import { lineFrames, numberedMoves } from './core/line.js';
import { Engine } from './engine/engine.js';
import { createBoard } from './ui/board.js';
import { statusText, renderMoves, renderAnalysis } from './ui/views.js';
import { renderPanel } from './ui/panel.js';
import { cardNextPage, cardPageSquares } from './ui/card.js';
import { renderLayers } from './ui/layers.js';
import { renderSettings } from './ui/settings.js';
import { renderPicker, resetPicker } from './ui/picker.js';
import { renderLineSearch } from './ui/linesearch.js';
import { renderSheet } from './ui/sheet.js';
import { trackViewport, unscroll } from './ui/viewport.js';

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
  panel: $('panel'),
  strip: $('strip'),
  name: $('opening-name'),
  nameFull: $('name-full'),
  followStop: $('follow-stop'),
  undo: $('undo'),
  gear: $('settings-toggle'),
  layersToggle: $('layers-toggle'),
  layers: $('layers'),
  layersForm: $('layers-form'),
  settings: $('settings'),
  settingsForm: $('settings-form'),
  analysis: $('analysis'),
  analysisPanel: $('analysis-panel'),
  newGame: $('new-game'),
  color: $('color'),
  changeOpening: $('change-opening'),
  picker: $('picker'),
  lineSearch: $('line-search'),
  sheet: $('sheet'),
  sheetOpening: $('sheet-opening'),
  moves: $('moves'),
  gamesCount: $('games-count'),
  exportGames: $('export-games'),
  deleteGames: $('delete-games'),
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

// The authored opening guides (public/guides.json), loaded once like the book; the app
// works without them.
const getGuides = lazyGuides(async () => {
  const res = await fetch('./guides.json');
  if (!res.ok) throw new Error(`guides.json: HTTP ${res.status}`);
  return res.json();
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
 *   opponentActual: { uci: string, san: string, matchedPrediction: boolean, undone?: boolean, book?: string | null } | null,
 *   win: { before: number, after: number, loss: number } | null,   // the mover's win%
 *   inBook: boolean | null,   // the position after the move is in the opening book
 *   onLine: boolean | null,   // it keeps to the followed / practised line (null: none)
 *   ply: number,        // index of the move in the game's history
 *   attempt: number,    // 1, or 2+ after Try again at the same ply (stats use attempt 1)
 *   retried: boolean,   // Try again was used on this attempt
 *   undone: boolean,    // taken back by Undo during normal play
 *   guided: boolean,    // the followed line's next-move arrow was showing
 *   hinted: boolean,    // hint mode's engine arrows were showing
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
  stage: /** @type {'deciding' | 'tags' | 'linepick' | 'predict' | 'checking' | 'feedback' | null} */ (null),
  /** @type {Pending | null} */
  pending: null,
  feedback: null,
  /** The feedback as cards (core/cards.js): your move, then your prediction. */
  cards: /** @type {import('./core/cards.js').Card[] | null} */ (null),
  cardIndex: 0,
  /** "You predicted …Nf6, and they played …Nf6 ✓" after the opponent's reply. */
  note: '',
  /** True while the opponent engine is choosing a move. */
  thinking: false,
  /** Every player move this game (saved with the game, see saveGame). */
  records: /** @type {MoveRecord[]} */ ([]),
  /** @type {import('./core/openings.js').Book | null} */
  book: null,
  /** The authored opening guides (core/guides.js), once loaded. */
  guides: /** @type {import('./core/guides.js').Guides | null} */ (null),
  /** The Guide panel's card for the current position (rebuilt when the position changes). */
  guideCache: /** @type {any} */ ({ card: null }),
  /** A stale passive card with the guide's pages added (rebuilt when either changes). */
  guideMerge: /** @type {any} */ (null),
  /**
   * The line the opponent steers to: practice mode's line, or (`follow`) one the player
   * chose mid-game, whose `uci` is the game's moves plus the book's route to it.
   * `offPath`: the player left a practice line and chose Play on (free play from there).
   * @type {null | { line: { index: number, eco: string, name: string, uci: string[] }, color: 'white' | 'black', offPath: boolean, follow?: boolean }}
   */
  practice: null,
  /** The last practised opening and colour (localStorage). */
  practiceChoice: loadPractice(),
  /**
   * Card 1 for a move without questions, shown while the game goes on (until the
   * player's next move). Null when there is none.
   * `stale`: the opponent has replied since, so its arrows are off the board.
   * @type {null | { card: import('./core/cards.js').Card, ply: number, stale?: boolean }}
   */
  passive: null,
  /** The opening ticker for the current game position (cached per game object). */
  ticker: /** @type {{ game: G.Game | null, value: ReturnType<typeof tickerLine> }} */ ({ game: null, value: null }),
  /** This game's archive id and start time (core/archive.js). */
  meta: /** @type {{ id: string, startedAt: string }} */ ({ id: newGameId(), startedAt: new Date().toISOString() }),
  /** What was last archived ("id:plies:status"), so a game isn't stored twice. */
  archivedKey: '',
  gamesCount: /** @type {number | null} */ (null),
  pickerOpen: false,
  lineSearchOpen: false,
  sheetOpen: false,
  nameOpen: false,
  /** Board layers (core/overlays.js), kept in localStorage. */
  layers: loadLayers(),
  layersOpen: false,
  /** The current card's (or guess's) shapes; overlays and cues are composed around them. */
  cardShapes: /** @type {object[]} */ ([]),
  /** The tapped token: its segment and what it draws. */
  cue: /** @type {null | { tok: any, shapes: object[], squares: string[] }} */ (null),
  /** The analyst's top moves for the position before the player's last move (arrows). */
  lastEngine: /** @type {object[] | null} */ (null),
  /** What the board shows right now that marks the next move (guided / hinted). */
  shown: { next: /** @type {string | null} */ (null), hint: false },
};

const board = createBoard(els.board, {
  onMove: onBoardMove,
  // Tapping the board turns the card's page; on the last page it goes on (a practice
  // deviation needs an explicit Try again / Play on).
  onTap: () => {
    if (state.cue && !state.line && state.stage !== 'feedback') {
      state.cue = null;
      return render();
    }
    if (state.stage !== 'feedback' || state.line) return;
    if (cardNextPage(els.panel)) return;
    if (currentCard()?.last !== 'deviation') onContinue();
  },
});
/** The card on screen: the coaching card, else the passive one (no stage). */
const currentCard = () => {
  if (state.stage === 'feedback') return state.cards?.[state.cardIndex] ?? null;
  return !state.stage && passiveShown() ? state.passive.card : null;
};
/** The passive card shows while the game is on and nothing else needs the panel. */
const passiveShown = () =>
  Boolean(state.passive && !state.stage && state.ready && !state.error && G.status(state.game) === 'playing' && !G.claimable(state.game));

// ---------- settings ----------

function loadSettings() {
  try {
    return parseSettings(localStorage.getItem(SETTINGS_KEY));
  } catch {
    return parseSettings(null); // storage blocked (private mode etc.)
  }
}

function loadLayers() {
  try {
    return parseLayers(localStorage.getItem(LAYERS_KEY));
  } catch {
    return parseLayers(null);
  }
}

function onLayersChange(patch) {
  state.layers = parseLayers({ ...state.layers, ...patch });
  try {
    localStorage.setItem(LAYERS_KEY, JSON.stringify(state.layers));
  } catch {
    /* not persisted, still applied */
  }
  if (state.layers.hint) prefetchBefore();
  render();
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
  els.undo.disabled = !canUndo();
  renderTopBar();
  renderStrip();
  renderPanel(els.panel, panelView(), PANEL_HANDLERS);
  // Overlays (these may scroll inside; the game screen never does).
  els.changeOpening.hidden = state.settings.mode !== 'practice';
  renderPicker(els.picker, { open: state.pickerOpen, book: state.book, current: state.practiceChoice, guides: state.guides }, { onPick: onPickOpening, onClose: closePicker });
  const p = state.pending;
  renderLineSearch(
    els.lineSearch,
    { open: state.lineSearchOpen && state.stage === 'linepick', search: state.book && p ? (q) => state.book.searchFrom(p.move.fenAfter, q) : null },
    { onPick: onFollowPick, onClose: () => ((state.lineSearchOpen = false), render()) },
  );
  els.sheet.hidden = !state.sheetOpen;
  if (state.sheetOpen) {
    renderSheet(
      els.sheetOpening,
      {
        ticker: ticker(),
        chosen: state.practice?.follow ? state.practice.line.name : null,
        // With a followed line in the top bar, each side's opening shows here.
        sides: state.practice ? sideOpenings(state.book, g, state.playerColor) : null,
      },
      { onFollow: onSheetFollow, onMove: showMoveCue },
    );
    renderMoves(els.moves, g.history, Number(g.startFen.split(' ')[5]) || 1);
  }
  if (els.gamesCount) els.gamesCount.textContent = state.gamesCount === null ? '' : `${state.gamesCount} saved game${state.gamesCount === 1 ? '' : 's'}`;
  els.analysis.hidden = !state.settings.debug;
  renderAnalysis(els.analysisPanel, state.panel);
  els.settings.hidden = !state.settingsOpen;
  els.gear.setAttribute('aria-expanded', String(state.settingsOpen));
  renderSettings(els.settingsForm, state.settings, onSettingsChange);
  els.layers.hidden = !state.layersOpen;
  els.layersToggle.setAttribute('aria-expanded', String(state.layersOpen));
  renderLayers(els.layersForm, state.layers, onLayersChange);
  drawBoardLayers();
  unscroll();
}

// ---------- board layers: overlays, card shapes, token cues ----------

/** The card's shapes (or the guess arrow); [] clears them. A tapped token goes with them. */
function setCardShapes(shapes) {
  state.cardShapes = shapes;
  state.cue = null;
  drawBoardLayers();
}

const overlayCache = { key: '', value: null };
/** Overlay data for a position (computed once per position and layer set). */
function overlayFor(fen) {
  const key = JSON.stringify([fen, state.playerColor, state.layers.control, state.layers.map, state.layers.undefended]);
  if (overlayCache.key !== key) overlayCache.value = overlayView(fen, state.playerColor, state.layers);
  overlayCache.key = key;
  return overlayCache.value;
}

/** The analyst's lines for the position after `plies` moves, if that search has finished. */
function settledLines(game, plies) {
  const fen = plies === game.history.length ? G.fen(game) : game.history[plies].fenBefore;
  const e = state.cache.get(`${plies}:${fen}`);
  return e?.settled && e.result ? e.result.lines : null;
}

/**
 * Everything drawn on the board: overlay rings (under the pieces; dimmed while a card
 * shows arrows) and ONE family of arrows, by priority: a tapped token's cue > the card's
 * arrows > the next move of a followed line > the overlays (the analyst's arrows, which
 * stay off while the game is in book; book hints; hint mode). Square classes: overlay
 * tints and dots, the card page's squares (faint), the tapped token (strong).
 */
function drawBoardLayers() {
  const L = state.line;
  const cue = state.cue;
  const classes = {};
  const add = (sq, c) => (classes[sq] = classes[sq] ? `${classes[sq]} ${c}` : c);
  state.shown = { next: null, hint: false };
  if (L) {
    // The line player: a tapped move of its caption (or the preview's sentence); a
    // preview shows its next move as an arrow on the position it is at.
    if (cue) cue.squares.forEach((q) => add(q, 'tok-strong'));
    const nextUci = L.preview && L.index < L.uci.length ? L.uci[L.index] : null;
    board.setShapes(cue ? cue.shapes : nextUci ? [{ orig: nextUci.slice(0, 2), dest: nextUci.slice(2, 4), brush: 'blue' }] : []);
    board.setSquareClasses(classes);
    els.board.classList.remove('ov-dim');
    return;
  }
  const g = state.game;
  const busy = state.cardShapes.length > 0 || Boolean(cue);
  const ov = overlayFor(G.fen(g));
  Object.entries(ov.classes).forEach(([q, c]) => add(q, c));
  const rings = ov.shapes.map((x) => ({ ...x, brush: busy ? `${x.brush}Dim` : x.brush, below: true }));
  const card = currentCard();
  const playersTurn = state.ready && !state.stage && G.status(g) === 'playing' && G.turn(g) === state.playerColor && !state.error;
  const next = playersTurn && state.settings.showNextMove ? nextLineMove(state.book, g, state.practice) : null;
  let arrows = [];
  if (state.cardShapes.length) arrows = state.cardShapes;
  else if (next) {
    arrows = [{ orig: next.slice(0, 2), dest: next.slice(2, 4), brush: 'nextMove' }];
    state.shown.next = next;
  } else {
    // Overlays. The analyst's top 3 for the position the player just left: on the move
    // card, and (layer on) kept on the player's next turn; not while the game is in book.
    const inBook = Boolean(state.book && stillInBook(state.book, g));
    if (!inBook && card?.engine && (state.stage === 'feedback' ? state.cardIndex === 0 : !state.passive?.stale)) {
      arrows.push(...card.engine.map((x) => ({ ...x, brush: 'engineDim' })));
    } else if (!inBook && playersTurn && state.layers.engineAfter && state.lastEngine) {
      arrows.push(...state.lastEngine);
    }
    if (playersTurn) {
      if (state.settings.bookHints) arrows.push(...bookHints(state.book, g, state.practice));
      // Hint mode: the analyst's top 3 for this position (once its search is done).
      const lines = state.layers.hint ? settledLines(g, g.history.length) : null;
      if (lines) {
        arrows.push(...engineArrows(lines));
        state.shown.hint = true;
      }
    }
  }
  cardPageSquares(els.panel).forEach((q) => add(q, 'tok-faint'));
  if (cue) cue.squares.forEach((q) => add(q, 'tok-strong'));
  // A tapped token's cue stands alone (its arrows are exactly what the sentence counts);
  // the card's own arrows come back when it is cleared.
  board.setShapes(cue ? [...rings, ...cue.shapes] : [...rings, ...arrows]);
  board.setSquareClasses(classes);
  els.board.classList.toggle('ov-dim', busy);
}

/** A tapped token: draw its cue; the same token again clears it. */
function onToken(tok, fens) {
  // A card's sentence is about the real position: leave a playing line first (a preview's
  // tokens are its own moves and stay on it).
  if (state.line && !state.line.preview) {
    stopLine();
    state.cardShapes = currentCard()?.shapes ?? [];
  }
  if (state.cue && JSON.stringify(state.cue.tok) === JSON.stringify(tok)) state.cue = null;
  else {
    const t = tokenShapes(tok, fens);
    state.cue = { tok, shapes: t.shapes, squares: t.squares };
  }
  render();
}

/** A move tapped in the sheet (ticker or move list): close it and show the move. */
function showMoveCue(uci) {
  state.sheetOpen = false;
  onToken({ t: 'mv', s: '', uci }, {});
}

/**
 * The Guide panel's card for the current position on the player's turn in the opening
 * (core/guideview.js), or null. Built once per position; in practice the opening's
 * overview comes first until the player's first move.
 */
function guidePanelCard() {
  const g = state.game;
  const pr = state.practice;
  const gd = pr && !pr.follow && lastPlayerPly(g) < 0 && state.guides ? state.guides.forName(pr.line.name) : null;
  const lines = g.history.length ? cachedLines(g, g.history.length - 1) : null;
  const c = state.guideCache;
  if (c.game === g && c.lines === lines && c.you === state.playerColor && c.note === state.note && c.guides === state.guides && c.book === state.book && c.gd === gd) return c.card;
  const card = guideCard({
    book: state.book, guides: state.guides, game: g, you: state.playerColor, note: state.note, lines,
    overview: gd ? { title: gd.title, text: gd.overview } : null,
  });
  state.guideCache = { game: g, lines, you: state.playerColor, note: state.note, guides: state.guides, book: state.book, gd, card };
  return card;
}

/**
 * A passive card whose move the opponent has answered, with the Guide panel's pages after
 * its own (on a new page). The guide's tokens are about the position now, not the one
 * after the player's move: they get their own `now` position.
 */
function passiveWithGuide(card, gc) {
  const m = state.guideMerge;
  if (m?.card === card && m.gc === gc) return m.merged;
  const now = (segs) => segs.map((x) => (x.t === 'sq' ? { ...x, at: 'now' } : x));
  const extra = gc.items.map((it, i) => ({ ...it, segs: it.segs?.map(now), pageBreak: i === 0 || it.pageBreak }));
  const merged = { ...card, items: [...card.items, ...extra], fens: { ...card.fens, now: gc.fens.after } };
  state.guideMerge = { card, gc, merged };
  return merged;
}

/** Whether it is the player's turn in a game that goes on (nothing pending). */
const playersTurnNow = () =>
  state.ready && !state.stage && !state.error && !state.thinking && G.status(state.game) === 'playing' && G.turn(state.game) === state.playerColor;

/** What the bottom panel shows: one thing at a time. */
function panelView() {
  const p = state.pending;
  const s = state.stage;
  const critical = Boolean(p?.questions?.critical);
  const L0 = state.line;
  if (L0?.preview) {
    const pv = L0.preview;
    return {
      mode: 'preview', name: pv.name, short: pv.short, segs: pv.coop ? parseSegs(pv.coop) : null, more: pv.more,
      playing: L0.playing, atStart: L0.index === 0, atEnd: L0.index >= L0.frames.length - 1, activeTok: state.cue?.tok ?? null,
    };
  }
  let card = currentCard();
  // The player's turn after a passive card: the guide's pages follow its own.
  if (card?.last === 'passive' && state.passive?.stale && playersTurnNow()) {
    const gc = guidePanelCard();
    if (gc) card = passiveWithGuide(card, gc);
  }
  // The player's turn with nothing else to show, in the opening: the Guide panel.
  if (!card && !s && playersTurnNow() && !G.claimable(state.game)) card = guidePanelCard();
  if (card) {
    const L = state.line;
    const g = state.game;
    return {
      mode: 'card',
      card,
      index: s === 'feedback' ? state.cardIndex : 0,
      count: s === 'feedback' ? state.cards.length : 1,
      line: L && { title: L.title, index: L.index, length: L.frames.length - 1, playing: L.playing },
      chosen: state.practice?.follow ? state.practice.line.name : null,
      // A passive card's foot says whose move it is (the status line is hidden).
      status: card.last === 'passive' || card.last === 'guide' ? (state.thinking || G.turn(g) !== state.playerColor ? 'They’re thinking…' : G.isCheck(g) ? 'Your move · check' : 'Your move') : '',
      activeTok: state.cue?.tok ?? null,
    };
  }
  if (s === 'deciding') return { mode: 'wait', text: 'One moment…', critical: false };
  if (s === 'checking') return { mode: 'wait', text: 'Checking with Stockfish…', critical };
  if (s === 'tags') return { mode: 'tags', san: sanLabel(p.record.san, p.move.color), critical, openingTags: Boolean(p.openingTags) };
  if (s === 'linepick') return { mode: 'linepick', choices: p.opening?.choices ?? [], search: Boolean(state.book) };
  if (s === 'predict') return { mode: 'predict', opponent: G.turn(state.game), guess: p?.guess ?? null, critical };
  const g = state.game;
  const st = statusText({
    status: G.status(g),
    turn: G.turn(g),
    check: G.isCheck(g),
    playerColor: state.playerColor,
    winner: G.winner(g),
    error: state.error,
    notice: state.ready ? '' : 'Loading engines…',
    waiting: false,
  });
  return {
    mode: 'status',
    ...st,
    note: state.note,
    claim: Boolean(state.ready && !state.thinking && G.claimable(g)),
    newGame: state.ready && G.status(g) !== 'playing',
  };
}

const PANEL_HANDLERS = {
  onTag: (t) => onTag(t),
  onSkip: () => onSkip(),
  onUndoGuess: () => onUndoGuess(),
  onNotSure: () => onNotSure(),
  onFollowPick: (i) => startPreview(i, 'linepick'),
  onFollowSearch: () => ((state.lineSearchOpen = true), render()),
  onFollowNone: () => onFollowNone(),
  onClaim: () => onClaimDraw(),
  onNewGame: () => newGame(),
  onPrimary: () => onContinue(),
  onTryAgain: () => onTryAgain(),
  onPlayOn: () => onPlayOn(),
  onShowLine: (kind) => startLine(kind),
  onFollow: (index, name) => onCardFollow(index, name),
  onLinePrev: () => stepLine(-1),
  onLineNext: () => stepLine(1),
  onLinePlay: () => toggleLinePlay(),
  onLineExit: () => exitLine(),
  onToken: (tok, fens) => onToken(tok, fens),
  onPageTurn: () => {
    state.cue = null;
    render();
  },
  onPreviewBack: () => exitLine(),
  onPreviewFollow: () => onPreviewFollow(),
  // A book move on the Guide panel: preview the line it leads to, from that move.
  onOption: (index, uci) => startPreview(index, 'guide', uci),
};

/**
 * Top bar: the opening (or the line being followed / practised), truncated; tap it
 * for the full name. ✕ stops following a chosen line.
 */
function renderTopBar() {
  const pr = state.practice;
  let html;
  let full;
  if (pr?.follow) {
    full = `Following: ${pr.line.name}`;
    html = esc(full);
  } else if (pr) {
    full = `Practice: ${pr.line.name} · you play ${pr.color}${pr.offPath ? ' · free play now' : ''}`;
    html = esc(full);
  } else {
    const op = currentOpening(state.book, state.game);
    full = op ? `${op.eco} ${displayName(op)}` : '';
    html = op ? `<span class="eco">${esc(op.eco)}</span>${esc(displayName(op))}` : 'Chess Tutor';
    // In the opening phase: what each side is playing ("Them: —" until they commit).
    const sides = sideOpenings(state.book, state.game, state.playerColor);
    if (sides && (sides.you || sides.them)) {
      html = `<span class="side">You:</span> ${esc(sides.you?.label ?? '—')}<span class="sep">·</span><span class="side">Them:</span> ${esc(sides.them?.label ?? '—')}`;
      full = `You: ${sides.you?.name ?? '—'}\nThem: ${sides.them?.name ?? '—'}${op ? `\nPosition: ${op.eco} ${displayName(op)}` : ''}`;
    }
  }
  if (els.name._html !== html) {
    els.name._html = html;
    els.name.innerHTML = html;
  }
  els.name.setAttribute('aria-label', full.replace(/\n/g, '. ') || 'Chess Tutor');
  els.followStop.hidden = !pr?.follow;
  els.nameFull.textContent = full;
  els.nameFull.hidden = !(state.nameOpen && full);
}

/** The opening ticker for the current position (computed once per position). */
function ticker() {
  if (state.ticker.game !== state.game) state.ticker = { game: state.game, value: tickerLine(state.book, state.game, state.playerColor) };
  return state.ticker.value;
}

/**
 * The strip under the board: the opening ticker during the opening phase, else the
 * last move pair; a playing line's moves while the line player runs.
 */
function renderStrip() {
  const L = state.line;
  let html;
  const tk = L ? null : ticker();
  if (tk) {
    html = `<span class="tk-main">${esc(tk.text)}</span>${tk.count ? `<span class="tk-x" aria-label="Can transpose to ${tk.count} other openings">⇄ ${tk.count}</span>` : ''}`;
  } else if (L) {
    // Each move of the caption can be tapped: the board goes to it, with its arrow.
    html =
      L.caption
        .map((m, i) => {
          const text = `${m.num}${esc(m.san)}`;
          return `<span class="cap${i === L.index - 1 ? ' cur' : ''}" data-i="${i}">${text}</span>`;
        })
        .join(' ') + (L.preview?.more ? ' <span class="muted">…and continues</span>' : '');
  } else {
    const h = state.game.history;
    if (!h.length) html = '<span class="muted">No moves yet</span>';
    else {
      const pair = h.at(-1).color === 'black' && h.length >= 2 && h.at(-2).color === 'white' ? h.slice(-2) : h.slice(-1);
      html = `<b>${numberedMoves(pair[0].fenBefore, pair.map((x) => x.san))
        .map((m) => `${m.num}${esc(m.san)}`)
        .join(' ')}</b> <span class="muted">· all moves</span>`;
    }
  }
  if (els.strip._html !== html) {
    els.strip._html = html;
    els.strip.innerHTML = html;
  }
  els.strip.classList.toggle('line', Boolean(L));
  els.strip.classList.toggle('ticker', Boolean(tk));
  // The opponent just committed to a named line: a short highlight.
  els.strip.classList.toggle('flash', Boolean(tk?.changed));
  els.strip.setAttribute('aria-label', tk ? `${tk.full}. Show the opening and the move list` : 'Show the move list');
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

/** The analyst's finished lines for the position before move `ply` of a game, or null. */
function cachedLines(game, ply) {
  const h = game.history[ply];
  return h ? (state.cache.get(`${ply}:${h.fenBefore}`)?.result?.lines ?? null) : null;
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
  if (G.status(g) !== 'playing' || G.turn(g) !== state.playerColor) return;
  const p = analyse(g, g.history.length);
  // Hint mode draws the analyst's arrows once the search is done.
  if (state.layers.hint) p.then(() => state.game === g && render()).catch(() => {});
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
  // The previous move's passive card stays until this move: now it goes.
  if (state.passive) {
    stopLine();
    state.passive = null;
  }
  const move = G.lastMove(next);
  const ply = prev.history.length;
  // After Try again, the new move is the next attempt of the same ply.
  const attempt = state.retry?.ply === ply ? state.retry.attempt + 1 : 1;
  state.retry = null;
  /** @type {MoveRecord} */
  const record = newMoveRecord({
    fen: move.fenBefore, uci: move.uci, san: move.san, ply, attempt,
    // What the board showed when the move was made (stats can leave these out).
    guided: Boolean(state.shown.next), hinted: state.shown.hint,
  });
  state.cue = null;
  state.records.push(record);
  // The analyst starts on the new position at once (the "before" was prefetched).
  const analyses = moveAnalyses(next);
  const book = state.book;
  const pr = state.practice;
  // The line the player was following before this move (practice, or chosen mid-game).
  const follow = pr && !pr.offPath ? { name: pr.line.name, uci: pr.line.uci } : null;
  const opening = openingFacts(book, next, ply, follow);
  record.inBook = book ? book.isBook(move.fenAfter) : null;
  record.onLine = opening?.following ? opening.following.on : null;
  const factsP = factsFor(move, analyses, prev.vacated, opening);
  factsP.catch(fail);
  /** @type {Pending} */
  const p = {
    record, factsP, beforeP: analyses[0], afterP: analyses[1], gameId: state.gameId, move, gameAfter: next,
    questions: { why: false, predict: false, critical: false }, tags: null, guess: null, guessP: null, guessTimer: null,
    // The opening chips while the opening phase was on before this move.
    openingTags: Boolean(book && openingPhase(book, prev).on),
    // The move's book facts (the line picker's choices come from here).
    opening,
    // Practice: the player left the chosen line before its target.
    deviation: pr && !pr.offPath ? practiceDeviation(pr.line, next, ply) : null,
    // The rest of that line from the deviation point (the card's Show line).
    deviationRest: pr && !pr.offPath ? pr.line.uci.slice(ply) : null,
  };
  state.pending = p;
  state.feedback = null;
  state.cards = null;
  setCardShapes([]);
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
  else {
    // No questions: the feedback still comes (passive unless the move must pause).
    p.unasked = true;
    return showCard(p);
  }
  render();
}

/** Tapping a tag submits it (single-select). */
function onTag(tag) {
  const p = state.pending;
  if (state.stage !== 'tags' || !p || validateTags([tag])) return;
  p.tags = [tag];
  // "Follow the opening" in book: which line? (before the prediction question)
  if (tag === 'follow-opening' && state.book && p.opening?.phase && p.opening.inBook) {
    state.stage = 'linepick';
    return render();
  }
  afterWhy(p);
}

/** The "why?" answer is in: the prediction question, or straight to the card. */
function afterWhy(p) {
  if (p.questions.predict) {
    state.stage = 'predict';
    render();
  } else showCard(p);
}

// --- choosing a line to follow ---

/**
 * Follow named line `index` from the current position: the opponent steers to it
 * (practice steering on the game's moves plus the book's route). Returns success.
 */
function followFrom(index) {
  const line = state.book ? followLine(state.book, state.game, index) : null;
  if (!line) return false;
  state.practice = { line, color: state.playerColor, offPath: false, follow: true };
  return true;
}

/** Stop following a chosen line: the opponent goes back to its normal book choices. */
function stopFollow() {
  if (!state.practice?.follow) return;
  state.practice = null;
  state.nameOpen = false;
  saveGame();
  render();
}

function onFollowPick(index) {
  const p = state.pending;
  if (state.stage !== 'linepick' || !p) return;
  followFrom(index);
  state.lineSearchOpen = false;
  afterWhy(p);
}

function onFollowNone() {
  const p = state.pending;
  if (state.stage !== 'linepick' || !p) return;
  if (state.practice?.follow) state.practice = null;
  state.lineSearchOpen = false;
  afterWhy(p);
}

/** A name in the card's "keeps these open" line: follow it (tap again to stop). */
function onCardFollow(index, name) {
  if (!currentCard()) return;
  if (state.practice?.follow && state.practice.line.name === name) state.practice = null;
  else return startPreview(index, 'card');
  render();
}

/** A name in the ticker sheet: follow it (tap the followed one again to stop). */
function onSheetFollow(index, name) {
  state.sheetOpen = false;
  if (!(state.practice?.follow && state.practice.line.name === name)) return startPreview(index, 'sheet');
  state.practice = null;
  saveGame();
  render();
}

// --- previewing a line before following it ---

/**
 * Play named line `index` on the board from the current position (the moves still
 * needed, up to PREVIEW_PLIES), with Follow / ‹ ⏵ › / Back. `from`: where the
 * name was tapped (the card, the sheet, the line picker), so Follow does what a tap
 * there used to do.
 */
function startPreview(index, from, first = null) {
  const pv = state.book ? previewLine(state.book, state.game, index, state.playerColor, first) : null;
  if (!pv) {
    // Not reachable as a preview (e.g. a custom start): follow as before.
    if (from === 'linepick') return onFollowPick(index);
    if (followFrom(index)) saveGame();
    return render();
  }
  stopLine();
  state.cue = null;
  const { frames, san } = lineFrames(pv.start, pv.uci, PREVIEW_PLIES);
  state.line = {
    kind: 'preview', title: `Preview: ${pv.short}`, frames, caption: numberedMoves(pv.start, san), uci: pv.uci,
    index: 0, playing: false, timer: null, preview: { ...pv, from },
  };
  // No autoplay: the board shows the first move as an arrow; ‹ › step, ⏵ plays.
  render();
}

function onPreviewFollow() {
  const pv = state.line?.preview;
  if (!pv) return;
  stopLine();
  state.cue = null;
  if (pv.from === 'linepick') return onFollowPick(pv.index);
  followFrom(pv.index);
  saveGame();
  render();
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
  setCardShapes([{ orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush: 'blue' }]);
}

/** The undo bar's Undo: back to prediction mode. */
function onUndoGuess() {
  const p = state.pending;
  if (state.stage !== 'predict' || !p?.guess) return;
  clearTimeout(p.guessTimer);
  p.guess = null;
  p.guessP = null; // its result, if it comes, is ignored
  setCardShapes([]);
  render();
}

function onNotSure() {
  const p = state.pending;
  if (state.stage !== 'predict' || !p || p.guess) return;
  p.guess = null;
  p.guessP = null;
  setCardShapes([]);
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
  // What the move prepares (opening ideas), and the guide's note for it if there is one.
  facts.ideas = moveIdeas(p.move.fenBefore, p.move.uci, { book: state.book, facts, lines: cachedLines(p.gameAfter, p.record.ply) });
  const hit = state.guides && state.book ? state.guides.noteFor(p.gameAfter, p.record.ply, gameNames(state.book, p.gameAfter)) : null;
  const guide = hit ? { texts: guideChunks(hit.note.text).map((t) => markGuideText(t, noteFens(p.gameAfter, p.record.ply), p.move.color)) } : null;
  // No tag given: the card reports what the move does, without a grade.
  let fb = buildFeedback(facts, grades, missed(facts, tags), { effects: true, guide });
  const e = facts.engine;
  Object.assign(p.record, {
    tags: p.tags,
    grades: p.tags ? grades : null,
    facts: factsSummary(facts),
    classification: e?.classification ?? null,
    win: e ? { before: e.evalBefore.winPct, after: e.evalAfter.winPct, loss: e.loss } : null,
  });
  if (p.questions.predict && !p.unasked) {
    // The extra search of the guess is used only if it has already finished.
    const guessed = p.guessP ? await ifReady(p.guessP) : undefined;
    const pred = gradePrediction(p.guess?.uci ?? null, after?.lines, p.move.fenAfter, guessed ? guessed.lines : null);
    p.record.prediction = { uci: pred.uci, san: pred.san, grade: pred.grade, rank: pred.rank };
    const bk = pred.uci ? predictionBook(state.book, p.gameAfter, pred.uci, pred.best?.uci ?? null) : null;
    fb = withPrediction(fb, predictionFeedback(pred, bk));
  }
  if (state.pending !== p) return;
  if (p.deviation) fb = withPractice(fb, p.deviation, p.deviationRest ?? []);
  // The analyst's top 3 for the position the player left (shown on the move card). The
  // facts already waited for this search, so it has settled.
  const beforeLines = (await p.beforeP.catch(() => null))?.lines ?? null;
  if (state.pending !== p) return;
  state.lastEngine = engineArrows(beforeLines);
  // A move without questions: card 1 while the game goes on, unless it must pause.
  if (p.unasked && !pausesGame(fb, { deviation: Boolean(p.deviation), gameOver: G.status(p.gameAfter) !== 'playing' })) {
    const card = { ...passiveCard(fb), engine: state.lastEngine };
    endCoaching();
    state.passive = { card, ply: p.record.ply };
    setCardShapes(card.shapes);
    render();
    return opponentTurn();
  }
  state.feedback = fb;
  // Two cards: your move, then your prediction (only when you guessed).
  state.cards = splitCards(fb);
  state.cards[0].engine = state.lastEngine;
  state.cardIndex = 0;
  state.stage = 'feedback';
  setCardShapes(state.cards[0].shapes);
  render();
  // Mistakes and blunders: the refutation plays once on its own.
  if (state.cards[0].autoplay) startLine(state.cards[0].autoplay, { autoplay: true });
}

/** Skip skips both questions, not the feedback: card 1 as for an unasked move. */
function onSkip() {
  const p = state.pending;
  if (state.stage !== 'tags' || !p) return;
  p.record.skipped = true;
  p.unasked = true;
  showCard(p);
}

/** The card's last button: Next (to the prediction card) or Continue (the reply). */
function onContinue() {
  if (state.stage !== 'feedback') return;
  if (state.cards && state.cardIndex < state.cards.length - 1) {
    // Card 1's arrows and line go; card 2 brings its own.
    stopLine();
    state.cardIndex++;
    setCardShapes(currentCard().shapes);
    return render();
  }
  endCoaching();
  opponentTurn();
}

/**
 * Practice deviation: keep the move and go on as free play. A line chosen mid-game is
 * dropped (practice keeps its line, so moving back onto it resumes the steering).
 */
function onPlayOn() {
  if (state.stage !== 'feedback') return;
  if (state.practice?.follow) state.practice = null;
  else if (state.practice) state.practice.offPath = true;
  onContinue();
}

function endCoaching() {
  stopLine();
  if (state.pending) clearTimeout(state.pending.guessTimer);
  state.stage = null;
  state.pending = null;
  state.feedback = null;
  state.cards = null;
  state.cardIndex = 0;
  state.lineSearchOpen = false;
  setCardShapes([]);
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
  const over = G.status(state.game) !== 'playing';
  if (over) archiveGame();
  try {
    if (over) localStorage.removeItem(GAME_KEY);
    else localStorage.setItem(GAME_KEY, JSON.stringify(snapshot(state)));
  } catch {
    /* storage blocked or full: the game just isn't kept */
  }
}

// ---------- game archive ----------

/** IndexedDB when the browser has it (private modes may not), else memory only. */
const archive = (() => {
  try {
    return globalThis.indexedDB ? idbStore(globalThis.indexedDB) : memoryStore();
  } catch {
    return memoryStore();
  }
})();

/**
 * Store the current game in the archive: when it ends, or when a new game abandons it
 * (a game without a player move isn't kept). Storing it again replaces it (same id),
 * e.g. after an undo past the end.
 */
function archiveGame() {
  const g = state.game;
  if (!state.records.length || !g.history.length) return;
  const key = `${state.meta.id}:${g.history.length}:${G.status(g)}`;
  if (state.archivedKey === key) return;
  state.archivedKey = key;
  const pr = state.practice;
  const rec = gameRecord({
    id: state.meta.id,
    startedAt: state.meta.startedAt,
    endedAt: new Date().toISOString(),
    game: g,
    playerColor: state.playerColor,
    mode: pr?.follow ? 'follow' : pr ? 'practice' : 'free',
    target: pr ? pr.line.name : null,
    skill: state.settings.skill,
    settings: state.settings,
    records: state.records,
    book: state.book,
  });
  archive
    .put(rec)
    .then(refreshGamesCount)
    .catch((err) => console.warn('Game archive:', err));
}

function refreshGamesCount() {
  return archive
    .count()
    .then((n) => {
      state.gamesCount = n;
      render();
    })
    .catch(() => {});
}

async function onExportGames() {
  const games = await archive.all();
  const blob = new Blob([exportGames(games)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `chess-tutor-games-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

async function onDeleteGames() {
  const n = state.gamesCount ?? (await archive.count());
  if (!window.confirm(`Delete all ${n} saved game${n === 1 ? '' : 's'}? This can't be undone.`)) return;
  await archive.clear();
  refreshGamesCount();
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
  const L = currentCard()?.lines?.[kind];
  if (!L) return;
  stopLine();
  const { frames, san, uci } = lineFrames(L.start, L.uci);
  if (frames.length < 2) return;
  const title = LINE_TITLES[kind] ?? L.title ?? 'Line';
  state.line = { kind, title, frames, caption: numberedMoves(L.start, san), uci, index: 0, playing: false, timer: null };
  setCardShapes([]);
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
  state.cue = null;
  setCardShapes(state.stage !== 'feedback' && state.passive?.stale ? [] : (currentCard()?.shapes ?? []));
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
  if (s === 'deciding' || s === 'tags' || s === 'linepick') return true;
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
  state.passive = null;
  state.lastEngine = null;
  stopLine();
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
  // The line their reply follows (opening phase); without a prediction the ticker says it.
  const bk = moveBookStatus(state.book, state.game);
  if (rec && rec.ply === state.game.history.length - 2) {
    const { text, ...actual } = matchPrediction(rec.prediction, last, last.color, bk);
    rec.opponentActual = actual;
    if (text) notes.push(text);
  }
  // The passive card's arrows were for the position before this reply.
  if (state.passive) {
    state.passive.stale = true;
    if (!state.line) setCardShapes([]);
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
  // A game left unfinished is archived as abandoned (a resumed game isn't left).
  if (state.ready && !saved && G.status(state.game) === 'playing') archiveGame();
  state.gameId++;
  const loadId = state.gameId;
  // The book is needed for practice (and for the opponent's first book move).
  const book = state.book ?? (state.book = await getBook());
  if (loadId !== state.gameId) return;
  if (saved) {
    const sp = saved.practice;
    const named = sp ? book?.lineByName(sp.name) : null;
    // A line chosen mid-game keeps its saved path (the game's moves plus the route).
    const line = named && sp.follow ? { ...named, uci: sp.uci } : named;
    state.practice = line ? { line, color: sp.color, offPath: sp.offPath, ...(sp.follow ? { follow: true } : {}) } : null;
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
  state.meta = saved?.meta ?? { id: newGameId(), startedAt: new Date().toISOString() };
  state.archivedKey = '';
  state.passive = null;
  state.lastEngine = null;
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

els.newGame.addEventListener('click', () => {
  state.settingsOpen = false;
  newGame();
});
els.changeOpening.addEventListener('click', openPicker);
els.undo.addEventListener('click', onUndo);
els.gear.addEventListener('click', () => {
  state.settingsOpen = !state.settingsOpen;
  if (state.settingsOpen) refreshGamesCount();
  render();
});
els.followStop.addEventListener('click', stopFollow);
// The top bar's name is truncated: tap it to see it in full (any next tap hides it).
els.name.addEventListener('click', () => {
  state.nameOpen = !state.nameOpen;
  render();
});
document.addEventListener(
  'pointerdown',
  (ev) => {
    if (state.nameOpen && ev.target !== els.name && !els.name.contains(/** @type {Node} */ (ev.target))) {
      state.nameOpen = false;
      render();
    }
  },
  { capture: true },
);
// The strip opens the sheet: the opening (continues as / can transpose to) and the
// move list (not while a line plays: the strip is its caption then).
els.strip.addEventListener('click', (ev) => {
  const L = state.line;
  if (L) {
    // A move of the line's caption: the board shows the position before it, and its arrow.
    const c = /** @type {HTMLElement} */ (ev.target).closest('[data-i]');
    if (!c) return;
    const i = Number(/** @type {HTMLElement} */ (c).dataset.i);
    const uci = L.uci?.[i] ?? null;
    pauseLine();
    L.index = i;
    state.cue = uci ? { tok: { t: 'mv', s: '', uci }, ...tokenShapes({ t: 'mv', s: '', uci }, {}) } : null;
    return render();
  }
  state.sheetOpen = true;
  render();
});
els.moves.addEventListener('click', (ev) => {
  const b = /** @type {HTMLElement} */ (ev.target).closest('[data-mv]');
  if (b) showMoveCue(/** @type {HTMLElement} */ (b).dataset.mv);
});
els.layersToggle.addEventListener('click', () => {
  state.layersOpen = !state.layersOpen;
  render();
});
els.exportGames.addEventListener('click', () => onExportGames().catch((err) => console.warn(err)));
els.deleteGames.addEventListener('click', () => onDeleteGames().catch((err) => console.warn(err)));
for (const [el, key] of [[els.settings, 'settingsOpen'], [els.sheet, 'sheetOpen'], [els.layers, 'layersOpen']]) {
  el.querySelector('[data-close]').addEventListener('click', () => {
    state[key] = false;
    render();
  });
}
// The panel is paged from its measured height: page again when it changes. On iOS the
// visible viewport changes (toolbars) without a window resize, so track that too.
let resizeTimer = null;
const relayout = () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    board.redraw();
    render();
  }, 100);
};
window.addEventListener('resize', relayout);
trackViewport(relayout);

// Dev-only handle for headless checks (not in production builds).
if (import.meta.env.DEV) {
  window.__tutor = {
    state, G, render, board, bookTiming, newGame,
    onBoardMove, onTag, onSkip, onContinue, onNotSure, onTryAgain, onPlayOn, onPickOpening, openPicker, startLine,
    onFollowPick, onFollowNone, onCardFollow, stopFollow, exitLine, nextPage: () => cardNextPage(els.panel),
    onSheetFollow, archive, ticker, startPreview, onPreviewFollow, onToken, onLayersChange, showMoveCue, opponentTurn,
    panelHandlers: PANEL_HANDLERS, cardPageSquares: () => cardPageSquares(els.panel),
    openSheet: () => ((state.sheetOpen = true), render()),
    guidePanelCard, getGuides, stepLine, toggleLinePlay,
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
getGuides().then((guides) => {
  state.guides = guides;
  render();
});
Promise.all([analyst.init(), opponent.init()])
  .then(() => {
    els.newGame.disabled = false;
    return newGame(loadSavedGame());
  })
  .catch(fail);
