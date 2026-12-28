import type { Page } from "playwright";
import { elementKeyOf, matchKeys, MatchKind, recordsFor, type FixtureTables } from "../core/each/keys";
import { Measurement } from "../core/operators/numeric-range";
import { CardinalityKind, OperatorId } from "../core/enums";
import type { Program } from "../core/dvl/program";
import type { Binding } from "../core/schema/binding-schema";
import type { Snapshot } from "../core/schema/snapshot-schema";
import { ruleStatesOf } from "../core/scope/scope";

// A binding is an expectation across the fixture, not proof of a particular
// state's multiplicity. A row-local assertion can legitimately narrow it.
export function fixtureInventory(program: Program, binding: Binding) {
  const uses = new Map<string, Set<string>>();
  const plural = new Set(binding.subjects.filter(s => s.expected_cardinality.kind === CardinalityKind.AtLeastOne ||
    (s.expected_cardinality.kind === CardinalityKind.Exactly && s.expected_cardinality.n > 1)).map(s => s.semantic_id));
  const hints = new Map<string, { kind: string; subject: string; rules: string[]; suggestion: string }>();
  for (const c of program.claims) {
    const t = c.applicability.transition;
    const states = t ? [t.from, t.to] : ruleStatesOf(c, binding);
    for (const { semantic_id: name, cardinality } of c.subjects) {
      const seen = uses.get(name) ?? new Set<string>();
      for (const state of states) seen.add(state);
      uses.set(name, seen);
      if (c.for_each || !plural.has(name) || cardinality.kind !== CardinalityKind.One ||
          c.expected.measurement === Measurement.ResolvedCount || c.operator.id === OperatorId.PresenceTransition) continue;
      const hint = hints.get(name) ?? {
        kind: "singular-use", subject: name, rules: [] as string[],
        suggestion: `The fixture permits multiple matches for ${name}. Confirm one in this state, use every ${name} for independent checks or @within ROW COUNT for peers.`,
      };
      if (!hint.rules.includes(c.rule_id)) hint.rules.push(c.rule_id);
      hints.set(name, hint);
    }
  }
  const subjects = binding.subjects.map(({ semantic_id: name, expected_cardinality: card, key }) => ({
    name, matches: card.kind === CardinalityKind.Exactly ? card.n : card.kind,
    ...(key && { record_key: [key.table, ...key.field].join(".") }), used_in: [...uses.get(name) ?? []],
  }));
  const states = binding.states.map(({ state_id }) => {
    const setup = program.setup?.find(s => s.state_id === state_id);
    return { state: state_id, ...(setup && { setup: setup.name, mode: setup.mode, steps: setup.steps.map(s => ({ line: s.line, kind: s.kind, conditional: !!s.guards.length })) }) };
  });
  const actions = binding.actions.map(a => ({ action: a.action_id, destination: a.expected_after_state }));
  return { inventory: { subjects, states, actions }, hints: [...hints.values()] };
}

// Reuse only the selected clean observations. Omitted subjects are unknown,
// never absent. Do not export row IDs, fixture contents, or selectors.
export function observedInventory(snapshots: readonly Snapshot[], binding: Binding, tables: FixtureTables) {
  return snapshots.map(({ state_id, environment, subjects, manifest_ref }) => ({
    state: state_id, viewport: environment.viewport,
    subjects: subjects.map(({ semantic_id, resolved_count, elements }) => {
      const key = binding.subjects.find(s => s.semantic_id === semantic_id)?.key;
      if (elements.length !== resolved_count) return { name: semantic_id, count: resolved_count };
      const keyed = elements.filter(el => elementKeyOf(el) !== undefined).length;
      const counts = { name: semantic_id, count: resolved_count, keyed };
      if (!key) return counts;
      const rows = recordsFor(tables, manifest_ref.fixture_id, key);
      const positions = new Map(rows?.map((r, i) => [r, i + 1]));
      const { matches } = matchKeys(semantic_id, elements, rows, key);
      const records = matches.map(m => m.kind === MatchKind.Matched ? positions.get(m.record)! : m.kind);
      return { ...counts, table: key.table, records };
    }),
  }));
}

// Diagnostic only, after the clean capture. No text, values, IDs, record
// keys, styles or URLs. The walk is bounded even for large transcript trees.
export async function inspectTree(page: Page, locator: string) {
  return page.locator(locator).evaluateAll(el => {
    const nodes: { tag: string; parent: number | null; hook?: string }[] = [];
    // Visit siblings before descendants. A tall code listing should not
    // consume the budget before we reach its continuation note.
    const queue: { node: Element; parent: number | null; depth: number }[] = el.slice(0, 96).map(node => ({ node, parent: null, depth: 0 }));
    let truncated = el.length > queue.length;
    for (const { node, parent, depth } of queue) {
      const index = nodes.length;
      const hook = node.getAttribute("data-design-subject");
      nodes.push({ tag: node.localName, parent, ...(hook && /^[\w.-]{1,80}$/.test(hook) && { hook }) });
      if (node.localName === "svg") continue;
      for (const child of node.children) {
        if (depth >= 8 || queue.length >= 96) { truncated = true; break; }
        queue.push({ node: child, parent: index, depth: depth + 1 });
      }
    }
    return { matches: el.length, nodes, truncated };
  });
}
