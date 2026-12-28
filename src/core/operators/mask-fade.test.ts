// proves ADR-0094:D97 as amended in place by ADR-0094:PA-30 (computed-style@1 reads the recorded `mask-image` as
//        `mask_fade_edges` none/left/right/both and `mask_fade_px`; a single `to right`/`90deg` linear-gradient with
//        fully opaque or fully transparent stops at `<n>px` / `calc(100% - <n>px)` is read, every other value is
//        `unverified: capability-unsupported` quoting it; any of the seven mask-geometry properties at a non-initial
//        value makes both fade keys capability-unsupported quoting the property and its value; an older snapshot is
//        subject-missing) / ADR-0094:D100 (`scroll_position_x` from the browser's `scroll_left_px`: start at ≤ 0, end at
//        ≥ excess − 1, mid otherwise, start when the element does not overflow; a missing fact is subject-missing; one
//        rule names the position with the fade) / DSB-9200:C56 (the fade at first paint follows the measured
//        position) / DSB-9200:C40 / DSB-9200:C45 · plan-0652 U8 / KTD7
// Plausible violators: a presence-only reader (any non-`none` mask reads as a fade on both sides); a reader that
// takes the first `px` number it finds (unequal edges read as 16 or 28); a reader that ignores the direction, the
// gradient kind or the layer count; a reader that rounds a partial alpha to opaque or transparent; a reader that
// ignores the mask geometry (the conversion audit's `mask-size: 1px 100%` + `mask-repeat: no-repeat` substitute
// passes); a reader that treats a missing `mask_geometry` record as initial; a position read from the product's
// `data-design-scroll`; a position with no 1px end slack; a position that treats a negative RTL offset as mid.
//
// NOTE test_writer (SIS-1819): the schema does not yet declare `computed_style.mask_image`, the element's
// `mask_geometry` record or `scroll_left_px` (sis1819-wire-shapes.md), nor the three StyleProperty keys. The
// observations are built through `as never` / `as unknown as ObservedElement`, and every new key is a string
// literal in the rule's `expected.value`, so this file links before the implementation exists and fails on the
// verdicts. The seven initial geometry values below are the ones plan-0652 KTD7 lists (`auto`, `repeat`, `0% 0%`,
// `border-box`, `border-box`, `add`, `match-source`); U11's CLI run must pin them from Chromium 145's real
// serialization, and if Chromium writes another form (e.g. `0px 0px`) this table follows it.
import { describe, expect, test } from "bun:test";
import { UnverifiedReason } from "../enums";
import type { ClaimSpec } from "../dvl/operands";
import type { ObservedElement } from "../schema/snapshot-schema";
import { controlStyleRule, element, one, resolved, snapshot, style, subject, without } from "../test-support";
import { evaluateComputedStyle } from "./computed-style";
import { OutcomeKind } from "./outcome";

type StyleOut = ReturnType<typeof evaluateComputedStyle>;
type Geometry = Record<
  "mask_size" | "mask_repeat" | "mask_position" | "mask_origin" | "mask_clip" | "mask_composite" | "mask_mode",
  string
>;

/** plan-0652 KTD7's initial values for the seven mask-geometry properties (to be pinned from Chromium in U11). */
const INITIAL: Geometry = {
  mask_size: "auto",
  mask_repeat: "repeat",
  mask_position: "0% 0%",
  mask_origin: "border-box",
  mask_clip: "border-box",
  mask_composite: "add",
  mask_mode: "match-source",
};

// The three gradients main.css:738-748 writes, in the forms Chromium serializes colors (`rgb(0, 0, 0)` for black,
// `rgba(0, 0, 0, 0)` for transparent), and as authored (keywords).
const START = "linear-gradient(to right, rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0))";
const MID = "linear-gradient(to right, rgba(0, 0, 0, 0), rgb(0, 0, 0) 28px, rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0))";
const END = "linear-gradient(to right, rgba(0, 0, 0, 0), rgb(0, 0, 0) 28px)";
const START_KW = "linear-gradient(to right, black calc(100% - 28px), transparent)";
const MID_KW = "linear-gradient(to right, transparent, black 28px, black calc(100% - 28px), transparent)";
const END_KW = "linear-gradient(to right, transparent, black 28px)";

