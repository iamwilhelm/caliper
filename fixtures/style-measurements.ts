// NOTE SIS-1815 KTD12 / ADR-0094:D52 — the style-measurements family: two project-agnostic calibration
// pages whose subjects carry every collector-4 key, measurement and contrast refusal shape, so each has a
// faithful control and a violating control observed in a real browser through the CLI. The two pages share
// one hook set (`data-subject`, test-support's STYLE_MEASUREMENT_SUBJECTS) and differ only in each subject's
// value; what each subject renders on each page is the NOTE table beside STYLE_MEASUREMENT_SUBJECTS in
// src/core/test-support.ts. A new file, so no pinned calibration fixture's bytes move.
//
// Page rules the controls rely on:
// - html and body paint no background (the default canvas is not one known color, ADR-0094:D51), so every
//   contrast subject sits on its own wrapper, an opaque hex surface on the faithful page;
// - `margin: 0` and fixed sizes, so boxes and excesses are exact numbers;
// - no network reference (the image is a data: URL), no native control, no @keyframes (ADR-0094:D46 reads
//   the animation's name; a running animation would hold readiness);
// - `positioned-sibling` comes first, so its center lies inside the 375×812 viewport and the paint-stack
//   sample runs (ADR-0094:D51).

type Side = "faithful" | "violating";

/** One subject's markup on each page. */
type Subject = Readonly<Record<Side, string>>;

const INK = "#1a1a1a";
const SURFACE = "#ffffff";
/** A one-pixel white GIF: an image layer with no network reference. */
const DATA_IMAGE = "url(data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==)";

const row = "height:24px; line-height:24px; font-size:14px; font-family:sans-serif";
/** A contrast subject on an opaque wrapper; `wrapper` adds to (or replaces) the wrapper's own style. */
const onSurface = (id: string, opts: { readonly text?: string; readonly color?: string; readonly wrapper?: string; readonly outer?: string; readonly subject?: string } = {}) => {
  const inner = `<div style="background:${SURFACE}; ${opts.wrapper ?? ""}"><div data-subject="${id}" style="${row}; color:${opts.color ?? INK}; ${opts.subject ?? ""}">${opts.text ?? id}</div></div>`;
  return opts.outer === undefined ? inner : `<div style="${opts.outer}">${inner}</div>`;
};

