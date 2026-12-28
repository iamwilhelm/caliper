import { specialize, type Program } from "../core/dvl/program";
import { isSameAsRule, sameAsStateOf } from "../core/operators/same-as";
import type { Binding } from "../core/schema/binding-schema";
import { ruleStatesOf } from "../core/scope/scope";
import { type EditsFile, LoadedEditKind } from "./edits-load";

// Only reduce requested entries. The ordinary capture planner still adds
// required widths, text sizes and before/after captures within each entry.
export function focusScope(selected: Program, binding: Binding, compiled: Program) {
  const entries = new Set<string>();
  const targets = new Map<string, Set<string>>();
  for (const claim of selected.claims) {
    const clause = claim.source_obligation_id;
    const states = targets.get(clause) ?? new Set<string>();
    targets.set(clause, states);
    const t = claim.applicability.transition;
    if (t) {
      entries.add(t.from);
      states.add(t.from);
      states.add(t.to);
    } else {
      for (const id of ruleStatesOf(claim, binding)) {
        entries.add(id);
        states.add(id);
      }
      const other = isSameAsRule(claim) && sameAsStateOf(claim);
      if (other) entries.add(other);
    }
  }
  // The edit names a clause and state, not necessarily a rule. A width
  // defect can share both with a height check. Keep the sibling judges, but
  // only the selected rule must prove its own coverage in the preview.
  const program = specialize(compiled, claim => {
    const states = targets.get(claim.source_obligation_id);
    if (!states) return false;
    const t = claim.applicability.transition;
    return t ? states.has(t.from) || states.has(t.to) : ruleStatesOf(claim, binding).some(id => states.has(id));
  });
  for (const claim of program.claims) {
    const t = claim.applicability.transition;
    if (t) entries.add(t.from);
    const other = isSameAsRule(claim) && sameAsStateOf(claim);
    if (other) entries.add(other);
  }
  function relevant(file: EditsFile): EditsFile {
    return { ...file, edits: file.edits.filter(item => {
      if (item.kind === LoadedEditKind.Broken) return !item.cites || targets.has(item.cites.id);
      const e = item.edit;
      const rules = e.boundary_rules;
      return targets.get(e.cites.id)?.has(e.state) &&
        (!rules || selected.claims.some(c => rules.includes(c.rule_id)));
    }) };
  }
  return { program, entries, relevant };
}