function rule(value: Record<string, unknown>) {
  return resolved(
    controlStyleRule({ subjects: [{ semantic_id: "control", cardinality: one }], expected: { value, tolerance: 0 } as ClaimSpec["expected"] }),
  );
}

type Spec = {
  readonly mask_image?: string;
  readonly geometry?: Partial<Geometry> | "missing";
  readonly scroll_left_px?: number | "missing";
  readonly overflow_x_excess_px?: number | "missing";
};

/** One observed `control` element carrying the SIS-1819 facts (absent ones left out, as an older collector writes). */
function observed(spec: Spec): ReturnType<typeof snapshot> {
  const computed_style = spec.mask_image === undefined ? style() : style({ mask_image: spec.mask_image } as never);
  let el: Record<string, unknown> = { ...element({ computed_style }) };
  if (spec.geometry !== "missing") el.mask_geometry = { ...INITIAL, ...(spec.geometry ?? {}) };
  if (spec.scroll_left_px !== "missing") el.scroll_left_px = spec.scroll_left_px ?? 0;
  if (spec.overflow_x_excess_px === "missing") el = without(el, "overflow_x_excess_px");
  else el.overflow_x_excess_px = spec.overflow_x_excess_px ?? 0;
  return snapshot({ subjects: [subject("control", [el as unknown as ObservedElement])] });
}

const detailOf = (out: StyleOut) => (out.kind === OutcomeKind.Unavailable || out.kind === OutcomeKind.Invalid ? out.detail : "");
const reasonOf = (out: StyleOut) => (out.kind === OutcomeKind.Unavailable ? out.reason : undefined);
/** ADR-0094:D97's disposition: `unverified: capability-unsupported`, the detail quoting `quoted`. */
const refusal = (out: StyleOut, quoted: string) => ({ kind: out.kind, reason: reasonOf(out), quotes: detailOf(out).includes(quoted) });
const REFUSED = { kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported, quotes: true };
const notRecorded = { kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing };

