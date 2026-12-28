// NOTE spec §5(b) / ADR-0094 D2 / R8 — a subject/state binding LOCATES; it never
// judges. The schema has no slot for an expected value, a comparison, or a
// callback, and decode rejects excess properties, so `expected`/`assert`/
// `callback` keys are mechanically unrepresentable (I7/AC6). A state's
// confirmation is an observation predicate the COLLECTOR evaluates — data, never
// a label the adapter asserts (R19/AC26).
import * as Schema from "effect/Schema";
import { AssetBoundary, FaultKind, FaultMechanism, SetupStepKind } from "../enums";
import { CardinalitySchema } from "../dvl/operands";
import {
  Arr,
  decodeWith,
  FiniteNumber,
  NonEmptyString,
  NonNegativeInteger,
  PositiveInteger,
  SchemaVersion,
} from "./decode";

// SIS-1341 moved `SetupStepKind` into enums.ts (one source for every closed set); the barrel
// export here keeps `src/index.ts` and every existing importer unchanged.
export { SetupStepKind };

export const APPLICATION_POLICY_ID = "app-ack-stable:v1";
export const READINESS_POLICY_ID = "fonts-raf2-stable:v1";

export enum ActionKind {
  Click = "click",
  Hover = "hover",
  Keys = "keys",
  NativeDisabledActivate = "native-disabled-activate",
}

export const ConfirmationSchema = Schema.Union(
  Schema.Struct({ subject: NonEmptyString, attribute: NonEmptyString, equals: Schema.String }),
  Schema.Struct({ subject: NonEmptyString, text: Schema.String }),
  Schema.Struct({ subject: NonEmptyString, count: NonNegativeInteger }),
);
export type Confirmation = typeof ConfirmationSchema.Type;

/** Observations of rendered content/paint; semantic attributes alone are not visible feedback. */
export const VisiblePredicateSchema = Schema.Struct({
  subject: NonEmptyString,
  observation: Schema.Union(
    Schema.Struct({ kind: Schema.Literal("text"), equals: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("style"), property: Schema.Literal("background-color", "color", "opacity", "transform"), equals: Schema.String }),
  ),
});
export type VisiblePredicate = typeof VisiblePredicateSchema.Type;
export const ScenarioReadinessSchema = Schema.Struct({ confirmation: ConfirmationSchema, timeout_ms: PositiveInteger });
export const ResponseDeclarationSchema = Schema.Union(
  Schema.Struct({ kind: Schema.Literal("immediate"), visible: VisiblePredicateSchema }),
  Schema.Struct({ kind: Schema.Literal("async"), pending: VisiblePredicateSchema, complete: VisiblePredicateSchema, completion_timeout_ms: PositiveInteger }),
  Schema.Struct({ kind: Schema.Literal("native-suppressed"), unchanged_state: NonEmptyString }),
);
export type ResponseDeclaration = typeof ResponseDeclarationSchema.Type;

// NOTE SIS-1816 KTD7 / ADR-0094:D63 — the builtin setup steps as a typed tuple: the production union keeps every
// member's static type, and `bindingSchemaWith` appends a later step's member to the same closed set.
const SETUP_STEP_MEMBERS = [
  Schema.Struct({ kind: Schema.Literal(SetupStepKind.Navigate), fixture_id: NonEmptyString }),
  Schema.Struct({
    kind: Schema.Literal(SetupStepKind.Viewport),
    w: PositiveInteger,
    h: PositiveInteger,
  }),
  Schema.Struct({ kind: Schema.Literal(SetupStepKind.Harness), harness_id: NonEmptyString }),
  // A fault step carries ONLY the trigger it names; the mechanism lives on the declaration (KTD2),
  // so the step cannot smuggle an inline mechanism or a script past the declaration's audit.
  Schema.Struct({ kind: Schema.Literal(SetupStepKind.Fault), trigger_id: NonEmptyString }),
  // NOTE SIS-1818 KTD2 / ADR-0094:D67 — a data-change step names the fixture's change and nothing else: the change's
  // writes live in the fixture, so the engine never carries (or reads) a product row.
  Schema.Struct({ kind: Schema.Literal(SetupStepKind.DataChange), change_id: NonEmptyString }),
  // NOTE SIS-1818 KTD2 / ADR-0094:D71 — a scroll step is a distance from where the subject is. `dx` has no schema
  // default: a default would add a key, and a decoded binding must stay deep-equal to its file (ADR-0094:D27).
  // `scrollAmountOf` is the one reader that treats an absent `dx` as 0.
  Schema.Struct({
    kind: Schema.Literal(SetupStepKind.Scroll),
    subject: NonEmptyString,
    dy: FiniteNumber,
    dx: Schema.optional(FiniteNumber),
  }),
] as const;
export const SetupStepSchema = Schema.Union(...SETUP_STEP_MEMBERS);
export type SetupStep = typeof SetupStepSchema.Type;
export type ScrollStep = Extract<SetupStep, { kind: SetupStepKind.Scroll }>;
export type DataChangeStep = Extract<SetupStep, { kind: SetupStepKind.DataChange }>;

