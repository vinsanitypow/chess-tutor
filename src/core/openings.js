// Opening book: names, book moves and where a position can lead, from the
// lichess-org/chess-openings data (CC0, vendored in data/openings/). Pure: runs in Node.
//
// The tree is keyed by POSITION (the FEN without move clocks), not by move order, so
// transpositions merge: 1.d4 Nf6 2.c4 e6 and 1.c4 e6 2.d4 Nf6 reach the same node.
// scripts/build-openings.mjs builds public/openings.json with buildTree(); the app
// loads it once (getBook) and wraps it with createBook().
import { Chess } from 'chessops/chess';
import { parseFen, makeFen, INITIAL_FEN } from 'chessops/fen';
import { parseSan, makeSan } from 'chessops/san';
import { makeUci } from 'chessops/util';
import { toLegalMove } from './game.js';

/**
 * @typedef {{ eco: string, name: string, pgn: string }} Row  one TSV row
 * @typedef {[string, string, string]} LineEntry  [eco, name, UCI moves separated by spaces]
 * @typedef {[string, number, number[], Record<string, number>]} NodeEntry
 *   [key, lines, indexes of the lines that END here, { uci: child node index }]
 * @typedef {{ version: number, source: string, license: string, lines: LineEntry[], nodes: NodeEntry[] }} BookData
 * @typedef {{ uci: string, san: string, lines: number }} BookMove
 * @typedef {{ name: string, eco: string }} OpeningName
 */

export const BOOK_VERSION = 1;
/**
 * A name reached by transposition is shown next to the move-order name when its named
 * line is at least this many plies longer ("Zukertort Opening → transposes to Queen's
 * Gambit Declined: Three Knights Variation"). 1.e4 d6 2.Nf3 Bg4 (Pirc Defense, 2 plies,
 * vs Zukertort Opening: Wade Defense, 4) stays plain; 1.Nf3 Nf6 2.c4 e6 3.Nc3 d5 4.d4
 * (Zukertort Opening, 1, vs the QGD Three Knights, 7) shows both.
 */
export const DEEPER_PLIES = 4;
/** "Can transpose to": other families reachable within this many plies of book moves. */
export const TRANSPOSE_PLIES = 6;
/**
 * …by at least this many named lines. A family reachable by a few stray lines (1.e4 can
 * reach a "Barnes Opening: Walkerling") is noise for the player, not a transposition
 * worth knowing.
 */
export const TRANSPOSE_MIN_LINES = 5;
/** At most this many transposition families are listed (most named lines first). */
export const TRANSPOSE_MAX = 2;
export const BOOK_SOURCE = 'lichess-org/chess-openings';
export const BOOK_LICENSE = 'CC0-1.0';

/** @param {string | Chess} p */
function toPos(p) {
  if (typeof p !== 'string') return p;
  return Chess.fromSetup(parseFen(p).unwrap()).unwrap();
}

/**
 * The book key of a position: its FEN without the move clocks. chessops writes the
 * en-passant square only when an en-passant capture is legal, so move orders that
 * reach the same position give the same key.
 * @param {string | Chess} p  FEN or chessops position
 */
export const bookKey = (p) => makeFen(toPos(p).toSetup(), { epd: true });

/**
 * Parse one of the TSV files (header `eco name pgn`).
 * @param {string} text
 * @returns {Row[]}
 */
export function parseTsv(text) {
  const rows = [];
  const [header, ...body] = text.split(/\r?\n/);
  const cols = header.split('\t');
  const at = (k) => cols.indexOf(k);
  if (at('eco') < 0 || at('name') < 0 || at('pgn') < 0) throw new Error(`Unexpected TSV header: ${header}`);
  for (const line of body) {
    if (!line.trim()) continue;
    const f = line.split('\t');
    rows.push({ eco: f[at('eco')], name: f[at('name')], pgn: f[at('pgn')] });
  }
  return rows;
}

/**
 * A PGN move list ("1. e4 c5 2. Nf3") as normalised UCI moves (castling as e1g1).
 * Throws on an illegal move.
 * @param {string} pgn
 * @param {string} [startFen]
 */
