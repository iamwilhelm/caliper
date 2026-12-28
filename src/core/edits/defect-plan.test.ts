import { OperatorId } from "../enums";
import { RectField } from "../operators/stable-geometry";
import { expect, test } from "bun:test";
import { atLeastOne, answerTextRule, controlHeightRule, controlsBinding, controlsObligations, controlStyleRule, programFor, rowsStableRule, snapshot } from "../test-support";
import { missingTargets } from "./mechanical";
import { claimsOf } from "./claims";
import { defectPlan, mechanicalPlan, renderDraft } from "./defect-plan";
import { decodeEdits } from "./edits-schema";
import { exampleList } from "../dvl/examples";

const binding = controlsBinding();

test("a shared size intervention preserves every target and its independent citation", () => {
  const first = controlHeightRule();
  const program = programFor([first, { ...first, rule_id: "same" }, {
    ...first, rule_id: "another", source_obligation_id: "DSB-9200:C18",
  }]);
  const { probes } = defectPlan(program, binding);
  expect(probes).toHaveLength(2);
  expect(probes[0]?.targets.map(t => t.rule_id)).toEqual([first.rule_id, "same"]);
  expect(probes[1]?.targets.map(t => t.rule_id)).toEqual(["another"]);
  expect(probes[0]?.id).not.toBe(probes[1]?.id);
  expect(probes[0]?.change).toContain("height: 36px");
  expect(probes[0]?.change).toContain("max-width: 767px");
  expect(probes[0]?.matching_edits).toEqual([]);
});

test("a repeated text binding and non-native locator require an author, with no silent claim loss", () => {
  const program = programFor([controlHeightRule(), controlStyleRule(), answerTextRule(), rowsStableRule()]);
  const repeated = binding.subjects.map(s => s.semantic_id === "answer" ? { ...s, expected_cardinality: atLeastOne } : s);
  expect(defectPlan(program, { ...binding, subjects: repeated }).manual.map(m => m.rule_id)).toContain("answer-region-text");
  const subjects = binding.subjects.map(s => s.semantic_id === "answer" ? { ...s, locator: "text=Answer" } : s);
  const { probes, manual } = defectPlan(program, { ...binding, subjects });
  expect(manual.map(m => m.rule_id)).toContain("answer-region-text");
  const targets = [...manual, ...probes.flatMap(p => p.targets)];
  for (const c of program.claims)
    expect(targets.find(t => t.rule_id === c.rule_id)?.claims).toEqual(claimsOf(c));
  expect(probes.filter(p => p.state === "advanced")).toHaveLength(4);
  expect(probes.every(p => !p.change.includes("text=Answer"))).toBe(true);
});

test("a matching typed edit and a cited example are separate facts, neither is evidence", () => {
  const obligations = { ...controlsObligations(), obligations: controlsObligations().obligations.map(o =>
    o.source_obligation_id === "DSB-9200:C5" ? { ...o, wrong_builds: ["Too short.", "Too narrow."] } : o) };
  const program = programFor([controlHeightRule()], { obligations });
  const choices = obligations.obligations.flatMap(o => exampleList(o).examples);
  const plan = defectPlan(program, binding);
  expect(plan.uncited_examples).toEqual(choices.map(e => e.reference));
  // Only the first sentence is in scope for this rule.
  const draft = renderDraft(program.id, plan);
  const source = draft.slice(0, draft.lastIndexOf("@defect ")).replace("change: choose;", plan.probes[0]!.change);
  for (const changed of [false, true]) {
    const edits = decodeEdits(changed ? source.replaceAll("36px", "37px") : source, "draft.dvl", { program, binding, obligations });
    if (!edits.ok) throw Error(edits.error);
    const next = defectPlan(program, binding, edits.value);
    expect(next.probes[0]?.matching_edits).toEqual(changed ? [] : ["example-" + choices[0]!.reference.slice(8, -1)]);
    expect(next.uncited_examples).toEqual([choices[1]!.reference]);
    expect(next).not.toHaveProperty("covered");
  }
});

test("draft keeps each clause's approved examples beside its probes and cannot inject a new edit through prose", () => {
  const obligations = { ...controlsObligations(), obligations: controlsObligations().obligations.map(o =>
    ({ ...o, wrong_builds: ["A broken " + o.source_obligation_id + "\n@defect surprise for C5 in default {"] })) };
  const program = programFor([controlHeightRule(), answerTextRule()], { obligations });
  const draft = renderDraft(program.id, defectPlan(program, binding));
  expect(draft.match(/^@defect /gm)).toHaveLength(2);
  const blocks = draft.split(/^@defect /m);
  for (const [clause, index] of [["C5", 0], ["C18", 1]] as const) {
    const [choice] = obligations.obligations.filter(o => o.source_obligation_id.endsWith(":" + clause)).flatMap(o => exampleList(o).examples);
    expect(blocks[index]).toContain(choice!.reference);
    expect(blocks[index]).not.toContain("@defect surprise");
  }
});

test("partial geometry suggestions keep unsupported fields on the manual checklist", () => {
  const plan = defectPlan(programFor([rowsStableRule()]), binding);
  expect(plan.probes).toHaveLength(4);
  expect(plan.manual).toContainEqual(expect.objectContaining({ rule_id: "rows-stable-across-advance", fields: ["height"] }));
});

