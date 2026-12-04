// The game archive: every finished (or abandoned) game, kept on the device so that
// later views (strengths and weaknesses per opening) have data to work from. Pure
// record format + export/import, and a thin storage adapter. IndexedDB is passed in
// (the browser's `indexedDB`), so nothing here touches browser globals; tests use the
// in-memory store.
import { status as gameStatus, winner as gameWinner } from './game.js';
import { openingPhase } from './phase.js';
import { familyOf, groupOf } from './openings.js';

/** Bump when the record format changes, and teach migrate() the old one. */
export const ARCHIVE_SCHEMA = 2;
export const EXPORT_FORMAT = 'chess-tutor-games';

const RESULTS = { white: '1-0', black: '0-1' };

/**
 * How the game ended: '1-0' / '0-1' / '1/2-1/2', or '*' when it was abandoned (a new
 * game was started before it ended).
 * @param {import('./game.js').Game} game
 */
export function gameResult(game) {
  const st = gameStatus(game);
  if (st === 'playing') return { result: '*', reason: 'abandoned' };
  if (st === 'checkmate') return { result: RESULTS[gameWinner(game)], reason: st };
  return { result: '1/2-1/2', reason: st };
}

/**
 * The opening part of a game: the names reached (by move order, and by transposition)
 * and where the book ended (the ply of the move that ended the opening phase, and who
 * played it). Null without a book or from a non-standard start.
 * @param {import('./openings.js').Book | null} book
 * @param {import('./game.js').Game} game
 * @param {'white' | 'black'} playerColor
 */
export function openingSummary(book, game, playerColor) {
  if (!book) return null;
  const phase = openingPhase(book, game);
  if (!phase.startInBook) return null;
  const end = phase.end;
  // The name as it stood when the book ended (or now, if the game ended in book).
  const plies = end ? end.ply : game.history.length;
  const n = book.lookup(game, plies);
  const moveOrder = n && !n.transposed ? n.name : null;
  const transposition = n?.transposed ? n.name : (n?.deeper?.name ?? null);
  const main = transposition ?? moveOrder;
  return {
    name: moveOrder,
    eco: n?.eco ?? null,
    transposition,
    family: main ? familyOf(main) : null,
    variation: main ? groupOf(main) : null,
    // The opening each side played (book.sideNames), as it stood when the book ended.
    sides: sidesOf(book.sideNames(game, plies)),
    bookEnd: end
      ? { ply: end.ply, by: end.reason === 'move-limit' ? 'limit' : end.color === playerColor ? 'player' : 'opponent', reason: end.reason, san: end.san }
      : null,
  };
}

const sidesOf = (n) => ({ white: n.white?.name ?? null, black: n.black?.name ?? null });

/**
 * One archived game. `records` are the per-move records the app keeps (tags, grades,
 * prediction, win% before/after, classification, attempt / retried / undone, in book,
 * on the followed line), copied as they are.
 * @param {{
 *   id: string, startedAt: string, endedAt: string,
 *   game: import('./game.js').Game,
 *   playerColor: 'white' | 'black',
 *   mode: 'free' | 'practice' | 'follow', target: string | null,
 *   skill: number,
 *   settings?: { when?: string, askWhy?: boolean, askPrediction?: boolean, opponentBook?: boolean },
 *   records: object[],
 *   book?: import('./openings.js').Book | null,
 * }} o
 */
export function gameRecord(o) {
  const g = o.game;
  const { result, reason } = gameResult(g);
  return {
    schema: ARCHIVE_SCHEMA,
    id: o.id,
    startedAt: o.startedAt,
    endedAt: o.endedAt,
    playerColor: o.playerColor,
    mode: o.mode,
    target: o.target ?? null,
    skill: o.skill,
    settings: {
      when: o.settings?.when ?? null,
      askWhy: o.settings?.askWhy ?? null,
      askPrediction: o.settings?.askPrediction ?? null,
      opponentBook: o.settings?.opponentBook ?? null,
    },
    result,
    reason,
    startFen: g.startFen,
    moves: g.history.map((h) => h.uci),
    sans: g.history.map((h) => h.san),
    opening: openingSummary(o.book ?? null, g, o.playerColor),
    records: JSON.parse(JSON.stringify(o.records ?? [])),
  };
}

