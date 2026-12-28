// proves ADR-0094:D50 (contrast_ratio, unit `ratio`: the unrounded WCAG 2.2 ratio between the element's text color and
//        the one solid color behind it; the kept layers composited source-over per sRGB channel from the opaque one
//        upward, then the foreground with its alpha; every color read with the color keys' normalizer, so a
//        `color(srgb …)` or `oklch()` is capability-unsupported; the floor shape) / ADR-0094:D51 (a refused record is
//        `unverified: capability-unsupported` with the recorded reason, never a number) / ADR-0094:D20 (the normalizer's
//        three output forms) / ADR-0094:D45 (an older snapshot is subject-missing; an empty recorded color is
//        capability-unsupported quoting it) / ADR-0094:D52 (a pair above its floor passes, one below fails, a
//        translucent foreground is composited first) / ADR-0094:D3 / ADR-0094:D5 / ADR-0094:PA-4 / plan-0648 U7 / KTD7 / KTD9
// Every case goes through the public `evaluateNumericRange`, so the contrast module's own signature stays the
// implementer's. The oracle below is an independent transcription of WCAG 2.2's relative luminance and contrast
// ratio with source-over compositing in 0–255 sRGB space; it never calls the code under test.
// Plausible violators: rounding the ratio (#777777 on white is 4.478, which rounds to 4.5 and would pass the floor);
// ignoring the foreground's alpha (a 50% black reads 21); compositing top-down (the stack below reads 2.71, not 6.59);
// skipping linearization (#767676 on white reads 2.05, not 4.54); a refused record read as 0 (the rule fails instead of
// staying unverified); trusting the page's choice of opaque layer (a translucent last layer becomes a number); a second
// color parser that reads `color(srgb …)`.
import { describe, expect, test } from "bun:test";
import { UnverifiedReason } from "../enums";
import type { ClaimSpec } from "../dvl/operands";
import {
  atLeastOne,
  CONTRAST_FLOOR,
  controlHeightRule,
  controlSnapshot,
  element,
  one,
  recordedElement,
  refusedContrast,
  resolved,
  STYLE_RECORD,
  walkedContrast,
} from "../test-support";
import { evaluateNumericRange } from "./numeric-range";
import { OutcomeKind } from "./outcome";

// ------------------------------------------------------------------ the oracle (WCAG 2.2 § relative luminance)
type Rgba = readonly [number, number, number, number];
const linear = (c8: number) => {
  const c = c8 / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: Rgba) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
