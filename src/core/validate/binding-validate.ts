// NOTE ADR-0094 D2 / R8 / I7 / AC6 / AC26 — bindings locate; they never judge. The
// schema's excess-property rejection is what makes `expected`/`assert`/`callback`
// unrepresentable; this validator adds the referential checks the schema cannot:
// unique semantic ids and state ids, confirmations that name a declared subject
// (a confirmation is an observation the collector evaluates — a bare label is
// not one), actions that target declared subjects and declared after-states.
import { CardinalityKind, FaultMechanism, SetupStepKind } from "../enums";
import { err, ok, type Result } from "../result";
import type * as Schema from "effect/Schema";
import { ActionKind, type Binding, bindingSchemaWith, decodeBinding, scrollAmountOf, type ScrollStep, type SetupStep, TRIGGER_WITNESS_PREFIX } from "../schema/binding-schema";
import { decodeWith } from "../schema/decode";

/** A pattern that would intercept the document itself is the source-mutating trigger R22/IT8 forbids. */
const DOCUMENT_WIDE_PATTERNS = new Set(["**", "*", "**/*", "*/**"]);

export type BindingProblem = { readonly path: string; readonly message: string };

// NOTE SIS-1816 KTD7 / ADR-0094:D63 — a setup step is a member of the closed step union AND a case of this per-kind
// check: a builtin kind is checked by the exhaustive switch, a later step by its own `check`, so a step that decodes
// is always validated when the binding loads. A check's `path` is relative to the step it names.
export type SetupStepExtension = {
  readonly kind: string;
  readonly schema: Schema.Schema.Any;
  readonly check: (step: unknown, binding: Binding) => BindingProblem | undefined;
};
export type BindingExtension = { readonly setup_steps?: readonly SetupStepExtension[]; readonly subject?: Schema.Struct.Fields };

/** The builtin kinds' own checks; exhaustive, so a new builtin kind does not compile until it has a case. */
function builtinStepProblem(step: SetupStep, stateId: string, triggerIds: ReadonlySet<string>, binding: Binding): BindingProblem | undefined {
  switch (step.kind) {
    case SetupStepKind.Scroll:
      return scrollStepProblem(step, stateId, binding);
    case SetupStepKind.DataChange:
      // Shape only (ADR-0094:D67): the engine never reads the fixture's changes, so the page owns whether the id exists.
      return undefined;
    case SetupStepKind.Fault:
      return triggerIds.has(step.trigger_id) ? undefined : { path: "trigger_id", message: `state "${stateId}" applies undeclared fault trigger "${step.trigger_id}"` };
    case SetupStepKind.Navigate:
    case SetupStepKind.Viewport:
    case SetupStepKind.Harness:
      return undefined;
  }
}

// NOTE SIS-1818 KTD2 / ADR-0094:D71 — the scroll step's load refusals. A scroll moves exactly one element, so its
// subject must be declared and declared `one`; a step that moves nothing on either axis states no scroll at all.
function scrollStepProblem(step: ScrollStep, stateId: string, binding: Binding): BindingProblem | undefined {
  const subject = binding.subjects.find((s) => s.semantic_id === step.subject);
  if (subject === undefined) return { path: "subject", message: `state "${stateId}" scrolls undeclared subject "${step.subject}"` };
  if (subject.expected_cardinality.kind !== CardinalityKind.One)
    return { path: "subject", message: `state "${stateId}" scrolls subject "${step.subject}", which is declared "${subject.expected_cardinality.kind}"; a scroll subject must be declared "one"` };
  const { dx, dy } = scrollAmountOf(step);
  if (dx === 0 && dy === 0) return { path: "dy", message: `state "${stateId}" scrolls subject "${step.subject}" by 0 on both axes` };
  return undefined;
}

/** A builtin binding decodes with the typed builtin schema; a composed one with its extension's members added. */
export function bindingValidatorWith(extension: BindingExtension): (input: unknown) => Result<Binding, BindingProblem> {
  const steps = extension.setup_steps ?? [];
  const decode = steps.length === 0 && extension.subject === undefined ? decodeBinding : decodeWith(bindingSchemaWith({ setup_steps: steps.map((x) => x.schema), subject: extension.subject ?? {} }));
  return (input) => {
    const decoded = decode(input);
    if (!decoded.ok) return err({ path: decoded.error.path, message: decoded.error.message });
    return checkBinding(decoded.value, steps);
  };
}

export const validateBinding = bindingValidatorWith({});

