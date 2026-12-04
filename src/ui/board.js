// Chessground board. Displays what it's told; all chess facts come from core/.
import { Chessground } from '@lichess-org/chessground';
import '@lichess-org/chessground/assets/chessground.base.css';
import '@lichess-org/chessground/assets/chessground.brown.css';
import '@lichess-org/chessground/assets/chessground.cburnett.css';

/**
 * @param {HTMLElement} el
 * @param {{ onMove: (orig: string, dest: string) => void, onTap?: () => void }} handlers
 */
export function createBoard(el, { onMove, onTap }) {
  const cg = Chessground(el, {
    coordinates: true,
    animation: { enabled: true, duration: 200 },
    highlight: { lastMove: true, check: true },
    movable: {
      free: false, // legal moves only
      showDests: true,
      events: { after: (orig, dest) => onMove(orig, dest) },
    },
    premovable: { enabled: false },
    draggable: { enabled: true, showGhost: true },
    // Shapes come from the feedback card only; the player can't draw their own.
    drawable: { enabled: false, visible: true },
  });
  // Chessground caches the board's position and only clears it on scroll and resize.
  // When the board merely moves (the opening name or the update banner appears above
  // it), taps would land on the wrong square: re-measure at the start of every tap/drag.
  // Capture phase, so this runs before chessground's own handlers on cg-board.
  const fresh = () => cg.state.dom.bounds.clear();
  for (const type of ['mousedown', 'touchstart']) el.addEventListener(type, fresh, { capture: true, passive: true });
  // Chessground swallows click/touch events, so listen for the pointer itself.
  if (onTap) el.addEventListener('pointerdown', () => onTap());

  return {
    /**
     * @param {{
     *   fen: string, orientation: 'white'|'black', turnColor: 'white'|'black',
     *   dests: Map<string, string[]>, lastMove?: string[], check: boolean,
     *   movableColor?: 'white'|'black',   // undefined → board locked
     * }} s
     */
    update(s) {
      cg.set({
        fen: s.fen,
        orientation: s.orientation,
        turnColor: s.turnColor,
        lastMove: s.lastMove,
        check: s.check ? s.turnColor : false,
        movable: { color: s.movableColor, dests: s.movableColor ? s.dests : new Map() },
      });
    },
    /** Arrows and circles (chessground autoShapes); [] clears them. */
    setShapes(shapes) {
      cg.setAutoShapes(shapes);
    },
    /** Piece placement currently drawn (for checks that the board shows the real position). */
    getFen: () => cg.getFen(),
    /** Re-measure and redraw after the board's size changed (window resize). */
    redraw: () => cg.redrawAll(),
    destroy: () => cg.destroy(),
  };
}
