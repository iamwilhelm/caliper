// NOTE SIS-1816 U7 / KTD9 / ADR-0094:D32 / ADR-0094:D55 / ADR-0094:D59 — the engine derives each state's captures
// from what the instances judged there need. Each requested state starts with its requested viewports at 16,
// plus the union of `needsOf` over every rule instance judged in it; each planned transition the same over its
// `from` state. The planner and the evaluator read the same `needsOf` (and the evaluator's own instance selection,
// `rowInstances`), so no instance is planned into a permanent `unverified`. For a contract with no lists every need
// is a requested viewport at 16. Per-layout setup can omit a layout only if neither assertions nor review need it.
// Pure: the CLI's matrix loop captures exactly what this returns.
import { rowInstances, statesOf, viewportClassOf } from "../evaluate/evaluate";
import type { Binding } from "../schema/binding-schema";
import type { ClaimSpec, TransitionRef } from "../dvl/operands";
import { requestedClaims, type Program } from "../dvl/program";
import type { ObligationList } from "../schema/obligations-schema";
import { DEFAULT_TEXT_SIZE_PX, effectiveWords, layoutOfWidth, layoutsOfRow, needsOf, rowLabelOf, scopeOf, viewportName, type CaptureKey, type Viewport } from "../scope/scope";
import { SetupStepKind, VerifierKind, ViewportClass, type Layout } from "../enums";
import { isSameAsRule, sameAsStateOf } from "../operators/same-as";

export type PlannedState = { readonly state_id: string; readonly captures: readonly CaptureKey[] };

/**
 * A transition and the captures planned for it. Entries are in capture order. One transition can appear in more than
 * one entry: the CLI has always driven a state's transitions in the order its rules name them, and a state's last
 * transition leaves its `to` state live for the next state (a dependent chain), so that order is kept rather than
 * regrouped. A key appears once per transition across all of its entries.
 */
export type PlannedTransition = { readonly transition: TransitionRef; readonly captures: readonly CaptureKey[] };
export type CapturePlan = { readonly states: readonly PlannedState[]; readonly transitions: readonly PlannedTransition[] };

// Include widths derived from rules, even if the caller didn't request their layout.
export function plannedClassesOf(plan: CapturePlan): readonly ViewportClass[] {
  const captures = [...plan.states, ...plan.transitions].flatMap(s => s.captures);
  return [...new Set(captures.map(k => viewportClassOf(k.viewport.w)))];
}

export type CapturePlanInput = {
  readonly program: Program;
  readonly obligations: ObligationList;
  readonly binding: Binding;
  readonly requested_states: readonly string[];
  readonly requested_viewports: readonly Viewport[];
};

const atDefaultSize = (viewport: Viewport): CaptureKey => ({ viewport, text_size_px: DEFAULT_TEXT_SIZE_PX });
const keyId = (k: CaptureKey): string => `${viewportName(k.viewport)}@${k.text_size_px}`;
const transitionId = (t: TransitionRef): string => `${t.from}|${t.action_id}|${t.to}`;

/** A viewport's name among `viewports`: its class, and its size too when several of them share that class. */
export const viewportLabel = (viewport: Viewport, viewports: readonly Viewport[]): string => {
  const cls = viewportClassOf(viewport.w);
  return viewports.filter((v) => viewportClassOf(v.w) === cls).length > 1 ? `${cls}-${viewport.w}x${viewport.h}` : cls;
};

export type TransitionAtViewport = { readonly transition: TransitionRef; readonly viewport: Viewport };

/**
 * The transitions a run drives at its requested viewports: one per (from, action, to, viewport) named by a transition
 * rule whose `from` state is requested AND whose source obligation requests its verifier kind, at each requested
 * viewport the rule's own label admits. A shared product contract carries every consumer's transitions; driving one
 * that no listed obligation can consume costs a document reload per requested viewport (the SIS-1318 landing run
 * spent 30 of its 45 page loads on other leaves' transitions and blew the run budget) and produces evidence no row
 * reads — `rule-never-evaluated` already ignores unlisted rules for the same reason. This is the base of a plan's
 * transitions; `planCaptures` adds what the instances' needs ask for beyond it.
 */
