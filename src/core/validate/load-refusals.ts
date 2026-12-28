// NOTE SIS-1816 U3 / KTD6 / ADR-0094:D62 — the ONE load hook: every form's load-time refusal (the engine's own and
// a later leaf's) arrives here as a typed `LoadRefusal`. `prepareRun` calls it after the decodes. A
// contract-scoped refusal blocks the run (exit 2, zero rows), the path a malformed contract takes today; a
// rule-scoped one is handed to `evaluate` in the compiled program, so each clause that rule names gets that rule's
// instance as `unverified: contract-invalid` and its siblings are still judged (ADR-0094:D60). Refusing these
// inside the schema decode would block the whole run for one rule's defect (the decoding note in
// contract-schema.ts), so the decoder admits every shape below and this hook names it.
import { CardinalityKind, Layout, OperatorId, SizeWord, WidthWord } from "../enums";
import { Measurement } from "../operators/numeric-range";
import { BUILTIN_FORMS, ruleRecordReads, ruleSubjectsOf, type RuleFormDefinition } from "../operators/registry";
import type { Binding } from "../schema/binding-schema";
import type { Declaration, Source } from "../dvl/operands";
import type { Profile } from "../schema/profile-schema";
import type { ObligationList } from "../schema/obligations-schema";
import { DEFAULT_TEXT_SIZE_PX, defaultViewportOf, effectiveWords, MOBILE_BREAKPOINT_PX, scopeOf } from "../scope/scope";
import { repeatsOf } from "./engine-forms";
import { judgmentAttributesOf, textTestsOf } from "./locator-tests";
import { RefusalScope, type LoadRefusal } from "./refusal";

export { RefusalScope, type LoadRefusal };

const blocking = (code: string, message: string): LoadRefusal => ({ scope: RefusalScope.Contract, code, message });

/** KTD5 — an authored `rule_id` is checked BEFORE expansion: two instances of one law share it by design. */
function repeatedRuleIds(contract: Source): readonly LoadRefusal[] {
  return repeatsOf(contract.declarations.map((r) => r.rule_id)).map((rule_id) => ({ scope: RefusalScope.Rule, rule_id, code: "rule-id:repeated", message: `rule_id "${rule_id}" is declared more than once; authored rule ids must be unique` }));
}

/**
 * ADR-0094:D53 / ADR-0094:D58 / ADR-0094:D32 — the contract's lists. Text sizes hold 16 (the size every capture is
 * taken at); widths hold each layout's one width (375, 1280) and the width on each side of the design system's
 * 768 breakpoint (767, 768) — the one threshold the engine knows; a clause's own threshold is the contract
 * writer's. No entry is listed twice.
 */
function listRefusals(contract: Source): readonly LoadRefusal[] {
  const out: LoadRefusal[] = [];
  if (contract.text_sizes !== undefined) {
    if (!contract.text_sizes.includes(DEFAULT_TEXT_SIZE_PX)) out.push(blocking("text-sizes:no-default", `text_sizes [${contract.text_sizes.join(", ")}] does not list ${DEFAULT_TEXT_SIZE_PX}, the size every capture is taken at (ADR-0094:D53)`));
    const repeated = repeatsOf(contract.text_sizes);
    if (repeated.length > 0) out.push(blocking("text-sizes:repeated", `text_sizes lists ${repeated.join(", ")} more than once`));
  }
  if (contract.widths !== undefined) {
    const widths = contract.widths;
    for (const w of [defaultViewportOf(Layout.Mobile).w, defaultViewportOf(Layout.Desktop).w]) {
      if (!widths.includes(w)) out.push(blocking("widths:no-default", `widths [${widths.join(", ")}] does not list ${w}, a layout's one width (ADR-0094:D58)`));
    }
    for (const w of [MOBILE_BREAKPOINT_PX - 1, MOBILE_BREAKPOINT_PX]) {
      if (!widths.includes(w)) out.push(blocking("widths:no-breakpoint", `widths [${widths.join(", ")}] does not list ${w}, the width on each side of the ${MOBILE_BREAKPOINT_PX} breakpoint (ADR-0094:D32)`));
    }
    const repeated = repeatsOf(widths);
    if (repeated.length > 0) out.push(blocking("widths:repeated", `widths lists ${repeated.join(", ")} more than once`));
  }
  return out;
}

/**
 * ADR-0094:D59 / ADR-0094:D55 — an instance whose need is `by-width` (or `by-size`) needs the contract's list to
 * know which captures to take; with no list there is nothing to plan, so the contract does not load. The need is
 * the stronger of the rule's word and its clause's (KTD4), so a clause's word asks for the list as a rule's does.
 */
