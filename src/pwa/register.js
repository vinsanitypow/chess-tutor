// Registers the service worker (production builds only) and reports when a new
// version is ready. The new version waits until the player taps the banner, then
// takes over and the page reloads once; the game resumes from localStorage.

/**
 * @param {{ onUpdate: (apply: () => void) => void }} opts  `onUpdate` shows the banner;
 *   calling `apply` switches to the new version and reloads.
 */
export function registerServiceWorker({ onUpdate }) {
  if (!('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  let applying = false;
  // Only reload when the player asked for it (the first install also changes the
  // controller, via clients.claim(), and must not reload mid-game).
  sw.addEventListener('controllerchange', () => {
    if (applying) window.location.reload();
  });
  const offer = (worker) =>
    onUpdate(() => {
      applying = true;
      worker.postMessage('skip-waiting');
    });
  sw.register('./sw.js')
    .then((reg) => {
      if (reg.waiting && sw.controller) offer(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'installed' && sw.controller) offer(worker);
        });
      });
      // An installed app can stay open for days: check again whenever it comes back.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    })
    .catch((err) => console.warn('Service worker not registered:', err));
}