export function pgnToUci(pgn, startFen = INITIAL_FEN) {
  const pos = toPos(startFen).clone();
  const out = [];
  for (const tok of pgn.split(/\s+/)) {
    if (!tok || /^\d+\.+$/.test(tok) || /^(1-0|0-1|1\/2-1\/2|\*)$/.test(tok)) continue;
    const san = tok.replace(/^\d+\.+/, '');
    const mv = parseSan(pos, san);
    if (!mv) throw new Error(`Illegal move ${san} in "${pgn}"`);
    const legal = toLegalMove(pos, makeUci(mv));
    out.push(makeUci(legal));
    pos.play(legal);
  }
  return out;
}

/**
 * Build the position-keyed tree from TSV rows. Node 0 is the starting position.
 * `lines` of a node counts the named lines whose move list passes through it (each
 * line once), a rough popularity proxy.
 * @param {Row[]} rows
 * @returns {BookData}
 */
export function buildTree(rows) {
  /** @type {LineEntry[]} */
  const lines = [];
  /** @type {NodeEntry[]} */
  const nodes = [];
  const index = new Map();
  const nodeOf = (key) => {
    if (!index.has(key)) {
      index.set(key, nodes.length);
      nodes.push([key, 0, [], {}]);
    }
    return index.get(key);
  };
  const start = Chess.default();
  nodeOf(bookKey(start));
  for (const row of rows) {
    const ucis = pgnToUci(row.pgn);
    const li = lines.length;
    lines.push([row.eco, row.name, ucis.join(' ')]);
    const pos = start.clone();
    let cur = 0;
    const seen = new Set([0]);
    for (const uci of ucis) {
      pos.play(toLegalMove(pos, uci));
      const next = nodeOf(bookKey(pos));
      nodes[cur][3][uci] = next;
      seen.add(next);
      cur = next;
    }
    nodes[cur][2].push(li);
    for (const n of seen) nodes[n][1]++;
  }
  return { version: BOOK_VERSION, source: BOOK_SOURCE, license: BOOK_LICENSE, lines, nodes };
}

// ---------- names ----------

/** "Sicilian Defense: Najdorf Variation, English Attack" → "Sicilian Defense". */
export const familyOf = (name) => name.split(':')[0].trim();

/** "Sicilian Defense: Najdorf Variation, English Attack" → "Sicilian Defense: Najdorf Variation". */
export const groupOf = (name) => name.split(',')[0].trim();

/**
 * A short label for a name: the variation without its sub-variation and without the
 * word "Variation" ("Najdorf"); the family for a name without a variation.
 * @param {string} name
 */
export function shortName(name) {
  const g = groupOf(name);
  const i = g.indexOf(':');
  if (i < 0) return g;
  return g.slice(i + 1).trim().replace(/ Variations?$/, '') || familyOf(name);
}

/** Variation words that need their family to mean something: "Open" → "Open Sicilian". */
const PREFIX_WORDS = new Set(['Open', 'Closed', 'Modern', 'Classical', 'Exchange', 'Advance', 'Fianchetto', 'Symmetrical', 'Accelerated', 'Old', 'Hyperaccelerated']);
/** Variation words that add nothing: the family alone. */
const PLAIN_WORDS = new Set(['Normal', 'Main Line', 'Mainline', 'Main']);
/**
 * "Sicilian Defense" → "Sicilian", "Italian Game" → "Italian", "Ruy Lopez" stays; a
 * "Pawn Game" keeps its word ("King's Pawn Game": "the King's Pawn" says too little).
 */
const familyCore = (f) => (/Pawn Game$/.test(f) ? f : f.replace(/ (Defense|Defence|Opening|Game)$/, '') || f);

/**
 * A short label for a side's opening in the top bar: "Najdorf", "Open Sicilian",
 * "Italian", "Ruy Lopez".
 * @param {string} name
 */
export function sideLabel(name) {
  const fam = familyOf(name);
  const g = groupOf(name);
  const i = g.indexOf(':');
  if (i < 0) return familyCore(fam);
  const v = trimVariation(g.slice(i + 1).trim());
  if (PLAIN_WORDS.has(v)) return familyCore(fam);
  if (PREFIX_WORDS.has(v)) return `${v} ${familyCore(fam)}`;
  return v;
}

/**
 * "Sicilian Defense: Najdorf Variation, English Attack" → ["Sicilian Defense", "Najdorf Variation", "English Attack"];
 * "King's Indian Attack, with Bf5" → ["King's Indian Attack", "with Bf5"].
 */