function needRefusals(contract: Source, obligations: ObligationList): readonly LoadRefusal[] {
  const out = new Map<string, LoadRefusal>();
  for (const rule of contract.declarations) for (const cite of rule.cites) {
    const clause = obligations.obligations.find((o) => o.source_obligation_id === cite.id);
    const need = clause === undefined ? scopeOf(rule.applicability) : effectiveWords(scopeOf(rule.applicability), scopeOf(clause.applicability));
    const cited = `rule ${rule.rule_id} on ${cite.id}`;
    if (need.width === WidthWord.ByWidth && contract.widths === undefined) {
      const message = `${cited} needs by-width captures, and the contract lists no widths (ADR-0094:D59)`;
      out.set(message, blocking("widths:missing", message));
    }
    if (need.text_size === SizeWord.BySize && contract.text_sizes === undefined) {
      const message = `${cited} needs by-size captures, and the contract lists no text_sizes (ADR-0094:D55)`;
      out.set(message, blocking("text-sizes:missing", message));
    }
  }
  return [...out.values()];
}

/** KTD2 — an obligation says where it applies in one form; a list that does not is invalid and blocks, as `obligations-invalid` does. */
function obligationRefusals(obligations: ObligationList): readonly LoadRefusal[] {
  const out: LoadRefusal[] = [];
  for (const o of obligations.obligations) {
    const app = o.applicability;
    const id = o.source_obligation_id;
    const words = app.where !== undefined || app.width !== undefined || app.text_size !== undefined;
    if (app.viewport !== undefined && words) out.push(blocking("obligation-where:both-forms", `obligation ${id} writes \`viewport\` beside \`where\`/\`width\`/\`text_size\`; one form per obligation`));
    else if (app.viewport === undefined && app.where === undefined) out.push(blocking("obligation-where:none", `obligation ${id} says neither \`viewport\` nor \`where\``));
    // NOTE an empty `where` would give the obligation no row at all — an obligation that silently vanishes — so it
    // blocks like the rest of this group; a repeat is refused for the same one-form reason a rule's is.
    else if (Array.isArray(app.where) && app.where.length === 0) out.push(blocking("obligation-where:empty", `obligation ${id} has an empty \`where\` list`));
    else if (Array.isArray(app.where) && repeatsOf(app.where).length > 0) out.push(blocking("obligation-where:repeated", `obligation ${id} names ${repeatsOf(app.where).join(", ")} more than once in \`where\``));
  }
  return out;
}

/**
 * SIS-1817 KTD9 / ADR-0094:D82 — a rule whose form reads its scope element's own record needs a scope to read it
 * from, and that scope's binding subject must declare a key; otherwise the rule does not load. It lives in the hook,
 * not in one form's check, because any form (the builtins, a later leaf's) may declare a record read.
 */
function recordReadRefusals(contract: Source, binding: Binding, forms: readonly RuleFormDefinition[]): readonly LoadRefusal[] {
  return contract.declarations.flatMap((rule): LoadRefusal[] => {
    if (ruleRecordReads(rule, forms).length === 0) return [];
    const refuse = (code: string, detail: string): LoadRefusal[] => [{ scope: RefusalScope.Rule, rule_id: rule.rule_id, code, message: `rule ${rule.rule_id}: ${detail}` }];
    const scope = rule.for_each?.subject;
    if (scope === undefined) return refuse("record:no-scope", "reads a fixture record and names no `for_each` scope; a record is its scope element's own (ADR-0094:D82)");
    if (binding.subjects.find((s) => s.semantic_id === scope)?.key === undefined) return refuse("record:unkeyed-scope", `reads a fixture record over scope "${scope}", whose binding subject declares no \`key\` (ADR-0094:D82)`);
    return [];
  });
}

// Count assertions use Absent to measure zero, even when zero is a violation.
// Only a count that can pass at zero could hide a missing subject behind a text test.
function requiresPositiveCount({ operator, expected }: Declaration, profile?: Profile): boolean {
  if (operator.id === OperatorId.PresenceTransition)
    return (expected.before_count ?? 0) > 0 && (expected.after_count ?? 0) > 0;
  if (operator.id !== OperatorId.NumericRange || expected.measurement !== Measurement.ResolvedCount) return false;
  const { min, tolerance = 0 } = expected;
  const lower = typeof min === "object" ? profile?.roles[min.role_ref]?.value : min;
  return typeof lower === "number" && (expected.min_exclusive ? lower >= tolerance : lower > tolerance);
}

/**
 * NOTE SIS-1819 U9 / KTD8 / ADR-0094:D36 / ADR-0094:D95 / ADR-0094:D99 — the binding check. It needs the contract's rules
 * (which subjects are declared absent), so it lives in the hook, not in `validateBinding`. A subject is declared absent
 * by a rule's `absent` cardinality (read through `ruleSubjectsOf`, so a form's own subjects count), by the binding's
 * expected cardinality, or by a `presence-transition` rule expecting zero (its subjects also read through `ruleSubjectsOf`) before or after: with no element there, a
 * text test can only find it by its words (D95). A judgment attribute in any locator is the product judging itself
 * (D99). Each is CONTRACT-scoped, one per offending subject: the binding does not load for this contract, as a binding
 * defect, never as some clauses' (ADR-0094:PA-29). Present subjects keep every text test.
 */
