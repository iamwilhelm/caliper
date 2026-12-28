// NOTE SIS-1816 KTD6 / KTD7 / ADR-0094:D60 / ADR-0094:D62 — the engine's own rule forms (citation lists, the
// where/width/text-size words, state lists) register their per-rule load checks in the SAME form list a later
// form uses (`BUILTIN_FORMS`), so there is one path for every form's refusals and no second channel. Each check
// is rule-scoped: one bad rule keeps its defect on its own rows as `unverified: contract-invalid` while its
// siblings are judged. Checks that need the whole contract or the obligation list (repeated authored ids, the
// contract's lists, an instance's need, an obligation's words) are contract-level and live in the hook itself.
import type { RuleFormDefinition } from "../operators/registry";
import { SAME_AS_FORM } from "../operators/same-as";
import type { Declaration } from "../dvl/operands";
import { RefusalScope, type LoadRefusal } from "./refusal";

const refusal = (rule: Declaration, code: string, detail: string): LoadRefusal => ({ scope: RefusalScope.Rule, rule_id: rule.rule_id, code, message: `rule ${rule.rule_id}: ${detail}` });

/** The members a list names more than once, each once, in first-seen order. */
export function repeatsOf<T>(items: readonly T[]): readonly T[] {
  const seen = new Set<T>();
  const repeated = new Set<T>();
  for (const item of items) (seen.has(item) ? repeated : seen).add(item);
  return [...repeated];
}

/** Each authored declaration must serve at least one distinct clause. */
const CITATION_FORM: RuleFormDefinition = {
  form_id: "citations",
  refuse: (rule) => {
    const out: LoadRefusal[] = [];
    if (rule.cites.length === 0) out.push(refusal(rule, "citation:empty", "`cites` is empty; a law cites at least one clause"));
    const repeated = repeatsOf(rule.cites.map((c) => c.id));
    if (repeated.length > 0) out.push(refusal(rule, "citation:repeated", `\`cites\` names ${repeated.join(", ")} more than once; each clause is cited once`));
    return out;
  },
};

/** KTD2 / ADR-0094:D32 — one form for where a rule applies: the legacy `viewport` word, or `where` (+ `width`, `text_size`). */
const WORDS_FORM: RuleFormDefinition = {
  form_id: "where-width-words",
  refuse: (rule) => {
    const app = rule.applicability;
    const words = app.where !== undefined || app.width !== undefined || app.text_size !== undefined;
    if (app.viewport !== undefined && words) return [refusal(rule, "where:both-forms", "writes `viewport` beside `where`/`width`/`text_size`; a rule says where it applies in one form")];
    if (app.viewport === undefined && app.where === undefined) return [refusal(rule, "where:none", "says neither `viewport` nor `where`; a rule names where it applies")];
    if (!Array.isArray(app.where)) return [];
    if (app.where.length === 0) return [refusal(rule, "where:empty", "`where` is an empty list; name at least one layout, or `all`")];
    const repeated = repeatsOf(app.where);
    return repeated.length > 0 ? [refusal(rule, "where:repeated", `\`where\` names ${repeated.join(", ")} more than once`)] : [];
  },
};

/** ADR-0094:D33 / KTD2 — one state form per rule (`state`, `states` or `transition`), each listed state once. */
const STATES_FORM: RuleFormDefinition = {
  form_id: "state-lists",
  refuse: (rule) => {
    const app = rule.applicability;
    const written = [app.state, app.states, app.transition].filter((f) => f !== undefined).length;
    if (written > 1) return [refusal(rule, "state:forms", "writes more than one of `state`, `states` and `transition`; a rule names its states in one form")];
    if (app.states === undefined || app.states === "all") return [];
    if (app.states.length === 0) return [refusal(rule, "states:empty", "`states` is an empty list; name at least one state, or `all`")];
    const repeated = repeatsOf(app.states);
    return repeated.length > 0 ? [refusal(rule, "states:repeated", `\`states\` names ${repeated.join(", ")} more than once`)] : [];
  },
};

/**
 * SIS-1817 KTD10 / ADR-0094:D75 / ADR-0094:D76 — a `for_each` names a positive integer count, a scope subject the
 * binding declares, and names its scope once (never also in `subjects`). Each is refused for that rule only: the
 * decoder admits any finite count so one bad count never blocks the contract.
 */
const FOR_EACH_FORM: RuleFormDefinition = {
  form_id: "for-each",
  refuse: (rule, _contract, binding) => {
    const each = rule.for_each;
    if (each === undefined) return [];
    const out: LoadRefusal[] = [];
    if (each.count === undefined) out.push(refusal(rule, "for_each:count-missing", `\`for_each\` over "${each.subject}" names no count; a scope rule names the number of scope elements it must judge (ADR-0094:D76)`));
    else if (!Number.isInteger(each.count) || each.count <= 0) out.push(refusal(rule, "for_each:count-invalid", `\`for_each.count\` is ${each.count}; it must be a positive integer (ADR-0094:D76)`));
    if (!binding.subjects.some((s) => s.semantic_id === each.subject)) out.push(refusal(rule, "for_each:scope-undeclared", `\`for_each\` names scope subject "${each.subject}", which the binding does not declare`));
    if (rule.subjects.some((s) => s.semantic_id === each.subject)) out.push(refusal(rule, "for_each:scope-in-subjects", `scope subject "${each.subject}" is also listed in \`subjects\`; a rule names its scope once, in \`for_each\``));
    return out;
  },
};

export const ENGINE_FORMS: readonly RuleFormDefinition[] = [CITATION_FORM, WORDS_FORM, STATES_FORM, FOR_EACH_FORM, SAME_AS_FORM];
