import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { sha256Hex as digest } from "../src/core/identity";
import { citation, isVisualRoute, withinBudget } from "./evidence";
import { parseViewport } from "../src/cli/args";
import { editSource, loadEdits } from "../src/cli/edits-load";
import { verifiedScreenshot } from "./screenshot";
import {
  canonicalJson, claimsOf, decodeRunSummary, DEFAULT_TEXT_SIZE_PX, ENGINE_VERSION, evaluate,
  InstanceState, layoutOfWidth, planCaptures, prepareRun, RowStatus, ruleStatesOf, scopeOf, statesOf, UnverifiedReason,
  viewportClassOf, type Binding, type CapturePlan, type CompiledClaim, type LedgerRow, type Obligation, type Rect, type AssetIdentity, type RunSummary,
} from "caliper";
import { readDvlFile } from "./dvl-source";

export type EvidenceCase = {
  readonly directory: string;
  readonly contract: string;
  readonly obligations: string;
  readonly profile: string;
  readonly state: string;
  readonly viewport: string;
  readonly edits: string;
};
export type EvidenceBuild = {
  readonly commit: string;
  readonly assets: AssetIdentity;
  readonly manifest: (id: string) => Readonly<RunSummary["fixtures"][number]["files"]> | undefined;
};

/** A delegation changes only the consumer. The reference case may itself
 * name the owner as its consumer, so case names alone cannot identify rows. */
export type Delegation = {
  readonly obligation: string;
  readonly state: string;
  readonly reference: { readonly name: string; readonly consumer: string };
  readonly owner: { readonly name: string; readonly consumer: string };
  readonly count: number;
};

const json = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

function requireEvidence(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}

/** Each missing subject needs exactly one declared delegation and a distinct
 * passing witness. These links index original rows, never replace a verdict. */
export function linkDelegations(cases: ReadonlyMap<string, readonly LedgerRow[]>, routes: readonly Delegation[]) {
  const totals = new Map<Delegation, number>();
  const seen = new Set<string>();
  const links = [];
  for (const [name, rows] of cases) for (const reference of rows) {
    if (reference.unverified_reason !== UnverifiedReason.SubjectMissing) continue;
    const { source_obligation_id, source_revision } = reference.contract;
    const { state, viewport, surface, consumer } = reference.applicability;
    const { kind } = reference.verifier;
    const label = `${name} ${source_obligation_id} ${state} ${kind} ${viewport}`;
    const key = canonicalJson([name, source_obligation_id, kind, reference.applicability]);
    const matches = routes.filter(r => r.reference.name === name && r.reference.consumer === consumer &&
      r.obligation === source_obligation_id && r.state === state);
    const route = matches[0];
    requireEvidence(!seen.has(key) && matches.length === 1 && route && route.owner.name !== name &&
      reference.status === RowStatus.Unverified && !reference.verifier.rule_id, `Unexpected or repeated delegation for ${label}`);
    seen.add(key);
    const candidates = cases.get(route.owner.name)?.filter(r =>
      r.contract.source_obligation_id === source_obligation_id && r.verifier.kind === kind &&
      same(r.applicability, { ...reference.applicability, consumer: route.owner.consumer }));
    const owner = candidates?.[0];
    // The source lists can differ in Markdown emphasis on the clause heading.
    const meaning = (r: LedgerRow) => r.contract.complete_meaning.replace(/^- \*\*(C\d+)\*\*/, "- $1");
    requireEvidence(candidates?.length === 1 && owner?.status === RowStatus.Pass && !owner.unverified_reason &&
      owner.evidence.run_id !== reference.evidence.run_id && owner.contract.source_revision === source_revision &&
      meaning(owner) === meaning(reference), `Expected one passing ${route.owner.name} witness for ${label}`);
    totals.set(route, (totals.get(route) ?? 0) + 1);
    links.push({ source_obligation_id, source_revision, state, viewport, surface, kind,
      owner: citation(owner), reference: citation(reference) });
  }
  for (const route of routes) requireEvidence(totals.get(route) === route.count && route.count > 0,
    `${route.reference.name} expected ${route.count} references for ${route.obligation} ${route.state}`);
  return links;
}

