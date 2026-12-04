// The visible viewport. On iOS (every browser there is WebKit) `100vh` is the LARGEST
// viewport (toolbars hidden), so a page sized with it is taller than what is visible
// and gets scrolled. The app root is fixed and sized from `--app-h`: the visual
// viewport's height when the page isn't zoomed, else 100dvh (see style.css).

const root = document.documentElement;

function update() {
  const vv = window.visualViewport;
  // Pinch-zoomed: the visual viewport is a zoomed-in window, not the screen. Keep the
  // last size (or the CSS fallback) instead of shrinking the app.
  if (vv && Math.abs(vv.scale - 1) < 0.01) root.style.setProperty('--app-h', `${Math.round(vv.height)}px`);
  else if (!vv) root.style.removeProperty('--app-h');
  unscroll();
}

/** Safety net: the page itself never scrolls (only overlays scroll inside). */
export function unscroll() {
  if (window.scrollY || window.scrollX || document.scrollingElement?.scrollTop) window.scrollTo(0, 0);
}

/** Track the visible viewport for the app's height. Call once at start. */
export function trackViewport(onChange = () => {}) {
  const run = () => {
    update();
    onChange();
  };
  update();
  window.visualViewport?.addEventListener('resize', run);
  window.visualViewport?.addEventListener('scroll', unscroll);
  window.addEventListener('orientationchange', () => setTimeout(run, 250));
  window.addEventListener('pageshow', run);
  window.addEventListener('scroll', unscroll, { passive: true });
}
