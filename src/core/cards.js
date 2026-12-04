// The feedback as cards: one for the player's move, and one for their prediction
// when they made a guess. Each card has its own items (in reading order), board
// shapes and playable lines. Pure: the UI pages and draws them.
import { segsOf } from './tokens.js';

/**
 * @typedef {{
 *   kind: string,          // why | refutation | better | faster | opening | practice | tag | effects | idea | guide | missed | prediction
 *   badge?: string,        // a small label above the text ("Guide": authored, not computed)
 *   heading?: string,      // a small title line above the text
 *   cont?: boolean,        // continues the item before it (a long text in chunks)
 *   pageBreak?: boolean,   // starts a new page
 *   texts: string[],
 *   segs?: import('./tokens.js').Seg[][],   // each text as segments (tappable squares and moves)
 *   cls?: string,          // look hint: grade of a tag line, prefix of a missed line …
 *   label?: string,        // a tag line's "Develop ✓"
 *   line?: string,         // a "Show line" button for this line kind
 *   book?: { kind: string, label: string }[],   // "Show …a6" buttons
 *   leads?: { prefix: string, choices: { label: string, name: string, index: number }[] },
 * }} CardItem
 * @typedef {{
 *   kind: 'move' | 'prediction',
 *   title: string, sub: string, accent: string, mark?: string,
 *   items: CardItem[], shapes: object[], lines: Record<string, any>,
 *   fens: Record<string, string | null>,   // the positions its tokens refer to
 *   autoplay: string | null,
 *   firstMax?: number | null,   // items on the first page at most (opening phase)
 *   last: 'next' | 'continue' | 'deviation' | 'passive',   // what the last page's buttons do
 * }} Card
 *   'passive': feedback on a move without questions, shown while the game goes on (no
 *   Continue: the next move replaces it).
 */

/**
 * The move card's items, in reading order. The opening context comes first, except
 * that bad moves (inaccuracy or worse) lead with Why: if the move is bad, the card
 * says why before anything else. A practice deviation is on top either way.
 */
export function moveItems(fb) {
  const items = [];
  const practice = fb.practice ? [{ kind: 'practice', texts: [fb.practice.text], line: fb.lines?.path ? 'path' : undefined }] : [];
  const why = fb.why ? [{ kind: 'why', texts: fb.why.lines }] : [];
  const refutation = fb.refutation ? [{ kind: 'refutation', texts: [fb.refutation.text], line: fb.lines?.refutation ? 'refutation' : undefined }] : [];
  const better = fb.better ? [{ kind: 'better', texts: [fb.better.text], line: fb.lines?.better ? 'better' : undefined }] : [];
  const faster = fb.faster ? [{ kind: 'faster', texts: [fb.faster.text] }] : [];
  const openingAll = fb.opening
    ? fb.opening.texts.map((t, i) => {
        const it = { kind: 'opening', texts: [t] };
        const lead = (fb.opening.leads ?? []).find((l) => l.index === i && l.choices.length);
        if (lead) it.leads = { prefix: lead.prefix, choices: lead.choices };
        // The book moves go with the "left the book" sentence (the first text then).
        if (i === 0 && fb.opening.book.length) it.book = fb.opening.book;
        return it;
      })
    : [];
  // How the move fits the book goes first; the names it can lead to come after the tag.
  const fit = fb.opening?.fit ? openingAll.slice(0, 1) : [];
  const opening = fb.opening?.fit ? openingAll.slice(1) : openingAll;
  // The authored guide note, under its "Guide" label, then what the move prepares.
  const guide = (fb.guide?.texts ?? []).map((t, i) => (i === 0 ? { kind: 'guide', badge: 'Guide', texts: [t] } : { kind: 'guide', cont: true, texts: [t] }));
  const ideas = fb.ideaLine ? [{ kind: 'idea', cls: fb.ideaLine.muted ? 'said' : undefined, texts: fb.ideaLine.texts }] : [];
  const tags = fb.tagLines.map((l) =>
    l.muted ? { kind: 'tag', cls: 'said', texts: [l.text] } : { kind: 'tag', cls: `g-${l.grade}`, label: l.label, texts: [l.body] },
  );
  // No tag given: what the move does, plain (no grade icon).
  const effects = fb.effectsLine ? [{ kind: 'effects', cls: fb.effectsLine.muted ? 'said' : undefined, texts: [fb.effectsLine.text] }] : [];
  const missed = fb.missedLines.map((l) => ({ kind: 'missed', cls: `m-${l.prefix.toLowerCase()}`, label: l.prefix, texts: [l.body] }));
  const order = fb.whyFirst
    ? [practice, why, fit, guide, opening, refutation, better, faster, tags, ideas, effects, missed]
    : [practice, fit, guide, ideas, tags, opening, effects, missed, better, refutation, faster];
  for (const part of order) items.push(...part);
  return withSegs(items, fb.segs);
}

