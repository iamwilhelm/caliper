import { loadEditList, LoadedEditKind, type EditsFile } from "../edits/edits-schema";
import { correction } from "./design";
import { defineStyle, ruleCompiler } from "./compile-rule";
import { AppearanceErrors } from "./parse-operands";
import { scopedRules } from "./groups";
import { compileSetup } from "./setup";
import { defectOf, readForCompilation, type ResolveImport, type Block, type Source } from "./source";
import { err, ok, type Result } from "../result";
import { ActionKind, type Binding } from "../schema/binding-schema";
import { ruleStatesOf } from "../scope/scope";
import { matrixOmission } from "../evaluate/evaluate";
import { planCaptures, plannedClassesOf } from "../plan/capture-plan";
import { isSameAsRule, sameAsStateOf } from "../operators/same-as";
import { assemble, readInputs, requestedClaims, citationDiagnostics, type Program, type Span } from "./program";
import type { ObligationList } from "../schema/obligations-schema";
import type { Profile } from "../schema/profile-schema";
import { fail, type Line, type Style } from "./style";

type Inputs = { binding: Binding; profile: Profile; obligations: ObligationList };

function parse(source: Source, { binding, profile, obligations }: Inputs) {
  const first = source.entries[0]!;
  const entries = source.entries.slice(1);
  const headers = new Map<string, Line>();
  const pins = new Map<string, string>();
  const origins = new Map<string, readonly string[]>();
  const styles = new Map<string, { value: Style; roles: readonly string[] }>();
  const groups = new Map<string, string[]>();
  const stateOf = (id: string, line: Line) => binding.states.find((s) => s.state_id === id) ?? fail(line, "unknown state " + id);
  const clauses = new Map(obligations.obligations.map((ob) => [ob.source_obligation_id, ob]));
  const rules = [];
  const setupBlocks: Block[] = [];
  for (const { head, body } of entries) {
    if (/^(target|setup|prepare)(?:\s|$)/.test(head.text)) {
      setupBlocks.push({ head, body });
      continue;
    }
    const pin = /^pin (\S+) (.+)$/.exec(head.text);
    if (pin) {
      if (body.length || pins.has(pin[1]!)) fail(head, "expected a unique citation pin");
      pins.set(pin[1]!, pin[2]!);
      continue;
    }
    const header = /^(contract|source|revision|profile|widths|text-sizes|consumer|evidence|fixture) (.+)$/.exec(head.text);
    if (header) {
      const key = header[1]!;
      if (body.length || headers.has(key)) fail(head, "expected a single " + key + " header");
      headers.set(key, { ...head, text: header[2]! });
      continue;
    }
    const group = /^states ([\w-]+) = (.+)$/.exec(head.text);
    if (group) {
      if (body.length || groups.has(group[1]!)) fail(head, "expected a unique state group");
      const names = group[2]!.split(",").map((s) => s.trim());
      for (const name of names) stateOf(name, head);
      if (new Set(names).size !== names.length) fail(head, "repeated state");
      groups.set(group[1]!, names);
      continue;
    }
    const style = /^style ([\w-]+)$/.exec(head.text);
    if (style) {
      defineStyle(style[1]!, { head, body }, styles, profile);
      continue;
    }
    rules.push({ head, body });
  }
  const get = (key: string) => headers.get(key) ?? fail(first.head, "missing " + key + " header");
  const contract = get("contract");
  const version = /^(\S+) (\S+)$/.exec(contract.text) ?? fail(contract, "expected contract ID VERSION");
  if (version[1] !== binding.contract_id) fail(contract, "binding names contract " + binding.contract_id);
  const pin = get("profile");
  if (pin.text !== profile.profile_id + " " + profile.profile_version) fail(pin, "profile id or version mismatch");
  const doc = get("source");
  const document = /^(\S+) (.+)$/.exec(doc.text) ?? fail(doc, "expected source DOCUMENT REVISION");
  const sizes = (key: string) => {
    const line = get(key);
    if (!/^[1-9]\d*(?: +[1-9]\d*)*$/.test(line.text)) fail(line, "expected positive integers separated by spaces");
    const values = line.text.split(/ +/).map(Number);
    if (!values.every(Number.isSafeInteger)) fail(line, "expected safe integer sizes");
    return values;
  };
  const subjectIds = new Set(binding.subjects.map((s) => s.semantic_id));
  const bound = (id: string, line: Line) => {
    if (!subjectIds.has(id)) fail(line, "unknown subject " + id);
  };
  const evidence = headers.get("evidence");
  if (evidence && evidence.text !== "fixture-based") fail(evidence, "expected evidence fixture-based");
  const consumer = headers.get("consumer")?.text ?? binding.consumer_id;
  const citation = (ref: string) => {
    const tag = /^([\w.:-]+)(?:@([\w.-]+))?$/.exec(ref);
    if (!tag) return undefined;
    const id = tag[1]!.includes(":") ? tag[1]! : document[1] + ":" + tag[1];
    const revision = tag[2] ?? pins.get(id) ?? headers.get("revision")?.text ?? document[2];
    return { id, revision: revision! };
  };
  const spans = new Map<string, Span>();

  const errors = new Set<string>();
  if (!rules.length && !source.designErrors.length) fail(first.head, "no rules");
  const compileRule = ruleCompiler({
    profile, styles, consumer, groups, citation, bound,
    linked: { binding, clauses, evidence, stateOf, spans, origins, fixture: headers.get("fixture")?.text },
  });
  const declarations = scopedRules(rules, groups).flatMap((block) => {
    try {
      return compileRule(block);
    } catch (error) {
      const { head } = block;
      if (!(error instanceof Error)) throw error;
      const issues = error instanceof AppearanceErrors ? error.issues : [{ line: head, error }];
      for (const issue of issues)
        errors.add(issue.error.message + ". " + correction(issue.error.message, issue.line.designProperty ?? "assertion"));
      return [];
    }
  });
  if (errors.size) throw Error([...errors].join("\n"));
  return {
    ...(source.matrix && { matrix: source.matrix }),
    ...(setupBlocks.length ? { setup: compileSetup(setupBlocks, binding, source.expandSelector) } : {}),
    defects: source.defects.map(block => defectOf(block, citation, binding, obligations)),
    spans,
    origins,
    document_id: document[1]!,
    ...(evidence ? { evidence_class: "fixture-based" as const } : {}),
    id: binding.contract_id,
    version: version[2]!,
    revision: document[2]!,
    ...(headers.has("widths") ? { widths: sizes("widths") } : {}),
    ...(headers.has("text-sizes") ? { text_sizes: sizes("text-sizes") } : {}),
    declarations,
  };
}

