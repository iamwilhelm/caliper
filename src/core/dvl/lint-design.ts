import { OperatorId } from "../enums";
import { lineRefusals } from "../operators/line-shape";
import { BUILTIN_FORMS, ruleSubjectsOf } from "../operators/registry";
import { isSameAsRule, sameAsStateOf, sameAsSubjectProblem } from "../operators/same-as";
import type { ResolvedRule } from "../profile/profile-resolve";
import type { Profile } from "../schema/profile-schema";
import { textFormStructure } from "../text/text-shape";
import { defineStyle, ruleCompiler } from "./compile-rule";
import { scopedRules, type RuleBlock } from "./groups";
import { AppearanceErrors } from "./parse-operands";
import type { Declaration } from "./operands";
import { lexicalScopes } from "./scoped";
import { selectors } from "./selectors";
import type { Block } from "./source";
import { fail, type Line, type Style } from "./style";
import { conflicts, validateClaim } from "./validate";

type Inventory = {
  every: Set<string>;
  states: Set<string>;
  actions: Set<string>;
  subject: (line: Line, name: string) => string;
  problem: (line: Line, error: unknown) => void;
};

// No fake binding, fixture or ledger. Defer locator, navigation and quotation
// checks to the linked compiler. Validate all self-contained operands here.
export function lintBlocks(blocks: Block[], support: Block[], profile: Profile, { states, actions, every, subject, problem }: Inventory) {
  const groups = new Map<string, string[]>();
  const styles = new Map<string, { value: Style; roles: readonly string[] }>();
  for (const block of support) {
    const { head } = block;
    try {
      const group = /^states ([\w-]+) = (.+)$/.exec(head.text);
      if (group) {
        const names = group[2]!.split(",").map(s => s.trim());
        if (groups.has(group[1]!) || names.includes("") || new Set(names).size !== names.length) fail(head, "expected unique states");
        groups.set(group[1]!, names);
      } else defineStyle(/^style ([\w-]+)$/.exec(head.text)?.[1] ?? fail(head, "expected @style NAME"), block, styles, profile);
    } catch (error) { problem(head, error); }
  }
  const compile = ruleCompiler({
    profile, styles, groups, consumer: "unbound",
    bound: (id, line) => subject(line, id),
    citation: ref => {
      const tag = /^([\w.:-]+)(?:@([\w.-]+))?$/.exec(ref);
      return tag ? { id: tag[1]!, revision: tag[2] ?? "unbound" } : undefined;
    },
  });
  const declarations: Declaration[] = [];
  const at = new Map<string, Line>();
  const resolved: ResolvedRule[] = [];
  let rules: RuleBlock[];
  try {
    const lexical = lexicalScopes(blocks, selectors(blocks), []);
    rules = scopedRules(lexical.blocks, groups);
  } catch (error) {
    const number = Number(/line (\d+)/.exec(String(error))?.[1]);
    const line = blocks.flatMap(b => [b.head, ...b.body]).find(l => l.number === number);
    problem(line ?? { number: 1, text: "" }, error);
    return 0;
  }
  for (const block of rules) {
    const line = block.head;
    try {
      for (const rule of [compile(block)].flat()) {
        const { applicability, cites, rule_id } = rule;
        if (applicability.state) states.add(applicability.state);
        if (applicability.states && applicability.states !== "all") for (const name of applicability.states) states.add(name);
        if (applicability.transition) {
          states.add(applicability.transition.from);
          actions.add(applicability.transition.action_id);
        }
        if (isSameAsRule(rule)) {
          const other = sameAsStateOf(rule);
          const invalidSubject = sameAsSubjectProblem(rule);
          if (invalidSubject) fail(line, invalidSubject);
          if (!other || applicability.transition) fail(line, "compare subjects to another state under @state");
          if (other === applicability.state || applicability.states === "all" || applicability.states?.includes(other))
            fail(line, "compare to a different state");
          states.add(other);
        }
        if (rule.for_each) subject(line, rule.for_each.subject);
        for (const item of ruleSubjectsOf(rule)) {
          subject(line, item.semantic_id);
          if (item.cardinality.kind === "at-least-one") every.add(item.semantic_id);
        }
        const checked = validateClaim({ ...rule, source_obligation_id: cites[0]!.id, source_revision: cites[0]!.revision }, profile, BUILTIN_FORMS);
        for (const issue of checked.problems) fail(line, "message" in issue ? issue.message : "unknown operator " + issue.id);
        if (!checked.resolved) fail(line, "could not resolve declaration");
        declarations.push(rule);
        resolved.push(checked.resolved);
        at.set(rule_id, line);
      }
    } catch (error) {
      if (error instanceof AppearanceErrors) {
        for (const issue of error.issues) problem(issue.line, issue.error);
        continue;
      }
      const number = Number(/line (\d+)/.exec(String(error))?.[1]);
      problem(block.operands?.find(o => o.number === number) ?? line, error);
    }
  }
  for (const rule of declarations) {
    const text = [OperatorId.ClosedOutline, OperatorId.RegionEquality, OperatorId.AccessibilityOutline].some(id => rule.operator.id === id);
    const issues = text ? textFormStructure(rule, { declarations }, ruleSubjectsOf).issues : lineRefusals(rule, { declarations }, ruleSubjectsOf);
    for (const issue of issues) problem(at.get(rule.rule_id)!, issue.message);
    if (issues.length) at.delete(rule.rule_id);
  }
  for (const issue of conflicts(resolved)) {
    if (!("rule_ids" in issue)) continue;
    for (const id of issue.rule_ids) {
      const line = at.get(id);
      if (line) problem(line, "conflicting expectations for " + (line.authored ?? line.text));
    }
  }
  return at.size;
}