/** Source-over of `top` onto an opaque `bottom`, per sRGB channel. */
const over = (top: Rgba, bottom: Rgba): Rgba => [0, 1, 2].map((i) => top[3] * top[i]! + (1 - top[3]) * bottom[i]!).concat(1) as unknown as Rgba;
/** The ratio of a foreground over a stack listed element-first, opaque-last (ADR-0094:D50's walk order). */
const oracle = (fg: Rgba, stackTopFirst: Rgba[]): number => {
  const backdrop = [...stackTopFirst].reverse().reduce((acc, layer) => over(layer, acc));
  const text = over(fg, backdrop);
  const [hi, lo] = [luminance(text), luminance(backdrop)].sort((a, b) => b - a) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

const floor = (min = 4.5, overrides: Record<string, unknown> = {}, cardinality = one) =>
  resolved(controlHeightRule({ subjects: [{ semantic_id: "control", cardinality }], expected: { ...CONTRAST_FLOOR, min, ...overrides } as ClaimSpec["expected"] }));
const walked = (foreground: string, layers: string[]) => controlSnapshot(recordedElement({ contrast: walkedContrast(foreground, layers) }));
const ratioOf = (out: ReturnType<typeof evaluateNumericRange>): unknown =>
  out.kind === OutcomeKind.Satisfied || out.kind === OutcomeKind.Violated ? (out.observed as Record<string, unknown> | undefined)?.["contrast_ratio"] : out;
/** A reported ratio, asserted to be a number first (an unavailable outcome is a failed case, not a TypeError). */
const num = (got: unknown): number => {
  expect({ type: typeof got, got: typeof got === "number" ? "number" : got }).toEqual({ type: "number", got: "number" });
  return got as number;
};
/** The ratio the operator reports, read through a floor every finite ratio meets. */
const reported = (foreground: string, layers: string[]): number => num(ratioOf(evaluateNumericRange(floor(1), walked(foreground, layers))));
const unsupported = { kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported };

describe("contrast_ratio — the WCAG 2.2 ratio of one known pair (ADR-0094:D50 / ADR-0094:D52)", () => {
  test("black on white is 21 and white on black is 21 (the ratio is symmetric)", () => {
    expect(reported("rgb(0, 0, 0)", ["rgb(255, 255, 255)"])).toBeCloseTo(21, 6);
    expect(reported("rgb(255, 255, 255)", ["rgb(0, 0, 0)"])).toBeCloseTo(21, 6);
  });

  test("faithful: #767676 on white (4.54) passes the 4.5 floor; violating: #777777 on white (4.48) fails it", () => {
    expect(evaluateNumericRange(floor(), walked("rgb(118, 118, 118)", ["rgb(255, 255, 255)"])).kind).toBe(OutcomeKind.Satisfied);
    expect(reported("rgb(118, 118, 118)", ["rgb(255, 255, 255)"])).toBeCloseTo(oracle([118, 118, 118, 1], [[255, 255, 255, 1]]), 6);
    const fail = evaluateNumericRange(floor(), walked("rgb(119, 119, 119)", ["rgb(255, 255, 255)"]));
    expect(fail.kind).toBe(OutcomeKind.Violated);
    expect(num(ratioOf(fail))).toBeCloseTo(oracle([119, 119, 119, 1], [[255, 255, 255, 1]]), 6);
  });

  test("the ratio is unrounded: 4.478 fails a 4.5 floor at tolerance 0 (one-decimal rounding would read 4.5 and pass)", () => {
    const r = reported("rgb(119, 119, 119)", ["rgb(255, 255, 255)"]);
    expect(r).toBeGreaterThan(4.47);
    expect(r).toBeLessThan(4.49);
    expect(evaluateNumericRange(floor(4.5), walked("rgb(119, 119, 119)", ["rgb(255, 255, 255)"])).kind).toBe(OutcomeKind.Violated);
  });

  test("the observation names the composited foreground and backdrop the ratio came from", () => {
    const out = evaluateNumericRange(floor(), walked("rgb(0, 0, 0)", ["rgb(255, 255, 255)"]));
    expect(out.kind).toBe(OutcomeKind.Satisfied);
    const observed = JSON.stringify(out.kind === OutcomeKind.Satisfied ? out.observed : null).toLowerCase();
    expect(observed).toContain("#000000");
    expect(observed).toContain("#ffffff");
  });
});

describe("contrast_ratio — compositing (ADR-0094:D50 / ADR-0094:D52)", () => {
  test("ADR-0094:D52: a translucent foreground is composited over the backdrop before the ratio is taken — a 50% black on white is ≈ 3.98 and fails 4.5, never 21", () => {
    const out = evaluateNumericRange(floor(), walked("rgba(0, 0, 0, 0.5)", ["rgb(255, 255, 255)"]));
    expect(out.kind).toBe(OutcomeKind.Violated);
    // NOTE ±0.03 admits a composite rounded to 8-bit channels; ignoring the alpha (21) or squaring it is far outside.
    expect(Math.abs(num(ratioOf(out)) - oracle([0, 0, 0, 0.5], [[255, 255, 255, 1]]))).toBeLessThan(0.03);
  });

  test("kept translucent layers are composited over the opaque one in walk order, from the opaque layer upward", () => {
    // white 50% (element) over black 50% over opaque red: 6.59 composited bottom-up, 2.71 top-down.
    const layers = ["rgba(255, 255, 255, 0.5)", "rgba(0, 0, 0, 0.5)", "rgb(255, 0, 0)"];
    const truth = oracle([0, 0, 0, 1], [[255, 255, 255, 0.5], [0, 0, 0, 0.5], [255, 0, 0, 1]]);
    expect(Math.abs((reported("rgb(0, 0, 0)", layers)) - truth)).toBeLessThan(0.03);
    expect(truth).toBeGreaterThan(6.5);
  });

  test("ADR-0094:D20: all three normalizer output forms parse — #rrggbb, #rrggbb/<alpha> from rgba(), and eight-digit hex (alpha = aa/255)", () => {
    expect(reported("#000000", ["#ffffff"])).toBeCloseTo(21, 6);
    expect(Math.abs((reported("rgba(0, 0, 0, 0.5)", ["#ffffff"])) - oracle([0, 0, 0, 0.5], [[255, 255, 255, 1]]))).toBeLessThan(0.03);
    expect(Math.abs((reported("#00000080", ["rgb(255, 255, 255)"])) - oracle([0, 0, 0, 128 / 255], [[255, 255, 255, 1]]))).toBeLessThan(0.03);
  });

  test("a last layer the normalizer reads as opaque (rgba alpha 1) is the backdrop", () => {
    expect(reported("rgb(0, 0, 0)", ["rgba(255, 255, 255, 1)"])).toBeCloseTo(21, 6);
  });
});

describe("contrast_ratio — never a number behind anything but one known solid color (ADR-0094:D50 / ADR-0094:D51 / ADR-0094:D45)", () => {
  test("a refused record is capability-unsupported naming its recorded reason, for every page-side reason", () => {
    for (const reason of Object.values(STYLE_RECORD.contrastRefusal)) {
      const out = evaluateNumericRange(floor(), controlSnapshot(recordedElement({ contrast: refusedContrast(reason) })));
      expect({ reason, out }).toMatchObject({ reason, out: unsupported });
      expect({ reason, names_reason: out.kind === OutcomeKind.Unavailable && out.detail.includes(reason) }).toEqual({ reason, names_reason: true });
    }
  });

  test("negative control: the same foreground over the same opaque color passes as a walked record and is unverified as a refused one", () => {
    expect(evaluateNumericRange(floor(), walked("rgb(26, 26, 26)", ["rgb(255, 255, 255)"])).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateNumericRange(floor(), controlSnapshot(recordedElement({ contrast: refusedContrast(STYLE_RECORD.contrastRefusal.backgroundImage) })))).toMatchObject(unsupported);
  });

  test("a color the normalizer cannot read — color(srgb …) from color-mix(), oklch(), or a recorded empty string — in the foreground or a layer is capability-unsupported quoting it", () => {
    const cases: [string, string[], string][] = [
      ["color(srgb 0.1 0.1 0.1)", ["rgb(255, 255, 255)"], "color(srgb 0.1 0.1 0.1)"],
      ["oklch(0.2 0 0)", ["rgb(255, 255, 255)"], "oklch(0.2 0 0)"],
      ["rgb(26, 26, 26)", ["color(srgb 1 0.5 0.5)"], "color(srgb 1 0.5 0.5)"],
      ["rgb(26, 26, 26)", ["rgba(0, 0, 255, 0.25)", "color(srgb 1 1 1)"], "color(srgb 1 1 1)"],
    ];
    for (const [fg, layers, quoted] of cases) {
      const out = evaluateNumericRange(floor(), walked(fg, layers));
      expect({ fg, layers, out }).toMatchObject({ fg, layers, out: unsupported });
      expect({ fg, layers, quotes: out.kind === OutcomeKind.Unavailable && out.detail.includes(quoted) }).toEqual({ fg, layers, quotes: true });
    }
    for (const [fg, layers] of [["", ["rgb(255, 255, 255)"]], ["rgb(26, 26, 26)", [""]]] as [string, string[]][]) {
      const out = evaluateNumericRange(floor(), walked(fg, layers));
      expect({ fg, layers, out }).toMatchObject({ fg, layers, out: unsupported });
      expect({ fg, layers, quotes: out.kind === OutcomeKind.Unavailable && /""|''/.test(out.detail) }).toEqual({ fg, layers, quotes: true });
    }
  });

  test("a last layer the normalizer reads as translucent is capability-unsupported — the core re-checks the page's stop, it never trusts it", () => {
    expect(evaluateNumericRange(floor(), walked("rgb(0, 0, 0)", ["rgba(255, 255, 255, 0.5)"]))).toMatchObject(unsupported);
    expect(evaluateNumericRange(floor(), walked("rgb(0, 0, 0)", ["rgb(255, 255, 255)", "rgba(255, 255, 255, 0.5)"]))).toMatchObject(unsupported);
  });

  test("ADR-0094:D45: an element with no contrast record is subject-missing", () => {
    expect(evaluateNumericRange(floor(), controlSnapshot(element()))).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing });
  });

  test("one element that cannot be judged keeps an AtLeastOne rule from passing on its judged sibling, where two judged elements pass", () => {
    const judged = recordedElement({ contrast: walkedContrast("rgb(0, 0, 0)", ["rgb(255, 255, 255)"]) });
    expect(evaluateNumericRange(floor(4.5, {}, atLeastOne), controlSnapshot(judged, judged)).kind).toBe(OutcomeKind.Satisfied);
    const s = controlSnapshot(judged, recordedElement({ contrast: refusedContrast(STYLE_RECORD.contrastRefusal.compositing) }));
    expect(evaluateNumericRange(floor(4.5, {}, atLeastOne), s)).toMatchObject(unsupported);
  });
});

describe("contrast_ratio — the rule's shape (ADR-0094:D50 / ADR-0094:D3)", () => {
  test("the floor shape `{ measurement: contrast_ratio, unit: ratio, tolerance: 0, min: 4.5 }` is judged; contrast in css-px, or a px measurement in `ratio`, is contract-invalid", () => {
    const s = walked("rgb(0, 0, 0)", ["rgb(255, 255, 255)"]);
    expect(evaluateNumericRange(floor(), s).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateNumericRange(floor(4.5, { unit: "css-px" }), s).kind).toBe(OutcomeKind.Invalid);
    expect(evaluateNumericRange(floor(4.5, { unit: "count" }), s).kind).toBe(OutcomeKind.Invalid);
    expect(evaluateNumericRange(floor(44, { measurement: "rect.height", unit: "ratio" }), s).kind).toBe(OutcomeKind.Invalid);
  });
});
