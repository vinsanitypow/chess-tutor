// Frames for the line player: a start position plus a list of UCI moves becomes one
// board state per step, with the moves written out for the caption. Pure: runs in Node.
import { Chess } from 'chessops/chess';
import { parseFen, makeFen } from 'chessops/fen';
import { makeSanAndPlay } from 'chessops/san';
import { makeUci, makeSquare } from 'chessops/util';
import { toLegalMove } from './game.js';

/** Plies a line shows at most (the refutation, the better move's line, the best reply). */
export const SHOW_PLIES = 6;

/**
 * @typedef {{ fen: string, lastMove?: [string, string], check: boolean, turn: 'white' | 'black' }} Frame
 * @typedef {{ num: string, san: string }} CaptionMove  `num`: "12." / "12…" or "" (inside a move pair)
 * @typedef {{ start: string, uci: string[], san: string[] }} Line
 */

/**
 * Board states for a line: frames[0] is the start, frames[i] the position after i moves.
 * Stops at the first move that isn't legal (a stale PV).
 * @param {string} fen
 * @param {string[]} moves  UCI
 * @param {number} [max]
 * @returns {{ frames: Frame[], uci: string[], san: string[] }}
 */
export function lineFrames(fen, moves, max = SHOW_PLIES) {
  const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
  const frame = (lastMove) => ({ fen: makeFen(pos.toSetup()), lastMove, check: pos.isCheck(), turn: pos.turn });
  const frames = [frame(undefined)];
  const uci = [];
  const san = [];
  for (const m of moves.slice(0, max)) {
    let mv;
    try {
      mv = toLegalMove(pos, m);
    } catch {
      break;
    }
    uci.push(makeUci(mv));
    san.push(makeSanAndPlay(pos, mv));
    frames.push(frame([makeSquare(mv.from), makeSquare(mv.to)]));
  }
  return { frames, uci, san };
}

/**
 * Move numbers for a caption: "12…e4 13.Nh4 e3 14.fxe3".
 * @param {string} fen  the line's start position
 * @param {string[]} san
 * @returns {CaptionMove[]}
 */
export function numberedMoves(fen, san) {
  const parts = fen.split(' ');
  let white = parts[1] !== 'b';
  let n = Number(parts[5]) || 1;
  return san.map((s, i) => {
    const num = white ? `${n}.` : i === 0 ? `${n}…` : '';
    if (!white) n++;
    white = !white;
    return { num, san: s };
  });
}