/** Each item's texts as segments, from the feedback's `segs` table. */
const withSegs = (items, segs) => items.map((it) => ({ ...it, segs: it.texts.map((t) => segsOf(t, segs)) }));

const pct = (x) => `${Math.round(x)}%`;
/** Items on a move card's first page in the opening phase, at most. */
export const FIRST_PAGE_ITEMS = 2;

/**
 * Split the feedback into cards. The prediction card only exists when the player
 * guessed a move ("Not sure", the setting off and unasked moments give none); then
 * the move card's last button is Next, else Continue.
 * @param {ReturnType<typeof import('./feedback.js').buildFeedback>} fb
 * @returns {Card[]}
 */
export function splitCards(fb) {
  const hd = fb.headline;
  const pred = fb.prediction && fb.prediction.grade !== 'none' ? fb.prediction : null;
  const { reply, ...moveLines } = fb.lines ?? {};
  const move = {
    kind: 'move',
    title: hd.label,
    sub: hd.classification && !hd.decided && !hd.book && hd.winBefore !== undefined ? `${pct(hd.winBefore)} → ${pct(hd.winAfter)}` : '',
    accent: hd.book ? 'book' : hd.decided ? 'decided' : (hd.classification ?? 'none'),
    items: [...(hd.decided ? withSegs([{ kind: 'decided', texts: [hd.text] }], fb.segs) : []), ...moveItems(fb)],
    shapes: fb.shapes,
    fens: fb.fens ?? {},
    lines: moveLines,
    autoplay: fb.autoplay,
    last: fb.practice ? 'deviation' : pred ? 'next' : 'continue',
    // In the opening phase the first page holds at most two items (a short read per move).
    firstMax: fb.phase ? FIRST_PAGE_ITEMS : null,
  };
  if (!pred) return [move];
  const [first, ...rest] = pred.texts;
  const prediction = {
    kind: 'prediction',
    title: 'Your prediction',
    sub: '',
    mark: pred.mark,
    accent: 'prediction',
    items: withSegs(
      [
        { kind: 'prediction', cls: `p-${pred.grade}`, texts: [first], line: pred.line ? 'reply' : undefined },
        ...rest.map((t) => ({ kind: 'prediction', texts: [t] })),
      ],
      pred.segs,
    ),
    shapes: pred.shapes,
    fens: pred.fens ?? {},
    lines: pred.line ? { reply: pred.line } : {},
    autoplay: null,
    last: 'continue',
  };
  return [move, prediction];
}

/**
 * Whether feedback on a move without questions stops the game: mistakes and blunders
 * wait for Continue (with the Why and the autoplayed line), as do a practice deviation
 * (Try again / Play on) and a finished game. Anything else is shown while the opponent
 * replies, until the player's next move.
 * @param {ReturnType<typeof import('./feedback.js').buildFeedback>} fb
 * @param {{ deviation?: boolean, gameOver?: boolean }} [o]
 */
export function pausesGame(fb, { deviation = false, gameOver = false } = {}) {
  return deviation || gameOver || Boolean(fb.practice) || fb.severity >= 2;
}

/**
 * The card for a move without questions that doesn't pause the game: card 1 only,
 * with no Continue / Try again (the player's next move replaces it).
 * @param {ReturnType<typeof import('./feedback.js').buildFeedback>} fb
 * @returns {Card}
 */
export function passiveCard(fb) {
  const [move] = splitCards({ ...fb, prediction: null });
  return { ...move, last: 'passive', autoplay: null };
}

/** Every text on a set of cards (tests). */
export const cardTexts = (cards) => cards.flatMap((c) => c.items.flatMap((i) => i.texts));
