import { OperatorId } from "../enums";
import { canonicalJson, freezeDeep } from "../identity";
import { boundsOf, type Bounds, isMeasurement, UNIT_FOR, type Measurement } from "../operators/numeric-range";
import { BUILTIN_FORMS, OPERATIONS, ruleSubjectsOf, type RuleFormDefinition } from "../operators/registry";
import type { ResolvedRule } from "../profile/profile-resolve";
import type { Binding } from "../schema/binding-schema";
import type { ObligationList } from "../schema/obligations-schema";
import type { Profile } from "../schema/profile-schema";
import { loadRefusals, RefusalScope, type LoadRefusal } from "../validate/load-refusals";
import type { ExecutionMatrix } from "./matrix";
import type { StateSetup } from "./setup";
import { mandatory } from "./measurements";
import type { Cardinality, ClaimSpec, Declaration, Dimensions, Expected } from "./operands";
import { conflicts, validateClaim, type ContractProblem } from "./validate";

export type Span = { readonly use?: { readonly path?: string; readonly line: number }; readonly path?: string; readonly start: number; readonly end: number };
type Side = "single" | "before" | "after" | "other";
type Read = { readonly instruction: number; readonly subject: string; readonly field: string; readonly side: Side };

// Positions are value IDs. Every input is defined earlier, with a single type.
// A selection is relative to the current capture. Only the instruction, never its
// result, is shared when the same code runs at another width, state or edit.
export type Instruction =
  | { readonly op: "select"; readonly subject: string; readonly side: Side }
  | { readonly op: "read"; readonly input: number; readonly field: string }
  | {
      readonly op: "measure";
      readonly input: number;
      readonly measurement: Measurement;
      readonly cardinality: Cardinality;
      readonly unit: (typeof UNIT_FOR)[Measurement];
    }
  | { readonly op: "assert.range"; readonly input: number; readonly evidence: readonly number[]; readonly bounds: Bounds }
  | {
      readonly op: "assert";
      readonly operator: OperatorId;
      readonly version: string;
      readonly inputs: readonly number[];
      readonly expected: Expected;
      readonly subjects: ResolvedRule["subjects"];
      readonly capability: ResolvedRule["capability_required"];
    }
  | { readonly op: "invalid"; readonly rule_id: string };

export type CompiledClaim = ResolvedRule & { readonly instruction: number; readonly span: Span };
export type Program = Dimensions & {
  readonly document_id: string;
  readonly evidence_class?: "fixture-based";
  readonly id: string;
  readonly version: string;
  readonly revision: string;
  readonly setup?: readonly StateSetup[];
  readonly matrix?: ExecutionMatrix;
  readonly instructions: readonly Instruction[];
  readonly claims: readonly CompiledClaim[];
  readonly evidence: readonly { readonly state: string; readonly reason: string; readonly instruction: number }[];
  readonly problems: readonly ContractProblem[];
  readonly refusals: readonly LoadRefusal[];
  readonly forms: readonly RuleFormDefinition[];
  readonly obligations: ObligationList;
};

type Inputs = { binding: Binding; profile: Profile; obligations: ObligationList; forms?: readonly RuleFormDefinition[] };

/** Scope conflicts, transitions and diagnostics to claims this ledger can consume. */
export function requestedClaims(obligations: ObligationList) {
  const kinds = new Map(obligations.obligations.map(o => [o.source_obligation_id, o.verifier_kinds]));
  return (claim: ClaimSpec) => kinds.get(claim.source_obligation_id)?.includes(claim.verifier_kind) === true;
}

/** ADR-0094:D60 — lint the pins independently of lowering. A run keeps each authored revision
 * and reports any unlisted citation without creating an obligation for it. */