// =============================================================================================
describe("mask_fade_edges / mask_fade_px — the three product gradients and `none` read as ADR-0094:D97 rules", () => {
  const FAITHFUL: readonly (readonly [string, string, string])[] = [
    ["start (serialized)", START, "right"],
    ["mid (serialized)", MID, "both"],
    ["end (serialized)", END, "left"],
    ["start (keywords)", START_KW, "right"],
    ["mid (keywords)", MID_KW, "both"],
    ["end (keywords)", END_KW, "left"],
    ["start (90deg)", "linear-gradient(90deg, rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0))", "right"],
  ];

  test("ADR-0094:D97 faithful: start, mid and end at initial geometry read right, both and left at 28 — each satisfied and reported", () => {
    for (const [name, mask_image, edges] of FAITHFUL) {
      const out = evaluateComputedStyle(rule({ mask_fade_edges: edges, mask_fade_px: 28 }), observed({ mask_image }));
      expect({ name, out }).toMatchObject({ name, out: { kind: OutcomeKind.Satisfied, observed: { mask_fade_edges: edges, mask_fade_px: 28 } } });
    }
  });

  test("ADR-0094:D97: `none` reads none and none", () => {
    expect(evaluateComputedStyle(rule({ mask_fade_edges: "none", mask_fade_px: "none" }), observed({ mask_image: "none" }))).toMatchObject({
      kind: OutcomeKind.Satisfied,
      observed: { mask_fade_edges: "none", mask_fade_px: "none" },
    });
  });

  test("ADR-0094:D97 violating: `none` fails a rule expecting a fade, and a fade fails a rule expecting `none`", () => {
    expect(evaluateComputedStyle(rule({ mask_fade_edges: "right" }), observed({ mask_image: "none" }))).toMatchObject({
      kind: OutcomeKind.Violated,
      observed: { mask_fade_edges: "none" },
    });
    expect(evaluateComputedStyle(rule({ mask_fade_edges: "none" }), observed({ mask_image: START }))).toMatchObject({
      kind: OutcomeKind.Violated,
      observed: { mask_fade_edges: "right" },
    });
    expect(evaluateComputedStyle(rule({ mask_fade_px: 28 }), observed({ mask_image: "none" }))).toMatchObject({
      kind: OutcomeKind.Violated,
      observed: { mask_fade_px: "none" },
    });
  });

  test("negative control (presence-only reader): the start gradient reads `right` and fails a rule expecting `left` or `both`", () => {
    for (const wrong of ["left", "both"]) {
      expect({ wrong, out: evaluateComputedStyle(rule({ mask_fade_edges: wrong }), observed({ mask_image: START })) }).toMatchObject({
        wrong,
        out: { kind: OutcomeKind.Violated, observed: { mask_fade_edges: "right" } },
      });
    }
    expect(evaluateComputedStyle(rule({ mask_fade_edges: "right" }), observed({ mask_image: END }))).toMatchObject({
      kind: OutcomeKind.Violated,
      observed: { mask_fade_edges: "left" },
    });
  });

  test("ADR-0094:D97 / DSB-9200:C40: a 16px fade reads 16 and fails `mask_fade_px = 28`; a 28px fade fails `mask_fade_px = 16`", () => {
    const sixteen = "linear-gradient(to right, rgb(0, 0, 0) calc(100% - 16px), rgba(0, 0, 0, 0))";
    expect(evaluateComputedStyle(rule({ mask_fade_edges: "right", mask_fade_px: 16 }), observed({ mask_image: sixteen })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(rule({ mask_fade_px: 28 }), observed({ mask_image: sixteen }))).toMatchObject({
      kind: OutcomeKind.Violated,
      observed: { mask_fade_px: 16 },
    });
    expect(evaluateComputedStyle(rule({ mask_fade_px: 16 }), observed({ mask_image: MID }))).toMatchObject({
      kind: OutcomeKind.Violated,
      observed: { mask_fade_px: 28 },
    });
  });
});

// =============================================================================================
describe("mask_fade_edges / mask_fade_px — every other value is capability-unsupported, quoting it (ADR-0094:D97)", () => {
  const REFUSED_VALUES: readonly (readonly [string, string])[] = [
    ["another direction (to left)", "linear-gradient(to left, rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0))"],
    ["another direction (to bottom)", "linear-gradient(to bottom, rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0))"],
    ["another direction (180deg)", "linear-gradient(180deg, rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0))"],
    ["no direction (defaults to bottom)", "linear-gradient(rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0))"],
    ["another kind (radial)", "radial-gradient(rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0))"],
    ["another kind (repeating-linear)", "repeating-linear-gradient(to right, rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0))"],
    ["an image", 'url("https://example.test/mask.png")'],
    ["several layers", `${START}, ${END}`],
    ["a partial alpha", "linear-gradient(to right, rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0.5))"],
    ["a partial-alpha opaque side", "linear-gradient(to right, rgba(0, 0, 0, 0.9) calc(100% - 28px), rgba(0, 0, 0, 0))"],
    ["a % stop", "linear-gradient(to right, rgb(0, 0, 0) 90%, rgba(0, 0, 0, 0))"],
    ["an em stop (left)", "linear-gradient(to right, rgba(0, 0, 0, 0), rgb(0, 0, 0) 2em)"],
    ["an em stop inside calc (right)", "linear-gradient(to right, rgb(0, 0, 0) calc(100% - 2em), rgba(0, 0, 0, 0))"],
    ["unequal edges", "linear-gradient(to right, rgba(0, 0, 0, 0), rgb(0, 0, 0) 16px, rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0))"],
    ["a transparent first stop with no opaque stop at <n>px", "linear-gradient(to right, rgba(0, 0, 0, 0), rgb(0, 0, 0))"],
    ["the empty string", ""],
  ];

  test("each refusal class is `unverified: capability-unsupported` on both fade keys, the detail quoting the recorded value — never a fade, never `none`", () => {
    for (const [name, raw] of REFUSED_VALUES) {
      const quoted = raw === "" ? '""' : raw;
      for (const value of [{ mask_fade_edges: "right", mask_fade_px: 28 }, { mask_fade_edges: "none" }, { mask_fade_px: 28 }]) {
        const out = evaluateComputedStyle(rule(value), observed({ mask_image: raw }));
        expect({ name, value, out: raw === "" ? { kind: out.kind, reason: reasonOf(out), quotes: /""|''/.test(detailOf(out)) } : refusal(out, quoted) }).toEqual({
          name,
          value,
          out: REFUSED,
        });
      }
    }
  });
});

// =============================================================================================
describe("mask geometry — a non-initial mask-geometry property makes both fade keys unsupported (ADR-0094:D97 as amended by ADR-0094:PA-30)", () => {
  const NON_INITIAL: readonly (readonly [keyof Geometry, string, string])[] = [
    ["mask_size", "mask-size", "1px 100%"],
    ["mask_repeat", "mask-repeat", "no-repeat"],
    ["mask_position", "mask-position", "100% 0%"],
    ["mask_origin", "mask-origin", "content-box"],
    ["mask_clip", "mask-clip", "padding-box"],
    ["mask_composite", "mask-composite", "subtract"],
    ["mask_mode", "mask-mode", "luminance"],
  ];
  const namesProperty = (out: StyleOut, field: string, css: string, value: string) => {
    const d = detailOf(out);
    return { kind: out.kind, reason: reasonOf(out), property: d.includes(css) || d.includes(field), value: d.includes(value) };
  };

  test("positive control: the matching start gradient at the seven initial values is judged (right, 28)", () => {
    expect(evaluateComputedStyle(rule({ mask_fade_edges: "right", mask_fade_px: 28 }), observed({ mask_image: START })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("each of the seven properties alone at a non-initial value, with the matching start gradient: both keys `capability-unsupported`, naming the property and its value — never pass", () => {
    for (const [field, css, value] of NON_INITIAL) {
      for (const expected of [{ mask_fade_edges: "right" }, { mask_fade_px: 28 }, { mask_fade_edges: "right", mask_fade_px: 28 }]) {
        const out = evaluateComputedStyle(rule(expected), observed({ mask_image: START, geometry: { [field]: value } }));
        expect({ css, expected, out: namesProperty(out, field, css, value) }).toEqual({
          css,
          expected,
          out: { kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported, property: true, value: true },
        });
      }
    }
  });

  test("the conversion audit's substitute (`mask-size: 1px 100%` + `mask-repeat: no-repeat`, matching gradient) is unsupported, naming a geometry property it changed", () => {
    const out = evaluateComputedStyle(
      rule({ mask_fade_edges: "right", mask_fade_px: 28 }),
      observed({ mask_image: START, geometry: { mask_size: "1px 100%", mask_repeat: "no-repeat" } }),
    );
    expect(out).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported });
    const d = detailOf(out);
    expect({ named: /mask-size|mask_size|mask-repeat|mask_repeat/.test(d), quoted: d.includes("1px 100%") || d.includes("no-repeat") }).toEqual({ named: true, quoted: true });
  });

  test("a missing `mask_geometry` record (an older snapshot) is subject-missing — never read as initial", () => {
    expect(evaluateComputedStyle(rule({ mask_fade_edges: "right", mask_fade_px: 28 }), observed({ mask_image: START, geometry: "missing" }))).toMatchObject(notRecorded);
    expect(evaluateComputedStyle(rule({ mask_fade_px: 28 }), observed({ mask_image: START, geometry: "missing" }))).toMatchObject(notRecorded);
  });

  test("a missing `mask_image` (style() as an older collector wrote it) is subject-missing on both keys", () => {
    expect(evaluateComputedStyle(rule({ mask_fade_edges: "none" }), observed({}))).toMatchObject(notRecorded);
    expect(evaluateComputedStyle(rule({ mask_fade_px: "none" }), observed({}))).toMatchObject(notRecorded);
  });
});

// =============================================================================================
describe("scroll_position_x — read from the browser's scroll offset (ADR-0094:D100)", () => {
  const EXCESS = 929;
  const POSITIONS: readonly (readonly [string, number, number, string])[] = [
    ["offset 0", 0, EXCESS, "start"],
    ["a negative offset (RTL)", -12, EXCESS, "start"],
    ["excess − 2", EXCESS - 2, EXCESS, "mid"],
    ["the measured first paint (560 of 929)", 560, EXCESS, "mid"],
    ["excess − 1 (the 1px end slack)", EXCESS - 1, EXCESS, "end"],
    ["excess", EXCESS, EXCESS, "end"],
    ["a surface that does not overflow (excess 0)", 0, 0, "start"],
  ];

  test("faithful: each offset reads its position, and the rule naming that position is satisfied with it reported", () => {
    for (const [name, scroll_left_px, overflow_x_excess_px, position] of POSITIONS) {
      const out = evaluateComputedStyle(rule({ scroll_position_x: position }), observed({ scroll_left_px, overflow_x_excess_px }));
      expect({ name, out }).toMatchObject({ name, out: { kind: OutcomeKind.Satisfied, observed: { scroll_position_x: position } } });
    }
  });

  test("violating: each offset fails a rule naming either other position, with the observed position reported", () => {
    for (const [name, scroll_left_px, overflow_x_excess_px, position] of POSITIONS) {
      for (const other of ["start", "mid", "end"].filter((p) => p !== position)) {
        const out = evaluateComputedStyle(rule({ scroll_position_x: other }), observed({ scroll_left_px, overflow_x_excess_px }));
        expect({ name, other, out }).toMatchObject({ name, other, out: { kind: OutcomeKind.Violated, observed: { scroll_position_x: position } } });
      }
    }
  });

  test("the position is the browser's offset, not the product's `data-design-scroll`: an element marked `mid` at offset 0 reads start", () => {
    const snap = observed({ scroll_left_px: 0, overflow_x_excess_px: EXCESS });
    const el = snap.subjects[0]!.elements[0]!;
    const marked = snapshot({ subjects: [subject("control", [{ ...el, attributes: { "data-design-scroll": "mid", "data-design-overflow": "true" } }])] });
    expect(evaluateComputedStyle(rule({ scroll_position_x: "mid" }), marked)).toMatchObject({ kind: OutcomeKind.Violated, observed: { scroll_position_x: "start" } });
  });

  test("a missing `scroll_left_px`, or a missing `overflow_x_excess_px`, is subject-missing", () => {
    expect(evaluateComputedStyle(rule({ scroll_position_x: "start" }), observed({ scroll_left_px: "missing", overflow_x_excess_px: EXCESS }))).toMatchObject(notRecorded);
    expect(evaluateComputedStyle(rule({ scroll_position_x: "start" }), observed({ scroll_left_px: 0, overflow_x_excess_px: "missing" }))).toMatchObject(notRecorded);
  });
});

// =============================================================================================
describe("one rule names the position with the fade (ADR-0094:D100 / DSB-9200:C56)", () => {
  const MID_RULE = { scroll_position_x: "mid", mask_fade_edges: "both", mask_fade_px: 28 };

  test("faithful: a surface at 560 of 929 carrying the mid gradient satisfies `mid` + `both` + 28 in one rule", () => {
    expect(evaluateComputedStyle(rule(MID_RULE), observed({ mask_image: MID, scroll_left_px: 560, overflow_x_excess_px: 929 }))).toMatchObject({
      kind: OutcomeKind.Satisfied,
      observed: { scroll_position_x: "mid", mask_fade_edges: "both", mask_fade_px: 28 },
    });
  });

  test("violating: `mid` + `both` fails on an element at offset 0 that carries the start gradient, naming the position it measured", () => {
    expect(evaluateComputedStyle(rule(MID_RULE), observed({ mask_image: START, scroll_left_px: 0, overflow_x_excess_px: 929 }))).toMatchObject({
      kind: OutcomeKind.Violated,
      observed: { scroll_position_x: "start", mask_fade_edges: "right" },
    });
  });

  test("violating: a first paint that moved to the start fails on the position by name even while the mid gradient still shows", () => {
    expect(evaluateComputedStyle(rule(MID_RULE), observed({ mask_image: MID, scroll_left_px: 0, overflow_x_excess_px: 929 }))).toMatchObject({
      kind: OutcomeKind.Violated,
      observed: { scroll_position_x: "start", mask_fade_edges: "both", mask_fade_px: 28 },
    });
  });

  test("DSB-9200:C45 faithful: a long raw line at its start with the start gradient satisfies `start` + `right` + 28", () => {
    expect(
      evaluateComputedStyle(rule({ scroll_position_x: "start", mask_fade_edges: "right", mask_fade_px: 28 }), observed({ mask_image: START, scroll_left_px: 0, overflow_x_excess_px: 300 })).kind,
    ).toBe(OutcomeKind.Satisfied);
  });
});
