// The coaching UI: the "why?" tag picker, the "what will they play?" prompt, and the
// feedback card. Renders what core/ hands it; computes no chess facts.
import { TAGS, OPENING_TAGS, TAG_LABELS } from '../core/grade.js';
import { sanLabel } from '../core/notation.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * @param {HTMLElement} el
 * @param {{
 *   stage: 'deciding' | 'tags' | 'predict' | 'checking' | 'feedback' | null,
 *   san?: string,                 // the player's move, already labelled (sanLabel)
 *   feedback?: ReturnType<typeof import('../core/feedback.js').buildFeedback> | null,
 *   critical: boolean,
 *   guess: { uci: string, san: string, color: 'white' | 'black' } | null,
 *   opponent: 'white' | 'black',
 *   openingTags: boolean,   // opening phase: the opening chips plus "More…"
 * }} s
 * @param {{ onTag: (tag: string) => void, onSkip: () => void, onContinue: () => void,
 *           onUndoGuess: () => void, onNotSure: () => void, onShowLine: (kind: string) => void,
 *           onTryAgain: () => void, onPlayOn: () => void }} h
 */
export function renderCoach(el, s, h) {
  // Re-render only when something shown changes: background renders (analysis
  // arriving) must not rebuild the chips under the player's finger.
  const key = JSON.stringify([s.stage, s.san, s.critical, s.guess, s.openingTags]);
  if (el._coachKey === key && el._coachFeedback === s.feedback) return;
  if (el._coachKey !== key) el._more = false; // a new question starts with the short list
  el._coachKey = key;
  el._coachFeedback = s.feedback;
  if (!s.stage) {
    el.hidden = true;
    el.replaceChildren();
    return;
  }
  el.hidden = false;
  if (s.stage === 'deciding') {
    el.innerHTML = '<div class="coach-q muted">One moment…</div>';
    return;
  }
  if (s.stage === 'tags') return renderPicker(el, s, h);
  if (s.stage === 'predict') return renderPredict(el, s, h);
  if (s.stage === 'checking') {
    el.innerHTML = `${badge(s)}<div class="coach-q muted">Checking with Stockfish…</div>`;
    return;
  }
  return renderCard(el, s.feedback, h);
}

const badge = (s) => (s.critical ? '<div class="badge">Critical moment</div>' : '');

function renderPicker(el, s, h) {
  // Single-select: tapping a chip submits it. In the opening phase the opening chips
  // come first; "More…" adds the normal ones.
  const list = s.openingTags ? (el._more ? [...OPENING_TAGS, ...TAGS.filter((t) => !OPENING_TAGS.includes(t))] : OPENING_TAGS) : TAGS;
  const more = s.openingTags && !el._more ? '<button type="button" class="chip more" data-act="more">More…</button>' : '';
  const chips =
    list.map((t) => `<button type="button" class="chip" data-tag="${t}">${esc(TAG_LABELS[t])}</button>`).join('') + more;
  el.innerHTML = `
    ${badge(s)}
    <div class="coach-q">Why did you play <strong>${esc(s.san ?? '')}</strong>? <span class="muted">Tap one.</span></div>
    <div class="chips">${chips}</div>
    <div class="coach-actions">
      <button type="button" data-act="skip">Skip</button>
    </div>`;
  el.querySelectorAll('[data-tag]').forEach((b) => b.addEventListener('click', () => h.onTag(b.dataset.tag)));
  el.querySelector('[data-act="skip"]').addEventListener('click', h.onSkip);
  el.querySelector('[data-act="more"]')?.addEventListener('click', () => {
    el._more = true;
    renderPicker(el, s, h);
  });
}

function renderPredict(el, s, h) {
  const g = s.guess;
  if (g) {
    // Misclick guard: the guess goes in when this bar closes (2 s).
    el.innerHTML = `
      ${badge(s)}
      <div class="guess-bar">
        <span>Your guess: <strong>${esc(sanLabel(g.san, g.color))}</strong></span>
        <button type="button" data-act="undo-guess">Undo</button>
        <span class="guess-timer" aria-hidden="true"></span>
      </div>`;
    el.querySelector('[data-act="undo-guess"]').addEventListener('click', h.onUndoGuess);
    return;
  }
  el.innerHTML = `
    ${badge(s)}
    <div class="coach-q">What do you expect your opponent to play? <span class="muted">Move one of the ${esc(s.opponent)} pieces on the board.</span></div>
    <div class="coach-actions">
      <button type="button" data-act="unsure">Not sure</button>
    </div>`;
  el.querySelector('[data-act="unsure"]').addEventListener('click', h.onNotSure);
}