// The verifier stores a single result directly. It keys multiple rules by
// rule ID, then multiple observations by capture within each rule.
function resultsFor(value: unknown, keys: readonly string[], label: string): unknown[] {
  if (keys.length === 1) return [value];
  requireEvidence(keys.length && value && typeof value === "object" &&
    same(Object.keys(value).sort(), [...keys].sort()), `${label} has incomplete evidence keys`);
  return keys.map(key => (value as Record<string, unknown>)[key]);
}

type Counts = NonNullable<LedgerRow["evidence"]["counts"]>[number];

// The reports retain the measured operands of the delegated claims, but
// not the full DOM snapshots. Check just these exact promises against DVL.
function supportsDelegation(rule: CompiledClaim, expected: unknown, result: unknown): boolean {
  const e = rule.expected;
  const v = result as Record<string, unknown>;
  if (e.value) return same(v, e.value);
  if (e.text) return same(expected, { ...e, capability: rule.capability_required }) && v.text_content === e.text;
  if (e.outline) {
    const parts = e.outline.parts as { piece?: { mode: string; value: { quote: string } } }[];
    const piece = parts[0]?.piece;
    return parts.length === 1 && piece?.mode === "exact" && v.text === piece.value.quote &&
      same(expected, { outline: e.outline, capability: rule.capability_required });
  }
  const { relation, tolerance, coordinate_frame } = e;
  if (!relation || tolerance === undefined || !same(expected, { relation, tolerance, coordinate_frame })) return false;
  if (relation.kind === "order") {
    const { before_end, after_start, gap } = v;
    return typeof before_end === "number" && typeof after_start === "number" && typeof gap === "number" &&
      gap === after_start - before_end && typeof relation.min_gap === "number" && gap + tolerance >= relation.min_gap &&
      (typeof relation.max_gap !== "number" || gap - tolerance <= relation.max_gap);
  }
  const box = (b: unknown): b is Rect => !!b && ["x", "y", "width", "height"].every(k =>
    Number.isFinite((b as Record<string, unknown>)[k])) && (b as Rect).width > 0 && (b as Rect).height > 0;
  const { outer, inner } = v;
  if (relation.kind !== "contains" || v.axis !== relation.axis || !box(outer) || !box(inner)) return false;
  const excess = Math.max(0,
    v.axis === "y" ? 0 : Math.max(outer.x - inner.x, inner.x + inner.width - (outer.x + outer.width)),
    v.axis === "x" ? 0 : Math.max(outer.y - inner.y, inner.y + inner.height - (outer.y + outer.height)));
  return v.excess === excess && excess <= tolerance;
}