const SUBJECTS: readonly Subject[] = [
  // ADR-0094:D51 — an absolutely positioned sibling under the subject's center: it paints nothing on the
  // faithful page, and paints behind the text on the violating one (a foreign painter the sample sees).
  {
    faithful: `<div style="position:relative; background:${SURFACE}; height:24px"><div style="position:absolute; inset:0"></div><div data-subject="positioned-sibling" style="position:relative; ${row}; color:${INK}">positioned sibling</div></div>`,
    violating: `<div style="position:relative; background:${SURFACE}; height:24px"><div style="position:absolute; inset:0; background:${INK}"></div><div data-subject="positioned-sibling" style="position:relative; ${row}; color:${INK}">positioned sibling</div></div>`,
  },
  // ADR-0094:D46 — text_overflow, white_space, overflow_y, max_height_px.
  {
    faithful: `<div data-subject="text-overflow" style="${row}; width:120px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap">a line long enough to be cut short</div>`,
    violating: `<div data-subject="text-overflow" style="${row}; width:120px; overflow:hidden; text-overflow:clip; white-space:nowrap">a line long enough to be cut short</div>`,
  },
  { faithful: `<div data-subject="white-space" style="${row}; white-space:nowrap">white space</div>`, violating: `<div data-subject="white-space" style="${row}; white-space:normal">white space</div>` },
  { faithful: `<div data-subject="overflow-y" style="${row}; overflow-y:auto">overflow y</div>`, violating: `<div data-subject="overflow-y" style="${row}; overflow-y:visible">overflow y</div>` },
  { faithful: `<div data-subject="max-height" style="${row}; max-height:288px">max height</div>`, violating: `<div data-subject="max-height" style="${row}; max-height:none">max height</div>` },
  {
    faithful: `<div data-subject="max-height-infinite" style="${row}; max-height:192px">max height infinite</div>`,
    violating: `<div data-subject="max-height-infinite" style="${row}; max-height:calc(infinity * 1px)">max height infinite</div>`,
  },
  // ADR-0094:D46 / G9 — an `auto` gutter resolves to its parent's none on the faithful page, to text on the violating one.
  {
    faithful: `<div style="user-select:none"><div data-subject="user-select" style="${row}; user-select:auto">user select</div></div>`,
    violating: `<div><div data-subject="user-select" style="${row}; user-select:auto">user select</div></div>`,
  },
  // ADR-0094:D47 — the rotate property Tailwind's rotate-90 sets (transform stays none).
  {
    faithful: `<div style="height:60px"><div data-subject="rotation" style="${row}; width:40px; rotate:90deg">rot</div></div>`,
    violating: `<div style="height:60px"><div data-subject="rotation" style="${row}; width:40px; rotate:0deg">rot</div></div>`,
  },
  // ADR-0094:D46 — the name only (no @keyframes rule matches it, so nothing runs); case is significant.
  { faithful: `<div data-subject="animation-name" style="${row}; animation-name:pulse">animation name</div>`, violating: `<div data-subject="animation-name" style="${row}; animation-name:Pulse">animation name</div>` },
  // ADR-0094:D48 — a 100px scroller whose content fits, or overflows it by 50px.
  {
    faithful: `<div data-subject="overflow-y-excess" style="height:100px; overflow-y:auto"><div style="height:60px"></div></div>`,
    violating: `<div data-subject="overflow-y-excess" style="height:100px; overflow-y:auto"><div style="height:150px"></div></div>`,
  },
  // ADR-0094:D49 — a 200×40 content box with 10px padding and a 2px border (padding box 220×60); any other
  // padding and border move all four box measurements.
  {
    faithful: `<div data-subject="boxes" style="box-sizing:content-box; width:200px; height:40px; padding:10px; border:2px solid ${INK}"></div>`,
    violating: `<div data-subject="boxes" style="box-sizing:content-box; width:190px; height:30px; padding:5px; border:1px solid ${INK}"></div>`,
  },
  // ADR-0094:D50 — a known pair above and below the 4.5 floor, and a translucent ink composited first.
  { faithful: onSurface("contrast-pair"), violating: onSurface("contrast-pair", { color: "#999999" }) },
  { faithful: onSurface("contrast-translucent", { color: "rgba(0, 0, 0, 0.87)" }), violating: onSurface("contrast-translucent", { color: "rgba(0, 0, 0, 0.3)" }) },
  // ADR-0094:D51 — each refusal shape over a solid surface (faithful twin) and with its trigger (violating).
  { faithful: onSurface("over-gradient"), violating: onSurface("over-gradient", { wrapper: "background-image:linear-gradient(#ffffff, #eeeeee)" }) },
  { faithful: onSurface("over-image"), violating: onSurface("over-image", { wrapper: `background-image:${DATA_IMAGE}` }) },
  {
    faithful: onSurface("translucent-stack"),
    violating: `<div style="background:rgba(255, 255, 255, 0.5)"><div style="background:rgba(255, 255, 255, 0.5)"><div data-subject="translucent-stack" style="${row}; color:${INK}">translucent-stack</div></div></div>`,
  },
  { faithful: onSurface("opacity-ancestor"), violating: onSurface("opacity-ancestor", { outer: "opacity:0.5" }) },
  {
    faithful: onSurface("zero-size", { subject: "width:120px; height:24px" }),
    violating: onSurface("zero-size", { subject: "width:0; height:0; overflow:hidden" }),
  },
  { faithful: onSurface("color-mix-foreground"), violating: onSurface("color-mix-foreground", { color: `color-mix(in srgb, ${INK} 50%, #000000)` }) },
  { faithful: onSurface("color-mix-backdrop"), violating: onSurface("color-mix-backdrop", { wrapper: "background-color:color-mix(in srgb, #ffffff 50%, #eeeeee)" }) },
];

function page(side: Side): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>style measurements (${side})</title></head>
<body style="margin:0">
${SUBJECTS.map((s) => s[side]).join("\n")}
</body></html>
`;
}

export const styleMeasurementsFaithful = (): string => page("faithful");
export const styleMeasurementsViolating = (): string => page("violating");
