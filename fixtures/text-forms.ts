// NOTE SIS-1819 plan-0652 KTD13 / ADR-0094:D29 — the text-forms family: two project-agnostic calibration pages, one
// faithful and one violating, that carry every text form (ADR-0094:D84–D86), a `{ fixture }` value (ADR-0094:D93), the
// edge-fade keys with the scroll position they are judged at (ADR-0094:D97, ADR-0094:D100) and a judgment mark that is
// not overflow (ADR-0094:D98), so each has a control observed in a real browser through the CLI. Both pages carry one
// hook set and differ only where src/cli/text-forms-cli.test.ts's NOTE table says. A new file, so no pinned calibration
// fixture's bytes move.
//
// Page rules the controls rely on:
// - `margin: 0` and fixed scroller sizes, so every scroller overflows by exactly 400px (600px of content in 200px);
// - no network reference and no @keyframes (a running animation would hold readiness);
// - the toolbar's native buttons sit BEFORE `<main id="surface">`, outside the native-control inventory's scope;
// - each scroller's offset is set by one synchronous inline script at the end of `<body>`, so it is in place before
//   readiness and before any observation (mid = 200, end = 9999, which the browser clamps to 400; start is left at 0).

type Side = "faithful" | "violating";

/** One subject's markup on each page. */
type Subject = Readonly<Record<Side, string>>;
const same = (html: string): Subject => ({ faithful: html, violating: html });

/** The three edge-fade recipes the fade keys read (ADR-0094:D97): right at scroll start, both at mid, left at end. */
const START = "linear-gradient(to right, black calc(100% - 28px), transparent)";
const MID = "linear-gradient(to right, transparent, black 28px, black calc(100% - 28px), transparent)";
const END = "linear-gradient(to right, transparent, black 28px)";
/** A left fade of the wrong length: the wrong side and the wrong px for a scroller at start. */
const WRONG = "linear-gradient(to right, transparent, black 16px)";

enum Position {
  Start = "start",
  Mid = "mid",
  End = "end",
}
const OFFSET: Readonly<Record<Position, number>> = { [Position.Start]: 0, [Position.Mid]: 200, [Position.End]: 9999 };

const SCROLLER = "width:200px; height:40px; overflow-x:auto; overflow-y:hidden; scrollbar-width:none; white-space:nowrap";
/** A 200px scroller holding 600px of content (or `contentPx`), its mask and any extra declarations. */
const scroller = (id: string, opts: { readonly mask?: string; readonly extra?: string; readonly attrs?: string; readonly contentPx?: number } = {}) =>
  `<div data-subject="${id}"${opts.attrs ?? ""} style="${SCROLLER}${opts.mask === undefined ? "" : `; mask-image:${opts.mask}`}${opts.extra === undefined ? "" : `; ${opts.extra}`}"><div style="width:${opts.contentPx ?? 600}px;height:40px"></div></div>`;

const TOOLBAR: Subject = {
  faithful: `<div data-subject="tf-toolbar" role="toolbar" aria-label="Formatting"><button aria-pressed="true">Bold</button><button>Italic</button></div>`,
  violating: `<div data-subject="tf-toolbar" role="toolbar" aria-label="Formatting"><button>Bold</button><button>Italic</button></div>`,
};