/** A scroll step's distance on each axis; an absent `dx` is 0 (KTD2). */
export function scrollAmountOf(step: ScrollStep): { readonly dx: number; readonly dy: number } {
  return { dx: step.dx ?? 0, dy: step.dy };
}

// NOTE SIS-1341 KTD2 / R7 / R8 — a fault trigger is DATA the binding declares: which fault, by which
// request-layer mechanism, on which URL pattern, with which diagnostic message. The engine generates
// the stub Worker script from `message`; a `script`/`callback` key is unrepresentable (excess-property
// rejection), so no code token can enter a binding through this door either.
export const FaultTriggerSchema = Schema.Struct({
  trigger_id: NonEmptyString,
  fault_kind: Schema.Enums(FaultKind),
  mechanism: Schema.Enums(FaultMechanism),
  url_pattern: NonEmptyString,
  message: Schema.optional(NonEmptyString),
});
export type FaultTrigger = typeof FaultTriggerSchema.Type;

// NOTE SIS-1341 KTD5 — the served dependencies whose delivery the session records (URL, status,
// body hash). Declared here because the observer must be installed before navigation, and an asset
// nobody declared is an asset nobody can cite as closing evidence.
//
// NOTE SIS-1769 KTD1 / ADR-0094:D9 — `boundary` is optional and NOT defaulted by the schema: a decoded
// binding holds exactly the keys its file holds (an existing binding decodes to a value deep-equal to
// its input), and `assetBoundary` is the one place absence is read as `worker`. A value outside the
// closed set is a decode error — a typo such as "module" must block the run, never silently become a
// Worker asset. The field names the dependency's kind; it judges nothing (ADR-0094:D2).
export const ObservedAssetSchema = Schema.Struct({
  asset_id: NonEmptyString,
  url_pattern: NonEmptyString,
  boundary: Schema.optional(Schema.Enums(AssetBoundary)),
});
export type ObservedAsset = typeof ObservedAssetSchema.Type;

/** The asset's declared boundary; an asset that declares none is a Worker asset (ADR-0094:D9). */
export function assetBoundary(asset: ObservedAsset): AssetBoundary {
  return asset.boundary ?? AssetBoundary.Worker;
}

export const ActionSchema = Schema.Union(
  Schema.Struct({
    kind: Schema.Literal(ActionKind.Click),
    subject: NonEmptyString,
    position: Schema.optional(Schema.Struct({ x: NonNegativeInteger, y: NonNegativeInteger })),
  }),
  Schema.Struct({
    kind: Schema.Literal(ActionKind.NativeDisabledActivate),
    subject: NonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal(ActionKind.Hover), subject: NonEmptyString }),
  Schema.Struct({
    kind: Schema.Literal(ActionKind.Keys),
    keys: NonEmptyString,
    subject: Schema.optional(NonEmptyString),
  }),
);
export type Action = typeof ActionSchema.Type;

// NOTE SIS-1817 KTD9 / ADR-0094:D81 — a scope subject's `key` names the fixture table whose rows are its elements'
// records and the path to each record's key: a column, then object keys. `field` is a non-empty LIST of non-empty
// strings, so a column holding "." is one step and an index, wildcard or filter cannot be written
// (ADR-0094:D-legacy-1). A malformed key fails binding decode, as every binding defect does.
export const SubjectKeySchema = Schema.Struct({ table: NonEmptyString, field: Arr(NonEmptyString).pipe(Schema.minItems(1)) });
export type SubjectKey = typeof SubjectKeySchema.Type;

