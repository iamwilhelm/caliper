import { compileFixture } from "../test-binding";
// proves ADR-0094:D3 / SIS-1340:AC2 (computed style, not class strings) / R40 / R42 / AC9 / AC10 (oversized/faithful) / KTD12
// Plausible violators: comparing class strings; string-comparing "600" vs "bold"; a color parser that
// coerces `color-mix(...)` into some rgb; an operator that ignores a property missing from the
// observation; a `letter_spacing_em` role compared against a px string without the font-size conversion.
import { describe, expect, test } from "bun:test";
import { InstanceState, OperatorId, OperatorVersion, UnverifiedReason } from "../enums";
import { evaluate } from "../evaluate/evaluate";
import type { EvaluateInput } from "../evaluate/evaluate";
import type { ClaimSpec } from "../dvl/operands";
import type { ObservedElement } from "../schema/snapshot-schema";
import {
  atLeastOne,
  controlsBinding,
  controlsObligations,
  controlSnapshot,
  controlStyleRule,
  customMissing,
  customValue,
  SAMPLE_REV,
  element,
  MODULE_HEALTHY_ID,
  MODULE_MALFORMED_ID,
  MODULE_PAINT_ID,
  MODULE_UNSET_ID,
  moduleHealthyObligation,
  moduleHealthyRules,
  moduleOrdinaryObligation,
  modulePaintRules,
  moduleScriptBinding,
  programFor,
  moduleScriptObligations,
  moduleScriptSnapshot,
  moduleStyleRule,
  one,
  profileV1,
  recordedElement,
  resolved,
  snapshot,
  style,
  subject,
  userSelectRecord,
} from "../test-support";
import { evaluateComputedStyle } from "./computed-style";
import { OutcomeKind } from "./outcome";

function styleRule(value: Record<string, number | string | (number | string)[] | { min?: number; max?: number }>, tolerance = 0, cardinality = one) {
  return resolved(controlStyleRule({ subjects: [{ semantic_id: "control", cardinality }], expected: { value, tolerance } }));
}
function control(...styles: Partial<ReturnType<typeof style>>[]) {
  return snapshot({ subjects: [subject("control", styles.map((s) => element({ computed_style: style(s) })))] });
}