const isObj = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);

/**
 * Bring a stored record to the current schema; null if it isn't a game record or is
 * from a newer app.
 * @param {unknown} rec
 */
export function migrate(rec) {
  if (!isObj(rec) || typeof rec.id !== 'string' || !Number.isInteger(rec.schema)) return null;
  if (rec.schema > ARCHIVE_SCHEMA) return null;
  if (!Array.isArray(rec.moves) || !Array.isArray(rec.records)) return null;
  let r = rec;
  // 1 → 2: each side's opening name (unknown for older games).
  if (r.schema === 1) r = { ...r, schema: 2, opening: r.opening ? { ...r.opening, sides: { white: null, black: null } } : r.opening };
  return r;
}

/**
 * All games as one JSON file ("Export games").
 * @param {object[]} games
 * @param {Date} [now]
 */
export function exportGames(games, now = new Date()) {
  return JSON.stringify({ format: EXPORT_FORMAT, schema: ARCHIVE_SCHEMA, exportedAt: now.toISOString(), games }, null, 1);
}

/**
 * Games from an export file (each migrated; unreadable ones dropped).
 * @param {string} text
 * @returns {object[]}
 */
export function importGames(text) {
  let o;
  try {
    o = JSON.parse(text);
  } catch {
    return [];
  }
  if (!isObj(o) || o.format !== EXPORT_FORMAT || !Array.isArray(o.games)) return [];
  return o.games.map(migrate).filter(Boolean);
}

/**
 * A new per-move record (the app fills in the grades, prediction and reply later).
 * `guided`: the followed line's next-move arrow was on the board when the move was
 * played; `hinted`: hint mode's engine arrows were. Stats can leave such moves out.
 * @param {{ fen: string, uci: string, san: string, ply: number, attempt?: number, guided?: boolean, hinted?: boolean }} o
 */
export function newMoveRecord(o) {
  return {
    fen: o.fen, uci: o.uci, san: o.san,
    tags: null, skipped: false, grades: null, facts: null, classification: null,
    asked: null, prediction: null, opponentActual: null,
    ply: o.ply, attempt: o.attempt ?? 1, retried: false, undone: false,
    win: null, inBook: null, onLine: null,
    guided: Boolean(o.guided), hinted: Boolean(o.hinted),
  };
}

/** A new game id: start time plus a random suffix. */
export const newGameId = (now = new Date(), rand = Math.random) => `${now.toISOString()}-${Math.floor(rand() * 1e9).toString(36)}`;

// ---------- storage ----------

/**
 * @typedef {{
 *   put: (rec: object) => Promise<void>,
 *   all: () => Promise<object[]>,
 *   count: () => Promise<number>,
 *   clear: () => Promise<void>,
 * }} ArchiveStore
 */

/** In memory (tests, and the fallback when IndexedDB is unavailable). @returns {ArchiveStore} */
export function memoryStore() {
  const m = new Map();
  return {
    put: async (rec) => void m.set(rec.id, JSON.parse(JSON.stringify(rec))),
    all: async () => [...m.values()].map(migrate).filter(Boolean),
    count: async () => m.size,
    clear: async () => m.clear(),
  };
}

export const DB_NAME = 'chess-tutor';
export const DB_STORE = 'games';

/**
 * IndexedDB, one object store keyed by game id.
 * @param {IDBFactory} idb  the browser's indexedDB
 * @returns {ArchiveStore}
 */
export function idbStore(idb) {
  /** @type {Promise<IDBDatabase> | null} */
  let dbp = null;
  const open = () =>
    (dbp ??= new Promise((resolve, reject) => {
      const req = idb.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(DB_STORE)) req.result.createObjectStore(DB_STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, mode);
      const req = fn(tx.objectStore(DB_STORE));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  };
  return {
    put: (rec) => run('readwrite', (s) => s.put(rec)).then(() => {}),
    all: () => run('readonly', (s) => s.getAll()).then((list) => (list ?? []).map(migrate).filter(Boolean)),
    count: () => run('readonly', (s) => s.count()),
    clear: () => run('readwrite', (s) => s.clear()).then(() => {}),
  };
}
