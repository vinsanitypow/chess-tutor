// Coaching settings panel (behind the gear button). Shows and edits a Settings
// object; persistence and validation live in main.js / core/settings.js.

/**
 * @param {HTMLElement} el
 * @param {import('../core/settings.js').Settings} s
 * @param {(patch: Partial<import('../core/settings.js').Settings>) => void} onChange
 */
export function renderSettings(el, s, onChange) {
  if (!el._built) build(el, onChange);
  const f = el._fields;
  f.askWhy.checked = s.askWhy;
  f.askPrediction.checked = s.askPrediction;
  f.every.checked = s.when === 'every';
  f.critical.checked = s.when === 'critical';
  if (document.activeElement !== f.skill) f.skill.value = String(s.skill);
  f.skillValue.textContent = String(s.skill);
  f.debug.checked = s.debug;
  f.free.checked = s.mode === 'free';
  f.practice.checked = s.mode === 'practice';
  f.opponentBook.checked = s.opponentBook;
  f.bookHints.checked = s.bookHints;
  f.showNextMove.checked = s.showNextMove;
}

function build(el, onChange) {
  el.innerHTML = `
    <fieldset>
      <legend>Mode</legend>
      <label class="row"><input type="radio" name="mode" value="free"> Free play</label>
      <label class="row"><input type="radio" name="mode" value="practice"> Practice an opening</label>
    </fieldset>
    <fieldset>
      <legend>Openings</legend>
      <label class="row"><input type="checkbox" name="opponentBook"> Opponent plays book moves</label>
      <label class="row"><input type="checkbox" name="bookHints"> Book hints (arrows for book moves)</label>
      <label class="row"><input type="checkbox" name="showNextMove"> Show my next move in the followed line</label>
    </fieldset>
    <fieldset>
      <legend>Coaching</legend>
      <label class="row"><input type="checkbox" name="askWhy"> Ask why I played my move</label>
      <label class="row"><input type="checkbox" name="askPrediction"> Ask what my opponent will play</label>
    </fieldset>
    <fieldset>
      <legend>When to ask</legend>
      <label class="row"><input type="radio" name="when" value="every"> Every move</label>
      <label class="row"><input type="radio" name="when" value="critical"> Critical moments only</label>
      <p class="muted note">Every move gets feedback either way; this only decides when the questions come.</p>
    </fieldset>
    <label class="skill">
      Opponent skill <strong data-f="skillValue"></strong>
      <input name="skill" type="range" min="0" max="20" step="1" />
    </label>
    <label class="row"><input type="checkbox" name="debug"> Debug: show the engine analysis panel</label>`;
  const q = (sel) => el.querySelector(sel);
  el._fields = {
    askWhy: q('[name="askWhy"]'),
    askPrediction: q('[name="askPrediction"]'),
    every: q('[name="when"][value="every"]'),
    critical: q('[name="when"][value="critical"]'),
    skill: q('[name="skill"]'),
    skillValue: q('[data-f="skillValue"]'),
    debug: q('[name="debug"]'),
    free: q('[name="mode"][value="free"]'),
    practice: q('[name="mode"][value="practice"]'),
    opponentBook: q('[name="opponentBook"]'),
    bookHints: q('[name="bookHints"]'),
    showNextMove: q('[name="showNextMove"]'),
  };
  const f = el._fields;
  f.askWhy.addEventListener('change', () => onChange({ askWhy: f.askWhy.checked }));
  f.askPrediction.addEventListener('change', () => onChange({ askPrediction: f.askPrediction.checked }));
  f.every.addEventListener('change', () => f.every.checked && onChange({ when: 'every' }));
  f.critical.addEventListener('change', () => f.critical.checked && onChange({ when: 'critical' }));
  f.skill.addEventListener('input', () => onChange({ skill: Number(f.skill.value) }));
  f.debug.addEventListener('change', () => onChange({ debug: f.debug.checked }));
  f.free.addEventListener('change', () => f.free.checked && onChange({ mode: 'free' }));
  f.practice.addEventListener('change', () => f.practice.checked && onChange({ mode: 'practice' }));
  f.opponentBook.addEventListener('change', () => onChange({ opponentBook: f.opponentBook.checked }));
  f.bookHints.addEventListener('change', () => onChange({ bookHints: f.bookHints.checked }));
  f.showNextMove.addEventListener('change', () => onChange({ showNextMove: f.showNextMove.checked }));
  el._built = true;
}