export type CompiledCase = { readonly program: Program; readonly inlineEdits?: EditsFile; readonly confirmation_hints?: readonly { state: string; message: string }[] };

// A reduced entry list must still cover every applicable claim, comparison
// partner and review route. Validate destinations against the actual planner,
// including its viewport filtering and the independent obligation list.
function validateMatrix(program: Program, { binding, obligations }: Inputs, line: Line) {
  const matrix = program.matrix!;
  const entries = new Set(matrix.states);
  const requireState = (id: string) => {
    if (!entries.has(id)) fail(line, "matrix omits required entry " + id);
  };
  for (const claim of program.claims.filter(requestedClaims(obligations))) {
    const transition = claim.applicability.transition;
    if (transition) requireState(transition.from);
    else for (const id of ruleStatesOf(claim, binding)) requireState(id);
    const other = isSameAsRule(claim) && sameAsStateOf(claim);
    if (other) requireState(other);
  }
  for (const route of obligations.review_evidence_routes ?? []) {
    for (const id of [...route.binding_states, ...(route.compare_across_layouts ?? [])]) requireState(id);
  }
  const plan = planCaptures({ program, binding, obligations, requested_states: matrix.states, requested_viewports: matrix.viewports });
  const omission = matrixOmission(obligations, { binding, requested_states: matrix.states, requested_viewport_classes: plannedClassesOf(plan) });
  if (omission) fail(line, "matrix omits required " + omission);
  for (const id of matrix.transition_only) {
    if (!plan.transitions.some(t => t.transition.to === id && t.captures.length)) fail(line, "no planned transition reaches " + id);
  }
}

