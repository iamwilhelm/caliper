import { sha256Hex } from "../identity";
import { VerifierKind } from "../enums";
import type { Binding } from "../schema/binding-schema";
import type { Obligation } from "../schema/obligations-schema";
import type { Profile } from "../schema/profile-schema";
import { assertion } from "./assertion";
import { fixtureBlock } from "./fixture";
import { stateNames, type RuleBlock } from "./groups";
import type { Declaration } from "./operands";
import { declarationOf, operatorBlock, structured } from "./parse-operands";
import type { Span } from "./program";
import type { Block } from "./source";
import { compose, fail, styleScope, type Line, type Style } from "./style";

type Styles = Map<string, { value: Style; roles: readonly string[] }>;

export function defineStyle(name: string, { head, body }: Block, styles: Styles, profile: Profile) {
  if (styles.has(name) || !body.length) fail(head, "expected a unique, nonempty style");
  const scope = styleScope(styles, profile);
  const value: Style = {};
  for (const line of body) {
    const use = /^use (\S+)$/.exec(line.text);
    if (use) compose(value, scope.use(use[1]!, line), line);
    else {
      const d = /^([\w-]+):\s*(.+?)\s*;?$/.exec(line.text) ?? fail(line, "expected property: value or use STYLE");
      compose(value, scope.property(d[1]!, d[2]!, line), line);
    }
  }
  styles.set(name, { value, roles: [...scope.roles] });
}

// A designer cannot know which documents will host a set of states. Partition
// anonymous declarations at link time, without splitting a pinned rule ID or
// borrowing a document from another state.
function fixtureGroups(states: Binding["states"], header: string | undefined, scope: Line, anonymous: boolean) {
  const groups = new Map<string, string[]>();
  for (const state of states) {
    const targets = new Set(state.setup.flatMap(step => step.kind === "navigate" && "fixture_id" in step ? [step.fixture_id] : []));
    if (targets.size > 1) fail(scope, "multiple fixtures for " + state.state_id + ", specify fixture ID");
    const fixture = targets.values().next().value ?? header ?? fail(scope, "state has no navigation, specify fixture ID");
    const names = groups.get(fixture) ?? [];
    names.push(state.state_id);
    groups.set(fixture, names);
  }
  if (groups.size > 1 && !anonymous) {
    const routes = [...groups].map(([fixture, names]) => names.join(", ") + " → " + fixture);
    fail(scope, "multiple fixtures: separate named rules by document (" + routes.join("; ") + ") or use anonymous declarations");
  }
  return [...groups];
}

// Unbound lint uses the same syntax, types and operand validation as a case.
// Only linking to the fixture and the evidence ledger needs external inputs.
type Linked = {
  binding: Binding;
  clauses: Map<string, Obligation>;
  stateOf: (id: string, line: Line) => Binding["states"][number];
  fixture: string | undefined;
  evidence: Line | undefined;
  spans: Map<string, Span>;
  origins: Map<string, readonly string[]>;
};

