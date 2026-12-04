// Move labels in standard chess notation. Every card and status text that names a
// move goes through here, so the convention lives in one place:
//   - Black's moves get "…" (…Nf6); White's moves never do, whoever is the player.
//   - With a move number: 12.Nf3 for White, 12…Nf6 for Black.
// Pure: runs in Node.

/** @typedef {'white' | 'black'} Color */

/** @param {Color} c */
export const otherColor = (c) => (c === 'white' ? 'black' : 'white');

/**
 * One move as text: "Nf3", "…Nf6", "12.Nf3", "12…Nf6".
 * @param {string} san
 * @param {Color} color  the side that plays the move
 * @param {number} [moveNo]  the full-move number, if one is shown
 */
export function sanLabel(san, color, moveNo) {
  if (moveNo != null) return `${moveNo}${color === 'black' ? '…' : '.'}${san}`;
  return color === 'black' ? `…${san}` : san;
}

/**
 * A run of moves, each labelled on its own (sides alternate): "…Kd7 Nxa8 …Kc6".
 * @param {string[]} sans
 * @param {Color} firstColor  the side that plays the first move
 */
export function sanSeq(sans, firstColor) {
  return sans.map((s, i) => sanLabel(s, i % 2 === 0 ? firstColor : otherColor(firstColor))).join(' ');
}