// A directly entered state needs a witness independent of the text being
// graded. A transition may instead rely on exact text to prove that an input
// took effect (e.g. a typed character). Never relax that proof to presence.
function validateConfirmations(program: Program, binding: Binding) {
  const witnesses = new Set<string>();
  const arrivals = new Set(program.claims.flatMap(({ applicability: { transition } }) =>
    transition && transition.from !== transition.to ? [transition.to] : []));
  const prepared = new Set(program.setup?.map(route => route.state_id));
  const text = new Map<string, string>();
  for (const { state_id, confirmation, setup } of binding.states) {
    if (!("text" in confirmation)) continue;
    text.set(state_id, confirmation.subject);
    if (prepared.has(state_id)) continue;
    // An incoming action alone proves nothing about a separately loaded entry.
    // In an editor the literal keystroke can itself be the only arrival signal.
    const typed = binding.actions.some(({ action, expected_after_state }) =>
      expected_after_state === state_id && action.kind === ActionKind.Keys &&
      [...action.keys].length === 1 && action.keys === confirmation.text);
    const actionOnly = !setup.length && !program.matrix?.states.includes(state_id) && arrivals.has(state_id);
    if (typed || actionOnly) witnesses.add(state_id);
  }
  if (!text.size) return {};
  const locators = new Map(binding.subjects.map(subject => [subject.semantic_id, subject.locator]));
  const conflicts = new Set<string>();
  const hints = new Map<string, string>();
  for (const claim of program.claims) {
    const { span, rule_id } = claim;
    for (const input of readInputs(program, claim.instruction)) {
      if (!["text", "rendered_text", "visible_sequence"].includes(input.field)) continue;
      const transition = claim.applicability.transition;
      const states = input.side === "other" && isSameAsRule(claim) ? [sameAsStateOf(claim)]
        : transition ? [input.side === "before" ? transition.from : transition.to] : ruleStatesOf(claim, binding);
      for (const state of states) {
        const subject = state && text.get(state);
        if (!subject || locators.get(subject) !== locators.get(input.subject)) continue;
        const message = (span.path ? span.path + ": " : "") + `line ${span.start} (rule ${rule_id}): state "${state}" uses confirm ${subject} text to gate a text check on the same locator. Use an independent state attribute or a count on a state-specific hook. Keep the expected words in the assertion.`;
        if (witnesses.has(state)) hints.set(message, state);
        else conflicts.add(message);
      }
    }
  }
  if (conflicts.size) throw Error([...conflicts].join("\n"));
  return hints.size ? { confirmation_hints: [...hints].map(([message, state]) => ({ state, message })) } : {};
}

export function compileSource(source: Source, inputs: Inputs, path = "<inline>"): Result<CompiledCase, string> {
  try {
    const { declarations, defects, ...options } = parse(source, inputs);
    if (source.designErrors.length) return err(source.designErrors.join("\n"));
    const program = assemble(declarations, inputs, options);
    const compiled = { program, ...validateConfirmations(program, inputs.binding) };
    if (source.matrixLine) validateMatrix(program, inputs, source.matrixLine);
    if (!defects.length) return ok(compiled);
    return ok({ ...compiled, inlineEdits: loadEditList(defects, source.text, path, { ...inputs, program }) });
  } catch (e) {
    return err([...source.designErrors, e instanceof Error ? e.message : String(e)].join("\n"));
  }
}

// A bare Program has no channel for reporting an invalid defect. A full run
// retains those entries so each one has its own outcome alongside the others.
export function programOnly(compiled: CompiledCase): Result<Program, string> {
  const issue = citationDiagnostics(compiled.program)[0];
  if (issue) return err(issue.message);
  const broken = compiled.inlineEdits?.edits.find(e => e.kind === LoadedEditKind.Broken);
  return broken ? err(broken.error) : ok(compiled.program);
}

export function compileDvl(dvl: string, inputs: Omit<Inputs, "binding"> & { resolveImport?: ResolveImport }): Result<Program, string> {
  const source = readForCompilation(dvl, inputs.resolveImport);
  if (!source.ok) return source;
  const reject = (message: string) => err([...source.value.designErrors, message].join("\n"));
  if ("binding" in inputs) return reject("declare or import the binding in DVL");
  const binding = source.value.binding;
  if (!binding) return reject("missing binding: declare or import a binding");
  const compiled = compileSource(source.value, { ...inputs, binding });
  return compiled.ok ? programOnly(compiled.value) : compiled;
}