export function ruleCompiler({ profile, styles, consumer, groups, citation, bound, linked }: {
  profile: Profile;
  styles: Styles;
  consumer: string;
  groups: ReadonlyMap<string, string[]>;
  citation: (ref: string) => { id: string; revision: string } | undefined;
  bound: (id: string, line: Line) => void;
  linked?: Linked;
}) {
  const ids = new Set<string>();
  return function compileRule({ head, body: lines, operands, use }: RuleBlock): Declaration | readonly Declaration[] {
    const evidence = linked?.evidence;
    const evidenceLines = lines.filter((line) => line.text.startsWith("evidence "));
    if (evidenceLines.length > 1 || (evidenceLines[0] && evidence)) fail(head, "duplicate evidence classification");
    if (evidenceLines[0] && evidenceLines[0].text !== "evidence fixture-based") fail(evidenceLines[0], "expected evidence fixture-based");
    const body = evidenceLines.length ? lines.filter((line) => line !== evidenceLines[0]) : lines;
    const annotate = (op: Declaration): Declaration => (evidence || evidenceLines.length ? { ...op, evidence_class: "fixture-based" } : op);
    const cite = (ref: string) => citation(ref) ?? fail(head, "expected clause or clause@revision");
    const references = styleScope(styles, profile);
    const record = (op: Declaration) => {
      if (ids.has(op.rule_id)) fail(head, "duplicate rule " + op.rule_id);
      ids.add(op.rule_id);
      if (!linked) return;
      if (references.roles.size) linked.origins.set(op.rule_id, [...references.roles]);
      linked.spans.set(op.rule_id, { ...(head.path && { path: head.path }), start: head.number, end: operands?.at(-1)?.number ?? lines.at(-1)?.number ?? head.number,
        ...(use && { use: { ...(use.path && { path: use.path }), line: use.number } }) });
    };
    const checkOp = (op: Declaration) => {
      record(op);
      for (const subject of op.subjects) bound(subject.semantic_id, head);

      if (!linked) return annotate(op);
      const { stateOf, binding } = linked;
      const { state, states, transition } = op.applicability;
      if (state) stateOf(state, head);
      if (states && states !== "all") for (const name of states) stateOf(name, head);
      if (transition) {
        stateOf(transition.from, head);
        stateOf(transition.to, head);
        if (!binding.actions.some((a) => a.action_id === transition.action_id && a.expected_after_state === transition.to))
          fail(head, "unknown action or destination " + transition.action_id);
      }
      return annotate(op);
    };
    if (/^\S+ (grid|sequence) /.test(head.text)) return fixtureBlock(head, body, consumer, cite).map(checkOp);
    if (head.text.startsWith("assert ")) return checkOp(operatorBlock(head, body, consumer, bound, references, cite, profile));
    const spec = /^(\S+) (\S+)$/.exec(head.text.replace(/^@check /, "")) ?? fail(head, "expected @rule ID CLAUSE");
    const rule_id = spec[2]!;
    const cites = spec[1]!.split(",").map(cite);
    const scope = body[0] ?? fail(head, "missing scope");
    const from = /^from (\S+) after (\S+)$/.exec(scope.text);
    const states = /^in (.+)$/.exec(scope.text);
    if (!from && !states) fail(scope, "expected @state NAME or @from STATE after ACTION");
    const list = states && /^\[(.+)\]$/.exec(states[1]!);
    const names = states ? stateNames(list?.[1] ?? states[1]!, scope, groups) : [from![1]!];
    const scopedStates = linked && names.map(id => linked.stateOf(id, scope));
    const action = from && (linked
      ? linked.binding.actions.find(a => a.action_id === from[2]) ?? fail(scope, "unknown action " + from[2])
      : { action_id: from[2]!, expected_after_state: "unbound" });
    const options = new Map<string, string>();
    for (const line of body.slice(1, -1)) {
      const m = /^(where|viewport|width|text-size|fixture|within|verify|capability) (.+)$/.exec(line.text) ?? fail(line, "unexpected rule option");
      if (options.has(m[1]!)) fail(line, "repeated option " + m[1]);
      if (m[1] === "where" && !["mobile", "desktop", "all"].includes(m[2]!)) fail(line, "unknown layout");
      if (m[1] === "width" && !["by-width", "by-layout", "independent"].includes(m[2]!)) fail(line, "unknown width scope");
      if (m[1] === "text-size" && !["by-size", "independent"].includes(m[2]!)) fail(line, "unknown text size scope");
      options.set(m[1]!, m[2]!);
    }
    const fixture = options.get("fixture");
    const documents = scopedStates && fixture === undefined
      ? fixtureGroups(scopedStates, linked?.fixture, scope, !!head.designProperty)
      : [[fixture ?? "unbound", names] as const];
    if (body.length < 2) fail(head, "missing assertion");
    const line = body.at(-1)!;
    const full = line.text.startsWith("assert ");
    if (!full && operands?.length) fail(line, "only structured checks take operands");
    const claimClause = (ref: string) => {
      const clause = cite(ref);
      if (linked && !linked.clauses.has(clause.id) && !cites.some(c => c.id === clause.id)) fail(line, "unknown clause " + clause.id);
      return clause;
    };
    const check = full
      ? structured(line, operands ?? [], references, claimClause, profile)
      : assertion(line, references, profile, !!action);
    const subjects = "subjects" in check ? check.subjects :
      [check.subject, ...(check.members ?? (check.other ? [check.other] : []))].map(semantic_id => ({ semantic_id, cardinality: { kind: check.kind } }));
    for (const subject of subjects) bound(subject.semantic_id, line);
    if (options.has("viewport") && options.has("where")) fail(line, "choose either viewport or where");
    const within = options.get("within");
    const each = within && /^(\S+) ([1-9]\d*)$/.exec(within);
    if (within && !each) fail(head, "expected within SUBJECT COUNT");
    if (each) bound(each[1]!, head);
    // A designer statement may have exactly one eligible evidence route in
    // common across all citations. Never manufacture two verdicts from it.
    const shared = linked && head.designProperty && !options.has("verify")
      ? [VerifierKind.Measure, VerifierKind.Browser].filter(kind => cites.every(c => linked.clauses.get(c.id)?.verifier_kinds.includes(kind)))
      : [];
    const verifier_kind = options.get("verify") ?? (shared.length === 1 ? shared[0] : undefined) ?? ("verifier" in check ? check.verifier : action ? "browser" : "measure");
    if (verifier_kind !== "measure" && verifier_kind !== "browser") fail(head, "expected verify measure or browser");
    return documents.map(([fixture_id, names]) => {
      const op = declarationOf(
        {
          rule_id: documents.length === 1 ? rule_id : rule_id + "-" + sha256Hex(JSON.stringify(names)).slice(0, 12),
          cites,
          operator: { id: check.operator, version: "1" },
          applicability: {
            fixture_id,
            consumer,
            ...(options.has("viewport") ? { viewport: options.get("viewport") } : { where: options.get("where") ?? "all" }),
            ...(options.has("width") ? { width: options.get("width") } : {}),
            ...(options.has("text-size") ? { text_size: options.get("text-size") } : {}),
            ...(action ? { transition: { from: names[0], action_id: action.action_id, to: action.expected_after_state } }
            : full && !list && names.length === 1 && !states?.[1]?.startsWith("@") ? { state: names[0] } : { states: names }),
          },
          ...(each ? { for_each: { subject: each[1], count: Number(each[2]) } } : {}),
          subjects,
          expected: check.expected,
          capability_required: options.get("capability") ?? check.capability,
          verifier_kind,
        },
        line,
      );
      record(op);
      return annotate(op);
    });
  };
}
