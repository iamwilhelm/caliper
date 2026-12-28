// NOTE AC12 / ADR-0094 D7 — the 15 calibration cases, ported BYTE-IDENTICALLY from
// evaluation-2026-09-12/fixtures.mjs (the template literal below is the .mjs one
// with only TypeScript annotations added). The pack reconciles this engine's
// verdicts against the recorded Galen/Assay verdicts case by case, which is only
// meaningful if the rendered input is the same bytes — fixtures.test.ts pins each
// hash to results/summary.json. Do not "tidy" this markup.
export const CALIBRATION_IDS: readonly string[] = ['faithful', 'wrapper', 'oversized', 'small', 'larger', 'transformed',
  'hidden-answer', 'absent-answer', 'wrong-answer', 'unannotated', 'map-4x4', 'map-3x6',
  'serialized', 'stable', 'shifting'];

export function calibrationFixture(name: string): string {
  if (!CALIBRATION_IDS.includes(name)) throw new Error(`Unknown fixture: ${name}`);
  const button = '<button data-ds="button" data-subject="control">Next</button>';
  const answer = name === 'absent-answer' ? '' :
    `<p data-ds="answer" data-subject="answer" ${name === 'hidden-answer' ? 'hidden' : ''}>${name==='wrong-answer'?'The sync service holds the token.':'The browser holds the token.'}</p>`;
  let figure = '';
  if (['map-4x4', 'map-3x6', 'serialized'].includes(name)) {
    const rows = name === 'map-3x6' ? 3 : 4;
    const cols = name === 'map-3x6' ? 6 : 4;
    const groups = Array.from({length: cols / 2}, (_, g) =>
      `<div data-subject="group-${g}" style="grid-column:${2+g*2}/span 2;grid-row:1">Group ${g+1}</div>`).join('');
    const headers = Array.from({length: cols}, (_, c) =>
      `<div data-subject="column-${c}" style="grid-column:${c+2};grid-row:2">Col ${c+1}</div>`).join('');
    const contents = Array.from({length: rows}, (_, r) =>
      `<div data-subject="row-${r}" style="grid-column:1;grid-row:${r+3}">Row ${r+1}</div>` +
      Array.from({length: cols}, (_, c) => `<div data-subject="cell-${r}-${c}" style="grid-column:${c+2};grid-row:${r+3}">${r < rows/2 ? 'Allow' : 'Deny'}</div>`).join('')).join('');
    figure = `<div class="scroll"><div class="map" data-subject="map" style="--cols:${cols}" data-rows="${rows}" data-columns="${cols}">${groups}${headers}${contents}</div></div>`;
  } else {
    figure = '<div data-subject="sequence">' + [0,1,2,3].map(i =>
      `<div class="sequence-row" data-subject="sequence-row-${i}">${i+1}. ${['Browser holds token','Backend issues token','Sync receives token','Browser clears token'][i]}</div>`).join('') + '</div>';
  }
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>SIS-1340 controlled fixture</title>
  <style>
    *{box-sizing:border-box} body{margin:16px;background:#fff8dd;color:#493400;font:12px Arial}
    button{font:12px Arial;min-height:44px;min-width:64px;padding:0 8px;border:1px solid #493400;background:#fff8dd;color:#493400;border-radius:4px}
    [data-subject=answer]{font:19px Georgia} .sequence-row{height:44px;border-bottom:1px solid #493400;padding:12px 0}
    .scroll{overflow-x:auto;margin-top:16px} .map{display:grid;grid-template-columns:70px repeat(var(--cols),60px);grid-auto-rows:44px;width:max-content}
    .map>div{display:flex;align-items:center;justify-content:center;border:1px solid #493400}
    ${name === 'oversized' ? 'button{font-size:16px}' : ''}
    ${name === 'small' ? 'button{min-height:22px}' : ''}
    ${name === 'larger' ? 'button{min-height:48px}' : ''}
    ${name === 'transformed' ? 'button{transform:scaleY(.5);transform-origin:top}' : ''}
    ${name === 'serialized' ? '.map{display:block}.map>div{height:44px;width:130px}' : ''}
    ${name === 'shifting' ? '.advanced .sequence-row{height:64px}' : ''}
  </style><main>
    ${name === 'wrapper' ? `<section class="new-layout"><div>${button}</div></section>` : button}
    ${name === 'unannotated' ? '<button style="min-height:22px" data-subject="extra-control">Extra</button>' : ''}
    ${figure}${answer}<footer>The browser holds the token.</footer>
  </main><script>document.querySelector('button').addEventListener('click',()=>document.body.classList.add('advanced'))</script></html>`;
}