const SURFACE: readonly Subject[] = [
  // ADR-0094:D84 / D87 — the closed outline; the violating card holds the 2026-11-25 false pass, text inside the region
  // outside every listed part.
  {
    faithful: `<div data-subject="tf-card"><span data-subject="tf-card-title">Quarterly plan</span> <span data-subject="tf-card-count">3 items</span></div>`,
    violating: `<div data-subject="tf-card"><span data-subject="tf-card-title">Quarterly plan</span> <span data-subject="tf-card-count">3 items</span> <em>Draft</em></div>`,
  },
  // ADR-0094:D85 — region equality: the echo reads the two regions' texts in order.
  same(`<p><span data-subject="tf-eq-first">Saved</span> <span data-subject="tf-eq-second">2 minutes ago</span></p>`),
  { faithful: `<h2 data-subject="tf-echo">Saved 2 minutes ago</h2>`, violating: `<h2 data-subject="tf-echo">Saved 3 minutes ago</h2>` },
  // ADR-0094:D93 — values read from the one-row tf_documents table (the title, and the path's last segment).
  { faithful: `<h3 data-subject="tf-doc-title">Release notes</h3>`, violating: `<h3 data-subject="tf-doc-title">Release memo</h3>` },
  { faithful: `<code data-subject="tf-doc-file">release_notes.md</code>`, violating: `<code data-subject="tf-doc-file">release_notes.txt</code>` },
  // ADR-0094:D95 — a present subject a text test may find.
  same(`<p data-subject="tf-banner">Saved</p>`),
  // ADR-0094:D99 — found by its identity hook alone, which loads.
  same(`<div data-design-subject="tf-hooked">hooked</div>`),
  // ADR-0094:D97 / D100 — each recipe at its own position; the violating page moves the scroller, not the gradient.
  { faithful: scroller("tf-fade-start", { mask: START }), violating: scroller("tf-fade-start", { mask: START }) },
  { faithful: scroller("tf-fade-mid", { mask: MID }), violating: scroller("tf-fade-mid", { mask: MID }) },
  { faithful: scroller("tf-fade-end", { mask: END }), violating: scroller("tf-fade-end", { mask: END }) },
  { faithful: scroller("tf-fade-wrong", { mask: START }), violating: scroller("tf-fade-wrong", { mask: WRONG }) },
  // ADR-0094:D97 as amended (PA-30) — the audit's substitute: the matching gradient sized to one pixel.
  { faithful: scroller("tf-fade-sized", { mask: START }), violating: scroller("tf-fade-sized", { mask: START, extra: "mask-size:1px 100%; mask-repeat:no-repeat" }) },
  // ADR-0094:D98 — the same judgment mark on both pages; only the violating one's content fits.
  {
    faithful: scroller("tf-marked", { attrs: ' data-design-overflow="true"' }),
    violating: scroller("tf-marked", { attrs: ' data-design-overflow="true"', contentPx: 100 }),
  },
];

/** Where each scroller stands at load, per page. */
const POSITIONS: Readonly<Record<Side, Readonly<Record<string, Position>>>> = {
  faithful: { "tf-fade-start": Position.Start, "tf-fade-mid": Position.Mid, "tf-fade-end": Position.End, "tf-fade-wrong": Position.Start, "tf-fade-sized": Position.Start, "tf-marked": Position.Start },
  violating: { "tf-fade-start": Position.Mid, "tf-fade-mid": Position.End, "tf-fade-end": Position.Mid, "tf-fade-wrong": Position.Start, "tf-fade-sized": Position.Start, "tf-marked": Position.Start },
};

function scrollScript(side: Side): string {
  const offsets = Object.fromEntries(Object.entries(POSITIONS[side]).filter(([, p]) => p !== Position.Start).map(([id, p]) => [id, OFFSET[p]]));
  return `<script>
for (const [id, left] of Object.entries(${JSON.stringify(offsets)})) document.querySelector('[data-subject="' + id + '"]').scrollLeft = left;
</script>`;
}

function page(side: Side): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>text forms (${side})</title></head>
<body style="margin:0; font: 14px/20px sans-serif">
${TOOLBAR[side]}
<main id="surface">
${SURFACE.map((s) => s[side]).join("\n")}
</main>
${scrollScript(side)}
</body></html>
`;
}

export const textFormsFaithful = (): string => page("faithful");
export const textFormsViolating = (): string => page("violating");

/** ADR-0094:D93 — both pages' one-row table, read by `{ fixture }` values. */
export const textFormsTables = (): Readonly<Record<string, readonly unknown[]>> => ({ tf_documents: [{ title: "Release notes", path: "docs/release_notes.md" }] });
