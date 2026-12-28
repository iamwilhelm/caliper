// proves ADR-0094:D17 ("the names come from the contract: the run reads each name a computed-style rule names
//        … on that rule's subject's elements, and the binding gains no field") / ADR-0094:D1 (the derivation is pure
//        core; the read happens in the browser entry) / plan-0624 U6 / KTD9
// A capture reads the sorted union of all active custom properties for each subject.
// Plausible violators: names taken from every rule's `value` regardless of operator (a numeric-range rule would
// trigger reads); names pooled across subjects (a read lands on a subject no rule names it on); a name without
// `--` passed to getPropertyValue (it would read an ordinary property and could pass as a custom one); duplicates
// or an unstable order (the snapshot identity would change between equal contracts).
import { describe, expect, test } from "bun:test";
import { OperatorId, OperatorVersion } from "../enums";
import type { ClaimSpec } from "./operands";
import { fieldsFor } from "../plan/batch";
import { controlHeightRule, MODULE_PAINT_ID, modulePaintRules, moduleStyleRule, moduleOrdinaryObligation, moduleScriptBinding, moduleScriptObligations, programFor, resolved } from "../test-support";
import { dependencies } from "./measurements";

function reads(rules: ClaimSpec[]) {
  const entries = [...new Set(rules.map(r => r.source_obligation_id))].map(moduleOrdinaryObligation);
  const program = programFor(rules, { binding: moduleScriptBinding(), obligations: moduleScriptObligations({}, entries) });
  const fields = fieldsFor(program, "healthy", { w: 375, h: 812 }, 16);
  return Object.fromEntries(Object.entries(fields).map(([id, names]) => [id, names.filter(name => name.startsWith("--"))]));
}

// Malformed inputs are refused during compilation. Inspect projection directly
// to ensure it cannot request accidental reads even before rejection.
const customNames = (rule: ClaimSpec) =>
  Object.values(dependencies[rule.operator.id as OperatorId](resolved(rule))).flat().filter(name => name.startsWith("--"));
const on = (semantic_id: string, rule_id: string, value: unknown) => moduleStyleRule(rule_id, MODULE_PAINT_ID, semantic_id, value);

describe("custom property names come from computed-style rules, per subject (ADR-0094:D17 / KTD9)", () => {
  test("two rules on one subject yield the sorted union of their names, each name once", () => {
    const out = reads([on("block-host", "r1", { custom_property: { "--dv-surface": "#fff8dd", "--dv-accent": "#356233" } }), on("block-host", "r2", { custom_property: { "--dv-accent": "#356233", "--dv-ink": "#402900" } })]);
    expect(out["block-host"]).toEqual(["--dv-accent", "--dv-ink", "--dv-surface"]);
  });

  test("names stay on the subject whose rule names them", () => {
    const out = reads([on("block-host", "r1", { custom_property: { "--dv-accent": "#356233" } }), on("rendered-face", "r2", { custom_property: { "--dv-series-1": "#402900" } })]);
    expect(out["block-host"]).toEqual(["--dv-accent"]);
    expect(out["rendered-face"]).toEqual(["--dv-series-1"]);
  });

  test("a name not starting with `--` is never read, while its valid siblings in the same map are", () => {
    const rule = on("block-host", "r1", { custom_property: { "dv-accent": "#356233", "--dv-ink": "#402900", color: "red" } });
    expect(customNames(rule)).toEqual(["--dv-ink"]);
  });

  test("a computed-style rule without custom_property, or with a map that is not a name map, contributes no read", () => {
    const rules = [on("mark-accent", "r1", { fill_srgb: "#356233" }), on("mark-dashed", "r2", { custom_property: "#356233" }), on("mark-solid", "r3", { custom_property: {} })];
    for (const rule of rules) expect(customNames(rule)).toEqual([]);
  });

  test("only computed-style rules count: a custom_property map on another operator's rule triggers no read", () => {
    const numeric = controlHeightRule({ rule_id: "not-style", expected: { measurement: "rect.height", unit: "css-px", tolerance: 0, min: 44, value: { custom_property: { "--dv-accent": "#356233" } } } as never });
    const spatial = { ...on("block-host", "r-spatial", { custom_property: { "--dv-accent": "#356233" } }), operator: { id: OperatorId.SpatialRelation, version: OperatorVersion.V1 } };
    expect(customNames(numeric)).toEqual([]);
    expect(customNames(spatial)).toEqual([]);
  });

  test("the module family's paint rules read exactly the names they name on the block host (the unset name included — a missing read needs a read)", () => {
    const out = reads(modulePaintRules());
    expect(out["block-host"]).toEqual(["--dv-accent", "--dv-surface", "--dv-unset"]);
    expect(Object.keys(out).filter((k) => (out[k] ?? []).length > 0)).toEqual(["block-host"]);
  });

  test("no rules → no reads; the result is a pure function of the rules (equal inputs, equal outputs)", () => {
    expect(Object.values(reads([])).flat()).toEqual([]);
    expect(reads(modulePaintRules())).toEqual(reads(modulePaintRules()));
  });
});
