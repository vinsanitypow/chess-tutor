// Thin wrapper around one Stockfish Web Worker speaking UCI. Browser only.
// All parsing lives in core/uci.js.
import { parseInfo, parseBestMove, positionCommand } from '../core/uci.js';

/** Lite, single-threaded build (no SharedArrayBuffer / COOP-COEP needed). */
export const ENGINE_URL = `${import.meta.env.BASE_URL}stockfish/stockfish-19-lite-single.js`;

/**
 * @typedef {import('../core/uci.js').InfoLine} InfoLine
 * @typedef {{ fen: string, lines: Record<number, InfoLine>, bestmove: string | null, ponder?: string }} SearchResult
 *   `fen` is the root sent with `position` (the game's start when `moves` are given).
 */

/**
 * One engine instance. Requests run one at a time, in order.
 * `cancel()` stops the running search (send `stop`, wait for its `bestmove`) and
 * drops everything queued; cancelled requests resolve to `null`, so stale
 * results never reach the caller as real data.
 */
export class Engine {
  /** @param {string} name  label for console messages */
  constructor(name, url = ENGINE_URL) {
    this.name = name;
    this.url = url;
    /** @type {Set<(line: string) => void>} */
    this.listeners = new Set();
    this.queue = Promise.resolve();
    this.generation = 0;
    this.searching = false;
    this.options = new Map();
    /** @type {Promise<void> | null} */
    this.ready = null;
  }

  /** Start the worker: `uci` → `uciok`, then `isready` → `readyok`. */
  init() {
    if (this.ready) return this.ready;
    this.worker = new Worker(this.url);
    this.worker.onmessage = (e) => {
      for (const line of String(e.data).split('\n')) {
        if (line) for (const fn of [...this.listeners]) fn(line);
      }
    };
    this.ready = new Promise((resolve, reject) => {
      this.worker.onerror = (e) => reject(new Error(`${this.name}: worker failed to load (${e.message ?? 'error'})`));
      this.send('uci');
      this.waitFor((l) => l === 'uciok')
        .then(() => this.isReady())
        .then(resolve, reject);
    });
    return this.ready;
  }

  /** @param {string} cmd */
  send(cmd) {
    this.worker.postMessage(cmd);
  }

  /**
   * Resolve with the first line matching `done`; every line before it goes to `onLine`.
   * @param {(line: string) => boolean} done
   * @param {(line: string) => void} [onLine]
   * @returns {Promise<string>}
   */
  waitFor(done, onLine) {
    return new Promise((resolve) => {
      const fn = (line) => {
        if (done(line)) {
          this.listeners.delete(fn);
          resolve(line);
        } else onLine?.(line);
      };
      this.listeners.add(fn);
    });
  }

  isReady() {
    this.send('isready');
    return this.waitFor((l) => l === 'readyok');
  }

  /**
   * Queue a task. Tasks queued before a `cancel()` are skipped (resolve null)
   * unless `always` is set (used for option changes, which must not be lost).
   * @template T
   * @param {(generation: number) => Promise<T>} task
   * @returns {Promise<T | null>}
   */
  enqueue(task, always = false) {
    const generation = this.generation;
    const run = () => (always || generation === this.generation ? task(generation) : null);
    const p = this.queue.then(run);
    this.queue = p.catch((err) => console.error(`${this.name}:`, err));
    return p;
  }

  /** Stop the current search and drop queued searches. */
  cancel() {
    this.generation++;
    if (this.searching) this.send('stop');
  }

  /** Alias of cancel(). */
  stop() {
    this.cancel();
  }

  /**
   * Set a UCI option (queued, so it never lands mid-search). Skipped if unchanged.
   * @param {string} name
   * @param {string | number | boolean} value
   */
  setOption(name, value) {
    return this.enqueue(async () => this.applyOption(name, value), true);
  }

  /** Must only be called from inside a queued task. */
  async applyOption(name, value) {
    if (this.options.get(name) === String(value)) return;
    this.options.set(name, String(value));
    this.send(`setoption name ${name} value ${value}`);
    await this.isReady();
  }

  /** Clear hash between games. Cancels anything in flight. */
  newGame() {
    this.cancel();
    return this.enqueue(async () => {
      this.send('ucinewgame');
      await this.isReady();
    }, true);
  }

  /**
   * Run one search. Must only be called from inside a queued task.
   * @returns {Promise<SearchResult | null>}
   */
  async search(generation, { fen, moves = [], depth, movetime }) {
    /** @type {Record<number, InfoLine>} */
    const lines = {};
    const go = ['go'];
    if (depth) go.push('depth', String(depth));
    if (movetime) go.push('movetime', String(movetime));
    if (go.length === 1) go.push('depth', '12');

    this.searching = true;
    const done = this.waitFor(
      (l) => l.startsWith('bestmove'),
      (l) => {
        const info = parseInfo(l);
        if (info) lines[info.multipv] = info; // keep the deepest line per multipv
      },
    );
    this.send(positionCommand(fen, moves)); // fen = the game's start; moves = its history
    this.send(go.join(' '));
    // A stop sent between queueing and here is lost; honour the cancel now.
    if (generation !== this.generation) this.send('stop');
    const best = parseBestMove(await done);
    this.searching = false;
    if (generation !== this.generation) return null; // cancelled: stale
    return { fen, lines, bestmove: best?.bestmove ?? null, ...(best?.ponder && { ponder: best.ponder }) };
  }

  /**
   * Analyse a position with MultiPV. Resolves with the final line per multipv
   * (keyed 1..multipv) and the best move, or null if cancelled.
   * @param {{ fen: string, moves?: string[], depth?: number, movetime?: number, multipv?: number, supersede?: boolean }} opts
   */
  analyse({ supersede = false, multipv = 1, ...opts }) {
    if (supersede) this.cancel();
    return this.enqueue(async (generation) => {
      await this.applyOption('MultiPV', multipv);
      return this.search(generation, opts);
    });
  }

  /**
   * Pick a move to play. `skill` is Stockfish's Skill Level (0–20).
   * Only use this on an opponent instance: it changes Skill Level.
   * @param {{ fen: string, moves?: string[], movetime: number, skill?: number, supersede?: boolean }} opts
   */
  bestMove({ supersede = false, skill, ...opts }) {
    if (supersede) this.cancel();
    return this.enqueue(async (generation) => {
      await this.applyOption('MultiPV', 1);
      if (skill !== undefined) await this.applyOption('Skill Level', skill);
      const result = await this.search(generation, opts);
      return result && { bestmove: result.bestmove, ponder: result.ponder };
    });
  }

  terminate() {
    this.cancel();
    this.worker?.terminate();
  }
}
