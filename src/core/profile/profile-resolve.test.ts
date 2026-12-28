// proves ADR-0094:D2 (shared profile) / ADR-0094:C-legacy-4 / SIS-1340:AC9 / SIS-1340:AC10 (profile half)
//        R5 / R7 / R44 / I8 / AC21 (core half)
// Plausible violators: a contract that inlines 44 (does NOT move under v2 — the negative control that
// shows why role_ref is load-bearing); a resolver that reads the observed value; one that resolves
// a composite role to the wrong property.
import { describe, expect, test } from "bun:test";
import { OperatorId, OperatorVersion, UnverifiedReason, ViewportClass } from "../enums";
import { controlHeightRule, controlStyleRule, PAGING_REV, one, profileV1, profileV2 } from "../test-support";
import { resolveExpected } from "./profile-resolve";

/** The DSB-9201 dot rule bound to the same shared role as the DSB-9200 control rule. */
function dotHeightRule() {
  return controlHeightRule({
    rule_id: "dot-target-height",
    source_obligation_id: "DSB-9201:C-legacy-3",
    source_revision: PAGING_REV,
    applicability: { fixture_id: "pager", state: "mobile-rest", viewport: ViewportClass.Mobile, consumer: "test-consumer" },
    subjects: [{ semantic_id: "indicator-dot", cardinality: one }],
  });
}

describe("profile-resolve — role_ref → literal (R5 / I8)", () => {
  test("touch-target-min-mobile resolves to 44 under profile v1 and records the profile version", () => {
    const res = resolveExpected(controlHeightRule(), profileV1());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.expected.min).toBe(44);
    expect(res.value.expected.unit).toBe("css-px");
    expect(res.value.profile_version).toBe("1");
    expect(res.value.resolved_roles).toEqual([{ role: "touch-target-min-mobile", value: 44 }]);
  });

  test("one profile edit (v2: 44 → 48) re-resolves BOTH consumers' rules with no contract edit (R44 / AC21)", () => {
    for (const rule of [controlHeightRule(), dotHeightRule()]) {
      const v1 = resolveExpected(rule, profileV1());
      const v2 = resolveExpected(rule, profileV2());
      expect(v1.ok && v2.ok).toBe(true);
      if (!v1.ok || !v2.ok) return;
      expect(v1.value.expected.min).toBe(44);
      expect(v2.value.expected.min).toBe(48);
      expect(v2.value.profile_version).toBe("2");
    }
  });

  test("an inlined literal does NOT move under v2 (why a literal is not a shared rule)", () => {
    const inline = controlHeightRule({ expected: { measurement: "rect.height", unit: "css-px", tolerance: 0, min: 44 } });
    const v2 = resolveExpected(inline, profileV2());
    expect(v2.ok).toBe(true);
    if (!v2.ok) return;
    expect(v2.value.expected.min).toBe(44);
    expect(v2.value.resolved_roles).toEqual([]);
  });

  test("a composite typography role resolves to the full normalized property object", () => {
    const res = resolveExpected(controlStyleRule({ expected: { role_ref: "overline", tolerance: 0 } }), profileV1());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.expected.value).toEqual({ font_size_px: 12, font_weight: 600, text_transform: "uppercase", letter_spacing_em: 0.04 });
  });

  test("a color role resolves to the lowercase hex literal, never an observed rgb() string", () => {
    const res = resolveExpected(controlStyleRule({ expected: { role_ref: "ink-muted-strong", tolerance: 0 } }), profileV1());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.expected.value).toEqual({ color_srgb: "#634813" });
  });

  test("an unresolved role is contract-invalid naming the rule and role", () => {
    const res = resolveExpected(controlStyleRule({ expected: { role_ref: "headline", tolerance: 0 } }), profileV1());
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toMatchObject({ kind: UnverifiedReason.ContractInvalid, rule_id: "control-style", role: "headline" });
  });

  test("resolution is pure: the same rule + profile resolves identically twice and does not mutate the input", () => {
    const rule = controlHeightRule();
    const before = JSON.stringify(rule);
    const a = resolveExpected(rule, profileV1());
    const b = resolveExpected(rule, profileV1());
    expect(a).toEqual(b);
    expect(JSON.stringify(rule)).toBe(before);
  });

  test("a rule with no role_ref passes through with operator id/version untouched", () => {
    const rule = controlHeightRule({ expected: { measurement: "rect.height", unit: "css-px", tolerance: 0, min: 44 } });
    const res = resolveExpected(rule, profileV1());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.operator).toEqual({ id: OperatorId.NumericRange, version: OperatorVersion.V1 });
  });
});