function checkRule(rule: CompiledClaim, row: LedgerRow, obligation: Obligation, binding: Binding, plan: CapturePlan,
  counts: Counts, subjects: readonly string[], expected: unknown, observed: unknown, label: string, delegated: boolean) {
  const transition = rule.applicability.transition;
  const states = transition ? [transition.from, transition.to] :
    statesOf(obligation).length > 1 ? [row.applicability.state] : ruleStatesOf(rule, binding);
  const captures = transition
    ? plan.transitions.filter(t => same(t.transition, transition)).flatMap(t => t.captures.map(c => ({ ...c, prefix: "" })))
    : plan.states.filter(s => states.includes(s.state_id)).flatMap(s =>
      s.captures.map(c => ({ ...c, prefix: states.length > 1 ? `${s.state_id}:` : "" })));
  const { viewport } = row.applicability;
  const { layouts } = scopeOf(rule.applicability);
  const selected = captures.filter(({ viewport: { w } }) => layouts.includes(layoutOfWidth(w)) &&
    (viewport === "any" || viewportClassOf(w) === viewport));
  const keys = selected.map(({ prefix, viewport: { w, h }, text_size_px }) =>
    `${prefix}${w}x${h}${text_size_px === DEFAULT_TEXT_SIZE_PX ? "" : `@${text_size_px}px`}`);
  // Transitions and same-as consume both sides but store one result per pair.
  const readStates = new Set(states);
  const { same_as, measurement, min, max, before_count, after_count } = rule.expected;
  if (same_as) readStates.add(same_as.state);
  requireEvidence(counts.states === readStates.size && counts.widths === new Set(selected.map(c => c.viewport.w)).size &&
    counts.text_sizes === new Set(selected.map(c => c.text_size_px)).size &&
    same(Object.keys(counts.elements).sort(), [...subjects].sort()) && subjects.every(subject => {
      const value = counts.elements[subject]!;
      const cardinality = rule.subjects.find(s => s.semantic_id === subject)?.cardinality;
      if (before_count !== undefined && after_count !== undefined) return value === Math.min(before_count, after_count);
      // The transition minimum also includes the before side. Numeric
      // bounds on the after side alone cannot establish that minimum.
      // Aggregate counts are page-wide minima. A scoped assertion may
      // select only some rows. Check its observed values per row below.
      if (rule.for_each) {
        const each = rule.for_each;
        if (subject === each.subject) return value > 0 && value === each.count;
        if (measurement === "resolved_count") return typeof min !== "number" || value >= min;
        if (cardinality?.kind === "one") return value >= 1;
      }
      if (measurement === "resolved_count" && !transition) {
        return (typeof min !== "number" || value >= min) && (typeof max !== "number" || value <= max);
      }
      if (cardinality?.kind === "one") return value === 1;
      if (cardinality?.kind === "exactly") return value === cardinality.n;
      return value > 0 || cardinality?.kind === "absent";
    }), `${label} has incomplete counts`);
  const populated = (v: unknown) => v && typeof v === "object" && Object.keys(v).length > 0;
  const results = resultsFor(observed, keys, label).flatMap(capture => {
    const each = rule.for_each;
    if (!each) return [capture];
    requireEvidence(capture && typeof capture === "object", `${label} is missing scoped observations`);
    const names = Object.keys(capture);
    const keyed = binding.subjects.find(s => s.semantic_id === each.subject)?.key !== undefined;
    requireEvidence(names.length === each.count && names.every((key, i) => keyed
      ? key.startsWith(each.subject + ' "') && key.endsWith('"') && key.length > each.subject.length + 3
      : names.includes(`${each.subject} #${i + 1}`)), `${label} is missing scoped rows`);
    return Object.values(capture) as unknown[];
  });
  requireEvidence(populated(expected) && results.every(value => same_as ? same(value, []) : populated(value)),
    `${label} is missing a result`);
  if (measurement) {
    const bounds = Object.fromEntries(Object.entries({ min, max }).filter(([, value]) => value !== undefined));
    const fields = measurement === "contrast_ratio" ? ["contrast_colors", measurement] : [measurement];
    requireEvidence(same(expected, bounds) && results.every(v => same(Object.keys(v!).sort(), fields)),
      `${label} is missing the requested measurement`);
  }
  if (rule.expected.value) {
    requireEvidence(same(expected, rule.expected.value) && results.every(v => same(Object.keys(v!).sort(), Object.keys(expected!).sort())),
      `${label} is missing a requested style property`);
  }
  if (measurement === "resolved_count") {
    requireEvidence(results.every(result => {
      const n = (result as Record<string, unknown>).resolved_count;
      return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 &&
        (typeof min !== "number" || n >= min) && (typeof max !== "number" || n <= max);
    }), `${label} has a missing or out-of-range count`);
  } else if (before_count !== undefined) {
    requireEvidence(same(expected, rule.expected) && results.every(v => same(v, expected)), `${label} has incorrect transition counts`);
  } else if (delegated) {
    requireEvidence(results.every(result => supportsDelegation(rule, expected, result)), `${label} lacks supporting measurements`);
  }
  return readStates;
}

