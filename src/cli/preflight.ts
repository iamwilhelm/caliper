import { fixtureInventory } from "./fixture-inventory";
import { citationName, defectPlan, renderDraft } from "../core/edits/defect-plan";
import { claimsOf } from "../core/edits/claims";
import { ruleStatesOf } from "../core/scope/scope";
import { boundaryProbes } from "../core/dvl/boundaries";
import { exampleList } from "../core/dvl/examples";
import { authoringHints, missingRoutes } from "./authoring";
import { DEFAULT_VIEWPORTS } from "../core/dvl/matrix";
import { programOnly } from "../core/dvl/compile";
import { specialize, readInputs } from "../core/dvl/program";
import { explain, batches, setupLines } from "./explain";
import { planCaptures } from "../core/plan/capture-plan";
import { editSource, loadEdits, LoadedEditKind } from "./edits-load";
import { editPlanOf, matrixPlanOf } from "./matrix";
import { prepareFiles, type RunOptions } from "./run-command";
import { err, ok, type Result } from "../core/result";

type Options = Pick<RunOptions, "contract" | "obligations" | "profile" | "edits" | "viewports" | "states">;

/** No browser or output directory. All edit estimates assume every planned capture succeeded. */
export function preflight(command: "draft" | "check" | "compile" | "explain", options: Options): Result<unknown, string> {
  const parsed = prepareFiles(options);
  if (!parsed.ok) return err(parsed.error.message);
  const { program, binding, obligations } = parsed.value;
  const issues = [...program.refusals, ...program.problems];
  if (issues.length)
    return err(
      issues
        .map((e) => {
          const span = "rule_id" in e ? program.claims.find((c) => c.rule_id === e.rule_id)?.span : undefined;
          return (span?.path ? span.path + ": " : "") + (span?.start ? "line " + span.start + " " : "") + ("message" in e ? e.message : e.rule_id + ": unknown operator " + e.id);
        })
        .join("\n"),
    );
  const source = editSource(options.edits, parsed.value.inlineEdits, "plan");
  if (!source.ok) return source;
  const compiled = programOnly(parsed.value);
  if (!compiled.ok) return compiled;
  if (command === "compile") {
    const { forms: _forms, obligations: _obligations, ...output } = program;
    // Literal operands are already present in the instruction stream.
    const claims = program.claims.map(({ expected: _expected, subjects: _subjects, operator: _operator, ...metadata }) => metadata);
    return ok({ ...output, claims });
  }

  if (command === "draft") {
    if (source.value) return err("This contract already has edits. Use check to inspect the existing plan.");
    if (!/^[\w.:-]+$/.test(program.id)) return err("Use a simple contract name before drafting defects.");
    return ok(renderDraft(program.id, defectPlan(program, binding)));
  }
  const states = options.states.length ? options.states : program.matrix?.states ?? binding.states.map((s) => s.state_id);
  const viewports = options.viewports.length ? options.viewports : program.matrix?.viewports ?? DEFAULT_VIEWPORTS;
  const unknown = states.filter((id) => !binding.states.some((s) => s.state_id === id));
  if (unknown.length) return err("unknown states: " + unknown.join(", "));
  const plan = planCaptures({ program, binding, obligations, requested_states: states, requested_viewports: viewports });
  const arrival_viewport = [...viewports].sort((a, b) => b.w - a.w || b.h - a.h)[0];
  const matrix = matrixPlanOf(binding, plan, { ...(program.setup && { setup: program.setup }), ...(arrival_viewport && { arrival_viewport }) });
  const cells = plan.states.flatMap((s) => s.captures.map((k) => ({ state_id: s.state_id, ...k })));
  for (const t of matrix.transitions) {
    for (const state_id of [t.transition.from, t.transition.to]) cells.push({ state_id, viewport: t.viewport, text_size_px: t.text_size_px });
  }
  let editFile;
  const edits = [];
  const setup = setupLines(matrix, "clean", false);
  const worklist = command === "explain" ? batches(program, matrix, "clean") : [];
  if (source.value !== undefined) {
    const loaded = loadEdits(source.value, { binding, program, obligations });
    if (!loaded.ok) return err(loaded.error);
    editFile = loaded.value;
    const problems = loaded.value.edits.flatMap(e => e.kind === LoadedEditKind.Broken ? [(e.edit_id ?? "defect") + ": " + e.error] : []);
    if (problems.length) return err(problems.join("\n"));
    for (const entry of loaded.value.edits) {
      if (entry.kind === LoadedEditKind.Broken) continue;
      const edit = entry.edit;
      const work = editPlanOf(matrix, cells, program.claims, edit.cites.id, edit.state);
      if (command === "explain") {
        setup.push(...setupLines(work, edit.edit_id, true));
        worklist.push(
          ...batches(
            specialize(program, (c) => c.source_obligation_id === edit.cites.id),
            work,
            edit.edit_id,
          ),
        );
      }
      edits.push({ edit_id: edit.edit_id, captures: work.states.reduce((n, s) => n + s.captures.length, 0), transitions: work.transitions.length });
    }
  }
  if (command === "explain") return ok(explain(program, worklist, setup));
  const lists = obligations.obligations.map(exampleList);
  const examples = lists.flatMap(list => list.examples);
  const movement = boundaryProbes(program);
  const rules = new Map(program.claims.map(c => [c.rule_id, c]));
  const targets = new Map<string, Set<string>>();
  for (const claim of program.claims) {
    const cite = citationName(program, claim);
    const states = targets.get(cite) ?? new Set<string>();
    const t = claim.applicability.transition;
    for (const state of t ? [t.from, t.to] : ruleStatesOf(claim, binding)) states.add(state);
    targets.set(cite, states);
  }
  const fixture = fixtureInventory(program, binding);
  return ok({
    mode: "plan",
    fixture_inventory: fixture.inventory,
    missing_routes: missingRoutes(program),
    defect_targets: [...targets].map(([cite, states]) => ({ cite, states: [...states] })),
    boundary_probes: movement,
    failure_examples: examples,
    example_diagnostics: lists.flatMap(list => list.problem ? [list.problem] : []),
    authoring_hints: [
      ...fixture.hints,
      ...authoringHints(program),
      ...(parsed.value.confirmation_hints ?? []).map(({ message }) => ({ kind: "action-text-confirmation", suggestion: message })),
    ],
    rules: rules.size,
    probe_claims: Object.fromEntries([...rules].map(([id, rule]) => [
      id, { file: rule.span.path, line: rule.span.start, states: rule.applicability.transition
        ? [rule.applicability.transition.from, rule.applicability.transition.to] : ruleStatesOf(rule, binding), claims: claimsOf(rule) },
    ])),
    defect_plan: defectPlan(program, binding, editFile, movement, examples),
    expanded_rules: program.claims.length,
    subjects: [...new Set(program.claims.flatMap((c) => readInputs(program, c.instruction).map((r) => r.subject)))],
    captures: plan.states.reduce((n, s) => n + s.captures.length, 0),
    transitions: matrix.transitions.length,
    edit_captures: edits.reduce((n, e) => n + e.captures, 0),
    edit_transitions: edits.reduce((n, e) => n + e.transitions, 0),
    plan,
    ...(setup.length ? { setup } : {}),
    edits,
  });
}