const lineBtn = (fb, kind) =>
  fb.lines?.[kind] ? `<button type="button" class="show-line" data-line="${kind}">Show line</button>` : '';

function renderCard(el, fb, h) {
  const hd = fb.headline;
  const cls = hd.decided ? 'decided' : (hd.classification ?? 'none');
  const win = hd.classification && !hd.decided ? `<span class="win">Winning chances ${Math.round(hd.winBefore)}% → ${Math.round(hd.winAfter)}%</span>` : '';
  const tagItems = fb.tagLines
    .map((l) => (l.muted ? `<li class="said">${esc(l.text)}</li>` : `<li class="g-${l.grade}"><b>${esc(l.label)}:</b> ${esc(l.body)}</li>`))
    .join('');
  const missedItems = fb.missedLines
    .map((l) => `<li class="m-${l.prefix.toLowerCase()}"><b>${esc(l.prefix)}:</b> ${esc(l.body)}</li>`)
    .join('');
  const pred = fb.prediction;
  const predItems = pred
    ? pred.texts
        .map((t, i) => {
          if (i > 0) return `<li>${esc(t)}</li>`;
          const [head, ...rest] = t.split(': ');
          return `<li class="p-${pred.grade}"><b>${esc(head)}:</b> ${esc(rest.join(': '))}</li>`;
        })
        .join('')
    : '';
  const why = fb.why
    ? `<div class="why"><div class="why-label">Why</div>${fb.why.lines.map((l) => `<p>${esc(l)}</p>`).join('')}</div>`
    : '';
  const refutation = fb.refutation ? `<div class="row-line refutation"><p>${esc(fb.refutation.text)}</p>${lineBtn(fb, 'refutation')}</div>` : '';
  const better = fb.better ? `<div class="row-line better"><p>${esc(fb.better.text)}</p>${lineBtn(fb, 'better')}</div>` : '';
  const faster = fb.faster ? `<p class="better">${esc(fb.faster.text)}</p>` : '';
  const opening = fb.opening
    ? `<div class="opening-block">${fb.opening.texts.map((t) => `<p>${esc(t)}</p>`).join('')}${
        fb.opening.book.length
          ? `<div class="book-moves">${fb.opening.book
              .map((b) => `<button type="button" class="show-line" data-line="${b.kind}">Show ${esc(b.label)}</button>`)
              .join('')}</div>`
          : ''
      }</div>`
    : '';
  const practice = fb.practice
    ? `<div class="practice-block"><p>${esc(fb.practice.text)}</p>${lineBtn(fb, 'path')}</div>`
    : '';
  const prediction = predItems ? `<div class="prediction-block"><ul class="lines prediction">${predItems}</ul>${lineBtn(fb, 'reply')}</div>` : '';
  const tags = tagItems ? `<ul class="lines${fb.tagLines.some((l) => l.muted) ? ' said-list' : ''}">${tagItems}</ul>` : '';
  const missed = missedItems ? `<ul class="lines missed">${missedItems}</ul>` : '';
  // Bad moves lead with Why; the tag result goes to the bottom.
  const body = fb.whyFirst
    ? [practice, why, refutation, better, faster, opening, prediction, tags, missed]
    : [practice, opening, tags, missed, better, refutation, faster, prediction];
  // A practice deviation: Try again or Play on (free play from here).
  const actions = fb.practice
    ? `<button type="button" class="primary" data-act="try-again">Try again</button>
       <button type="button" data-act="play-on">Play on</button>`
    : `<button type="button" class="primary" data-act="continue">Continue</button>
       <span class="muted hint">or tap the board</span>`;
  el.innerHTML = `
    <div class="card cls-${cls}">
      <div class="headline"><strong>${esc(hd.label)}</strong>${win}</div>
      ${hd.decided ? `<div class="decided-text">${esc(hd.text)}</div>` : ''}
      ${hd.classification ? `<div class="evals muted">eval ${esc(hd.evalBefore)} → ${esc(hd.evalAfter)}</div>` : ''}
      ${body.join('')}
      <div class="coach-actions">${actions}</div>
    </div>`;
  el.querySelector('[data-act="continue"]')?.addEventListener('click', h.onContinue);
  el.querySelector('[data-act="try-again"]')?.addEventListener('click', h.onTryAgain);
  el.querySelector('[data-act="play-on"]')?.addEventListener('click', h.onPlayOn);
  el.querySelectorAll('[data-line]').forEach((b) => b.addEventListener('click', () => h.onShowLine(b.dataset.line)));
}
