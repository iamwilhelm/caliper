// NOTE SIS-1341 KTD3 / R7 / R8 / R10 / R15 / T3 — the cross-entry half of an outcome matrix's
// validation (S2). The schema refines each entry by class; this validator resolves the
// references the schema cannot see: a fault trigger must be declared in the binding AND applied
// by the entry's expected state, a healthy entry's state may carry no fault (the authoring half
// of "a healthy row cannot be closed from a fault-carrying state"), the healthy control must
// resolve to a healthy-class entry on the same surface and consumer, declared faces must be
// bound subjects, and matrix entries must have distinct source ids (rule selection and reconcile
// keys are keyed by source id). A list with no outcome entries validates unchanged — the check is
// additive. Failure blocks the run as `obligations-invalid`: a malformed matrix is not "nothing to
// check" (P-legacy-1: the matrix precedes QA).
import { OutcomeClass } from "../enums";
import { err, ok, type Result } from "../result";
import { faultStepOf, type Binding } from "../schema/binding-schema";
import type { Obligation, ObligationList } from "../schema/obligations-schema";

export type ObligationListProblem = { readonly path: string; readonly message: string };

function sameSurface(a: Obligation, b: Obligation): boolean {
  return a.applicability.surface === b.applicability.surface && a.applicability.consumer === b.applicability.consumer;
}

export function validateObligationList(list: ObligationList, binding: Binding): Result<ObligationList, ObligationListProblem> {
  const subjectIds = new Set(binding.subjects.map((s) => s.semantic_id));
  const stateIds = new Set(binding.states.map((s) => s.state_id));
  const triggerIds = new Set((binding.fault_triggers ?? []).map((t) => t.trigger_id));
  const assetIds = new Set((binding.observed_assets ?? []).map((a) => a.asset_id));
  const entries = list.obligations.map((o, i) => ({ o, i })).filter(({ o }) => o.outcome !== undefined);

  const seen = new Map<string, number>();
  for (const { o, i } of entries) {
    const prior = seen.get(o.source_obligation_id);
    if (prior !== undefined) {
      return err({ path: `obligations.${i}.source_obligation_id`, message: `matrix entries ${prior} and ${i} share source_obligation_id "${o.source_obligation_id}"; every outcome class cites its own promise (rules and reconcile keys are keyed by source id)` });
    }
    seen.set(o.source_obligation_id, i);
  }

  for (const { o, i } of entries) {
    const outcome = o.outcome!;
    const path = `obligations.${i}.outcome`;
    const state = outcome.expected_outcome.state;
    if (!stateIds.has(state)) return err({ path: `${path}.expected_outcome.state`, message: `expected state "${state}" is not a declared binding state` });
    // NOTE adversarial review of PR #591 (F-1): the rules are judged on the snapshot of
    // `applicability.state`, the classification on the snapshot of `expected_outcome.state`. If the
    // two differ, a "healthy" entry whose rules point at the rejection state has its error-face rules
    // pass on the fault snapshot while the healthy snapshot (clean, asset delivered) closes the row —
    // a healthy pass built from fault-state evidence. One state per entry, or nothing is judged.
    if (o.applicability.state !== state) {
      return err({ path: `${path}.expected_outcome.state`, message: `expected state "${state}" ≠ applicability.state "${o.applicability.state}"; an outcome entry is judged and classified on ONE state` });
    }
    for (const [face, id] of Object.entries(outcome.expected_outcome.faces ?? {})) {
      if (!subjectIds.has(id)) return err({ path: `${path}.expected_outcome.faces.${face}`, message: `face "${face}" names undeclared subject "${id}"` });
    }
    for (const [k, id] of (outcome.expected_outcome.absent ?? []).entries()) {
      if (!subjectIds.has(id)) return err({ path: `${path}.expected_outcome.absent.${k}`, message: `absent subject "${id}" is not a declared binding subject` });
    }
    const applied = faultStepOf(binding, state);
    switch (outcome.outcome_class) {
      case OutcomeClass.Healthy: {
        if (applied !== undefined) {
          return err({ path: `${path}.expected_outcome.state`, message: `healthy entry "${o.source_obligation_id}" expects state "${state}", whose setup applies fault trigger "${applied}"; a healthy row cannot be closed from a fault-carrying state (R15)` });
        }
        // The closing asset must be one the binding observes, or the row can never close and the
        // run-time message ("never delivered") would send the author to the network, not the JSON.
        const assetId = outcome.closing_asset!.asset_id;
        if (!assetIds.has(assetId)) return err({ path: `${path}.closing_asset.asset_id`, message: `closing_asset "${assetId}" names no declared binding observed_asset` });
        break;
      }
      case OutcomeClass.InducedFault: {
        const ref = outcome.fault_trigger_ref!;
        if (!triggerIds.has(ref)) return err({ path: `${path}.fault_trigger_ref`, message: `fault_trigger_ref "${ref}" names no declared binding trigger` });
        if (applied === undefined) return err({ path: `${path}.expected_outcome.state`, message: `induced-fault entry "${o.source_obligation_id}" expects state "${state}", which applies no fault step; the fault must be declared on the state (R8)` });
        if (applied !== ref) return err({ path: `${path}.fault_trigger_ref`, message: `fault_trigger_ref "${ref}" is not the trigger state "${state}" applies ("${applied}")` });
        const control = list.obligations.find((c) => c.source_obligation_id === outcome.healthy_control_ref);
        if (control === undefined || control.outcome === undefined) {
          return err({ path: `${path}.healthy_control_ref`, message: `healthy_control_ref "${outcome.healthy_control_ref}" resolves to no matrix entry in this list` });
        }
        if (control.outcome.outcome_class !== OutcomeClass.Healthy) {
          return err({ path: `${path}.healthy_control_ref`, message: `healthy_control_ref "${outcome.healthy_control_ref}" is a ${control.outcome.outcome_class} entry; only a healthy entry can be a control` });
        }
        if (!sameSurface(control, o)) {
          return err({ path: `${path}.healthy_control_ref`, message: `healthy_control_ref "${outcome.healthy_control_ref}" is on surface "${control.applicability.surface}" / consumer "${control.applicability.consumer}", not the fault entry's (same fixture and build, R4)` });
        }
        break;
      }
      case OutcomeClass.InvalidInput:
        if (applied !== undefined) {
          return err({ path: `${path}.expected_outcome.state`, message: `invalid-input entry "${o.source_obligation_id}" expects state "${state}", whose setup applies fault trigger "${applied}"; invalid input is not a fault (R22)` });
        }
        break;
    }
  }
  return ok(list);
}