const segments = (name) => {
  const i = name.indexOf(':');
  if (i < 0) return name.split(',').map((x) => x.trim());
  return [name.slice(0, i).trim(), ...name.slice(i + 1).split(',').map((x) => x.trim())];
};
const trimVariation = (x) => x.replace(/ Variations?$/, '') || x;
const commonPrefix = (segs) => {
  if (!segs.length) return [];
  let n = 0;
  while (segs.every((s) => s.length > n && s[n] === segs[0][n])) n++;
  return segs[0].slice(0, n);
};

/**
 * A short label for `name` next to the opening the game is in: its family's short label
 * when the family differs ("French"), the variation's when the variation differs
 * ("Najdorf", "Classical Sicilian"), else the first sub-variation that differs ("Breyer
 * Defense"). The same name as `current`: its side label.
 * @param {string} name
 * @param {string | null} current
 */
export function distinctLabel(name, current) {
  const s = segments(name);
  const base = current ? segments(current) : [];
  const i = s.findIndex((x, j) => x !== base[j]);
  if (i <= 1) return sideLabel(name);
  return trimVariation(s[i]);
}

/** The most specific of several names for one position (the longest). */
const pickName = (list) => list.reduce((a, b) => (b.name.length > a.name.length ? b : a));
/** How many groups reach() lists as "continues as". */
const FOLLOW_N = 6;

/**
 * Wrap the JSON data with an index and the book queries.
 * @param {BookData} data
 */