export function plannedTransitions(rules: readonly ClaimSpec[], obligations: ObligationList, states: readonly string[], viewports: readonly Viewport[]): Map<string, TransitionAtViewport> {
  const requested = requestedClaims(obligations);
  const wanted = new Map<string, TransitionAtViewport>();
  for (const r of rules) {
    const t = r.applicability.transition;
    if (t === undefined || !states.includes(t.from) || !requested(r)) continue;
    for (const viewport of viewports) {
      const observed = viewportClassOf(viewport.w);
      const declared = rowLabelOf(scopeOf(r.applicability));
      if (declared !== "both" && declared !== "any" && declared !== observed) continue;
      wanted.set(`${t.from}|${t.action_id}|${t.to}|${viewportLabel(viewport, viewports)}`, { transition: t, viewport });
    }
  }
  return wanted;
}

/** Append each key not already present, keeping first-seen order (a key is a viewport at a text size). */
function addKeys(into: CaptureKey[], keys: readonly CaptureKey[], present: Set<string>): void {
  for (const k of keys) {
    if (present.has(keyId(k))) continue;
    present.add(keyId(k));
    into.push(k);
  }
}

export function planCaptures(input: CapturePlanInput): CapturePlan {
  const { program, obligations, binding, requested_states, requested_viewports } = input;

  // KTD9: start with the requested viewport matrix at 16. Per-layout pages may
  // declare a state that exists in only one layout. Derive additional assertion
  // and paired keys below even when a row requires the other layout.
  const states = requested_states.map((state_id) => ({ state_id, captures: [] as CaptureKey[], present: new Set<string>() }));
  for (const s of states) {
    const setup = binding.state_entry === "per-layout"
      ? binding.states.find(state => state.state_id === s.state_id)?.setup.find(step => step.kind === SetupStepKind.Viewport)
      : undefined;
    const matching = setup ? requested_viewports.filter(v => layoutOfWidth(v.w) === layoutOfWidth(setup.w)) : requested_viewports;
    // Never silently drop a requested state when no matching width was supplied.
    addKeys(s.captures, (matching.length ? matching : requested_viewports).map(atDefaultSize), s.present);
  }

  // Transitions start from today's plan, in today's order: consecutive viewports of one transition share an entry.
  const transitions: { readonly transition: TransitionRef; readonly captures: CaptureKey[] }[] = [];
  const presentByTransition = new Map<string, Set<string>>();
  const presentFor = (t: TransitionRef): Set<string> => {
    const found = presentByTransition.get(transitionId(t));
    if (found !== undefined) return found;
    const fresh = new Set<string>();
    presentByTransition.set(transitionId(t), fresh);
    return fresh;
  };
  const entryFor = (t: TransitionRef, consecutiveOnly: boolean): { readonly transition: TransitionRef; readonly captures: CaptureKey[] } => {
    const found = consecutiveOnly ? transitions.slice(-1).find((e) => transitionId(e.transition) === transitionId(t)) : transitions.find((e) => transitionId(e.transition) === transitionId(t));
    if (found !== undefined) return found;
    const created = { transition: t, captures: [] as CaptureKey[] };
    transitions.push(created);
    return created;
  };
  for (const { transition, viewport } of plannedTransitions(program.claims, obligations, requested_states, requested_viewports).values()) {
    addKeys(entryFor(transition, true).captures, [atDefaultSize(viewport)], presentFor(transition));
  }

  // The union of what every instance judged in a state, or over a transition, needs (ADR-0094:D55).
  const sameAsLinks: SameAsLink[] = [];
  for (const obligation of obligations.obligations) {
    const clause = scopeOf(obligation.applicability);
    for (const { rule, row, states: judged } of rowInstances(obligation, program, binding)) {
      const words = effectiveWords(scopeOf(rule.applicability), clause);
      const need = needsOf(words, row, program, requested_viewports);
      const t = rule.applicability.transition;
      if (t === undefined) {
        // NOTE SIS-1818 KTD13 / ADR-0094:D74 — a same-as instance is judged against its other state's capture at each
        // of its keys, so for this derivation it counts as judged in that state too. A requested state list that
        // leaves the other state out plans nothing extra; the evaluator then reports the missing capture.
        const other = isSameAsRule(rule) ? sameAsStateOf(rule) : undefined;
        if (other !== undefined) sameAsLinks.push({ judged, other, range: layoutsOfRow(row).filter((l) => words.layouts.includes(l)) });
        for (const s of states) if (judged.includes(s.state_id) || s.state_id === other) addKeys(s.captures, need.keys, s.present);
        continue;
      }
      if (!requested_states.includes(t.from)) continue;
      const fresh = need.keys.filter((k) => !presentFor(t).has(keyId(k)));
      if (fresh.length > 0) addKeys(entryFor(t, false).captures, fresh, presentFor(t));
    }
  }

  // rowInstances covers mechanical claims only. Preserve requested widths
  // needed by a reviewer even when no assertion reads that layout.
  if (binding.state_entry === "per-layout") {
    for (const obligation of obligations.obligations) {
      if (obligation.not_applicable || !obligation.verifier_kinds.some(k => k === VerifierKind.Rendered || k === VerifierKind.Perceptual)) continue;
      const route = obligations.review_evidence_routes?.find(r => r.obligation_id === obligation.source_obligation_id);
      const names = route ? [...route.binding_states, ...(route.compare_across_layouts ?? [])] : statesOf(obligation);
      const witnesses = states.filter(s => names.includes(s.state_id));
      const scope = scopeOf(obligation.applicability);
      let keys = requested_viewports.filter(v => scope.layouts.includes(layoutOfWidth(v.w))).map(atDefaultSize);
      // One common viewport satisfies an independent packet. Prefer one
      // already scheduled across the route before adding any screenshots.
      if (rowLabelOf(scope) === ViewportClass.Any) {
        if (keys.some(k => witnesses.every(s => s.present.has(keyId(k))))) continue;
        keys = keys.slice(0, 1);
      }
      for (const s of witnesses) addKeys(s.captures, keys, s.present);
    }
  }

  // Transition measurements are fresh before/after DOM reads. Only state
  // captures write screenshots. Keep a source image for each layout the
  // transition adds, without taking extra shots for every width or size.
  const byId = new Map(states.map((s) => [s.state_id, s]));
  for (const { transition, captures } of transitions) {
    const source = byId.get(transition.from)!;
    for (const key of captures) {
      const layout = layoutOfWidth(key.viewport.w);
      if (!source.captures.some(c => layoutOfWidth(c.viewport.w) === layout)) {
        addKeys(source.captures, [key], source.present);
      }
    }
  }

  // NOTE SIS-1818 review i-5jar / ADR-0094:D32 / ADR-0094:D74 — a rule is judged in every capture of its state in its
  // range, including keys OTHER rules add there (a by-width rule's extra widths, a by-size rule's extra sizes), and each
  // of those captures needs a partner in the same-as rule's other state. Its own need keys alone would leave them
  // unpartnered. Copying one state's keys into another can grow a state that is itself judged by another same-as rule,
  // so this repeats until no state gains a key; it terminates because keys only grow and come from a finite set.
  for (let grew = true; grew; ) {
    grew = false;
    for (const link of sameAsLinks) {
      const into = byId.get(link.other);
      if (into === undefined) continue;
      for (const s of states) {
        if (s === into || !link.judged.includes(s.state_id)) continue;
        const before = into.captures.length;
        addKeys(into.captures, s.captures.filter((k) => link.range.includes(layoutOfWidth(k.viewport.w))), into.present);
        if (into.captures.length > before) grew = true;
      }
    }
  }
  return { states: states.map(({ state_id, captures }) => ({ state_id, captures })), transitions };
}

/** A same-as instance: the states it is judged in, the state it is compared against, and its layout range. */
type SameAsLink = { readonly judged: readonly string[]; readonly other: string; readonly range: readonly Layout[] };