describe("computed-style — font size (oversized / faithful, AC10)", () => {
  test("a malformed bound is invalid on its own claim before comparison can coerce its value", () => {
    const inputs = { binding: controlsBinding(), obligations: controlsObligations(), profile: profileV1() };
    const compile = (bound: unknown) => {
      const result = compileFixture(`@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 ${SAMPLE_REV};
  profile: test-profile 1;
}
@state default {
  @rule height C5 [mobile] { control { height: >= 44px; } }
  @rule font-cap C5 [mobile] {
    @appearance control { value: {"font_size_px":${JSON.stringify(bound)}}; }
  }
}`, inputs);
      if (!result.ok) throw Error(result.error);
      return result.value;
    };
    const measured = control({ font_size: "12px" });
    const valid = compile({ max: 4 });
    expect(valid.problems).toEqual([]);
    expect(evaluateComputedStyle(valid.claims[1]!, measured).kind).toBe(OutcomeKind.Violated);
    for (const bound of [{ max: "4" }, { max: [4] }, { min: "3" }, { min: 2, max: { min: 4 } }, {}, { min: 8, max: 4 }]) {
      const program = compile(bound);
      expect(program.problems).toEqual([expect.objectContaining({ rule_id: "font-cap", kind: UnverifiedReason.ContractInvalid })]);
      expect(evaluateComputedStyle(program.claims[1]!, measured).kind).toBe(OutcomeKind.Invalid);
    }
  });

  test("font_size_px 12 vs observed `12px` is satisfied", () => {
    expect(evaluateComputedStyle(styleRule({ font_size_px: 12 }), control({ font_size: "12px" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("line_height_px reads the rendered computed line height", () => {
    expect(evaluateComputedStyle(styleRule({ line_height_px: 28 }), control({ line_height: "28px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ line_height_px: 28 }), control({ line_height: "20px" }))).toMatchObject({
      kind: OutcomeKind.Violated,
      observed: { line_height_px: 20 },
    });
  });

  test("`oversized` (16px) is violated for the intended reason: expected 12, observed 16", () => {
    expect(evaluateComputedStyle(styleRule({ font_size_px: 12 }), control({ font_size: "16px" }))).toMatchObject({
      kind: OutcomeKind.Violated,
      expected: { font_size_px: 12 },
      observed: { font_size_px: 16 },
    });
  });

  test("fractional sizes are compared as floats under the declared tolerance", () => {
    expect(evaluateComputedStyle(styleRule({ font_size_px: 12 }), control({ font_size: "12.4px" })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(styleRule({ font_size_px: 12 }, 0.5), control({ font_size: "12.4px" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("an empty font-size string is unavailable (incomplete observation), not zero", () => {
    expect(evaluateComputedStyle(styleRule({ font_size_px: 12 }), control({ font_size: "" })).kind).toBe(OutcomeKind.Unavailable);
  });
});

describe("computed-style — weight, transform, letter-spacing normalization", () => {
  test("font style, border paint, and shadow kind are read from computed values", () => {
    const observed = control({ font_style: "italic", border_top_width: "2px", border_top_style: "solid", border_top_color: "rgb(99, 72, 19)", border_left_width: "3px", border_left_color: "rgb(180, 83, 9)", box_shadow: "inset 0px 1px 2px rgba(99, 72, 19, 0.2)" });
    expect(evaluateComputedStyle(styleRule({ font_style: "italic", border_top_width_px: 2, border_top_style: "solid", border_top_color_srgb: "#634813", border_left_width_px: 3, border_left_color_srgb: "#b45309", box_shadow_kind: "inset" }), observed).kind).toBe(OutcomeKind.Satisfied);
  });

  test("an outer focus ring is distinct from the pressed inset shadow", () => {
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: "outer" }), control({ box_shadow: "rgb(156, 71, 8) 0px 0px 0px 2px" })).kind).toBe(OutcomeKind.Satisfied);
    // SIS-1322: the ring's width is the outer spread — a suppressed utility ring (`0 0 0 0px`) is 0, never a ring.
    expect(evaluateComputedStyle(styleRule({ box_shadow_outer_spread_px: 2 }), control({ box_shadow: "rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgb(156, 71, 8) 0px 0px 0px 2px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ box_shadow_outer_spread_px: 0 }), control({ box_shadow: "rgb(156, 71, 8) 0px 0px 0px 0px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ box_shadow_outer_spread_px: 0 }), control({ box_shadow: "none" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ box_shadow_outer_spread_px: 2 }), control({ box_shadow: "rgb(156, 71, 8) 0px 0px 0px 0px" })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(styleRule({ box_shadow_outer_spread_px: 0 }), control({ box_shadow: "rgba(99, 72, 19, 0.2) 0px 1px 2px 3px inset" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: "inset-and-outer" }), control({ box_shadow: "rgba(99, 72, 19, 0.2) 0px 1px 2px 0px inset, rgb(156, 71, 8) 0px 0px 0px 2px" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("row_gap_px compares the container's computed row gap", () => {
    expect(evaluateComputedStyle(styleRule({ row_gap_px: 24 }), control({ row_gap: "24px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ row_gap_px: 24 }), control({ row_gap: "16px" }))).toMatchObject({
      kind: OutcomeKind.Violated,
      observed: { row_gap_px: 16 },
    });
  });

  test("font_weight 600 vs `600` satisfied; vs `bold` (700) violated; 700 vs `bold` satisfied", () => {
    expect(evaluateComputedStyle(styleRule({ font_weight: 600 }), control({ font_weight: "600" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ font_weight: 600 }), control({ font_weight: "bold" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { font_weight: 700 } });
    expect(evaluateComputedStyle(styleRule({ font_weight: 700 }), control({ font_weight: "bold" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("font_family_first is case-insensitive on both sides: `Source Sans 3` matches `\"Source Sans 3\", system-ui` (SIS-1323)", () => {
    expect(evaluateComputedStyle(styleRule({ font_family_first: "Source Sans 3" }), control({ font_family: '"Source Sans 3", system-ui, sans-serif' })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ font_family_first: "Iowan Old Style" }), control({ font_family: "Iowan Old Style, Charter, serif" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ font_family_first: "Source Sans 3" }), control({ font_family: "system-ui, sans-serif" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { font_family_first: "system-ui" } });
  });

  test("text_transform uppercase matches exactly", () => {
    expect(evaluateComputedStyle(styleRule({ text_transform: "uppercase" }), control({ text_transform: "uppercase" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ text_transform: "uppercase" }), control({ text_transform: "none" })).kind).toBe(OutcomeKind.Violated);
  });

  test("letter_spacing_em 0.04 is compared after converting the observed px by the observed font size, and the conversion is recorded", () => {
    const ok = evaluateComputedStyle(styleRule({ letter_spacing_em: 0.04 }), control({ font_size: "12px", letter_spacing: "0.48px" }));
    expect(ok.kind).toBe(OutcomeKind.Satisfied);
    const wide = evaluateComputedStyle(styleRule({ letter_spacing_em: 0.04 }), control({ font_size: "12px", letter_spacing: "1.44px" }));
    expect(wide).toMatchObject({ kind: OutcomeKind.Violated, expected: { letter_spacing_em: 0.04 }, observed: { letter_spacing_em: 0.12 } });
  });

  test("letter_spacing `normal` is 0em", () => {
    expect(evaluateComputedStyle(styleRule({ letter_spacing_em: 0 }), control({ letter_spacing: "normal" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("a composite role checks every property; one mismatch is a violation naming that property", () => {
    const overline = { font_size_px: 12, font_weight: 600, text_transform: "uppercase", letter_spacing_em: 0.04 };
    const good = control({ font_size: "12px", font_weight: "600", text_transform: "uppercase", letter_spacing: "0.48px" });
    expect(evaluateComputedStyle(styleRule(overline), good).kind).toBe(OutcomeKind.Satisfied);
    const wrongWeight = control({ font_size: "12px", font_weight: "400", text_transform: "uppercase", letter_spacing: "0.48px" });
    const out = evaluateComputedStyle(styleRule(overline), wrongWeight);
    expect(out).toMatchObject({ kind: OutcomeKind.Violated, observed: { font_weight: 400 } });
  });
});

describe("computed-style — colors (KTD12)", () => {
  test("#402900 vs `rgb(64, 41, 0)` is satisfied; vs ink-muted rgb is violated", () => {
    expect(evaluateComputedStyle(styleRule({ color_srgb: "#402900" }), control({ color: "rgb(64, 41, 0)" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ color_srgb: "#402900" }), control({ color: "rgb(152, 123, 73)" }))).toMatchObject({
      kind: OutcomeKind.Violated,
      observed: { color_srgb: "#987b49" },
    });
  });

  test("rgba with alpha 1 equals the hex; alpha < 1 is a violation, not rounded away", () => {
    expect(evaluateComputedStyle(styleRule({ color_srgb: "#402900" }), control({ color: "rgba(64, 41, 0, 1)" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ color_srgb: "#402900" }), control({ color: "rgba(64, 41, 0, 0.5)" })).kind).toBe(OutcomeKind.Violated);
  });

  test("a color-mix() / oklch() observation is unavailable: capability-unsupported — never coerced", () => {
    for (const color of ["color-mix(in srgb, rgb(64,41,0) 50%, white)", "oklch(0.3 0.05 80)", "currentcolor"]) {
      expect(evaluateComputedStyle(styleRule({ color_srgb: "#402900" }), control({ color }))).toMatchObject({
        kind: OutcomeKind.Unavailable,
        reason: UnverifiedReason.CapabilityUnsupported,
      });
    }
  });

  test("an uppercase hex in the contract still compares equal (normalized), lowercase is the canonical observed form", () => {
    expect(evaluateComputedStyle(styleRule({ color_srgb: "#402900" }), control({ color: "rgb(64, 41, 0)" })).kind).toBe(OutcomeKind.Satisfied);
    const out = evaluateComputedStyle(styleRule({ color_srgb: "#FFFFFF" }), control({ color: "rgb(255, 255, 255)" }));
    expect(out).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { color_srgb: "#ffffff" } });
  });
});

describe("computed-style — allowed sets, unknown properties, cardinality", () => {
  test("an allowed set is satisfied by any member and violated by a non-member", () => {
    expect(evaluateComputedStyle(styleRule({ display: ["flex", "grid"] }), control({ display: "grid" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ display: ["flex", "grid"] }), control({ display: "block" })).kind).toBe(OutcomeKind.Violated);
  });

  test("font-family allowed sets compare case-insensitively", () => {
    const out = evaluateComputedStyle(
      styleRule({ font_family_first: ["Iowan Old Style", "Charter", "Georgia"] }),
      control({ font_family: '"Iowan Old Style", Georgia, serif' }),
    );
    expect(out).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { font_family_first: "iowan old style" } });
  });

  test("an expected property outside the supported normalized set is contract-invalid", () => {
    expect(evaluateComputedStyle(styleRule({ min_height_px: 44 }), control({})).kind).toBe(OutcomeKind.Invalid);
    expect(evaluateComputedStyle(styleRule({ class_name: "btn-lg" }), control({})).kind).toBe(OutcomeKind.Invalid);
  });

  test("an empty expected object is contract-invalid, not vacuously satisfied", () => {
    expect(evaluateComputedStyle(styleRule({}), control({})).kind).toBe(OutcomeKind.Invalid);
  });

  test("cardinality: zero matches → subject-missing; two matches on One → subject-ambiguous; AtLeastOne needs every element to match", () => {
    expect(evaluateComputedStyle(styleRule({ font_size_px: 12 }), control())).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing });
    expect(evaluateComputedStyle(styleRule({ font_size_px: 12 }), control({}, {}))).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectAmbiguous });
    expect(evaluateComputedStyle(styleRule({ font_size_px: 12 }, 0, atLeastOne), control({}, {})).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ font_size_px: 12 }, 0, atLeastOne), control({}, { font_size: "16px" })).kind).toBe(OutcomeKind.Violated);
  });
});

// proves SIS-1318 / ADR-0092:D7 — the box vocabulary DSB-9200's control and selection clauses are
// stated in (border, outline, radius, shadow, opacity, line-height, font-style). Plausible violators:
// a border rule that reads `border` shorthand text; a shadow check that string-matches the token's
// px geometry; an outline "3px" that passes with `outline-style: none`; `line-height: normal` read as 0.
describe("computed-style — font_family_first is case-insensitive (CSS Fonts §2.1)", () => {
  test("a mixed-case family observed against a mixed-case expectation is satisfied", () => {
    expect(evaluateComputedStyle(styleRule({ font_family_first: "Iowan Old Style" }), control({ font_family: '"Iowan Old Style", Charter, serif' })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ font_family_first: "Iowan Old Style" }), control({ font_family: "Georgia, serif" })).kind).toBe(OutcomeKind.Violated);
  });
});

describe("computed-style — box vocabulary (border / outline / radius / shadow / opacity)", () => {
  test("border_top_width_px + border_top_color_srgb: a 2px honey-400 border is satisfied; a 1px hairline is violated on width", () => {
    const ok = control({ border_top_width: "2px", border_top_color: "rgb(182, 154, 107)" });
    expect(evaluateComputedStyle(styleRule({ border_top_width_px: 2, border_top_color_srgb: "#b69a6b" }), ok).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ border_top_width_px: 2 }), control({ border_top_width: "1px" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { border_top_width_px: 1 } });
  });

  test("`transparent` as an expectation matches the browser's rgba(0, 0, 0, 0) and nothing opaque", () => {
    expect(evaluateComputedStyle(styleRule({ background_color_srgb: "transparent" }), control({ background_color: "rgba(0, 0, 0, 0)" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ background_color_srgb: "transparent" }), control({ background_color: "rgb(153, 191, 126)" })).kind).toBe(OutcomeKind.Violated);
  });

  test("border_bottom_width_px reads the bottom side, so a top-only divider line is not a box", () => {
    expect(evaluateComputedStyle(styleRule({ border_top_width_px: 1, border_bottom_width_px: 1 }), control({ border_top_width: "1px", border_bottom_width: "1px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ border_top_width_px: 1, border_bottom_width_px: 1 }), control({ border_top_width: "1px", border_bottom_width: "0px" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { border_bottom_width_px: 0 } });
  });

  test("border_left_width_px / border_right_width_px complete the four sides — a side-only frame is not borderless", () => {
    const none = { border_top_width_px: 0, border_bottom_width_px: 0, border_left_width_px: 0, border_right_width_px: 0 };
    expect(evaluateComputedStyle(styleRule(none), control({})).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule(none), control({ border_left_width: "1px" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { border_left_width_px: 1 } });
  });

  test("a border color the collector cannot normalize (color-mix) is unavailable, never coerced", () => {
    expect(evaluateComputedStyle(styleRule({ border_top_color_srgb: "#b69a6b" }), control({ border_top_color: "color-mix(in oklab, red, blue)" }))).toMatchObject({
      kind: OutcomeKind.Unavailable,
      reason: UnverifiedReason.CapabilityUnsupported,
    });
  });

  test("border_radius_px reads the top-left radius (the largest recorded corner); a percentage radius is a pill, never within a tag radius", () => {
    expect(evaluateComputedStyle(styleRule({ border_radius_px: 4 }), control({ border_top_left_radius: "4px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ border_radius_px: 4 }), control({ border_top_left_radius: "9999px" })).kind).toBe(OutcomeKind.Violated);
    // SIS-1319 landing: one `border_radius_px` for both leaves — a `%` corner is Infinity (violated), not unavailable.
    expect(evaluateComputedStyle(styleRule({ border_radius_px: 4 }), control({ border_top_left_radius: "50%" })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(styleRule({ border_radius_px: 4 }), control({ border_top_left_radius: "", border_radius: "" })).kind).toBe(OutcomeKind.Unavailable);
  });

  test("outline: width, style and color are three independent properties — a 3px width with style `none` fails the style key", () => {
    const rule = styleRule({ outline_width_px: 3, outline_style: "solid", outline_color_srgb: "#402900" });
    expect(evaluateComputedStyle(rule, control({ outline_width: "3px", outline_style: "solid", outline_color: "rgb(64, 41, 0)" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(rule, control({ outline_width: "3px", outline_style: "none", outline_color: "rgb(64, 41, 0)" }))).toMatchObject({
      kind: OutcomeKind.Violated,
      observed: { outline_style: "none" },
    });
  });

  test("position normalizes to the lowercased keyword; a static header fails a sticky expectation (SIS-1318 C31)", () => {
    expect(evaluateComputedStyle(styleRule({ position: "sticky" }), control({ position: "sticky" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ position: "sticky" }), control({ position: "static" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { position: "static" } });
  });

  test("a shadow layer in a colour the normalizer cannot read is unavailable, never painting or none (cross-model round 7)", () => {
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: "inset" }), control({ box_shadow: "oklch(0.5 0.1 30 / 0) 0px 0px 0px 0px inset" })).kind).toBe(OutcomeKind.Unavailable);
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: "none" }), control({ box_shadow: "oklch(0.5 0.1 30 / 0) 0px 0px 0px 0px inset" })).kind).toBe(OutcomeKind.Unavailable);
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: "outer" }), control({ box_shadow: "color(display-p3 1 0 0) 0px 0px 0px 2px" })).kind).toBe(OutcomeKind.Unavailable);
  });

  test("box_shadow_kind normalizes to its inset/outer composition, never its geometry", () => {
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: "inset" }), control({ box_shadow: "rgba(99, 72, 19, 0.2) 0px 1px 2px 0px inset" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: "inset" }), control({ box_shadow: "rgba(0, 0, 0, 0.2) 0px 1px 2px 0px" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { box_shadow_kind: "outer" } });
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: "none" }), control({ box_shadow: "none" })).kind).toBe(OutcomeKind.Satisfied);
    // Two layers, one inset (the firing rule's bar + the pressed shadow) — mixed, and the comma inside rgba() does not split a layer.
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: "inset-and-outer" }), control({ box_shadow: "rgb(100, 142, 82) 4px 0px 0px 0px inset, rgba(99, 72, 19, 0.2) 0px 1px 2px 0px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: ["inset", "inset-and-outer"] }), control({ box_shadow: "rgb(100, 142, 82) 4px 0px 0px 0px inset" })).kind).toBe(OutcomeKind.Satisfied);
    // Tailwind's composed value: four transparent zero layers around the one real inset shadow are not layers.
    const tailwind = "rgba(0, 0, 0, 0) 0px 0px 0px 0px inset, rgba(0, 0, 0, 0) 0px 0px 0px 0px inset, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(99, 72, 19, 0.2) 0px 1px 2px 0px inset";
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: "inset" }), control({ box_shadow: tailwind }))).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { box_shadow_kind: "inset" } });
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: "none" }), control({ box_shadow: "rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("a numeric property may be bounded instead of pinned: outline_width_px ≥ 1 is 'a visible outline' with no invented width", () => {
    expect(evaluateComputedStyle(styleRule({ outline_width_px: { min: 1 } }), control({ outline_width: "3px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ outline_width_px: { min: 1 } }), control({ outline_width: "0px" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { outline_width_px: 0 } });
    expect(evaluateComputedStyle(styleRule({ opacity: { min: 0.5, max: 0.6 } }), control({ opacity: "0.55" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ outline_style: { min: 1 } }), control({ outline_style: "solid" })).kind).toBe(OutcomeKind.Invalid);
  });

  test("a zero-alpha shadow layer paints nothing whatever its geometry, and a zero-geometry layer whatever its color", () => {
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: "none" }), control({ box_shadow: "rgba(0, 0, 0, 0) 0px 1px 2px 0px inset" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: "inset" }), control({ box_shadow: "rgba(0, 0, 0, 0) 0px 1px 2px 0px inset" })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: "none" }), control({ box_shadow: "rgba(99, 72, 19, 0) 0px 1px 2px 0px inset, rgb(0, 0, 0) 0px 0px 0px 0px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ box_shadow_kind: "inset" }), control({ box_shadow: "rgba(99, 72, 19, 0.2) 0px 1px 2px 0px inset" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("line_height_px reads a px line-height; `normal` is unavailable, not 0", () => {
    expect(evaluateComputedStyle(styleRule({ line_height_px: 28 }), control({ line_height: "28px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ line_height_px: 28 }), control({ line_height: "normal" })).kind).toBe(OutcomeKind.Unavailable);
  });

  test("opacity is numeric under tolerance; font_style is a lowercase keyword", () => {
    expect(evaluateComputedStyle(styleRule({ opacity: 0.55 }, 0.01), control({ opacity: "0.55" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ opacity: 1 }), control({ opacity: "0.55" })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(styleRule({ font_style: "italic" }), control({ font_style: "Italic" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ font_style: "italic" }), control({ font_style: "normal" })).kind).toBe(OutcomeKind.Violated);
  });
});

// SIS-1319 / ADR-0092:D7 — the box and decoration set that turns DSB-9200's "2px border at the role
// token", "squared (tag radius)", "inset shadow when pressed", "no boxes", "strikethrough" and the rust
// focus ring into single assertions. Plausible violators: a one-sided border read as "2px"; a pill's
// `50%` radius parsed as a small number; a fill-only pressed state passing an inset-shadow check; a
// Tailwind ring (a multi-shadow list with zero-extent placeholders) read as "no shadow".
describe("computed-style — border width / color / radius", () => {
  test("border_width_px is the MINIMUM of the four sides: a uniform 2px border passes, a one-sided 2px rule reads 0", () => {
    expect(evaluateComputedStyle(styleRule({ border_width_px: 2 }), control({ border_width: "2px 2px 2px 2px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ border_width_px: 2 }), control({ border_width: "2px 0px 0px 0px" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { border_width_px: 0 } });
    expect(evaluateComputedStyle(styleRule({ border_width_px: 0 }), control({ border_width: "0px 0px 0px 0px" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("border_width_max_px is the MAXIMUM side (\"no border\" = max 0; a one-sided rule is still a rule) and border_radius_min_px the smallest corner (uniform radius = min and max equal)", () => {
    expect(evaluateComputedStyle(styleRule({ border_width_max_px: 0 }), control({ border_width: "0px 0px 0px 0px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ border_width_max_px: 0 }), control({ border_width: "2px 0px 0px 0px" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { border_width_max_px: 2 } });
    expect(evaluateComputedStyle(styleRule({ border_width_px: 2, border_width_max_px: 2 }), control({ border_width: "2px 2px 2px 2px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ border_radius_min_px: 12, border_radius_px: 12 }), control({ border_radius: "12px 12px 12px 12px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ border_radius_min_px: 12 }), control({ border_radius: "12px 12px 0px 12px" })).kind).toBe(OutcomeKind.Violated);
  });

  test("border_left_style reads the computed keyword (a dashed lifeline)", () => {
    expect(evaluateComputedStyle(styleRule({ border_left_style: "dashed" }), control({ border_left_style: "dashed" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ border_left_style: "dashed" }), control({ border_left_style: "solid" })).kind).toBe(OutcomeKind.Violated);
  });

  test("border_left_width_px reads the left side alone (a caption note's 3px left rule)", () => {
    // The left width is read from `border-left-width` itself (the SIS-1322 collector), not derived from the four-side list.
    expect(evaluateComputedStyle(styleRule({ border_left_width_px: 3 }), control({ border_left_width: "3px", border_width: "0px 0px 0px 3px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ border_left_width_px: 3 }), control({ border_left_width: "0px", border_width: "3px 0px 0px 0px" })).kind).toBe(OutcomeKind.Violated);
  });

  test("border colors normalize to lowercase hex like every other color; a snapshot without them is unavailable, never zero", () => {
    const sides = (color: string) => ({ border_top_color: color, border_right_color: color, border_bottom_color: color, border_left_color: color });
    expect(evaluateComputedStyle(styleRule({ border_color_srgb: "#b69a6b" }), control(sides("rgb(182, 154, 107)"))).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ border_color_srgb: "#b69a6b" }), control(sides("rgb(226, 202, 163)")))).toMatchObject({ kind: OutcomeKind.Violated, observed: { border_color_srgb: "#e2caa3" } });
    expect(evaluateComputedStyle(styleRule({ border_left_color_srgb: "#9c4708" }), control({ border_left_color: "rgb(156, 71, 8)" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ border_color_srgb: "#b69a6b" }), control({ border_bottom_color: undefined })).kind).toBe(OutcomeKind.Unavailable);
  });

  test("border_radius_px is the MAXIMUM corner: a tag radius passes, a pill (9999px or 50%) is violated", () => {
    expect(evaluateComputedStyle(styleRule({ border_radius_px: 4 }), control({ border_radius: "4px 4px 4px 4px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ border_radius_px: 4 }), control({ border_radius: "9999px 9999px 9999px 9999px" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { border_radius_px: 9999 } });
    expect(evaluateComputedStyle(styleRule({ border_radius_px: 4 }), control({ border_radius: "50% 50% 50% 50%" })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(styleRule({ border_radius_px: 4 }), control({ border_radius: "4px 4px 12px 4px" })).kind).toBe(OutcomeKind.Violated);
  });
});

describe("computed-style — box-shadow: inset bundle and the outer ring", () => {
  const tailwindRing = "rgb(255, 255, 255) 0px 0px 0px 0px, rgb(156, 71, 8) 0px 0px 0px 2px, rgba(0, 0, 0, 0) 0px 0px 0px 0px";
  test("box_shadow_inset is present only for an inset shadow that paints; `none` and an outer ring are absent", () => {
    expect(evaluateComputedStyle(styleRule({ box_shadow_inset: "present" }), control({ box_shadow: "rgba(64, 41, 0, 0.18) 0px 1px 2px 0px inset" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ box_shadow_inset: "absent" }), control({ box_shadow: "none" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ box_shadow_inset: "absent" }), control({ box_shadow: tailwindRing })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ box_shadow_inset: "present" }), control({ box_shadow: "none" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { box_shadow_inset: "absent" } });
  });

  test("box_shadow_outer is present for any painting non-inset shadow (an offset drop shadow encloses like a border), absent for none or inset-only", () => {
    expect(evaluateComputedStyle(styleRule({ box_shadow_outer: "present" }), control({ box_shadow: "rgba(0, 0, 0, 0.2) 0px 2px 6px 0px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ box_shadow_outer: "absent" }), control({ box_shadow: "rgba(64, 41, 0, 0.18) 0px 1px 2px 0px inset" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ box_shadow_outer: "absent" }), control({ box_shadow: "none" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ box_shadow_outer: "absent" }), control({ box_shadow: tailwindRing }))).toMatchObject({ kind: OutcomeKind.Violated });
    expect(evaluateComputedStyle(styleRule({ overflow_x: ["auto", "scroll"] }), control({ overflow_x: "auto" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ overflow_x: ["auto", "scroll"] }), control({ overflow_x: "hidden" })).kind).toBe(OutcomeKind.Violated);
  });

  test("ring_spread_px / ring_color_srgb read the outer zero-offset shadow out of a Tailwind ring list; no ring reads 0 / none", () => {
    expect(evaluateComputedStyle(styleRule({ ring_spread_px: 2, ring_color_srgb: "#9c4708" }), control({ box_shadow: tailwindRing })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ ring_spread_px: 2 }), control({ box_shadow: "none" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { ring_spread_px: 0 } });
    expect(evaluateComputedStyle(styleRule({ ring_color_srgb: "none" }), control({ box_shadow: "rgba(64, 41, 0, 0.18) 0px 1px 2px 0px inset" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ ring_spread_px: 2 }), control({ box_shadow: "" })).kind).toBe(OutcomeKind.Unavailable);
  });
});

describe("computed-style — font family first name", () => {
  test("a quoted mixed-case first family matches its role case-insensitively (a capitalized serif name is not a violation)", () => {
    expect(evaluateComputedStyle(styleRule({ font_family_first: "Iowan Old Style" }), control({ font_family: '"Iowan Old Style", Charter, serif' })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ font_family_first: "ui-monospace" }), control({ font_family: "ui-monospace, Menlo" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ font_family_first: "ui-monospace" }), control({ font_family: "system-ui, sans-serif" })).kind).toBe(OutcomeKind.Violated);
  });
});

describe("computed-style — text decoration, font style, line height", () => {
  test("text_decoration_line matches the computed keyword (strikethrough = line-through)", () => {
    expect(evaluateComputedStyle(styleRule({ text_decoration_line: "line-through" }), control({ text_decoration_line: "line-through" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ text_decoration_line: "line-through" }), control({ text_decoration_line: "none" })).kind).toBe(OutcomeKind.Violated);
  });

  test("font_style and line_height_px normalize like their siblings", () => {
    expect(evaluateComputedStyle(styleRule({ font_style: "italic" }), control({ font_style: "italic" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ font_style: "italic" }), control({ font_style: "normal" })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(styleRule({ line_height_px: 28 }), control({ line_height: "28px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleRule({ line_height_px: 28 }), control({ line_height: "normal" })).kind).toBe(OutcomeKind.Unavailable);
  });
});

// =============================================================================================
// SIS-1769 — SVG paint, stroke and custom-property keys inside computed-style@1 (ADR-0094:PA-3, D15–D19)
// proves ADR-0094:D20 (PA-4: the alpha suffix is the color keys' slash form) / ADR-0094:D15 (five new keys; a snapshot without the raw strings is `subject-missing`; existing keys
//        unchanged) / ADR-0094:D16 (the four paint and stroke normalizers) / ADR-0094:D17 (custom_property:
//        inputs, normalization, colors, invalid input) / ADR-0094:D18 (missing fails as missing; an unread name
//        is subject-missing) / ADR-0094:D19 (a faithful and a violating value per key; the paint-server control)
//        ADR-0094:D3 (no new operator id or version) / ADR-0094:D5 (typed terminal results)
//        DSB-9200:C38 / C39 / C49 (the per-mark paint census and the --pele-* variable values are written in these
//        keys) / ADR-0095:D43 (an unset variable fails) / plan-0624 U5 / U6 / KTD6 / KTD7 / KTD8 / KTD10
// Raw inputs are the strings real Chromium serializes (probed 2026-11-14, Chromium 145): `url("#g") rgb(…)` for
// a paint server with a fallback, `4px, 2px` for a dash list, `10%` for a percentage stroke width, and a custom
// property's computed value trimmed at its ends with inner whitespace kept (`Foo    Bar`).
// Plausible violators: a paint server normalized to its fallback color; `10%` read as 10 px; an all-zero dash
// list read as `dashed`; an unrecorded raw string read as `none` or 0; a missing custom property stored as ""
// and compared (observed "" instead of missing), or made unverified; an unread name made `fail`; a later
// element's value overwriting an earlier element's missing read.

function paintRule(value: Record<string, unknown>, cardinality = one) {
  return resolved(controlStyleRule({ subjects: [{ semantic_id: "control", cardinality }], expected: { value, tolerance: 0 } as ClaimSpec["expected"] }));
}
const paint = (raw: Record<string, string>) => snapshot({ subjects: [subject("control", [element({ computed_style: style(raw as never) })])] });
const unsupported = { kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported };
const notRecorded = { kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing };

describe("computed-style — fill_srgb and stroke_srgb (ADR-0094:D16 / D19)", () => {
  test("faithful: an opaque rgb() becomes the lowercase hex the color keys use; violating: a different color is violated with the observed hex", () => {
    expect(evaluateComputedStyle(paintRule({ fill_srgb: "#356233" }), paint({ fill: "rgb(53, 98, 51)" }))).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { fill_srgb: "#356233" } });
    expect(evaluateComputedStyle(paintRule({ fill_srgb: "#634813" }), paint({ fill: "rgb(53, 98, 51)" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { fill_srgb: "#356233" } });
    expect(evaluateComputedStyle(paintRule({ stroke_srgb: "#402900" }), paint({ stroke: "rgb(64, 41, 0)" }))).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { stroke_srgb: "#402900" } });
    expect(evaluateComputedStyle(paintRule({ stroke_srgb: "#402900" }), paint({ stroke: "rgb(152, 123, 73)" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { stroke_srgb: "#987b49" } });
  });

  test("an expected hex and an expected rgb() compare equal (both sides normalize as colors)", () => {
    expect(evaluateComputedStyle(paintRule({ fill_srgb: "rgb(53, 98, 51)" }), paint({ fill: "rgb(53, 98, 51)" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ stroke_srgb: "#402900" }), paint({ stroke: "rgba(64, 41, 0, 1)" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("ADR-0094:D20 control: a translucent color keeps its alpha in the color keys' slash form — it matches an rgba() expectation with the same alpha and is never rounded away to the opaque color", () => {
    // NOTE an eight-digit hex expectation is not converted (D20: it compares as the color keys compare it today),
    // so a translucent paint expectation is written as rgba() or in the slash form.
    expect(evaluateComputedStyle(paintRule({ fill_srgb: "rgba(53, 98, 51, 0.2)" }), paint({ fill: "rgba(53, 98, 51, 0.2)" }))).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { fill_srgb: "#356233/0.2" } });
    expect(evaluateComputedStyle(paintRule({ fill_srgb: "#356233/0.2" }), paint({ fill: "rgba(53, 98, 51, 0.2)" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ fill_srgb: "#356233" }), paint({ fill: "rgba(53, 98, 51, 0.2)" })).kind).toBe(OutcomeKind.Violated);
  });

  test("`none` stays `none`: it satisfies `none` and violates a color (and a color violates `none`)", () => {
    expect(evaluateComputedStyle(paintRule({ fill_srgb: "none" }), paint({ fill: "none" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ fill_srgb: "#356233" }), paint({ fill: "none" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { fill_srgb: "none" } });
    expect(evaluateComputedStyle(paintRule({ stroke_srgb: "none" }), paint({ stroke: "rgb(64, 41, 0)" })).kind).toBe(OutcomeKind.Violated);
  });

  test("D19 control: a url() paint server WITH a fallback is capability-unsupported, never its fallback color — while the same fallback as a plain fill passes", () => {
    expect(evaluateComputedStyle(paintRule({ fill_srgb: "#356233" }), paint({ fill: "rgb(53, 98, 51)" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ fill_srgb: "#356233" }), paint({ fill: 'url("#dv-gradient") rgb(53, 98, 51)' }))).toMatchObject(unsupported);
    expect(evaluateComputedStyle(paintRule({ fill_srgb: "none" }), paint({ fill: 'url("#dv-gradient") rgb(53, 98, 51)' }))).toMatchObject(unsupported);
  });

  test("a paint server with no fallback, or with an absolute URL, is capability-unsupported on both keys", () => {
    expect(evaluateComputedStyle(paintRule({ fill_srgb: "#356233" }), paint({ fill: 'url("#dv-gradient")' }))).toMatchObject(unsupported);
    expect(evaluateComputedStyle(paintRule({ stroke_srgb: "#402900" }), paint({ stroke: 'url("http://127.0.0.1:4321/?case=x#dv-gradient") none' }))).toMatchObject(unsupported);
  });

  test("context-fill and context-stroke are capability-unsupported (the paint is another element's)", () => {
    expect(evaluateComputedStyle(paintRule({ fill_srgb: "#356233" }), paint({ fill: "context-fill" }))).toMatchObject(unsupported);
    expect(evaluateComputedStyle(paintRule({ stroke_srgb: "#402900" }), paint({ stroke: "context-stroke" }))).toMatchObject(unsupported);
    expect(evaluateComputedStyle(paintRule({ fill_srgb: "none" }), paint({ fill: "context-stroke" }))).toMatchObject(unsupported);
  });

  test("a color the normalizer cannot read (oklch(), color()) is capability-unsupported, never coerced", () => {
    for (const fill of ["oklch(0.5 0.1 30)", "color(display-p3 1 0 0)"]) expect(evaluateComputedStyle(paintRule({ fill_srgb: "#356233" }), paint({ fill }))).toMatchObject(unsupported);
  });

  test("D15: a snapshot recorded without the raw fill / stroke is `subject-missing` (not recorded), never `none`", () => {
    expect(evaluateComputedStyle(paintRule({ fill_srgb: "none" }), paint({}))).toMatchObject(notRecorded);
    expect(evaluateComputedStyle(paintRule({ stroke_srgb: "none" }), paint({}))).toMatchObject(notRecorded);
  });
});

describe("computed-style — stroke_width_px (ADR-0094:D16 / D19)", () => {
  test("faithful: a px length becomes its number (fractions kept); violating: another width is violated with the observed number", () => {
    expect(evaluateComputedStyle(paintRule({ stroke_width_px: 2 }), paint({ stroke_width: "2px" }))).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { stroke_width_px: 2 } });
    expect(evaluateComputedStyle(paintRule({ stroke_width_px: 1.5 }), paint({ stroke_width: "1.5px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ stroke_width_px: 2 }), paint({ stroke_width: "1px" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { stroke_width_px: 1 } });
  });

  test("a percentage is capability-unsupported — `10%` is never read as 10 px", () => {
    expect(evaluateComputedStyle(paintRule({ stroke_width_px: 10 }), paint({ stroke_width: "10%" }))).toMatchObject(unsupported);
  });

  test("any other value (a unitless number, a keyword) is capability-unsupported", () => {
    for (const stroke_width of ["2", "thin"]) expect(evaluateComputedStyle(paintRule({ stroke_width_px: 2 }), paint({ stroke_width }))).toMatchObject(unsupported);
  });

  test("a numeric bound applies as for the other px keys", () => {
    expect(evaluateComputedStyle(paintRule({ stroke_width_px: { min: 1 } }), paint({ stroke_width: "2px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ stroke_width_px: { min: 1 } }), paint({ stroke_width: "0.5px" })).kind).toBe(OutcomeKind.Violated);
  });

  test("D15: no raw stroke-width recorded → `subject-missing`, never 0", () => {
    expect(evaluateComputedStyle(paintRule({ stroke_width_px: 0 }), paint({}))).toMatchObject(notRecorded);
  });
});

describe("computed-style — stroke_dasharray_kind (ADR-0094:D16 / D19)", () => {
  test("faithful: `none` is none and a positive list of lengths is dashed (Chromium's `4px, 2px` and the space form)", () => {
    expect(evaluateComputedStyle(paintRule({ stroke_dasharray_kind: "none" }), paint({ stroke_dasharray: "none" })).kind).toBe(OutcomeKind.Satisfied);
    for (const stroke_dasharray of ["4px, 2px", "4px 2px", "0px, 2px"]) {
      expect({ stroke_dasharray, out: evaluateComputedStyle(paintRule({ stroke_dasharray_kind: "dashed" }), paint({ stroke_dasharray })).kind }).toEqual({ stroke_dasharray, out: OutcomeKind.Satisfied });
    }
  });

  test("percentages, numbers and mixed lists with a positive sum are dashed", () => {
    for (const stroke_dasharray of ["10%, 5%", "4, 2", "4px, 10%"]) {
      expect({ stroke_dasharray, out: evaluateComputedStyle(paintRule({ stroke_dasharray_kind: "dashed" }), paint({ stroke_dasharray })).kind }).toEqual({ stroke_dasharray, out: OutcomeKind.Satisfied });
    }
  });

  test("violating: a list whose values sum to zero is `none`, never dashed (expected dashed vs `0px, 0px` is violated with observed none)", () => {
    expect(evaluateComputedStyle(paintRule({ stroke_dasharray_kind: "dashed" }), paint({ stroke_dasharray: "0px, 0px" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { stroke_dasharray_kind: "none" } });
    expect(evaluateComputedStyle(paintRule({ stroke_dasharray_kind: "none" }), paint({ stroke_dasharray: "0px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ stroke_dasharray_kind: "none" }), paint({ stroke_dasharray: "4px, 2px" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { stroke_dasharray_kind: "dashed" } });
  });

  test("a list the normalizer cannot read (a negative value, a non-length token) is capability-unsupported", () => {
    for (const stroke_dasharray of ["-4px, 2px", "4px, abc"]) {
      expect({ stroke_dasharray, out: evaluateComputedStyle(paintRule({ stroke_dasharray_kind: "dashed" }), paint({ stroke_dasharray })) }).toMatchObject({ stroke_dasharray, out: unsupported });
    }
  });

  test("D15: no raw stroke-dasharray recorded → `subject-missing`, never none", () => {
    expect(evaluateComputedStyle(paintRule({ stroke_dasharray_kind: "none" }), paint({}))).toMatchObject(notRecorded);
  });
});

describe("computed-style — the vocabulary grows inside computed-style@1 (ADR-0094:D3 / D15)", () => {
  test("computed-style retains its operator id and version alongside element-state and the text forms", () => {
    expect(OperatorId.ComputedStyle as string).toBe("computed-style");
    expect(OperatorVersion.V1 as string).toBe("1");
    expect(Object.values(OperatorId).map(String).sort()).toEqual(["accessibility-outline", "attribute-transition", "closed-outline", "computed-style", "element-state", "line", "named-region-text", "numeric-range", "presence-transition", "region-equality", "same-as", "spatial-relation", "stable-geometry"]);
  });

  test("a rule mixing an existing key with a new one evaluates both: the existing key's verdict still counts", () => {
    const obs = paint({ font_size: "12px", fill: "rgb(53, 98, 51)" });
    expect(evaluateComputedStyle(paintRule({ font_size_px: 12, fill_srgb: "#356233" }), obs).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ font_size_px: 14, fill_srgb: "#356233" }), obs).kind).toBe(OutcomeKind.Violated);
  });
});

// ------------------------------------------------------------------ custom_property (ADR-0094:D17 / D18)

type Reads = NonNullable<ObservedElement["custom_properties"]>;
const reading = (...perElement: Reads[]) => snapshot({ subjects: [subject("control", perElement.map((custom_properties) => ({ ...element(), custom_properties }) as ObservedElement))] });
/** The observed entry the operator reports for one custom property name. */
const observedEntry = (out: ReturnType<typeof evaluateComputedStyle>, name: string): unknown => {
  const observed = "observed" in out ? (out.observed as { custom_property?: Record<string, unknown> } | undefined) : undefined;
  return observed?.custom_property?.[name];
};

describe("computed-style — custom_property values (ADR-0094:D17 / D19)", () => {
  test("faithful: a read equal to the expected string is satisfied; violating: a different value is violated and the observation names it", () => {
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--dv-accent": "#356233" } }), reading({ "--dv-accent": customValue("#356233") })).kind).toBe(OutcomeKind.Satisfied);
    const out = evaluateComputedStyle(paintRule({ custom_property: { "--dv-accent": "#356233" } }), reading({ "--dv-accent": customValue("#634813") }));
    expect(out.kind).toBe(OutcomeKind.Violated);
    expect(JSON.stringify(observedEntry(out, "--dv-accent"))).toContain("#634813");
  });

  test("both sides are trimmed, runs of whitespace become one space, and letters are lowercased", () => {
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--dv-font": "source sans 3, system-ui" } }), reading({ "--dv-font": customValue("  Source   Sans 3,  System-UI ") })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--dv-font": "  SOURCE  Sans 3, system-ui " } }), reading({ "--dv-font": customValue("source sans 3, system-ui") })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--dv-font": "source sans 3" } }), reading({ "--dv-font": customValue("source sans 4") })).kind).toBe(OutcomeKind.Violated);
  });

  test("a value that is one sRGB color normalizes to the color keys' hex on both sides (hex, short hex, rgb())", () => {
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--dv-accent": "#356233" } }), reading({ "--dv-accent": customValue("rgb(53, 98, 51)") })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--dv-accent": "rgb(53, 98, 51)" } }), reading({ "--dv-accent": customValue("#356233") })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--dv-paper": "#ffffff" } }), reading({ "--dv-paper": customValue("#FFF") })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--dv-accent": "#356233" } }), reading({ "--dv-accent": customValue("#356234") })).kind).toBe(OutcomeKind.Violated);
  });

  test("an allowed set passes on any member and is violated by a non-member", () => {
    const rule = paintRule({ custom_property: { "--dv-surface": ["#ffffff", "#fff8dd"] } });
    expect(evaluateComputedStyle(rule, reading({ "--dv-surface": customValue("#fff8dd") })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(rule, reading({ "--dv-surface": customValue("rgb(255, 255, 255)") })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(rule, reading({ "--dv-surface": customValue("#402900") })).kind).toBe(OutcomeKind.Violated);
  });

  test("one rule reads several names; every name must match", () => {
    const rule = paintRule({ custom_property: { "--dv-accent": "#356233", "--dv-ink": "#402900" } });
    expect(evaluateComputedStyle(rule, reading({ "--dv-accent": customValue("#356233"), "--dv-ink": customValue("#402900") })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(rule, reading({ "--dv-accent": customValue("#356233"), "--dv-ink": customValue("#987b49") })).kind).toBe(OutcomeKind.Violated);
  });

  test("an expected sRGB color against an observed color the normalizer cannot read is capability-unsupported (oklch(), color-mix(); KTD8: hsl(), space-separated rgb(), currentcolor)", () => {
    for (const v of ["oklch(0.45 0.08 140)", "color-mix(in srgb, #356233 50%, white)", "hsl(116 32% 29%)", "rgb(53 98 51)", "currentcolor"]) {
      expect({ v, out: evaluateComputedStyle(paintRule({ custom_property: { "--dv-accent": "#356233" } }), reading({ "--dv-accent": customValue(v) })) }).toMatchObject({ v, out: unsupported });
    }
  });

  test("an expected sRGB color against an observed NON-color string is a fail, not unsupported (a wrong value is a design defect, ADR-0094:D5)", () => {
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--dv-accent": "#356233" } }), reading({ "--dv-accent": customValue("bold") })).kind).toBe(OutcomeKind.Violated);
  });

  test("an expected non-color string is compared as a string even when the observed value is unreadable color syntax", () => {
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--dv-weight": "600" } }), reading({ "--dv-weight": customValue("oklch(0.5 0.1 30)") })).kind).toBe(OutcomeKind.Violated);
  });
});

describe("computed-style — custom_property missing and unread (ADR-0094:D18 / D19 / KTD10)", () => {
  test("D19 control: a requested property the browser reported empty is MISSING — the rule fails, its observation is the missing variant (never a string) and its mismatch text says missing", () => {
    const out = evaluateComputedStyle(paintRule({ custom_property: { "--dv-unset": "#402900" } }), reading({ "--dv-unset": customMissing() }));
    expect(out.kind).toBe(OutcomeKind.Violated);
    expect(observedEntry(out, "--dv-unset")).toEqual({ kind: "missing" });
    expect(out.kind === OutcomeKind.Violated ? out.detail ?? "" : "").toMatch(/missing/i);
  });

  test("a missing read never equals any expected value — not even the text `missing`", () => {
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--dv-unset": "missing" } }), reading({ "--dv-unset": customMissing() })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--dv-unset": ["", "missing", "none"] } }), reading({ "--dv-unset": customMissing() })).kind).not.toBe(OutcomeKind.Satisfied);
  });

  test("a property whose computed value is the TEXT `missing` is a value: it satisfies `missing` and its observed entry is not the missing variant", () => {
    const out = evaluateComputedStyle(paintRule({ custom_property: { "--dv-literal": "missing" } }), reading({ "--dv-literal": customValue("missing") }));
    expect(out.kind).toBe(OutcomeKind.Satisfied);
    expect(observedEntry(out, "--dv-literal")).not.toEqual({ kind: "missing" });
  });

  test("D19 control: a name the run did not read is `subject-missing` — no read at all, or reads that lack the name — never a fail", () => {
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--dv-accent": "#356233" } }), paint({}))).toMatchObject(notRecorded);
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--dv-accent": "#356233" } }), reading({ "--dv-ink": customValue("#402900") }))).toMatchObject(notRecorded);
  });

  test("across several elements a missing read is never overwritten into a value by a later element (and the rule fails)", () => {
    const rule = paintRule({ custom_property: { "--dv-accent": "#356233" } }, atLeastOne);
    const out = evaluateComputedStyle(rule, reading({ "--dv-accent": customMissing() }, { "--dv-accent": customValue("#356233") }));
    expect(out.kind).toBe(OutcomeKind.Violated);
    expect(observedEntry(out, "--dv-accent")).toEqual({ kind: "missing" });
    expect(evaluateComputedStyle(rule, reading({ "--dv-accent": customValue("#356233") }, { "--dv-accent": customValue("#356233") })).kind).toBe(OutcomeKind.Satisfied);
  });
});

describe("computed-style — custom_property invalid input is the rule's own contract defect (ADR-0094:D17 / KTD6)", () => {
  const faithful = () => evaluateComputedStyle(paintRule({ custom_property: { "--dv-accent": "#356233" } }), reading({ "--dv-accent": customValue("#356233") }));
  const cases: [string, Record<string, unknown>][] = [
    ["an empty map", { custom_property: {} }],
    ["a name without the -- prefix", { custom_property: { "dv-accent": "#356233" } }],
    ["an empty expected string", { custom_property: { "--dv-accent": "" } }],
    ["an empty allowed set", { custom_property: { "--dv-accent": [] } }],
    ["an allowed set holding an empty string", { custom_property: { "--dv-accent": ["#356233", ""] } }],
    ["a bound (bounds are not allowed)", { custom_property: { "--dv-accent": { min: 1 } } }],
    ["a number", { custom_property: { "--dv-accent": 5 } }],
    ["a scalar instead of a map", { custom_property: "#356233" }],
    ["a map under a key other than custom_property", { fill_srgb: { "--dv-accent": "#356233" } }],
  ];
  for (const [label, value] of cases) {
    test(`${label} → invalid (contract-invalid for this rule alone), while the faithful map is satisfied`, () => {
      expect(faithful().kind).toBe(OutcomeKind.Satisfied);
      expect(evaluateComputedStyle(paintRule(value), reading({ "--dv-accent": customValue("#356233") })).kind).toBe(OutcomeKind.Invalid);
    });
  }
});

describe("computed-style — custom_property through evaluate: one bad rule never blocks its siblings (ADR-0094:D5 / D17 / D18 / KTD6 / KTD11)", () => {
  const hostReads = { "--dv-accent": customValue("#356233"), "--dv-surface": customValue("#fff8dd"), "--dv-unset": customMissing() };
  const byObligation = (input: EvaluateInput, id: string) => {
    const out = evaluate(input);
    if (!out.ok) throw new Error(`evaluate blocked: ${JSON.stringify(out.error)}`);
    return out.value.instances.find((i) => i.source_obligation_id === id)!;
  };
  const tokens = () => modulePaintRules().find((r) => r.rule_id === "ms-tokens")!;
  const unset = () => modulePaintRules().find((r) => r.rule_id === "ms-unset-token")!;
  const input = (rules: ClaimSpec[], ids: string[], reads: Reads | undefined = hostReads): EvaluateInput => {
    const binding = moduleScriptBinding();
    const obligations = moduleScriptObligations({}, [moduleHealthyObligation(), ...ids.map(moduleOrdinaryObligation)]);
    return {
      run_id: "run-1",
      engine_version: "0.1.0",
      program: programFor([...moduleHealthyRules(), ...rules], { binding, obligations }),
      binding,
      obligations,
      snapshots: [moduleScriptSnapshot(reads === undefined ? {} : { host_custom_properties: reads })],
      transitions: [],
      trigger_records: [],
    };
  };

  test("a malformed custom_property rule terminates ITS row unverified: contract-invalid; the sibling token row on the same subject still passes and evaluate is not blocked", () => {
    for (const bad of [{ custom_property: {} }, { custom_property: { "dv-accent": "#356233" } }, { custom_property: { "--dv-accent": [""] } }, { custom_property: { "--dv-accent": { min: 1 } } }]) {
      const malformed = moduleStyleRule("ms-malformed", MODULE_MALFORMED_ID, "block-host", bad);
      const run = input([tokens(), malformed], [MODULE_PAINT_ID, MODULE_MALFORMED_ID]);
      const bad_row = byObligation(run, MODULE_MALFORMED_ID);
      expect({ bad, state: bad_row.state, reason: bad_row.state === InstanceState.Unverified ? bad_row.reason : null }).toEqual({ bad, state: InstanceState.Unverified, reason: UnverifiedReason.ContractInvalid });
      expect({ bad, sibling: byObligation(run, MODULE_PAINT_ID).state }).toEqual({ bad, sibling: InstanceState.Pass });
    }
  });

  test("ADR-0095:D43 / D18: the unset variable's row FAILS beside a passing token row on the same subject (different names do not conflict), its observation the missing variant", () => {
    const run = input([tokens(), unset()], [MODULE_PAINT_ID, MODULE_UNSET_ID]);
    expect(byObligation(run, MODULE_PAINT_ID).state).toBe(InstanceState.Pass);
    const failed = byObligation(run, MODULE_UNSET_ID);
    expect(failed.state).toBe(InstanceState.Fail);
    if (failed.state === InstanceState.Fail) expect(JSON.stringify(failed.evidence.observed)).toContain('"missing"');
  });

  test("a requested name the snapshot never read → unverified: subject-missing, not a fail", () => {
    const run = input([unset()], [MODULE_UNSET_ID], { "--dv-accent": customValue("#356233") });
    const row = byObligation(run, MODULE_UNSET_ID);
    expect(row.state).toBe(InstanceState.Unverified);
    if (row.state === InstanceState.Unverified) expect(row.reason).toBe(UnverifiedReason.SubjectMissing);
  });

  test("negative control: the healthy entry is untouched by the paint rows (its own rules only)", () => {
    const run = input([tokens(), unset()], [MODULE_PAINT_ID, MODULE_UNSET_ID]);
    expect(byObligation(run, MODULE_HEALTHY_ID).state).toBe(byObligation(input([], []), MODULE_HEALTHY_ID).state);
  });
});

// ------------------------------------------------------------------ SIS-1769 review cycle 1 (finding i-6878)
// proves ADR-0094:D18 ("a requested custom property that has no computed value … A rule that expects a value then
//        FAILS") / ADR-0094:D5 (fail: adequate observations establish a violation — a sibling the normalizer cannot
//        read, or a name the run never read, does not make the confirmed violation unverifiable)
//        ADR-0094:D15 (a rule WITHOUT custom_property keeps today's behavior)
// Plausible violator: returning the first Unavailable met in the rule's keys — an `oklch()` sibling (or an unread
//        name) then hides a confirmed missing variable, and the row reads `unverified` where D18 requires `fail`.
describe("computed-style — a confirmed custom-property violation dominates unread and unsupported siblings (ADR-0094:D18 / D5)", () => {
  test("--required missing beside --accent observed as oklch() → Violated; --required stays the missing variant; the detail names missing and the unverifiable sibling", () => {
    const out = evaluateComputedStyle(paintRule({ custom_property: { "--required": "#ffffff", "--accent": "#356233" } }), reading({ "--required": customMissing(), "--accent": customValue("oklch(0.5 0.1 30)") }));
    expect(out.kind).toBe(OutcomeKind.Violated);
    expect(observedEntry(out, "--required")).toEqual({ kind: "missing" });
    const detail = out.kind === OutcomeKind.Violated ? out.detail ?? "" : "";
    expect(detail).toMatch(/missing/i);
    expect(detail).toContain("--accent");
  });

  test("the same holds with the names in the other order (the verdict does not depend on map order)", () => {
    const out = evaluateComputedStyle(paintRule({ custom_property: { "--accent": "#356233", "--required": "#ffffff" } }), reading({ "--required": customMissing(), "--accent": customValue("oklch(0.5 0.1 30)") }));
    expect(out.kind).toBe(OutcomeKind.Violated);
    expect(observedEntry(out, "--required")).toEqual({ kind: "missing" });
  });

  test("a missing name beside a name the run never read → Violated, not subject-missing", () => {
    for (const value of [{ custom_property: { "--required": "#ffffff", "--unread": "#356233" } }, { custom_property: { "--unread": "#356233", "--required": "#ffffff" } }]) {
      const out = evaluateComputedStyle(paintRule(value), reading({ "--required": customMissing() }));
      expect({ value, kind: out.kind }).toEqual({ value, kind: OutcomeKind.Violated });
      expect(observedEntry(out, "--required")).toEqual({ kind: "missing" });
    }
  });

  test("a confirmed value mismatch beside an unsupported sibling → Violated (a confirmed violation, not only a missing one, dominates)", () => {
    const out = evaluateComputedStyle(paintRule({ custom_property: { "--ink": "#402900", "--accent": "#356233" } }), reading({ "--ink": customValue("#987b49"), "--accent": customValue("oklch(0.5 0.1 30)") }));
    expect(out.kind).toBe(OutcomeKind.Violated);
  });

  test("negative control: an unsupported sibling with NO confirmed violation stays Unavailable: capability-unsupported (the matching names do not turn it into a pass)", () => {
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--ok": "#402900", "--accent": "#356233" } }), reading({ "--ok": customValue("#402900"), "--accent": customValue("oklch(0.5 0.1 30)") }))).toMatchObject(unsupported);
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--accent": "#356233" } }), reading({ "--accent": customValue("oklch(0.5 0.1 30)") }))).toMatchObject(unsupported);
  });

  test("negative control: an unread name with no confirmed violation stays Unavailable: subject-missing", () => {
    expect(evaluateComputedStyle(paintRule({ custom_property: { "--ok": "#402900", "--unread": "#356233" } }), reading({ "--ok": customValue("#402900") }))).toMatchObject(notRecorded);
  });

  test("ADR-0094:D15: a rule WITHOUT custom_property keeps today's behavior — a scalar mismatch beside a scalar capability-unsupported key stays Unavailable, in either key order", () => {
    const obs = paint({ font_size: "16px", color: "oklch(0.3 0.05 80)" });
    expect(evaluateComputedStyle(paintRule({ font_size_px: 12, color_srgb: "#402900" }), obs)).toMatchObject(unsupported);
    expect(evaluateComputedStyle(paintRule({ color_srgb: "#402900", font_size_px: 12 }), obs)).toMatchObject(unsupported);
  });
});

// =============================================================================================
// SIS-1815 — the six ADR-0094:D46 keys inside computed-style@1 (ADR-0094:PA-7)
// proves ADR-0094:D46 (text_overflow, overflow_y, max_height_px, user_select, animation_name and white_space each reduce
//        one recorded fact to one keyword or number; values compare lowercased, except animation names)
//        ADR-0094:D45 (an unrecorded raw string is `subject-missing`; a recorded value the normalizer cannot read, the
//        empty string included, is `capability-unsupported` with a detail that quotes it and never a fallback; an
//        existing key still reads an empty value as not recorded) / ADR-0094:D15 / ADR-0094:D27 (existing keys unchanged)
//        ADR-0094:D3 (no new operator) / ADR-0094:D5 / ADR-0094:G9 (the static half: the gutter's resolved user-select)
//        ADR-0094:G1 / ADR-0094:D41 / plan-0648 U5 / KTD5
// The raw inputs are the strings Chromium 145 serializes (plan-0648 KTD5's table): `3.35544e+07px` for
// `calc(infinity * 1px)`, `preserve-breaks nowrap` for a white-space with no keyword, `pulse, none, Spin` with case kept.
// Plausible violators: `""` read as not recorded on a new key; exponent px read as a number; animation names lowercased
// before comparison; `max-height: none` read as unreadable (a cap rule would be unverified instead of failing); the
// computed `user-select` keyword taken as the value in use; a two-value white-space read as its first keyword.
type StyleOut = ReturnType<typeof evaluateComputedStyle>;
const detailOf = (out: StyleOut) => (out.kind === OutcomeKind.Unavailable || out.kind === OutcomeKind.Invalid ? out.detail : "");
/** ADR-0094:D45's disposition for a recorded value outside a key's bound: unsupported, the detail quoting the value. */
const refusal = (out: StyleOut, raw: string) => ({
  raw,
  kind: out.kind,
  reason: out.kind === OutcomeKind.Unavailable ? out.reason : undefined,
  quotes: raw === "" ? /""|''/.test(detailOf(out)) : detailOf(out).includes(raw),
});
const refusedQuoting = (raw: string) => ({ raw, kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported, quotes: true });
const selecting = (computed: string, resolvedValue: string) => controlSnapshot(recordedElement({ user_select: userSelectRecord(computed, resolvedValue) }));

describe("computed-style — text_overflow (ADR-0094:D46)", () => {
  test("faithful: `ellipsis` matches and is reported; violating: `clip` against ellipsis is violated with the observed keyword", () => {
    expect(evaluateComputedStyle(paintRule({ text_overflow: "ellipsis" }), paint({ text_overflow: "ellipsis" }))).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { text_overflow: "ellipsis" } });
    expect(evaluateComputedStyle(paintRule({ text_overflow: "ellipsis" }), paint({ text_overflow: "clip" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { text_overflow: "clip" } });
    expect(evaluateComputedStyle(paintRule({ text_overflow: "clip" }), paint({ text_overflow: "clip" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("an expected value compares lowercased", () => {
    expect(evaluateComputedStyle(paintRule({ text_overflow: "ELLIPSIS" }), paint({ text_overflow: "ellipsis" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("a string or two-value text-overflow, or another keyword, is capability-unsupported quoting the value — never read as clip or ellipsis", () => {
    for (const raw of ['"…"', "ellipsis ellipsis", "clip ellipsis", "fade"]) {
      expect(refusal(evaluateComputedStyle(paintRule({ text_overflow: "clip" }), paint({ text_overflow: raw })), raw)).toEqual(refusedQuoting(raw));
    }
  });

  test("a bound on a keyword key is contract-invalid, where the keyword expectation is judged", () => {
    expect(evaluateComputedStyle(paintRule({ text_overflow: "ellipsis" }), paint({ text_overflow: "ellipsis" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ text_overflow: { min: 1 } }), paint({ text_overflow: "ellipsis" })).kind).toBe(OutcomeKind.Invalid);
  });
});

describe("computed-style — overflow_y (ADR-0094:D46)", () => {
  test("each of the five keywords is read as itself", () => {
    for (const kw of ["visible", "hidden", "clip", "scroll", "auto"]) {
      expect({ kw, out: evaluateComputedStyle(paintRule({ overflow_y: kw }), paint({ overflow_y: kw })) }).toMatchObject({ kw, out: { kind: OutcomeKind.Satisfied, observed: { overflow_y: kw } } });
    }
  });

  test("faithful auto passes; violating visible is violated; an allowed set is violated by a non-member", () => {
    expect(evaluateComputedStyle(paintRule({ overflow_y: "auto" }), paint({ overflow_y: "auto" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ overflow_y: "auto" }), paint({ overflow_y: "visible" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { overflow_y: "visible" } });
    expect(evaluateComputedStyle(paintRule({ overflow_y: ["auto", "scroll"] }), paint({ overflow_y: "hidden" })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(paintRule({ overflow_y: "AUTO" }), paint({ overflow_y: "auto" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("any other value is capability-unsupported quoting it", () => {
    for (const raw of ["overlay", "auto scroll", "-webkit-paged-y"]) {
      expect(refusal(evaluateComputedStyle(paintRule({ overflow_y: "auto" }), paint({ overflow_y: raw })), raw)).toEqual(refusedQuoting(raw));
    }
  });
});

describe("computed-style — max_height_px (ADR-0094:D46)", () => {
  test("faithful: a plain-decimal px length becomes its number; violating: a cap below it is violated with the observed number", () => {
    expect(evaluateComputedStyle(paintRule({ max_height_px: 288 }), paint({ max_height: "288px" }))).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { max_height_px: 288 } });
    expect(evaluateComputedStyle(paintRule({ max_height_px: { max: 288 } }), paint({ max_height: "288px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ max_height_px: 12.5 }), paint({ max_height: "12.5px" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ max_height_px: { max: 200 } }), paint({ max_height: "288px" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { max_height_px: 288 } });
  });

  test("`none` is no limit: it fails every max bound, meets every min bound, matches only an expected \"none\", and is reported as none", () => {
    expect(evaluateComputedStyle(paintRule({ max_height_px: { max: 288 } }), paint({ max_height: "none" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { max_height_px: "none" } });
    expect(evaluateComputedStyle(paintRule({ max_height_px: { min: 100, max: 100000 } }), paint({ max_height: "none" })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(paintRule({ max_height_px: { min: 100 } }), paint({ max_height: "none" }))).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { max_height_px: "none" } });
    expect(evaluateComputedStyle(paintRule({ max_height_px: "none" }), paint({ max_height: "none" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ max_height_px: 288 }), paint({ max_height: "none" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { max_height_px: "none" } });
  });

  test("negative control: an expected \"none\" is violated by a real cap", () => {
    expect(evaluateComputedStyle(paintRule({ max_height_px: "none" }), paint({ max_height: "288px" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { max_height_px: 288 } });
  });

  test("a percentage, a calc(), an intrinsic keyword, exponent form (Chromium's clamp of an infinite length), a non-finite or non-px length is capability-unsupported quoting the value — never a number", () => {
    for (const raw of ["50%", "calc(50% + 10px)", "min-content", "max-content", "fit-content", "fit-content(100px)", "3.35544e+07px", "Infinitypx", "NaNpx", "288", "18rem"]) {
      expect(refusal(evaluateComputedStyle(paintRule({ max_height_px: { max: 288 } }), paint({ max_height: raw })), raw)).toEqual(refusedQuoting(raw));
    }
  });
});

describe("computed-style — user_select is the value in use (ADR-0094:D46 / ADR-0094:G9)", () => {
  test("ADR-0094:G9 static half: an `auto` child under a `none` parent resolves none — `none` passes, while `text` and an allowed set of other values are violated with observed none", () => {
    expect(evaluateComputedStyle(paintRule({ user_select: "none" }), selecting("auto", "none"))).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { user_select: "none" } });
    expect(evaluateComputedStyle(paintRule({ user_select: "text" }), selecting("auto", "none"))).toMatchObject({ kind: OutcomeKind.Violated, observed: { user_select: "none" } });
    expect(evaluateComputedStyle(paintRule({ user_select: ["text", "all"] }), selecting("auto", "none"))).toMatchObject({ kind: OutcomeKind.Violated, observed: { user_select: "none" } });
  });

  test("violating: selectable text (resolved text) fails a `none` gutter rule", () => {
    expect(evaluateComputedStyle(paintRule({ user_select: "none" }), selecting("auto", "text"))).toMatchObject({ kind: OutcomeKind.Violated, observed: { user_select: "text" } });
  });

  test("each of the four resolved values is read as itself, and an expected value compares lowercased", () => {
    for (const [computed, value] of [["none", "none"], ["text", "text"], ["all", "all"], ["auto", "contain"]] as const) {
      expect({ value, out: evaluateComputedStyle(paintRule({ user_select: value }), selecting(computed, value)) }).toMatchObject({ value, out: { kind: OutcomeKind.Satisfied, observed: { user_select: value } } });
    }
    expect(evaluateComputedStyle(paintRule({ user_select: "NONE" }), selecting("none", "none")).kind).toBe(OutcomeKind.Satisfied);
  });

  test("a resolved value outside the four (an unresolved auto, an unknown keyword, the empty string) is capability-unsupported quoting it", () => {
    for (const raw of ["auto", "element", ""]) {
      expect(refusal(evaluateComputedStyle(paintRule({ user_select: "none" }), selecting("auto", raw)), raw)).toEqual(refusedQuoting(raw));
    }
  });

  test("an element with no user_select record is subject-missing, whatever its computed_style holds", () => {
    expect(evaluateComputedStyle(paintRule({ user_select: "none" }), paint({ text_overflow: "ellipsis" }))).toMatchObject(notRecorded);
  });
});

describe("computed-style — animation_name (ADR-0094:D46)", () => {
  test("faithful: `pulse` matches and is reported; violating: another name is violated with the observed name", () => {
    expect(evaluateComputedStyle(paintRule({ animation_name: "pulse" }), paint({ animation_name: "pulse" }))).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { animation_name: "pulse" } });
    expect(evaluateComputedStyle(paintRule({ animation_name: "pulse" }), paint({ animation_name: "spin" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { animation_name: "spin" } });
    expect(evaluateComputedStyle(paintRule({ animation_name: "pulse" }), paint({ animation_name: "none" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { animation_name: "none" } });
  });

  test("names compare as written — keyframes names are case-sensitive: `spin` is not `Spin`", () => {
    expect(evaluateComputedStyle(paintRule({ animation_name: "spin" }), paint({ animation_name: "Spin" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { animation_name: "Spin" } });
    expect(evaluateComputedStyle(paintRule({ animation_name: "Spin" }), paint({ animation_name: "Spin" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("the names are kept in list order joined by `, ` with `none` entries dropped; a list of only none is none, and only none ignores case", () => {
    expect(evaluateComputedStyle(paintRule({ animation_name: "pulse, Spin" }), paint({ animation_name: "pulse, none, Spin" }))).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { animation_name: "pulse, Spin" } });
    expect(evaluateComputedStyle(paintRule({ animation_name: "pulse" }), paint({ animation_name: "pulse, none, Spin" })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(paintRule({ animation_name: "Spin, pulse" }), paint({ animation_name: "pulse, none, Spin" })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(paintRule({ animation_name: "none" }), paint({ animation_name: "none, none" }))).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { animation_name: "none" } });
    expect(evaluateComputedStyle(paintRule({ animation_name: "NONE" }), paint({ animation_name: "none" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("a value that is not a comma-separated list of names (an escaped or quoted name, an empty list item) is capability-unsupported quoting it", () => {
    for (const raw of ["my\\ anim", '"my anim"', "pulse,, spin", "pulse, ", ", pulse"]) {
      expect(refusal(evaluateComputedStyle(paintRule({ animation_name: "pulse" }), paint({ animation_name: raw })), raw)).toEqual(refusedQuoting(raw));
    }
  });
});

describe("computed-style — white_space (ADR-0094:D46)", () => {
  test("each of the six keywords is read as itself", () => {
    for (const kw of ["normal", "nowrap", "pre", "pre-wrap", "pre-line", "break-spaces"]) {
      expect({ kw, out: evaluateComputedStyle(paintRule({ white_space: kw }), paint({ white_space: kw })) }).toMatchObject({ kw, out: { kind: OutcomeKind.Satisfied, observed: { white_space: kw } } });
    }
  });

  test("faithful nowrap passes; violating normal is violated; an expected value compares lowercased", () => {
    expect(evaluateComputedStyle(paintRule({ white_space: "nowrap" }), paint({ white_space: "normal" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { white_space: "normal" } });
    expect(evaluateComputedStyle(paintRule({ white_space: ["pre", "pre-wrap"] }), paint({ white_space: "pre-line" })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(paintRule({ white_space: "NoWrap" }), paint({ white_space: "nowrap" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("two longhand values (Chromium's serialization of a white-space with no keyword) are capability-unsupported quoting them — never their first keyword", () => {
    for (const raw of ["preserve-breaks nowrap", "collapse wrap", "nowrap pre"]) {
      expect(refusal(evaluateComputedStyle(paintRule({ white_space: "nowrap" }), paint({ white_space: raw })), raw)).toEqual(refusedQuoting(raw));
    }
  });
});

describe("computed-style — a recorded empty value vs a value never recorded, on the new keys (ADR-0094:D45 / ADR-0094:D15 / ADR-0094:D27)", () => {
  const FAITHFUL: [string, string, unknown][] = [
    ["text_overflow", "text_overflow", "ellipsis"],
    ["overflow_y", "overflow_y", "auto"],
    ["max_height_px", "max_height", 288],
    ["animation_name", "animation_name", "pulse"],
    ["white_space", "white_space", "nowrap"],
  ];

  test("a recorded empty string on each new key is capability-unsupported with a detail quoting the empty value — never subject-missing, never a fallback", () => {
    for (const [key, raw, expected] of FAITHFUL) {
      expect({ key, out: refusal(evaluateComputedStyle(paintRule({ [key]: expected }), paint({ [raw]: "" })), "") }).toEqual({ key, out: refusedQuoting("") });
    }
  });

  test("a snapshot an older collector wrote (style() holds none of the new raw strings or records) is subject-missing on every new key, user_select and rotation_deg included", () => {
    for (const [key, , expected] of [...FAITHFUL, ["user_select", "", "none"], ["rotation_deg", "", 0]] as [string, string, unknown][]) {
      expect({ key, out: evaluateComputedStyle(paintRule({ [key]: expected }), paint({})) }).toMatchObject({ key, out: notRecorded });
    }
  });

  test("existing-key control: an existing key still reads a recorded empty value as not recorded (subject-missing), beside a new key that reads it as unsupported", () => {
    expect(evaluateComputedStyle(paintRule({ font_size_px: 12 }), paint({ font_size: "" }))).toMatchObject(notRecorded);
    expect(evaluateComputedStyle(paintRule({ display: "block" }), paint({ display: "" }))).toMatchObject(notRecorded);
    expect(evaluateComputedStyle(paintRule({ text_overflow: "ellipsis" }), paint({ text_overflow: "" }))).toMatchObject(unsupported);
  });

  test("a rule mixing an existing key with new keys evaluates every key: the existing key's verdict still counts", () => {
    const obs = paint({ font_size: "12px", text_overflow: "ellipsis", white_space: "nowrap" });
    expect(evaluateComputedStyle(paintRule({ font_size_px: 12, text_overflow: "ellipsis", white_space: "nowrap" }), obs).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(paintRule({ font_size_px: 14, text_overflow: "ellipsis", white_space: "nowrap" }), obs).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(paintRule({ font_size_px: 12, text_overflow: "clip" }), obs).kind).toBe(OutcomeKind.Violated);
  });
});

describe("designer CSS keywords", () => {
  test("a comma in a quoted family cannot make a prefix match", () => {
    const result = evaluateComputedStyle(styleRule({ font_family_first: "Arial" }), control({ font_family: '"Arial, Custom", serif' }));
    expect(result.kind).toBe(OutcomeKind.Violated);
  });


  test("uniform sides, pointer behavior and a flat background are independent constraints", () => {
    const rule = styleRule({ border_style: "solid", pointer_events: "auto", background_image: "none" });
    const baseline = { border_style: "solid", pointer_events: "auto", background_image: "none" };
    expect(evaluateComputedStyle(rule, control(baseline)).kind).toBe(OutcomeKind.Satisfied);
    for (const change of [{ border_style: "solid dotted" }, { pointer_events: "none" }, { background_image: "present" }]) {
      expect(evaluateComputedStyle(rule, control({ ...baseline, ...change })).kind).toBe(OutcomeKind.Violated);
    }
    expect(evaluateComputedStyle(rule, control({})).kind).toBe(OutcomeKind.Unavailable);
  });
});

test("a border color needs all four edges and alternatives cannot mix within one border", () => {
  const rule = styleRule({ border_color_srgb: ["#493400", "#ffffff"] });
  for (const side of ["top", "right", "bottom", "left"]) {
    const field = "border_" + side + "_color";
    expect(evaluateComputedStyle(rule, control({ [field]: "#ffffff" })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(rule, control({ [field]: undefined })).kind).toBe(OutcomeKind.Unavailable);
  }
});

test("a percentage corner is no evidence for a pixel lower bound on the maximum radius", () => {
  const rule = styleRule({ border_radius_px: { min: 16 } });
  expect(evaluateComputedStyle(rule, control({ border_radius: "1% 1% 1% 1%" })).kind).toBe(OutcomeKind.Unavailable);
  expect(evaluateComputedStyle(rule, control({ border_radius: "1px 1px 16px 1px" })).kind).toBe(OutcomeKind.Satisfied);
});