export function createBook(data) {
  if (data?.version !== BOOK_VERSION) throw new Error('Unknown opening book format');
  const index = new Map(data.nodes.map((n, i) => [n[0], i]));
  const lineAt = (i) => ({ index: i, eco: data.lines[i][0], name: data.lines[i][1], uci: data.lines[i][2] ? data.lines[i][2].split(' ') : [] });
  const nodeIndex = (p) => index.get(bookKey(p));

  /** Names whose line ends at a node. @returns {OpeningName[]} */
  const namesAt = (ni) => data.nodes[ni][2].map((li) => ({ name: data.lines[li][1], eco: data.lines[li][0] }));
  /** Plies of the shortest named line with this name ending at node `ni`. */
  const depthOf = (ni, name) =>
    Math.min(...data.nodes[ni][2].filter((li) => data.lines[li][1] === name).map((li) => (data.lines[li][2] ? data.lines[li][2].split(' ').length : 0)));
  /** Line index -> the nodes its own move order passes through (cached). */
  const pathCache = new Map();
  const pathOf = (li) => {
    if (!pathCache.has(li)) {
      const nodes = new Set([0]);
      let cur = 0;
      for (const uci of data.lines[li][2] ? data.lines[li][2].split(' ') : []) {
        cur = data.nodes[cur][3][uci];
        if (cur === undefined) break;
        nodes.add(cur);
      }
      pathCache.set(li, nodes);
    }
    return pathCache.get(li);
  };

  const startKey = bookKey(INITIAL_FEN);
  /** Node index -> the named lines through it (linesThrough), cached. */
  const throughCache = new Map();
  /** Node index -> named lines ending in its subtree (itself included), cached. */
  const subtreeCache = new Map();
  const subtree = (root) => {
    if (subtreeCache.has(root)) return subtreeCache.get(root);
    const seen = new Set([root]);
    const stack = [root];
    while (stack.length) {
      for (const child of Object.values(data.nodes[stack.pop()][3])) {
        if (!seen.has(child)) {
          seen.add(child);
          stack.push(child);
        }
      }
    }
    if (subtreeCache.size > 64) subtreeCache.clear();
    subtreeCache.set(root, seen);
    return seen;
  };
  /** Line index -> the node where it ends. */
  let endNodes = null;
  const endOf = (li) => {
    if (!endNodes) {
      endNodes = new Map();
      data.nodes.forEach((n, ni) => n[2].forEach((l) => endNodes.set(l, ni)));
    }
    return endNodes.get(li);
  };

  const book = {
    data,
    size: data.nodes.length,
    /** Whether the position is in the tree. @param {string | Chess} pos */
    isBook: (pos) => nodeIndex(pos) !== undefined,
    /** The node's `lines` count, or 0 off book. @param {string | Chess} pos */
    linesAt: (pos) => {
      const ni = nodeIndex(pos);
      return ni === undefined ? 0 : data.nodes[ni][1];
    },
    /**
     * The most specific name of the position itself, or null.
     * @param {string | Chess} pos
     * @returns {OpeningName | null}
     */
    nameAt(pos) {
      const ni = nodeIndex(pos);
      if (ni === undefined) return null;
      const list = namesAt(ni);
      return list.length ? pickName(list) : null;
    },
    /**
     * The most specific name reached so far in a game, by move order first: the last
     * position whose named line is exactly the game's moves up to there. Only when no
     * such name exists, the last named position reached by transposition
     * (`transposed`: true; see displayName). A move-order name also carries `deeper`:
     * the last name reached by position after it, when that name's line is at least
     * DEEPER_PLIES longer (the game has transposed into something more specific).
     * @param {{ startFen: string, history: { fenAfter: string, uci: string }[] }} game
     * @param {number} [plies]  only the first `plies` moves
     * @returns {(OpeningName & { ply: number, transposed: boolean, deeper?: OpeningName & { ply: number } }) | null}
     *   `ply`: moves played when it was reached
     */
    lookup(game, plies = game.history.length) {
      const fenAt = (i) => (i === 0 ? game.startFen : game.history[i - 1].fenAfter);
      if (bookKey(game.startFen) === startKey) {
        const moves = game.history.slice(0, plies).map((h) => h.uci);
        for (let i = plies; i >= 0; i--) {
          const ni = nodeIndex(fenAt(i));
          if (ni === undefined) continue;
          const order = moves.slice(0, i).join(' ');
          const list = data.nodes[ni][2].filter((li) => data.lines[li][2] === order).map((li) => ({ name: data.lines[li][1], eco: data.lines[li][0] }));
          if (!list.length) continue;
          const found = { ...pickName(list), ply: i, transposed: false };
          // A deeper name reached by position since then?
          for (let j = plies; j > i; j--) {
            const nj = nodeIndex(fenAt(j));
            if (nj === undefined || !data.nodes[nj][2].length) continue;
            const other = pickName(namesAt(nj));
            if (other.name !== found.name && depthOf(nj, other.name) - depthOf(ni, found.name) >= DEEPER_PLIES) found.deeper = { ...other, ply: j };
            break;
          }
          return found;
        }
      }
      for (let i = plies; i >= 0; i--) {
        const n = book.nameAt(fenAt(i));
        if (n) return { ...n, ply: i, transposed: i > 0 && bookKey(game.startFen) === startKey };
      }
      return null;
    },
    /**
     * The opening each side is playing: per side, the most specific name that side
     * "made" (it played the move that first reached the name in this game), latest
     * first. By move order first (names whose line is exactly the game's moves up to
     * there); only when a side has none, by position (transposition, `transposed`).
     * A name repeated further down its line ("Sicilian Defense: Open" after 3.d4 and
     * after 3…cxd4) belongs to the side that reached it first.
     * @param {{ startFen: string, history: { fenAfter: string, uci: string, color: 'white' | 'black' }[] }} game
     * @param {number} [plies]
     * @returns {{ white: (OpeningName & { ply: number, transposed: boolean }) | null,
     *             black: (OpeningName & { ply: number, transposed: boolean }) | null }}
     */
    sideNames(game, plies = game.history.length) {
      const fenAt = (i) => (i === 0 ? game.startFen : game.history[i - 1].fenAfter);
      const fromStart = bookKey(game.startFen) === startKey;
      const moves = game.history.slice(0, plies).map((h) => h.uci);
      // Names per ply: by move order, and by position.
      const byOrder = [];
      const byPos = [];
      for (let i = 1; i <= plies; i++) {
        const ni = nodeIndex(fenAt(i));
        if (ni === undefined) {
          byOrder.push([]);
          byPos.push([]);
          continue;
        }
        const order = moves.slice(0, i).join(' ');
        byOrder.push(fromStart ? data.nodes[ni][2].filter((li) => data.lines[li][2] === order).map((li) => ({ name: data.lines[li][1], eco: data.lines[li][0] })) : []);
        byPos.push(namesAt(ni));
      }
      const pick = (perPly, color, transposed) => {
        const first = new Map();
        perPly.forEach((list, k) => list.forEach((n) => first.has(n.name) || first.set(n.name, k)));
        for (let k = perPly.length - 1; k >= 0; k--) {
          if (game.history[k].color !== color) continue;
          const made = perPly[k].filter((n) => first.get(n.name) === k);
          if (made.length) return { ...pickName(made), ply: k + 1, transposed };
        }
        return null;
      };
      const side = (color) => pick(byOrder, color, false) ?? pick(byPos, color, fromStart);
      return { white: side('white'), black: side('black') };
    },
    /**
     * Book continuations from a position, most popular (`lines`) first.
     * @param {string | Chess} p
     * @returns {BookMove[]}
     */
    bookMoves(p) {
      const pos = toPos(p);
      const ni = nodeIndex(pos);
      if (ni === undefined) return [];
      return Object.entries(data.nodes[ni][3])
        .map(([uci, child]) => ({ uci, san: makeSan(pos, toLegalMove(pos, uci)), lines: data.nodes[child][1] }))
        .sort((a, b) => b.lines - a.lines || (a.uci < b.uci ? -1 : 1));
    },
    /**
     * Up to `n` variations the position can still lead to, ranked by how many named
     * lines of each are in its subtree. Names are grouped by the part before the
     * second-level detail ("Sicilian Defense: Najdorf Variation"); when the subtree
     * spans several opening families, by family instead. The group of `current` (the
     * opening the game is in) is left out.
     * @param {string | Chess} pos
     * @param {number} [n]
     * @param {string | null} [current]
     * @param {((li: number) => boolean) | null} [keep]  only the named lines it accepts
     * @returns {{ label: string, group: string, lines: number, example: string,
     *   target: { index: number, name: string, parts: number } }[]}  `target`: the line to steer to
     */
    leadsTo(pos, n = 3, current = null, keep = null) {
      const root = nodeIndex(pos);
      if (root === undefined) return [];
      const seen = new Set([root]);
      const stack = [root];
      const names = [];
      const lis = [];
      while (stack.length) {
        const ni = stack.pop();
        if (ni !== root) for (const li of data.nodes[ni][2]) {
          if (keep && !keep(li)) continue;
          names.push(data.lines[li][1]);
          lis.push(li);
        }
        for (const child of Object.values(data.nodes[ni][3])) {
          if (!seen.has(child)) {
            seen.add(child);
            stack.push(child);
          }
        }
      }
      // Each name is grouped at the first detail where it differs from the current
      // opening (or, with none, from what all the names share): another family, another
      // variation of this family, or a sub-variation of this variation.
      const segs = names.map(segments);
      const base = current ? segments(current) : commonPrefix(segs);
      const groups = new Map();
      for (const [k, s] of segs.entries()) {
        const i = s.findIndex((x, j) => x !== base[j]);
        if (i < 0) continue; // the current opening itself, or a more general name
        const key = s.slice(0, i + 1).join(' | ');
        // The parts before s[i] are the current opening's own, so s[i] alone names it.
        const label = i === 0 ? s[0] : trimVariation(s[i]);
        const gr = groups.get(key) ?? { label, group: key, lines: 0, example: names[k], target: null };
        gr.lines++;
        // The line to steer to for this group: its most general name (fewest name
        // parts), then the shortest line.
        const li = lis[k];
        const t = gr.target;
        const better = !t || s.length < t.parts || (s.length === t.parts && data.lines[li][2].length < data.lines[t.index][2].length);
        if (better) gr.target = { index: li, name: names[k], parts: s.length };
        groups.set(key, gr);
      }
      return [...groups.values()].sort((a, b) => b.lines - a.lines || (a.group < b.group ? -1 : 1)).slice(0, n);
    },
    /**
     * Where a position can go, split in two:
     * - `continues`: leadsTo() minus the transpositions (lines in the current family, and
     *   lines whose own move order passes through this position);
     * - `transposes`: other opening FAMILIES reachable within `plies` book moves, by
     *   named lines whose own move order does NOT pass through this position (the game
     *   would get there by another order), at least TRANSPOSE_MIN_LINES of them. One
     *   entry per family, most lines first, at most TRANSPOSE_MAX; its
     *   `target` is the family's most general name there (the line to steer to).
     * @param {string | Chess} pos
     * @param {string | null} current  the game's opening name (its family is "this one")
     * @param {{ n?: number, plies?: number }} [o]
     */
    reach(pos, current, { n = FOLLOW_N, plies = TRANSPOSE_PLIES } = {}) {
      const root = nodeIndex(pos);
      if (root === undefined) return { continues: [], transposes: [] };
      // "Queen's Indian Defense, with e3" belongs to the Queen's Indian Defense.
      const fam = (name) => name.split(/[:,]/)[0].trim();
      const family = current ? fam(current) : null;
      const through = (li) => pathOf(li).has(root);
      const isTransposition = (li) => !through(li) && fam(data.lines[li][1]) !== family;
      // Breadth-first to `plies` deep: names ending there that transpose.
      const depth = new Map([[root, 0]]);
      const queue = [root];
      const fams = new Map();
      while (queue.length) {
        const ni = queue.shift();
        const d = depth.get(ni);
        if (ni !== root) {
          for (const li of data.nodes[ni][2]) {
            if (!isTransposition(li)) continue;
            const name = data.lines[li][1];
            const f = fam(name);
            const entry = fams.get(f) ?? { label: f, group: f, lines: 0, example: name, target: null };
            entry.lines++;
            const parts = segments(name).length;
            const t = entry.target;
            if (!t || parts < t.parts || (parts === t.parts && d < t.depth)) entry.target = { index: li, name, parts, depth: d };
            fams.set(f, entry);
          }
        }
        if (d >= plies) continue;
        for (const child of Object.values(data.nodes[ni][3])) {
          if (!depth.has(child)) {
            depth.set(child, d + 1);
            queue.push(child);
          }
        }
      }
      const continues = book.leadsTo(pos, n, current, (li) => !isTransposition(li));
      // A family the game also reaches by its own move order is a continuation.
      const own = new Set(continues.map((c) => fam(c.example)));
      const transposes = [...fams.values()].filter((f) => !own.has(f.label) && f.lines >= TRANSPOSE_MIN_LINES).sort((a, b) => b.lines - a.lines || (a.group < b.group ? -1 : 1)).slice(0, TRANSPOSE_MAX);
      return { continues, transposes };
    },
    /**
     * The book moves that lead from a position to the end of line `li`, following the
     * tree (so a transposition counts), shortest first. [] when the position is already
     * there; null when the line's end is not in the position's subtree.
     * @param {string | Chess} p
     * @param {number} li
     * @returns {string[] | null}
     */
    routeTo(p, li) {
      const root = nodeIndex(p);
      const goal = endOf(li);
      if (root === undefined || goal === undefined) return null;
      const prev = new Map([[root, null]]);
      const queue = [root];
      while (queue.length) {
        const ni = queue.shift();
        if (ni === goal) {
          const path = [];
          for (let cur = ni; prev.get(cur); cur = prev.get(cur)[0]) path.unshift(prev.get(cur)[1]);
          return path;
        }
        for (const [uci, child] of Object.entries(data.nodes[ni][3])) {
          if (!prev.has(child)) {
            prev.set(child, [ni, uci]);
            queue.push(child);
          }
        }
      }
      return null;
    },
    /**
     * Like search(), but only names whose line ends at the position or below it (the
     * lines a game from here can still follow). Each name once.
     * @param {string | Chess} p
     * @param {string} query
     */
    searchFrom(p, query) {
      const root = nodeIndex(p);
      if (root === undefined) return [];
      const nodes = subtree(root);
      return book.search(query, (li) => nodes.has(endOf(li)));
    },
    /**
     * The named lines whose own move order passes through a position, each with the
     * number of moves played when it got there (`ply`). Cached per position.
     * @param {string | Chess} p
     * @returns {{ index: number, ply: number }[]}
     */
    linesThrough(p) {
      const root = nodeIndex(p);
      if (root === undefined) return [];
      if (throughCache.has(root)) return throughCache.get(root);
      const out = [];
      data.lines.forEach((l, li) => {
        let cur = 0;
        if (cur === root) return out.push({ index: li, ply: 0 });
        const moves = l[2] ? l[2].split(' ') : [];
        for (let i = 0; i < moves.length; i++) {
          cur = data.nodes[cur][3][moves[i]];
          if (cur === undefined) return;
          if (cur === root) return out.push({ index: li, ply: i + 1 });
        }
      });
      if (throughCache.size > 64) throughCache.clear();
      throughCache.set(root, out);
      return out;
    },
    /**
     * How often the side that just moved into a position plays one of `moves` (UCI)
     * within its next `own` moves, over the named lines through the position that go on
     * at least to that side's next move. `lines` counts those lines, `hits` the ones that
     * play the move. Named lines are a rough proxy for what is played, not statistics.
     * @param {string | Chess} p  the position after the side's move (the other side to move)
     * @param {string[]} moves
     * @param {number} [own]
     * @returns {{ lines: number, hits: number }}
     */
    followRate(p, moves, own = 3) {
      let lines = 0;
      let hits = 0;
      for (const { index, ply } of book.linesThrough(p)) {
        const ucis = data.lines[index][2] ? data.lines[index][2].split(' ') : [];
        if (ucis.length <= ply + 1) continue; // the line ends before this side moves again
        lines++;
        for (let k = 0; k < own; k++) {
          const m = ucis[ply + 1 + 2 * k];
          if (m === undefined) break;
          if (moves.includes(m)) {
            hits++;
            break;
          }
        }
      }
      return { lines, hits };
    },
    /** A named line by index. */
    line: lineAt,
    /**
     * The line with exactly this name, or null. The data repeats some names with other
     * move orders; the shortest line is taken (the first of equal length).
     * @param {string} name
     */
    lineByName(name) {
      let best = -1;
      data.lines.forEach((l, i) => {
        if (l[1] === name && (best < 0 || l[2].length < data.lines[best][2].length)) best = i;
      });
      return best < 0 ? null : lineAt(best);
    },
    /**
     * Search names (substring, case-insensitive; or an exact ECO code), each name once,
     * grouped by family.
     * @param {string} query
     * @param {(index: number) => boolean} [keep]  only lines it accepts
     * @returns {{ family: string, lines: { index: number, eco: string, name: string }[] }[]}
     */
    search(query, keep = null) {
      const q = query.trim().toLowerCase();
      const fams = new Map();
      const seen = new Set();
      data.lines.forEach(([eco, name], index) => {
        if (q && !name.toLowerCase().includes(q) && eco.toLowerCase() !== q) return;
        if (keep && !keep(index)) return;
        if (seen.has(name)) return;
        seen.add(name);
        const f = familyOf(name);
        if (!fams.has(f)) fams.set(f, []);
        fams.get(f).push({ index, eco, name });
      });
      // Families whose own name matches first, then the ones with most matches.
      const own = (f) => (q && f.toLowerCase().includes(q) ? 1 : 0);
      return [...fams]
        .map(([family, lines]) => ({ family, lines }))
        .sort((a, b) => own(b.family) - own(a.family) || b.lines.length - a.lines.length);
    },
  };
  return book;
}