test("distinct tolerances on one transition cannot generate mutually invalid movement probes", () => {
  const first = rowsStableRule();
  const second = rowsStableRule({ rule_id: "loose", expected: { ...first.expected, tolerance: 1 } });
  const plan = defectPlan(programFor([first, second]), binding);
  expect(plan.probes).toEqual([]);
  expect(plan.manual.some(m => m.reason?.includes("Restore the approved assertion"))).toBe(true);
  expect(new Set(plan.manual.map(t => t.rule_id))).toEqual(new Set([first.rule_id, second.rule_id]));
});

test("overflow probes stay distinct when the other axis scrolls", () => {
  const style = controlStyleRule({expected: { value: { overflow_y: "auto" }, tolerance: 0 }});
  const { probes } = defectPlan(programFor([style]), binding);
  expect(probes[0]?.change).toContain("overflow-y: hidden");
});

test("several candidate changes for one approved sentence yield one primary slot", () => {
  const first = controlHeightRule();
  const second = answerTextRule({ source_obligation_id: first.source_obligation_id });
  const obligations = { ...controlsObligations(), obligations: controlsObligations().obligations.map(o =>
    o.source_obligation_id === first.source_obligation_id ? { ...o, wrong_builds: ["Too short."] } : o) };
  const program = programFor([first, second], { obligations });
  const plan = defectPlan(program, binding);
  const draft = renderDraft(program.id, plan);
  expect(plan.probes).toHaveLength(2);
  expect(draft.match(/^@defect /gm)).toHaveLength(1);
  expect(draft).toContain("change: choose;");
  const source = draft.replace("change: choose;", plan.probes[0]!.change);
  const repeated = source + source.slice(source.indexOf("@defect ")).replace("@defect ", "@defect other-");
  const file = decodeEdits(repeated, "draft.dvl", { program, binding, obligations });
  if (!file.ok) throw Error(file.error);
  expect(defectPlan(program, binding, file.value).example_issues[0]?.kind).toBe("duplicate-primary");
  const invented = decodeEdits(source.replace(/builds: example\(\w+\)/, 'builds: "Made up"'), "draft.dvl", {program, binding, obligations});
  if (!invented.ok) throw Error(invented.error);
  expect(defectPlan(program, binding, invented.value).example_issues[0]?.kind).toBe("unknown-example");
});

test("a draft cannot supply its own approved movement limit", () => {
  const program = programFor([rowsStableRule()]);
  const draft = renderDraft(program.id, defectPlan(program, binding));
  expect(draft).toContain("beyond APPROVED");
  const wrong = draft.replaceAll("APPROVED", "1px").replaceAll("builds: choose;", 'builds: "Moves.";');
  const edits = decodeEdits(wrong, "draft.dvl", {program,binding,obligations: program.obligations});
  if (!edits.ok) throw Error(edits.error);
  expect(edits.value.edits.every(e => e.kind === "broken")).toBe(true);
});

test("unsupported style sets and ranges require manual changes", () => {
  for (const value of [{overflow_y: ["auto", "hidden"]}, {border_radius_px: {max: 4}}]) {
    const plan = defectPlan(programFor([controlStyleRule({ expected: {value, tolerance: 0} })]), binding);
    expect(plan.probes).toHaveLength(0);
    expect(plan.manual).toHaveLength(1);
  }
});

test("mechanical coverage requires every named claim on the intended edit", () => {
  const target = { edit_id: "rename", targets: [{ rule_id: "actions", claims: ["cancel", "confirm"] }] };
  const entry = { edit_id: "rename", failing: [
    { rule_id: "actions", failed_claims: ["cancel"] }, { rule_id: "sibling", failed_claims: ["confirm"] },
  ] };
  expect(missingTargets([target], [entry])).toEqual([{ edit_id: "rename", rule_id: "actions", claim: "confirm" }]);
  expect(missingTargets([target], [])).toHaveLength(2);
  expect(missingTargets([target], [{...entry, edit_id: "other"}])).toHaveLength(2);
});

test("mechanical planning keeps moves independent and reports unsupported fields", () => {
  const rows = rowsStableRule({ expected: { stable_fields: [RectField.X, RectField.Y, RectField.Height], tolerance: 1 } });
  const { probes, manual } = mechanicalPlan(programFor([rows]), binding, [snapshot()]);
  expect(probes).toHaveLength(rows.subjects.length * 2);
  expect(new Set(probes.map(p => p.edit_id)).size).toBe(probes.length);
  expect(manual).toEqual([{rule_id: rows.rule_id, claims: ["rule"], fields: ["height"]}]);
});

test("a containment probe moves the inner subject even when its leading edge is flush", () => {
  const rule = controlHeightRule({
    operator: { ...controlHeightRule().operator, id: OperatorId.SpatialRelation },
    subjects: [...controlHeightRule().subjects, ...answerTextRule().subjects],
    expected: { unit: "css-px", tolerance: 0.5, relation: { kind: "contains", outer: "answer", inner: "control" } },
  });
  const plan = mechanicalPlan(programFor([rule]), binding, [snapshot()]);
  expect(plan.probes.map(p => p.change)).toEqual(["outside control"]);
  expect(mechanicalPlan(programFor([rule]), binding, [snapshot({subjects: []})]).manual).toHaveLength(1);
});
