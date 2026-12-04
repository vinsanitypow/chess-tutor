// The feedback as cards: one for the player's move, and one for their prediction
// when they made a guess. Each card has its own items (in reading order), board
// shapes and playable lines. Pure: the UI pages and draws them.

/**
 * @typedef {{
 *   kind: string,          // why | refutation | better | faster | opening | practice | tag | missed | prediction
 *   texts: string[],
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
 *   autoplay: string | null,
 *   last: 'next' | 'continue' | 'deviation',   // what the last page's buttons do
 * }} Card
 */

/** The move card's items, in reading order: bad moves lead with Why. */
export function moveItems(fb) {
  const items = [];
  const practice = fb.practice ? [{ kind: 'practice', texts: [fb.practice.text], line: fb.lines?.path ? 'path' : undefined }] : [];
  const why = fb.why ? [{ kind: 'why', texts: fb.why.lines }] : [];
  const refutation = fb.refutation ? [{ kind: 'refutation', texts: [fb.refutation.text], line: fb.lines?.refutation ? 'refutation' : undefined }] : [];
  const better = fb.better ? [{ kind: 'better', texts: [fb.better.text], line: fb.lines?.better ? 'better' : undefined }] : [];
  const faster = fb.faster ? [{ kind: 'faster', texts: [fb.faster.text] }] : [];
  const opening = fb.opening
    ? fb.opening.texts.map((t, i) => {
        const it = { kind: 'opening', texts: [t] };
        if (fb.opening.leads?.index === i && fb.opening.choices?.length) it.leads = { prefix: fb.opening.leads.prefix, choices: fb.opening.choices };
        // The book moves go with the "left the book" sentence (the first text then).
        if (i === 0 && fb.opening.book.length) it.book = fb.opening.book;
        return it;
      })
    : [];
  const tags = fb.tagLines.map((l) =>
    l.muted ? { kind: 'tag', cls: 'said', texts: [l.text] } : { kind: 'tag', cls: `g-${l.grade}`, label: l.label, texts: [l.body] },
  );
  const missed = fb.missedLines.map((l) => ({ kind: 'missed', cls: `m-${l.prefix.toLowerCase()}`, label: l.prefix, texts: [l.body] }));
  const order = fb.whyFirst
    ? [practice, why, refutation, better, faster, opening, tags, missed]
    : [practice, opening, tags, missed, better, refutation, faster];
  for (const part of order) items.push(...part);
  return items;
}

const pct = (x) => `${Math.round(x)}%`;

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
    items: [...(hd.decided ? [{ kind: 'decided', texts: [hd.text] }] : []), ...moveItems(fb)],
    shapes: fb.shapes,
    lines: moveLines,
    autoplay: fb.autoplay,
    last: fb.practice ? 'deviation' : pred ? 'next' : 'continue',
  };
  if (!pred) return [move];
  const [first, ...rest] = pred.texts;
  const prediction = {
    kind: 'prediction',
    title: 'Your prediction',
    sub: '',
    mark: pred.mark,
    accent: 'prediction',
    items: [
      { kind: 'prediction', cls: `p-${pred.grade}`, texts: [first], line: pred.line ? 'reply' : undefined },
      ...rest.map((t) => ({ kind: 'prediction', texts: [t] })),
    ],
    shapes: pred.shapes,
    lines: pred.line ? { reply: pred.line } : {},
    autoplay: null,
    last: 'continue',
  };
  return [move, prediction];
}

/** Every text on a set of cards (tests). */
export const cardTexts = (cards) => cards.flatMap((c) => c.items.flatMap((i) => i.texts));