/** @typedef {ReturnType<typeof createBook>} Book */

/**
 * A looked-up name as shown: "(by transposition)" when the game reached it by
 * another move order than the named line's; "A → transposes to B" when a much more
 * specific name was reached by transposition after the move-order name (`deeper`).
 * @param {{ name: string, transposed?: boolean, deeper?: { name: string } } | null} n
 */
export const displayName = (n) =>
  n ? (n.transposed ? `${n.name} (by transposition)` : n.deeper ? `${n.name} → transposes to ${n.deeper.name}` : n.name) : null;

/**
 * Lazy loading: `load` (e.g. a fetch of openings.json) runs once, on first use; later
 * calls share the result. Resolves to null if loading fails (the app works without).
 * @param {() => Promise<BookData>} load
 */
export function lazyBook(load) {
  /** @type {Promise<Book | null> | null} */
  let p = null;
  return () =>
    (p ??= Promise.resolve()
      .then(load)
      .then(createBook)
      .catch((err) => {
        console.warn('Opening book not available:', err);
        return null;
      }));
}

/**
 * A book move for the opponent, picked at random weighted by `lines`; null off book.
 * @param {Book} book
 * @param {string | Chess} pos
 * @param {() => number} [rand]  0 ≤ x < 1
 */
export function pickBookMove(book, pos, rand = Math.random) {
  const moves = book.bookMoves(pos);
  const total = moves.reduce((s, m) => s + m.lines, 0);
  if (!total) return null;
  let x = rand() * total;
  for (const m of moves) {
    x -= m.lines;
    if (x < 0) return m;
  }
  return moves.at(-1);
}