export function citationDiagnostics(program: Program, obligations = program.obligations) {
  const listed = new Map(obligations.obligations.map(o => [o.source_obligation_id, o]));
  const issues = [];
  for (const { rule_id, source_obligation_id: id, verifier_kind, source_revision, span } of program.claims) {
    const obligation = listed.get(id);
    const requested = obligation?.verifier_kinds.includes(verifier_kind);
    if (requested && obligation?.source_revision === source_revision) continue;
    const location = (span.path ? span.path + ": " : "") + (span.start ? "line " + span.start + " " : "") + "rule " + rule_id;
    if (!obligation) issues.push({ code: "contract-invalid:unlisted-obligation", message: `${location} cites unknown clause ${id}, outside the applicable obligation list (R25)` });
    else if (!requested) issues.push({ code: "contract-invalid:unrequested-verifier", message: `${location}: ${id} does not request ${verifier_kind}. Requested evidence: ${obligation.verifier_kinds.join(", ")}. Preserve the assertion on an applicable route.` });
    else issues.push({ code: "stale-citation", message: `${location} has a stale revision for ${id}: cited ${source_revision}, listed ${obligation.source_revision}` });
  }
  return issues;
}

type Options = Dimensions & {
  id?: string;
  document_id?: string;
  evidence_class?: "fixture-based";
  version?: string;
  revision?: string;
  spans?: ReadonlyMap<string, Span>;
  origins?: ReadonlyMap<string, readonly string[]>;
  setup?: readonly StateSetup[];
  matrix?: ExecutionMatrix;
};

export function readInputs(program: Program, root: number): readonly Read[] {
  const op = program.instructions[root]!;
  switch (op.op) {
    case "select":
    case "invalid":
      return [];
    case "measure":
      return readInputs(program, op.input);
    case "assert.range":
      return [op.input, ...op.evidence].flatMap((input) => readInputs(program, input));
    case "assert":
      return op.inputs.flatMap((input) => readInputs(program, input));
    case "read": {
      const select = program.instructions[op.input]!;
      if (select.op !== "select") throw Error("read requires a selection");
      return [{ instruction: root, subject: select.subject, side: select.side, field: op.field }];
    }
  }
}

function emitter(forms: readonly RuleFormDefinition[]) {
  const instructions: Instruction[] = [];
  const ids = new Map<string, number>();
  const emit = (op: Instruction) => {
    const key = canonicalJson(op);
    const existing = ids.get(key);
    if (existing !== undefined) return existing;
    const id = instructions.push(op) - 1;
    ids.set(key, id);
    return id;
  };
  const read = (side: Side, subject: string, field: string) => emit({ op: "read", input: emit({ op: "select", subject, side }), field });
  function lower(rule: ResolvedRule): number {
    const id = rule.operator.id as OperatorId;
    const transition = rule.applicability.transition;
    const primary = transition ? "after" : "single";
    const { expected, subjects } = rule;
    // Explicitly installed test forms can consume full immutable observations.
    // No DVL document can install a form or opt itself into wildcard reads.
    const operation = Object.hasOwn(OPERATIONS, id) ? OPERATIONS[id] : undefined;
    const fields = operation ? operation.reads(rule) : Object.fromEntries(ruleSubjectsOf(rule, forms).map((s) => [s.semantic_id, ["*"]]));
    const inputs: number[] = [];
    let metric: number | undefined;
    for (const [subject, names] of Object.entries(fields)) {
      const both = operation?.sides === "transition";
      if (transition && !both) inputs.push(read("before", subject, "resolved_count"));
      for (const name of names) {
        const value = read(primary, subject, name);
        if (id === OperatorId.NumericRange && name !== "scope") metric = value;
        else inputs.push(value);
        if (operation?.sides === "pair") inputs.push(read("other", subject, name));
        if (transition && (name === "scope" || both)) {
          inputs.push(read("before", subject, name));
        }
      }
    }
    if (id === OperatorId.NumericRange && isMeasurement(expected.measurement)) {
      const measurement = expected.measurement;
      const subject = subjects[0]!;
      if (metric === undefined) throw Error("numeric-range lacks a measurement");
      const value = emit({ op: "measure", input: metric, measurement, cardinality: subject.cardinality, unit: UNIT_FOR[measurement] });
      return emit({ op: "assert.range", input: value, evidence: inputs, bounds: boundsOf(expected) });
    }
    return emit({ op: "assert", operator: id, version: rule.operator.version, inputs, expected, subjects, capability: rule.capability_required });
  }
  return { instructions, read, lower, reject: (rule_id: string) => emit({ op: "invalid", rule_id }) };
}

/** Compile declarations once. Validation, role resolution and lowering are shared
 * by all citations. Only the ledger identity and attribution vary per use. */