const BindingSubjectFields = {
  semantic_id: NonEmptyString,
  locator: NonEmptyString,
  expected_cardinality: CardinalitySchema,
  key: Schema.optional(SubjectKeySchema),
};
export const BindingSubjectSchema = Schema.Struct(BindingSubjectFields);

const bindingStateFieldsWith = <S extends Schema.Schema.Any>(step: S) => ({
  state_id: NonEmptyString,
  setup: Arr(step),
  readiness: Schema.Struct({ policy_id: NonEmptyString, timeout_ms: PositiveInteger }),
  confirmation: ConfirmationSchema,
  // Screenshot framing only. Evaluation still uses the declared viewport and
  // complete page snapshot; this subject may extend the captured artifact so
  // a reviewer can see the entire semantic surface.
  capture_subject: Schema.optional(NonEmptyString),
});
export const BindingStateSchema = Schema.Struct(bindingStateFieldsWith(SetupStepSchema));

export const BindingActionSchema = Schema.Struct({
  action_id: NonEmptyString,
  action: ActionSchema,
  expected_after_state: NonEmptyString,
  response: Schema.optional(ResponseDeclarationSchema),
});

const bindingFieldsWith = <Sub extends Schema.Schema.Any, State extends Schema.Schema.Any>(subject: Sub, state: State) => ({
  schema_version: SchemaVersion,
  binding_id: NonEmptyString,
  contract_id: NonEmptyString,
  consumer_id: NonEmptyString,
  subjects: Arr(subject),
  states: Arr(state),
  actions: Arr(BindingActionSchema),
  state_entry: Schema.optional(Schema.Literal("per-layout")),
  scenario_readiness: Schema.optional(ScenarioReadinessSchema),
  native_control_inventory: Schema.Struct({ scope_locator: NonEmptyString }),
  fault_triggers: Schema.optional(Arr(FaultTriggerSchema)),
  observed_assets: Schema.optional(Arr(ObservedAssetSchema)),
});
export const BindingSchema = Schema.Struct(bindingFieldsWith(BindingSubjectSchema, BindingStateSchema));
export type Binding = typeof BindingSchema.Type;

export const decodeBinding = decodeWith(BindingSchema);

/**
 * NOTE SIS-1816 KTD7 / ADR-0094:D63 — a later setup step is a new member of the closed setup-step union (a struct
 * with a literal `kind`, decoded as strictly as the builtins: a free-form string is not a step), and a binding
 * subject field is a new optional member of the subject struct. Both compose onto the builtin members; nothing
 * existing is edited. The runtime-array union loses the members' static types, so a composed binding is typed as a
 * `Binding` whose extra steps only their own per-kind check reads (`bindingValidatorWith`).
 */
export function bindingSchemaWith(extension: { readonly setup_steps: readonly Schema.Schema.Any[]; readonly subject: Schema.Struct.Fields }): Schema.Schema<Binding, unknown> {
  const subject = Schema.Struct({ ...BindingSubjectFields, ...extension.subject });
  const step = Schema.Union(...SETUP_STEP_MEMBERS, ...extension.setup_steps);
  return Schema.Struct(bindingFieldsWith(subject, Schema.Struct(bindingStateFieldsWith(step)))) as unknown as Schema.Schema<Binding, unknown>;
}

/** The fault trigger a declared state's setup applies (its single `fault` step), or undefined when the state applies none — the one binding fact both the obligation validator and the outcome classifier read. */
export function faultStepOf(binding: Binding, stateId: string): string | undefined {
  const state = binding.states.find((s) => s.state_id === stateId);
  for (const step of state?.setup ?? [])
    if (step.kind === SetupStepKind.Fault) return step.trigger_id;
  return undefined;
}

/** Namespace under which the CLI files a fault trigger's network witness in the served-asset observer; a declared asset may not use it. */
export const TRIGGER_WITNESS_PREFIX = "trigger:";
