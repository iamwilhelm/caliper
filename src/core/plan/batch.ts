import type { Fields } from "../dvl/measurements";
import type { TransitionRef } from "../dvl/operands";
import { readInputs, type Program } from "../dvl/program";
import { statesOf } from "../evaluate/evaluate";
import { declaredStates, effectiveWords, layoutOfWidth, scopeOf, type Viewport } from "../scope/scope";

type ActionCapture = { readonly transition: TransitionRef; readonly side: "before" | "after" };

const sameAction = (a: TransitionRef, b: TransitionRef) =>
  a.from === b.from && a.action_id === b.action_id && a.to === b.to;

/**
 * One concrete browser observation. The exact dimensions identify this batch,
 * including each half of a pair. A rule is judged at EVERY captured size in
 * range, even if another rule demanded that width or text size. needsOf defines
 * the minimum coverage, so using it as a filter here would hide defects.
 */
export function batchFor(program: Program, state: string, viewport: Viewport, text_size_px: number, action?: ActionCapture) {
  const layout = layoutOfWidth(viewport.w);
  const clauses = new Map(program.obligations.obligations.map(o => [o.source_obligation_id, o]));
  const index = new Map<string, Set<string>>();
  const instructions = new Set<number>();
  const include = ({ instruction, subject, field }: ReturnType<typeof readInputs>[number]) => {
    if (instructions.has(instruction)) return;
    instructions.add(instruction);
    const set = index.get(subject) ?? new Set<string>();
    set.add(field);
    index.set(subject, set);
  };

  for (const evidence of program.evidence) {
    if (evidence.state === state) readInputs(program, evidence.instruction).forEach(include);
  }
  for (const claim of program.claims) {
    const app = claim.applicability;
    const clause = clauses.get(claim.source_obligation_id);
    if (!clause || clause.not_applicable || !clause.verifier_kinds.includes(claim.verifier_kind)) continue;
    const scope = effectiveWords(scopeOf(app), scopeOf(clause.applicability));
    if (!scope.layouts.includes(layout)) continue;
    const states = statesOf(clause);
    if (app.transition) {
      if (!action || !sameAction(app.transition, action.transition)) continue;
      if (states.length > 1 && !states.includes(app.transition.from)) continue;
      for (const read of readInputs(program, claim.instruction)) {
        if (read.side === action.side) include(read);
      }
      continue;
    }
    // Both sides of an action can also serve as the state's own evidence, e.g.
    // after a resize loses confirmation. Keep every applicable state read here.
    const named = declaredStates(claim);
    const own = (named === "all" || named.includes(state)) && (states.length === 1 || states.includes(state));
    const other = claim.expected.same_as?.state === state;
    if (!own && !other) continue;
    for (const read of readInputs(program, claim.instruction)) {
      if ((own && read.side === "single") || (other && read.side === "other")) include(read);
    }
  }
  const fields: Fields = Object.fromEntries([...index].map(([id, names]) => [id, [...names].sort()]));
  return { state, viewport, text_size_px, ...action, fields, instructions: [...instructions].sort((a, b) => a - b) };
}

export function fieldsFor(program: Program, state: string, viewport: Viewport, text_size_px: number, action?: ActionCapture): Fields {
  return batchFor(program, state, viewport, text_size_px, action).fields;
}