export function assemble(declarations: readonly Declaration[], inputs: Inputs, options: Options = {}): Program {
  const { binding, profile, obligations, forms = BUILTIN_FORMS } = inputs;
  const { spans, origins, document_id = "", evidence_class, id = binding.contract_id, version = "1", revision = "" } = options;
  const dimensions: Dimensions = {
    ...(options.widths ? { widths: [...options.widths] } : {}),
    ...(options.text_sizes ? { text_sizes: [...options.text_sizes] } : {}),
  };
  const refusals = loadRefusals({ declarations, ...dimensions }, obligations, binding, forms, profile);
  const refused = new Set(refusals.flatMap((r) => (r.scope === RefusalScope.Rule ? [r.rule_id] : [])));
  const problems: ContractProblem[] = [];
  const code = emitter(forms);
  const claims: CompiledClaim[] = [];
  const valid: ResolvedRule[] = [];
  const requested = requestedClaims(obligations);
  for (const { cites, ...operands } of declarations) {
    const first = cites[0];
    if (!first) continue;
    const spec = { ...operands, source_obligation_id: first.id, source_revision: first.revision };
    const checked = validateClaim(spec, profile, forms);
    problems.push(...checked.problems);
    const resolved = checked.resolved ?? { ...spec, profile_version: profile.profile_version, resolved_roles: [] };
    const roles = new Map(resolved.resolved_roles.map((r) => [r.role, r]));
    for (const role of origins?.get(spec.rule_id) ?? []) roles.set(role, { role, value: profile.roles[role]!.value });
    const span = spans?.get(spec.rule_id) ?? { start: 0, end: 0 };
    const invalid = checked.problems.length > 0 || refused.has(spec.rule_id);
    const instruction = invalid ? code.reject(spec.rule_id) : code.lower(resolved);
    const seen = new Set<string>();
    for (const cite of cites) {
      if (seen.has(cite.id)) continue;
      seen.add(cite.id);
      const claim = {
        ...resolved,
        resolved_roles: [...roles.values()],
        source_obligation_id: cite.id,
        source_revision: cite.revision,
        instruction,
        span,
      };
      claims.push(claim);
      if (!invalid && requested(claim)) valid.push(claim);
    }
  }
  problems.push(...conflicts(valid));
  const evidence = mandatory(binding, obligations).map(({ state, reason, subject, field }) => ({
    state,
    reason,
    instruction: code.read("single", subject, field),
  }));
  const data = {
    id,
    version,
    revision,
    document_id,
    ...(evidence_class ? { evidence_class } : {}),
    ...dimensions,
    ...(options.matrix && { matrix: options.matrix }),
    ...(options.setup?.length ? { setup: options.setup } : {}),
    instructions: code.instructions,
    claims,
    evidence,
    problems,
    refusals,
    obligations,
  } as const;
  // Freeze owned code and literal data. Caller-owned bindings, profiles and
  // extension callbacks are never frozen by the compiler.
  return Object.freeze({ ...freezeDeep(structuredClone(data)), forms: Object.freeze([...forms]) });
}

// Cut a subprogram for an edit or a focused preview. The remap keeps the stream
// dense and topologically ordered. Evidence for keys and confirmations is live
// even when no assertion reads it.
export function specialize(program: Program, keep: (claim: CompiledClaim) => boolean): Program {
  const selected = program.claims.filter(keep);
  if (selected.length === program.claims.length) return program;
  const instructions: Instruction[] = [];
  const mapped = new Map<number, number>();
  function move(id: number): number {
    const prior = mapped.get(id);
    if (prior !== undefined) return prior;
    const op = program.instructions[id]!;
    let next: Instruction;
    switch (op.op) {
      case "select":
      case "invalid":
        next = op;
        break;
      case "assert":
        next = { ...op, inputs: op.inputs.map(move) };
        break;
      case "assert.range":
        next = { ...op, input: move(op.input), evidence: op.evidence.map(move) };
        break;
      case "measure":
      case "read":
        next = { ...op, input: move(op.input) };
        break;
    }
    const value = instructions.push(next) - 1;
    mapped.set(id, value);
    return value;
  }
  const claims = selected.map((c) => ({ ...c, instruction: move(c.instruction) }));
  const evidence = program.evidence.map((e) => ({ ...e, instruction: move(e.instruction) }));
  return Object.freeze({ ...program, ...freezeDeep({ claims, instructions, evidence }) });
}
