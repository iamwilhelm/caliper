import { OperatorId } from "../enums";
import type { Snapshot, TransitionCapture } from "../schema/snapshot-schema";
import type { ResolvedRule } from "../profile/profile-resolve";
import { layoutOfWidth, scopeOf } from "../scope/scope";
import { OutcomeKind } from "../operators/outcome";
import { RectField, evaluateStableGeometry } from "../operators/stable-geometry";
import type { Program } from "./program";

// Draft once during design. The reviewed limit lives in the defect, independent
// of later changes to the implementation or assertion. Never refresh it on run.
export function boundaryProbes(program: Program) {
  return program.claims.flatMap(c => {
    const t = c.applicability.transition;
    const fields = c.expected.stable_fields;
    if (c.operator.id !== OperatorId.StableGeometry || !t || !Array.isArray(fields)) return [];
    return c.subjects.flatMap(s => fields.flatMap(axis => {
      if (axis !== RectField.X && axis !== RectField.Y) return [];
      const subject = s.semantic_id;
      const tolerance = Number(c.expected.tolerance);
      return [{
        rule_id: c.rule_id, clause: c.source_obligation_id, revision: c.source_revision,
        state: t.to, subject, axis, tolerance,
        change: `${subject} { ${axis}: beyond ${tolerance}px; }`,
      }];
    }));
  });
}

export type Boundary = { axis: "x" | "y"; tolerance: number };

// Exercise the same comparator as live geometry, on both sides of the
// independently approved limit. The browser separately exercises the locator,
// transition, measurement and a displacement just outside that limit.
export function movementSamples(limit: number) {
  const outside = limit + 0.5;
  return [
    { delta: 0, pass: true },
    ...[1, -1].flatMap(sign => [
      { delta: sign * limit, pass: true },
      { delta: sign * outside, pass: false },
      ...(limit < 18 ? [{ delta: sign * 18, pass: false }] : []),
    ]),
  ];
}

// Use the collected subject inventory and frames but generate a separate
// controlled pair at an exact origin. These observations never enter a report.
export function exerciseBoundary(rule: ResolvedRule, template: Snapshot, subject: string, { axis, tolerance }: Boundary) {
  const shifted = (delta: number): Snapshot => ({
    ...template,
    subjects: template.subjects.map(s => s.semantic_id !== subject ? s : {
      ...s, elements: s.elements.map(el => ({ ...el, rect: { ...el.rect, [axis]: delta } })),
    }),
  });
  const origin = shifted(0);
  for (const { delta, pass } of movementSamples(tolerance)) {
    const outcome = evaluateStableGeometry(rule, origin, shifted(delta));
    if (outcome.kind !== (pass ? OutcomeKind.Satisfied : OutcomeKind.Violated))
      return `${subject}.${axis} at ${delta}px should ${pass ? "pass" : "fail"} with ±${tolerance}px. Got ${outcome.kind}.`;
  }
}

// A grouped rule can fail on a sibling or a different axis. Require the
// intended displacement in an actual edited transition before giving credit.
export function movementProblem(rule: ResolvedRule, captures: readonly TransitionCapture[], subject: string, boundary: Boundary) {
  const t = rule.applicability.transition!;
  for (const {action_id, before, after} of captures) {
    if (action_id !== t.action_id || before.state_id !== t.from || after.state_id !== t.to ||
        !scopeOf(rule.applicability).layouts.includes(layoutOfWidth(before.environment.viewport.w))) continue;
    const result = evaluateStableGeometry(rule, before, after);
    if (result.kind !== OutcomeKind.Violated || !Array.isArray(result.observed) ||
        !result.observed.some(move => move.subject === subject && move.field === boundary.axis)) continue;
    return exerciseBoundary(rule, before, subject, boundary);
  }
  return `No measured movement beyond ±${boundary.tolerance}px for ${subject}.${boundary.axis} on ${t.action_id}. Check the selector and applied translation.`;
}
