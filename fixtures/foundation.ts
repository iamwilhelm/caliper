// NOTE AC28 / SIS-1337 P-campaign — the representative FOUNDATION composition: one
// page holding an ordinary control in each of its states (default, pressed,
// disabled — focus-visible is reached by the binding's Tab action, never by
// element.focus()) beside two specialized control structures a design brief may
// admit as exceptions (a joined toggle tab pair and a sequence row target). The mobile
// 44px target and the desktop xs size are both expressed here through ONE media
// query so the same page measures differently at 375 and 1280 — the state ×
// viewport matrix is what U12 records.
export function foundation(): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>foundation composition</title>
  <style>
    *{box-sizing:border-box} body{margin:16px;background:#fff8dd;color:#493400;font:12px Arial}
    .ctl{font:12px monospace;min-height:24px;min-width:64px;padding:0 8px;border:2px solid #b69a6b;background:#fff8d9;color:#402900;border-radius:4px;cursor:pointer}
    .ctl[aria-pressed="true"]{background:#e2caa3;border-color:#634813;font-weight:600;box-shadow:inset 0 1px 2px #63481333}
    .ctl:disabled{color:#b69a6b;background:#fae5c3;border-color:#e2caa3;cursor:default}
    .ctl:focus-visible{outline:2px solid #9c4708;outline-offset:2px}
    .tabs{display:inline-flex;margin-top:16px} .tabs .ctl{border-radius:0} .tabs .ctl:first-child{border-radius:4px 0 0 4px} .tabs .ctl:last-child{border-radius:0 4px 4px 0;border-left:0}
    .seq{margin-top:16px} .seq-row{display:flex;align-items:center;height:28px} .seq-row .ctl{min-width:28px;padding:0}
    @media (max-width: 767px){ .ctl{min-height:44px;min-width:44px} .seq-row{height:44px} }
    .row{display:flex;gap:12px;align-items:center;margin-top:16px}
    p{font:19px Georgia;margin:12px 0 0}
    .panel{margin-top:24px;padding:10px 16px 12px;border:1px solid #e2caa3;border-radius:12px;background:#fff1d1}
    .panel .head{font:600 17px Arial;padding-bottom:8px} .panel hr.line{border:0;border-top:1px solid #e2caa3;margin:0} .panel hr.rule{border-top:2px solid #ceb388;margin-top:24px} .panel .figure{padding:16px 0;color:#987b49}
  </style><main>
    <div class="row" data-subject="ordinary-controls">
      <button class="ctl" data-subject="control-ordinary" aria-pressed="false">Next</button>
      <button class="ctl" data-subject="control-ordinary-pressed" aria-pressed="true">On</button>
      <button class="ctl" data-subject="control-ordinary-disabled" disabled>Off</button>
    </div>
    <div class="tabs" role="tablist" data-subject="control-specialized">
      <button class="ctl" role="tab" aria-selected="true" aria-pressed="true" data-subject="toggle-a">before</button>
      <button class="ctl" role="tab" aria-selected="false" aria-pressed="false" data-subject="toggle-b">after</button>
    </div>
    <div class="seq" data-subject="sequence">
      <div class="seq-row" data-subject="sequence-row-0"><button class="ctl" data-subject="row-target-0" aria-label="frame 1">1</button><span>Browser holds token</span></div>
      <div class="seq-row" data-subject="sequence-row-1"><button class="ctl" data-subject="row-target-1" aria-label="frame 2">2</button><span>Backend issues token</span></div>
    </div>
    <section class="panel" data-subject="panel">
      <div class="head" data-subject="panel-head">What ends a token?</div>
      <hr class="line" data-subject="panel-line">
      <div class="figure">figure</div>
      <hr class="line rule" data-subject="panel-line">
      <p data-subject="answer">The browser holds the token.</p>
    </section>
  </main><script>
    for (const b of document.querySelectorAll('[data-subject="toggle-a"],[data-subject="toggle-b"]')) b.addEventListener('click', () => {
      for (const x of document.querySelectorAll('.tabs .ctl')) { x.setAttribute('aria-pressed', String(x === b)); x.setAttribute('aria-selected', String(x === b)); }
      document.body.classList.add('toggled');
    });
    document.querySelector('[data-subject="control-ordinary"]').addEventListener('click', (e) => { e.currentTarget.setAttribute('aria-pressed', 'true'); document.body.classList.add('pressed'); });
  </script></html>`;
}
