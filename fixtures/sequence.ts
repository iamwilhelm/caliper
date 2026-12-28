// NOTE AC17 — sequence-diagram fixtures (the shape a sequence-model contract expects). The faithful rendering has
// actor lane heads, a lifeline per lane, ONE RESERVED ROW PER FRAME from frame 0,
// and arrows whose start/end markers sit inside the from/to lanes; stepping
// (`Next` → body.advanced) reveals the next frame's arrow without moving any row.
// The numbered-list substitute keeps every word and the same button and has none
// of the lane/lifeline/arrow structure — it fails because the declared subjects
// cannot be resolved, not because its pixels differ. `shifting-lanes` keeps the
// scaffold but grows the current row on step, so the row-stability rule fails
// while lanes/arrows still pass.
const ACTORS = ["browser", "backend", "sync"] as const;
const STEPS = ["Browser holds token", "Backend issues token", "Sync receives token", "Browser clears token"] as const;
const ARROWS = [
  { id: "a0", frame: 0, from: "browser", to: "backend" },
  { id: "a1", frame: 1, from: "backend", to: "sync" },
] as const;

const LANE_W = 100;
const ROW_H = 44;
const HEAD_H = 32;

function page(title: string, css: string, body: string, script = ""): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>
  <style>
    *{box-sizing:border-box} body{margin:16px;background:#fff8dd;color:#493400;font:12px Arial}
    button{font:12px Arial;min-height:44px;min-width:64px;padding:0 8px;border:1px solid #493400;background:#fff8dd;color:#493400;border-radius:4px}
    ${css}
  </style><main>
    ${body}
  </main><script>${script}</script></html>`;
}

const SEQUENCE_CSS = `
    .seq{position:relative;margin-top:16px;width:${LANE_W * ACTORS.length}px}
    .lanes{display:grid;grid-template-columns:repeat(${ACTORS.length},${LANE_W}px)}
    .lane{height:${HEAD_H}px;display:flex;align-items:center;justify-content:center;border:1px solid #493400;background:#fff1d1}
    .body{position:relative;height:${ROW_H * STEPS.length}px}
    .lifeline{position:absolute;top:0;bottom:0;width:0;border-left:1px dashed #987b49}
    .row{position:absolute;left:0;right:0;height:${ROW_H}px;border-bottom:1px solid #e2caa3;display:flex;align-items:center;padding-left:4px;color:#b69a6b}
    .row.done{color:#402900}
    .arrow{position:absolute;height:2px;background:#402900;display:none}
    .arrow .end{position:absolute;top:-4px;width:10px;height:10px;background:#402900}
    .arrow .start{left:0} .arrow .end.tail{right:0}
    body.advanced .frame-1{display:block}
    .frame-0{display:block}`;

function laneCenter(actor: string): number {
  return ACTORS.indexOf(actor as (typeof ACTORS)[number]) * LANE_W + LANE_W / 2;
}

function sequenceBody(rowCssExtra: string): string {
  const lanes = ACTORS.map((a) => `<div class="lane" data-subject="lane-${a}">${a}</div>`).join("");
  const lifelines = ACTORS.map((a) => `<div class="lifeline" data-subject="lifeline-${a}" style="left:${laneCenter(a)}px"></div>`).join("");
  const rows = STEPS.map((s, i) => `<div class="row${i === 0 ? " done" : ""}" data-subject="sequence-row-${i}" style="top:${i * ROW_H}px">${i + 1}. ${s}</div>`).join("");
  const arrows = ARROWS.map((a) => {
    const from = laneCenter(a.from);
    const to = laneCenter(a.to);
    const left = Math.min(from, to);
    const width = Math.abs(to - from);
    const top = a.frame * ROW_H + ROW_H / 2;
    return `<div class="arrow frame-${a.frame}" data-subject="arrow-${a.id}" style="left:${left}px;width:${width}px;top:${top}px"><span class="start" data-subject="arrow-${a.id}-start" style="position:absolute;left:0;top:-4px;width:10px;height:10px;background:#402900"></span><span class="end" data-subject="arrow-${a.id}-end" style="position:absolute;right:0;top:-4px;width:10px;height:10px;background:#402900"></span></div>`;
  }).join("");
  return `<button data-subject="control">Next</button>
    <div class="seq" data-subject="sequence">
      <div class="lanes">${lanes}</div>
      <div class="body" style="${rowCssExtra}">${lifelines}${rows}${arrows}</div>
    </div>
    <p data-subject="answer">The browser holds the token.</p>`;
}

const ADVANCE = `document.querySelector('button[data-subject="control"]').addEventListener('click',()=>{document.body.classList.add('advanced');document.querySelector('[data-subject="sequence-row-1"]')?.classList.add('done')})`;

export function sequenceFaithful(): string {
  return page("sequence faithful", SEQUENCE_CSS, sequenceBody(""), ADVANCE);
}

/** Same scaffold; stepping grows the current row by 20px, which pushes later rows down (C19 violation). */
export function sequenceShiftingLanes(): string {
  return page(
    "sequence shifting",
    SEQUENCE_CSS + `\n    body.advanced .row{position:static}\n    body.advanced .row[data-subject="sequence-row-1"]{height:${ROW_H + 20}px}`,
    sequenceBody(""),
    ADVANCE,
  );
}

/** The substitute: every step as an <ol> item, the same button, no lanes/lifelines/arrows. */
export function sequenceNumberedList(): string {
  const items = STEPS.map((s, i) => `<li data-subject="sequence-row-${i}">${s}</li>`).join("");
  return page(
    "sequence numbered list",
    `ol{margin-top:16px;padding-left:24px} li{height:${ROW_H}px;line-height:${ROW_H}px}`,
    `<button data-subject="control">Next</button>
    <ol data-subject="sequence">${items}</ol>
    <p data-subject="answer">The browser holds the token.</p>`,
    `document.querySelector('button[data-subject="control"]').addEventListener('click',()=>document.body.classList.add('advanced'))`,
  );
}
