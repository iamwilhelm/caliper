import type { SetupInstruction, StateSetup } from "../core/dvl/setup";
import { DEFAULT_TEXT_SIZE_PX } from "../core/scope/scope";
import { SetupStepKind } from "../core/enums";
import type { MatrixPlan, MatrixState, Viewport } from "./matrix";

type Entry = {
  readonly route: StateSetup;
  readonly steps: readonly SetupInstruction[];
  readonly resume?: { readonly state: string; readonly skip: number };
};

// Width is known before navigation. DOM predicates stay in order alongside the
// operations that can change them. Resets at a new size specialize independently.
export function atWidth(route: StateSetup, width: number): readonly SetupInstruction[] {
  return route.steps.filter(s => s.guards.every(g => g.kind === "below" ? width < g.width : g.kind !== "from" || width >= g.width));
}

function extendsPrefix(prefix: readonly SetupInstruction[], steps: readonly SetupInstruction[]) {
  const key = ({ line: _, ...op }: SetupInstruction) => JSON.stringify(op);
  return prefix.length > 0 && prefix.length <= steps.length && prefix.every((op, i) => op === steps[i] || key(op) === key(steps[i]!));
}

/** A live page can only advance, never fork. Preserve declaration order and
 * consider only the most recent complete setup. Execution must also witness
 * the same load and a still-confirmed source after successful capture. */
export function planSetup(plan: MatrixPlan, arrival: Viewport, editing: boolean) {
  const routes = new Map(plan.setup?.map(r => [r.state_id, r]));
  const schedule = new Map<string, Entry>();
  if (!routes.size) return schedule;
  const { binding } = plan;
  let previous: { state: MatrixState; steps: readonly SetupInstruction[] } | undefined;
  for (const state of plan.states) {
    const id = state.state_id;
    const route = routes.get(id);
    const doc = state.document;
    const candidate = previous;
    previous = undefined;
    if (!route) continue;
    const steps = atWidth(route, arrival.w);
    const shared = route.mode === "shared" && !editing && doc && !doc.fault_trigger_ids?.length && !binding.fault_triggers?.length;
    const before = candidate?.state.document;
    const canContinue = shared && candidate && before && before.fixture_id === doc.fixture_id && before.harness_id === doc.harness_id
      && binding.states.find(b => b.state_id === id)?.readiness.policy_id === binding.states.find(b => b.state_id === candidate.state.state_id)?.readiness.policy_id
      && extendsPrefix(candidate.steps, steps);
    const resume = canContinue ? { state: candidate.state.state_id, skip: candidate.steps.length } : undefined;
    schedule.set(id, { route, steps, ...(resume ? { resume } : {}) });
    const keys = state.captures.filter(k => plan.viewports.some(v => v.w === k.viewport.w && v.h === k.viewport.h));
    // A subject screenshot may resize the viewport or scroll into view.
    const bound = binding.states.find(b => b.state_id === id);
    if (shared && !bound?.capture_subject && keys.length === 1 && keys[0]!.text_size_px === DEFAULT_TEXT_SIZE_PX && keys[0]!.viewport.w === arrival.w && keys[0]!.viewport.h === arrival.h
      && !plan.transitions.some(t => t.transition.from === id)
      && !binding.actions.some(a => a.expected_after_state === id)
      && !bound?.setup.some(s => s.kind === SetupStepKind.Scroll || s.kind === SetupStepKind.DataChange)) {
      previous = { state, steps };
    }
  }
  return schedule;
}