function readReport(name: string, files: EvidenceCase, build: EvidenceBuild, delegated: ReadonlySet<string>) {
  const { directory } = files;
  const decoded = decodeRunSummary(json(join(directory, "design-verify.json")));
  if (!decoded.ok) throw Error(`${name} ${decoded.error.path}: ${decoded.error.message}`);
  const report = decoded.value;
  // Two old runs can agree with each other even after the product changes.
  requireEvidence(!report.head.dirty && report.head.commit === build.commit &&
    build.assets.source_commit === build.commit && same(report.served.asset_identity, build.assets),
    `${name} requires a clean report and a matching build of the current commit`);
  const source = prepareRun({ ...readDvlFile(files.contract), profile: json(files.profile), obligations: json(files.obligations) });
  if (!source.ok) throw Error(source.error.message);
  const { binding, program, profile, obligations } = source.value;
  requireEvidence(report.run_id && report.engine_version === ENGINE_VERSION && report.collector_version &&
    report.inputs.binding_version === digest(canonicalJson(binding)) && report.inputs.contract_version === program.version &&
    report.inputs.profile_version === profile.profile_version && report.inputs.obligation_list_ref === obligations.ledger_ref,
    `${name} has stale or missing inputs`);
  // A separate reviewer can supply the approved reference after collection.
  // Keep that row open in the index. Every other diagnostic still blocks it.
  const pending = report.rows.filter(isVisualRoute).map(row => row.contract.source_obligation_id);
  const diagnosticsOk = report.run_diagnostics.every(d =>
    d.severity === "warning" && d.code === "packet:no-approved-reference" && pending.some(id => d.message.startsWith(id + ":")));
  requireEvidence(report.budget.ok && !report.collection_failures?.length && diagnosticsOk &&
    !report.reconciliation.missing.length && !report.reconciliation.unlisted.length, `${name} collection is incomplete`);
  requireEvidence(files.state && files.viewport && files.edits, `${name} requires the registered matrix and defects`);
  const selected = editSource(files.edits, source.value.inlineEdits, "run");
  requireEvidence(selected.ok && selected.value, `${name} cannot identify the declared defects`);
  const declaredEdits = loadEdits(selected.value, source.value);
  const edits = report.edit_check;
  requireEvidence(declaredEdits.ok && edits?.status === "ran" && edits.sha256 === declaredEdits.value.sha256 &&
    edits.entries.length === declaredEdits.value.edits.length && !edits.uncovered.length &&
    same(edits.counts, { caught: edits.entries.length, missed: 0, broken: 0, uncovered: 0 }) &&
    declaredEdits.value.edits.every((item, index) => {
      const observed = edits.entries[index];
      return item.kind === "runnable" && observed?.edit_id === item.edit.edit_id && observed.outcome === "caught" &&
        observed.failing?.length && observed.state === item.edit.state && same(observed.cites, item.edit.cites);
    }),
    `${name} requires the current deliberate defects and their catches`);

  requireEvidence(withinBudget(report), `${name} has incomplete or over-budget loads`);

  // Include every width required by the DVL claims, even when the command
  // line requests only one mobile and one desktop viewport.
  const plan = planCaptures({ ...source.value, requested_states: files.state.split(","),
    requested_viewports: files.viewport.split(",").map(size => {
      const viewport = parseViewport(size);
      if (!viewport.ok) throw Error(viewport.error);
      return viewport.value;
    }) });
  const fixtures = new Map<string, string>();
  const fixtureIds = new Map<string, string>();
  requireEvidence(report.captures.length === plan.states.flatMap(s => s.captures).length &&
    new Set(report.captures.map(c => c.screenshot)).size === report.captures.length,
    `${name} requires one distinct screenshot path per planned capture`);
  for (const { state_id, captures } of plan.states) {
    const id = binding.states.find(s => s.state_id === state_id)?.setup.find(step => step.kind === "navigate")?.fixture_id;
    requireEvidence(id, `${name} has no fixture for ${state_id}`);
    fixtureIds.set(state_id, id);
    if (!fixtures.has(id)) {
      const fixture = build.manifest(id);
      const seen = report.fixtures.filter(f => f.id === id);
      requireEvidence(fixture && seen.length === 1 && same(fixture, seen[0]?.files), `Missing or stale fixture ${id}`);
      fixtures.set(id, digest(fixture.map(f => `${f.path}:${f.sha256}`).join("\n")));
    }
    for (const { viewport, text_size_px } of captures) {
      const matches = report.captures.filter(c => c.state_id === state_id && same(c.viewport, viewport) && c.text_size_px === text_size_px);
      const shot = matches[0];
      requireEvidence(matches.length === 1 && shot?.confirmed && basename(shot.screenshot) === shot.screenshot && shot.screenshot.endsWith(".png") &&
        verifiedScreenshot(join(directory, shot.screenshot), shot.screenshot_sha256).ok,
        `${name} lacks a confirmed capture of ${state_id} at ${viewport.w}×${viewport.h}`);
    }
  }

  // Enumerate the whole list against the current program. No observations
  // means the evaluator supplies only the required identities and rule sets.
  const dry = evaluate({ ...source.value, engine_version: ENGINE_VERSION, run_id: report.run_id, snapshots: [], transitions: [] });
  if (!dry.ok) throw Error(dry.error.message);
  const expected = dry.value.instances;
  const rows = new Map(report.rows.map(row => [row.engine.instance_id, row]));
  const judged: { rule: CompiledClaim; states: Set<string>; viewport: string }[] = [];
  requireEvidence(rows.size === expected.length && rows.size === report.rows.length, `${name} has missing or duplicate rows`);
  for (const instance of expected) {
    const row = rows.get(instance.instance_id);
    const id = `${name} ${instance.source_obligation_id} ${instance.applicability.state} ${instance.verifier_kind}`;
    requireEvidence(row && same(row.applicability, instance.applicability) && row.verifier.kind === instance.verifier_kind &&
      row.contract.source_obligation_id === instance.source_obligation_id && row.contract.source_revision === instance.source_revision &&
      row.contract.complete_meaning === instance.complete_meaning && row.verifier.rule_sha256 === instance.rule_sha256 &&
      row.artifact.build_sha === report.head.commit && row.evidence.run_id === report.run_id &&
      row.engine.engine_version === report.engine_version && row.engine.collector_version === report.collector_version &&
      row.engine.profile_version === report.inputs.profile_version, `${id} has mismatched provenance`);
    requireEvidence(instance.state === InstanceState.Unverified, `${id} unexpectedly closed without evidence`);
    if (!instance.rule) {
      const valid = instance.diagnostics.some(d => d.code === "routed")
        ? isVisualRoute(row)
        : instance.diagnostics.some(d => d.code === "no-rule" || d.code === "unsupported-by-engine") &&
          row.status === RowStatus.Unverified && row.unverified_reason === instance.reason && !row.verifier.rule_id;
      requireEvidence(valid, `${id} must remain explicitly unverified`);
      continue;
    }
    const rule = instance.rule;
    const declared = ruleStatesOf(rule, binding);
    const state = rule.applicability.transition?.from ?? (declared.includes(row.applicability.state) ? row.applicability.state : declared[0]);
    const counts = row.evidence.counts;
    const obligation = obligations.obligations.find(o => o.source_obligation_id === instance.source_obligation_id);
    requireEvidence(obligation && row.status === RowStatus.Pass && !row.unverified_reason && row.verifier.rule_id === rule.rule_id &&
      state && fixtureIds.get(state) === row.fixture.fixture_id && fixtures.get(row.fixture.fixture_id) === row.fixture.content_hash &&
      counts?.length && instance.counts && same(counts.map(c => c.rule_id), instance.counts.map(c => c.rule_id)),
      `${id} has no matching passing evidence`);
    const ids = instance.counts.map(c => c.rule_id);
    const expectations = resultsFor(row.evidence.expected, ids, id);
    const observations = resultsFor(row.evidence.observed, ids, id);
    for (const [i, required] of instance.counts.entries()) {
      const claim = program.claims.find(c => c.rule_id === required.rule_id && c.source_obligation_id === instance.source_obligation_id);
      requireEvidence(claim, `${id} has an unknown rule`);
      const states = checkRule(claim, row, obligation, binding, plan, counts[i]!, Object.keys(required.elements),
        expectations[i], observations[i], `${id} ${required.rule_id}`, delegated.has(claim.source_obligation_id));
      judged.push({ rule: claim, states, viewport: row.applicability.viewport });
    }
  }

  // A catch must name a passing instance of this edit's clause. Count
  // coverage once per authored claim, even when multiple clauses cite it.
  const uncovered = new Set(judged.flatMap(({ rule }) => claimsOf(rule).map(claim => `${rule.rule_id}/${claim}`)));
  for (const edit of edits.entries) {
    for (const failure of edit.failing!) {
      // A defect can cite the introducing revision of an amended clause.
      // The complete citation already matched the registered defect above.
      const match = judged.find(({ rule, states, viewport }) => rule.rule_id === failure.rule_id &&
        rule.source_obligation_id === failure.cites &&
        viewport === failure.viewport && states.has(edit.state!));
      requireEvidence(match && failure.cites === edit.cites?.id && failure.failed_claims.length,
        `${name} ${edit.edit_id} lacks a matching failing claim`);
      for (const claim of failure.failed_claims) {
        const line = match.rule.expected.line;
        const member = line?.[claim] as { cites?: string[] } | undefined;
        requireEvidence(claimsOf(match.rule).includes(claim) && (!line || member?.cites?.includes(failure.cites)),
          `${name} ${edit.edit_id} does not cover ${failure.rule_id}/${claim}`);
        uncovered.delete(`${failure.rule_id}/${claim}`);
      }
    }
  }
  requireEvidence(!uncovered.size, `${name} has uncovered claims: ${[...uncovered].join(", ")}`);
  return report;
}

