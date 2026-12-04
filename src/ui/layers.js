// The layers sheet: one toggle per board overlay (core/overlays.js OVERLAYS). Shows and
// edits the toggles; persistence lives in main.js.
import { OVERLAYS } from '../core/overlays.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * @param {HTMLElement} el
 * @param {import('../core/overlays.js').Layers} layers
 * @param {(patch: Partial<import('../core/overlays.js').Layers>) => void} onChange
 */
export function renderLayers(el, layers, onChange) {
  if (!el._built) {
    el.innerHTML = OVERLAYS.map(
      (x) => `
      <label class="row layer${x.disabled ? ' disabled' : ''}${x.key === 'hint' ? ' hint' : ''}">
        <input type="checkbox" name="${x.key}"${x.disabled ? ' disabled' : ''}>
        <span><span class="layer-name">${esc(x.label)}</span><span class="muted layer-note">${esc(x.note)}</span></span>
      </label>`,
    ).join('');
    el.querySelectorAll('input:not([disabled])').forEach((i) =>
      i.addEventListener('change', () => onChange({ [/** @type {HTMLInputElement} */ (i).name]: /** @type {HTMLInputElement} */ (i).checked })),
    );
    el._built = true;
  }
  el.querySelectorAll('input:not([disabled])').forEach((i) => {
    /** @type {HTMLInputElement} */ (i).checked = Boolean(layers[/** @type {HTMLInputElement} */ (i).name]);
  });
}