function bindingCheckRefusals(contract: Source, binding: Binding, forms: readonly RuleFormDefinition[], profile?: Profile): readonly LoadRefusal[] {
  const absent = new Map<string, string[]>();
  const markAbsent = (id: string, why: string) => absent.set(id, [...(absent.get(id) ?? []), why]);
  for (const rule of contract.declarations) {
    if (requiresPositiveCount(rule, profile)) continue;
    for (const s of ruleSubjectsOf(rule, forms)) if (s.cardinality.kind === CardinalityKind.Absent) markAbsent(s.semantic_id, `rule ${rule.rule_id} names it with cardinality absent`);
    if (rule.operator.id === OperatorId.PresenceTransition) {
      const zero = [rule.expected.before_count === 0 ? "before" : undefined, rule.expected.after_count === 0 ? "after" : undefined].filter((x) => x !== undefined);
      if (zero.length > 0) for (const s of ruleSubjectsOf(rule, forms)) markAbsent(s.semantic_id, `presence-transition rule ${rule.rule_id} expects 0 ${zero.join(" and ")}`);
    }
  }
  for (const s of binding.subjects) if (s.expected_cardinality.kind === CardinalityKind.Absent) markAbsent(s.semantic_id, "the binding declares its expected_cardinality absent");
  const out: LoadRefusal[] = [];
  for (const s of binding.subjects) {
    const why = absent.get(s.semantic_id);
    let textRefused = false;
    if (why !== undefined) {
      const tests = textTestsOf(s.locator);
      textRefused = !tests.ok || tests.value.length > 0;
      const declared = [...new Set(why)].join("; ");
      if (!tests.ok) out.push(blocking("binding:text-test-on-absent", `subject "${s.semantic_id}" is declared absent (${declared}) and its locator could not be read: ${tests.error.detail}; it is refused as a text test (ADR-0094:D95)`));
      else if (tests.value.length > 0) out.push(blocking("binding:text-test-on-absent", `subject "${s.semantic_id}" is declared absent (${declared}) and its locator ${JSON.stringify(s.locator)} tests text: ${tests.value.join(", ")}; an absent subject has no element to identify, so a text test finds it by its words (ADR-0094:D95)`));
    }
    // NOTE SIS-1819 / ADR-0094:D99 — an unreadable locator fails CLOSED here as it does for the text-test check: a
    // locator whose quote never closes cannot be shown free of a judgment attribute, so it is refused, not skipped. An
    // absent subject already refused above gets no second, unreadable diagnostic: one refusal per subject (ADR-0094:D102
    // — an absent subject's XPath that reads an attribute is refused once, as a text test, though the judgment check cannot read it).
    const attrs = judgmentAttributesOf(s.locator);
    if (!attrs.ok) {
      if (!textRefused) out.push(blocking("binding:judgment-attribute", `subject "${s.semantic_id}"'s locator ${JSON.stringify(s.locator)} could not be read: ${attrs.error.detail}; it is refused, since it cannot be shown free of an attribute that states a judgment (ADR-0094:D99)`));
    } else if (attrs.value.length > 0) out.push(blocking("binding:judgment-attribute", `subject "${s.semantic_id}"'s locator ${JSON.stringify(s.locator)} names ${attrs.value.join(", ")}, an attribute that states a judgment the browser can measure (ADR-0094:D99)`));
  }
  const scope = binding.native_control_inventory.scope_locator;
  const scopeAttrs = judgmentAttributesOf(scope);
  if (!scopeAttrs.ok) out.push(blocking("binding:judgment-attribute", `native_control_inventory.scope_locator ${JSON.stringify(scope)} could not be read: ${scopeAttrs.error.detail}; it is refused, since it cannot be shown free of an attribute that states a judgment (ADR-0094:D99)`));
  else if (scopeAttrs.value.length > 0) out.push(blocking("binding:judgment-attribute", `native_control_inventory.scope_locator ${JSON.stringify(scope)} names ${scopeAttrs.value.join(", ")}, an attribute that states a judgment the browser can measure (ADR-0094:D99)`));
  return out;
}

/**
 * `forms` defaults to the engine's builtin forms; a test composes the builtins with a toy (KTD7). Every form's
 * per-rule check runs on the AUTHORED rules (a law is refused once, not once per clause it cites). The binding is
 * handed to every form's check (SIS-1817 KTD3): a scope subject must be one the binding declares, and same-as checks
 * the states it names (SIS-1818 KTD12).
 */
export function loadRefusals(contract: Source, obligations: ObligationList, binding: Binding, forms: readonly RuleFormDefinition[] = BUILTIN_FORMS, profile?: Profile): readonly LoadRefusal[] {
  const perRule = contract.declarations.flatMap((rule) => forms.flatMap((form) => form.refuse?.(rule, contract, binding, obligations) ?? []));
  return [...perRule, ...recordReadRefusals(contract, binding, forms), ...bindingCheckRefusals(contract, binding, forms, profile), ...repeatedRuleIds(contract), ...listRefusals(contract), ...needRefusals(contract, obligations), ...obligationRefusals(obligations)];
}