function checkBinding(b: Binding, steps: readonly SetupStepExtension[]): Result<Binding, BindingProblem> {
  const subjectIds = new Set<string>();
  for (const [i, s] of b.subjects.entries()) {
    if (subjectIds.has(s.semantic_id)) return err({ path: `subjects.${i}.semantic_id`, message: `duplicate semantic_id "${s.semantic_id}"` });
    subjectIds.add(s.semantic_id);
    if (s.expected_cardinality.kind === CardinalityKind.Exactly && !(s.expected_cardinality.n > 0)) {
      return err({ path: `subjects.${i}.expected_cardinality.n`, message: "Exactly needs a positive integer" });
    }
  }

  // SIS-1341 KTD2 — fault triggers are declared once, by unique id; a stub needs the message the
  // engine renders into the diagnostic; a document-wide pattern can never be a fault trigger.
  const triggerIds = new Set<string>();
  for (const [i, t] of (b.fault_triggers ?? []).entries()) {
    if (triggerIds.has(t.trigger_id)) return err({ path: `fault_triggers.${i}.trigger_id`, message: `duplicate trigger_id "${t.trigger_id}"` });
    triggerIds.add(t.trigger_id);
    if (t.mechanism === FaultMechanism.RouteFulfillStub && t.message === undefined) {
      return err({ path: `fault_triggers.${i}.message`, message: `trigger "${t.trigger_id}" uses route-fulfill-stub and needs a message (the stub's diagnostic IS the message)` });
    }
    if (DOCUMENT_WIDE_PATTERNS.has(t.url_pattern.trim())) {
      return err({ path: `fault_triggers.${i}.url_pattern`, message: `trigger "${t.trigger_id}" url_pattern "${t.url_pattern}" would intercept the document itself; a fault acts on a served dependency, never on the source (R22)` });
    }
  }
  const assetIds = new Set<string>();
  for (const [i, a] of (b.observed_assets ?? []).entries()) {
    if (assetIds.has(a.asset_id)) return err({ path: `observed_assets.${i}.asset_id`, message: `duplicate asset_id "${a.asset_id}"` });
    if (a.asset_id.startsWith(TRIGGER_WITNESS_PREFIX)) return err({ path: `observed_assets.${i}.asset_id`, message: `asset_id "${a.asset_id}" uses the reserved "${TRIGGER_WITNESS_PREFIX}" namespace (fault-trigger witnesses)` });
    assetIds.add(a.asset_id);
  }

  const stateIds = new Set<string>();
  for (const [i, st] of b.states.entries()) {
    if (stateIds.has(st.state_id)) return err({ path: `states.${i}.state_id`, message: `duplicate state_id "${st.state_id}"` });
    stateIds.add(st.state_id);
    if (!subjectIds.has(st.confirmation.subject)) {
      return err({ path: `states.${i}.confirmation.subject`, message: `confirmation names undeclared subject "${st.confirmation.subject}"` });
    }
    if (st.capture_subject !== undefined && !subjectIds.has(st.capture_subject)) {
      return err({ path: `states.${i}.capture_subject`, message: `capture subject names undeclared subject "${st.capture_subject}"` });
    }
    for (const [j, step] of st.setup.entries()) {
      const extension = steps.find((x) => x.kind === (step.kind as string));
      const problem = extension !== undefined ? extension.check(step, b) : builtinStepProblem(step, st.state_id, triggerIds, b);
      if (problem !== undefined) return err({ path: `states.${i}.setup.${j}${problem.path.length > 0 ? `.${problem.path}` : ""}`, message: problem.message });
    }
  }

  const actionIds = new Set<string>();
  if (b.scenario_readiness !== undefined && !subjectIds.has(b.scenario_readiness.confirmation.subject))
    return err({ path: "scenario_readiness.confirmation.subject", message: "readiness names an undeclared subject" });
  for (const [i, a] of b.actions.entries()) {
    // An action is addressed by id from transitions and evidence routes; two declarations under one id
    // leave which one ran unrecorded (adversarial review, PR #628 — the shipped binding carried one).
    if (actionIds.has(a.action_id)) return err({ path: `actions.${i}.action_id`, message: `duplicate action_id "${a.action_id}"` });
    actionIds.add(a.action_id);
    if (!stateIds.has(a.expected_after_state)) {
      return err({ path: `actions.${i}.expected_after_state`, message: `expected_after_state "${a.expected_after_state}" is not a declared state` });
    }
    const target = a.action.subject;
    if (target !== undefined && !subjectIds.has(target)) {
      return err({ path: `actions.${i}.action.subject`, message: `action targets undeclared subject "${target}"` });
    }
    const response = a.response;
    if (response !== undefined) {
      if ((a.action.kind === ActionKind.NativeDisabledActivate) !== (response.kind === "native-suppressed"))
        return err({ path: `actions.${i}.response.kind`, message: "native-disabled input requires suppression evidence; enabled input requires visible response" });
      if (response.kind === "native-suppressed") {
        if (!stateIds.has(response.unchanged_state) || response.unchanged_state !== a.expected_after_state)
          return err({ path: `actions.${i}.response.unchanged_state`, message: "suppression requires a declared unchanged after-state" });
      } else {
        for (const predicate of response.kind === "immediate" ? [response.visible] : [response.pending, response.complete])
          if (!subjectIds.has(predicate.subject))
            return err({ path: `actions.${i}.response`, message: "visible response names an undeclared subject" });
      }
    }
  }

  return ok(b);
}