/** Recheck the current source, build, fixtures, pixels, claim coverage and
 * deliberate defects before accepting a sibling report as evidence. */
export function verifyCaseEvidence(cases: Readonly<Record<string, EvidenceCase>>, routes: readonly Delegation[], build: EvidenceBuild) {
  const delegated = new Set(routes.map(r => r.obligation));
  const reports = Object.entries(cases).map(([name, files]) => ({ name, run: readReport(name, files, build, delegated) }));
  const first = reports[0]?.run;
  requireEvidence(first && reports.length >= 2 && routes.length && build.assets.js && build.assets.css &&
    new Set(reports.map(({ run }) => run.run_id)).size === reports.length &&
    reports.every(({ run }) => same(first.served, run.served) && same(first.head, run.head) && first.collector_version === run.collector_version),
    "Reports must come from separate runs on the same checkout and served assets");
  const rows = new Map(reports.map(({ name, run }) => [name, run.rows]));
  const partitions = linkDelegations(rows, routes);
  const unsupported = reports.flatMap(({ run }) => run.rows.filter(row => row.unverified_reason === UnverifiedReason.CapabilityUnsupported || isVisualRoute(row))
    .map(row => ({ ...citation(row), source_obligation_id: row.contract.source_obligation_id, state: row.applicability.state, kind: row.verifier.kind })));
  const passed = reports.map(({ name, run }) => ({
    name, run_id: run.run_id, count: run.rows.filter(row => row.status === RowStatus.Pass).length,
  }));
  return { passed, partitions, unsupported, rows };
}
