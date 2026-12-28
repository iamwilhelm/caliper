// NOTE SIS-1333 V1–V6 / AC16 / AC41 — outcome-map fixtures as pure HTML generators.
// The DECLARED model (a declared map model (see documentation/contract.md)) is the contract;
// these renderings are the artifacts it is checked against. Every case keeps the
// same data (labels, outcomes, clicks) and differs only in geometry, which is
// exactly the distinction the structural operators must draw:
//   v6-*    faithful grouped-axis maps (4×4 representative, 3×6 shape variant)
//   v1      the same cells serialized into a two-column list — no shared axes
//   v3      labels drawn, but groups span one column and cells sit by iteration order
//   v4      cells shuffled independently of their headers (destructive)
//   v5      whole columns reordered WITH their headers and groups (label-preserving)
//   alt     a <table> with no data-subject hooks — the false-positive control (AC41)
const BASE_CSS = `*{box-sizing:border-box} body{margin:16px;background:#fff8dd;color:#493400;font:12px Arial}
    button{font:12px Arial;min-height:44px;min-width:64px;padding:0 8px;border:1px solid #493400;background:#fff8dd;color:#493400;border-radius:4px}
    .scroll{overflow-x:auto;margin-top:16px} .map{display:grid;grid-template-columns:70px repeat(var(--cols),60px);grid-auto-rows:44px;width:max-content}
    .map>div{display:flex;align-items:center;justify-content:center;border:1px solid #493400}
    .map .allow{background:#dae7cb} .map .rare{background:#99bf7e}`;

type Cell = { r: number; c: number; outcome: string };

function outcome(r: number, c: number, rows: number, cols: number): string {
  if (r === rows - 1 && c === cols - 1) return "Attach";
  return r < rows / 2 ? "Allow" : "Deny";
}

function cells(rows: number, cols: number): Cell[] {
  const out: Cell[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.push({ r, c, outcome: outcome(r, c, rows, cols) });
  return out;
}

function cellClass(cell: Cell): string {
  return cell.outcome === "Attach" ? "rare" : cell.outcome === "Allow" ? "allow" : "";
}

function page(title: string, css: string, body: string, controlSelector = 'button[data-subject="control"]'): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>
  <style>
    ${BASE_CSS}
    ${css}
  </style><main>
    ${body}
  </main><script>document.querySelector('${controlSelector}')?.addEventListener('click',()=>document.body.classList.add('advanced'))</script></html>`;
}

/** Faithful grouped-axis map: group headers span their column pairs; cells sit at labeled intersections. */
export function faithfulMap(rows: number, cols: number, columnOrder?: number[]): string {
  const order = columnOrder ?? Array.from({ length: cols }, (_, c) => c);
  const slot = new Map(order.map((c, i) => [c, i + 2] as const));
  const groups = Array.from({ length: Math.floor(cols / 2) }, (_, g) => {
    const first = Math.min(slot.get(g * 2)!, slot.get(g * 2 + 1)!);
    return `<div data-subject="group-${g}" style="grid-column:${first}/span 2;grid-row:1">Group ${g + 1}</div>`;
  }).join("");
  const headers = order.map((c) => `<div data-subject="column-${c}" style="grid-column:${slot.get(c)};grid-row:2">Col ${c + 1}</div>`).join("");
  const contents = Array.from({ length: rows }, (_, r) =>
    `<div data-subject="row-${r}" style="grid-column:1;grid-row:${r + 3}">Row ${r + 1}</div>` +
    order.map((c) => {
      const cell = { r, c, outcome: outcome(r, c, rows, cols) };
      return `<div class="${cellClass(cell)}" data-subject="cell-${r}-${c}" style="grid-column:${slot.get(c)};grid-row:${r + 3}">${cell.outcome}</div>`;
    }).join(""),
  ).join("");
  return page(
    `V6 map ${rows}x${cols}`,
    "",
    `<button data-subject="control">Next</button>
    <div class="scroll"><div class="map" data-subject="map" style="--cols:${cols}" data-rows="${rows}" data-columns="${cols}">${groups}${headers}${contents}</div></div>`,
  );
}

/** V1 — every cell is a correctly labeled button in a two-column list; axes exist only as a legend line. */
export function serializedList(rows: number, cols: number): string {
  const legend =
    Array.from({ length: Math.floor(cols / 2) }, (_, g) => `<span data-subject="group-${g}">Group ${g + 1}</span>`).join(" ") +
    " · " +
    Array.from({ length: cols }, (_, c) => `<span data-subject="column-${c}">Col ${c + 1}</span>`).join(" ") +
    " · " +
    Array.from({ length: rows }, (_, r) => `<span data-subject="row-${r}">Row ${r + 1}</span>`).join(" ");
  const items = cells(rows, cols)
    .map((cell) => `<li><button class="${cellClass(cell)}" data-subject="cell-${cell.r}-${cell.c}" aria-label="Row ${cell.r + 1} Col ${cell.c + 1}: ${cell.outcome}">Row ${cell.r + 1} · Col ${cell.c + 1} · ${cell.outcome}</button></li>`)
    .join("");
  return page(
    "V1 serialized list",
    `.legend{margin-top:12px;font:12px Arial} .legend span{margin-right:8px} ul{list-style:none;padding:0;margin:16px 0 0;display:grid;grid-template-columns:repeat(2,160px);gap:4px} li button{width:160px;height:44px} .allow{background:#dae7cb} .rare{background:#99bf7e}`,
    `<button data-subject="control">Next</button>
    <div class="legend" data-subject="map">${legend}</div>
    <ul>${items}</ul>`,
  );
}

