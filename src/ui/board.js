// Chessground board. Displays what it's told; all chess facts come from core/.
import { Chessground } from '@lichess-org/chessground';
import '@lichess-org/chessground/assets/chessground.base.css';
import '@lichess-org/chessground/assets/chessground.brown.css';
import '@lichess-org/chessground/assets/chessground.cburnett.css';

/**
 * Extra brushes (merged into chessground's defaults): a tapped token's ring, the
 * overlays' rings for en-prise pieces (red yours, orange theirs), the analyst's arrows,
 * and the followed line's next move (drawn dashed by CSS, keyed on its colour).
 */
const BRUSHES = {
  tokRing: { key: 'tr', color: '#1b4fd8', opacity: 0.9, lineWidth: 8 },
  ovMine: { key: 'om', color: '#d1202a', opacity: 0.85, lineWidth: 6 },
  ovTheirs: { key: 'ot', color: '#f08a00', opacity: 0.9, lineWidth: 6 },
  ovMineDim: { key: 'omd', color: '#d1202a', opacity: 0.35, lineWidth: 5 },
  ovTheirsDim: { key: 'otd', color: '#f08a00', opacity: 0.4, lineWidth: 5 },
  engine: { key: 'en', color: '#6a3fb5', opacity: 0.55, lineWidth: 10 },
  engineDim: { key: 'end', color: '#6a3fb5', opacity: 0.25, lineWidth: 10 },
  nextMove: { key: 'nm', color: '#1e9e45', opacity: 0.95, lineWidth: 9 },
};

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
    // Shapes come from the app only (cards, tokens, overlays); the player can't draw.
    drawable: { enabled: false, visible: true, brushes: BRUSHES },
  });
  // Chessground caches the board's position and only clears it on scroll and resize.
  // When the board merely moves (the opening name or the update banner appears above
  // it), taps would land on the wrong square: re-measure at the start of every tap/drag.
  // Capture phase, so this runs before chessground's own handlers on cg-board.
  const fresh = () => cg.state.dom.bounds.clear();
  for (const type of ['mousedown', 'touchstart']) el.addEventListener(type, fresh, { capture: true, passive: true });
  // Chessground swallows click/touch events, so listen for the pointer itself.
  if (onTap) el.addEventListener('pointerdown', () => onTap());

  let lastClasses = '{}';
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
    /**
     * Extra CSS classes per square (chessground highlight.custom): overlay tints and
     * dots, token tints. Only redrawn when they change.
     * @param {Record<string, string>} classes
     */
    setSquareClasses(classes) {
      const key = JSON.stringify(classes);
      if (key === lastClasses) return;
      lastClasses = key;
      cg.set({ highlight: { custom: new Map(Object.entries(classes)) } });
    },
    /** Piece placement currently drawn (for checks that the board shows the real position). */
    getFen: () => cg.getFen(),
    /** Re-measure and redraw after the board's size changed (window resize). */
    redraw: () => cg.redrawAll(),
    destroy: () => cg.destroy(),
  };
}