/** V3 — headers drawn, but every group spans ONE column and cells are laid out by iteration order in a fixed 3-column flow. */
export function iterationOrderMap(rows: number, cols: number): string {
  const groups = Array.from({ length: Math.floor(cols / 2) }, (_, g) => `<div data-subject="group-${g}" style="grid-column:${2 + g * 2};grid-row:1">Group ${g + 1}</div>`).join("");
  const headers = Array.from({ length: cols }, (_, c) => `<div data-subject="column-${c}" style="grid-column:${c + 2};grid-row:2">Col ${c + 1}</div>`).join("");
  const rowHeads = Array.from({ length: rows }, (_, r) => `<div data-subject="row-${r}" style="grid-column:1;grid-row:${r + 3}">Row ${r + 1}</div>`).join("");
  const flow = cells(rows, cols).map((cell) => `<div class="${cellClass(cell)}" data-subject="cell-${cell.r}-${cell.c}">${cell.outcome}</div>`).join("");
  return page(
    "V3 iteration order",
    `.flow{display:grid;grid-template-columns:repeat(3,60px);grid-auto-rows:44px;margin-top:8px;width:max-content} .flow>div{display:flex;align-items:center;justify-content:center;border:1px solid #493400}`,
    `<button data-subject="control">Next</button>
    <div class="scroll"><div class="map" data-subject="map" style="--cols:${cols}">${groups}${headers}${rowHeads}</div><div class="flow">${flow}</div></div>`,
  );
}

/** V4 — the faithful grid with cells shuffled independently of their labeled headers (data and clicks intact). */
export function destructiveShuffle(rows: number, cols: number): string {
  const all = cells(rows, cols);
  // Deterministic derangement: shift every cell's grid slot by one position along the flattened order.
  const slots = all.map((_, i) => all[(i + 1) % all.length]!);
  const groups = Array.from({ length: Math.floor(cols / 2) }, (_, g) => `<div data-subject="group-${g}" style="grid-column:${2 + g * 2}/span 2;grid-row:1">Group ${g + 1}</div>`).join("");
  const headers = Array.from({ length: cols }, (_, c) => `<div data-subject="column-${c}" style="grid-column:${c + 2};grid-row:2">Col ${c + 1}</div>`).join("");
  const rowHeads = Array.from({ length: rows }, (_, r) => `<div data-subject="row-${r}" style="grid-column:1;grid-row:${r + 3}">Row ${r + 1}</div>`).join("");
  const contents = all
    .map((cell, i) => {
      const at = slots[i]!;
      return `<div class="${cellClass(cell)}" data-subject="cell-${cell.r}-${cell.c}" style="grid-column:${at.c + 2};grid-row:${at.r + 3}">${cell.outcome}</div>`;
    })
    .join("");
  return page(
    "V4 destructive shuffle",
    "",
    `<button data-subject="control">Next</button>
    <div class="scroll"><div class="map" data-subject="map" style="--cols:${cols}">${groups}${headers}${rowHeads}${contents}</div></div>`,
  );
}

/** V5 — columns reordered as labeled units (1,0,3,2): headers, groups, and cells move together. */
export function labeledReorder(rows: number, cols: number): string {
  const order = Array.from({ length: cols }, (_, c) => (c % 2 === 0 ? c + 1 : c - 1));
  return faithfulMap(rows, cols, order).replace("<title>V6 map", "<title>V5 labeled reorder");
}

/** AC41 — the faithful 4×4 relationships in <table> markup with no data-subject hooks at all. */
export function altMarkupTable(rows: number, cols: number): string {
  const groupHeads = Array.from({ length: Math.floor(cols / 2) }, (_, g) => `<th colspan="2" scope="colgroup">Group ${g + 1}</th>`).join("");
  const colHeads = Array.from({ length: cols }, (_, c) => `<th scope="col">Col ${c + 1}</th>`).join("");
  const body = Array.from({ length: rows }, (_, r) => {
    const tds = Array.from({ length: cols }, (_, c) => {
      const cell = { r, c, outcome: outcome(r, c, rows, cols) };
      return `<td class="${cellClass(cell)}">${cell.outcome}</td>`;
    }).join("");
    return `<tr><th scope="row">Row ${r + 1}</th>${tds}</tr>`;
  }).join("");
  return page(
    "alt-markup table",
    `table{border-collapse:collapse;margin-top:16px} th,td{border:1px solid #493400;height:44px;min-width:60px;text-align:center;font:12px Arial;padding:0} th[scope=row]{width:70px} .allow{background:#dae7cb} .rare{background:#99bf7e}`,
    `<button class="next">Next</button>
    <div class="scroll"><table class="outcome-map"><thead><tr><th></th>${groupHeads}</tr><tr><th></th>${colHeads}</tr></thead><tbody>${body}</tbody></table></div>`,
    "button.next",
  );
}
