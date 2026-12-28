import { RuleDisposition, type RuleVerdictEntry } from "../core/evaluate/evaluate";
import type { EditCheck } from "../core/schema/edit-check-schema";
import type { CompiledClaim, Program } from "../core/dvl/program";
import { canonicalJson } from "../core/identity";

// Compare authoring sites, not expanded uses. A shared instruction alone is
// insufficient: two clauses, scopes or capability requirements may need it.
export function authoringHints(program: Program) {
  const rules = new Map<string, CompiledClaim[]>();
  for (const claim of program.claims) {
    const row = rules.get(claim.rule_id);
    if (row) row.push(claim);
    else rules.set(claim.rule_id, [claim]);
  }
  const repeated = new Map<string, Map<string, string>>();
  for (const row of rules.values()) {
    const c = row[0]!;
    const { state, states, ...scope } = c.applicability;
    if (scope.transition || (!state && (!Array.isArray(states) || states.length !== 1))) continue;
    const key = canonicalJson({
      instruction: c.instruction, scope, subjects: c.subjects, within: c.for_each ?? null,
      verifier: c.verifier_kind, capability: c.capability_required, roles: c.resolved_roles,
      evidence: c.evidence_class ?? null, citations: row.map(r => [r.source_obligation_id, r.source_revision]),
    });
    const sites = repeated.get(key) ?? new Map<string, string>();
    sites.set(JSON.stringify([c.span.path, c.span.start]), c.rule_id);
    repeated.set(key, sites);
  }

  // The same actions can be authored once even when the browser must
  // execute them independently. Keep the original modes and confirmations.
  const setups = new Map<string, Set<string>>();
  for (const { name, steps } of program.setup ?? []) {
    const key = canonicalJson(steps.map(({ line: _line, ...step }) => step));
    const names = setups.get(key) ?? new Set<string>();
    names.add(name);
    setups.set(key, names);
  }
  return [
    ...[...repeated.values()].filter(sites => sites.size > 1).map(sites => ({
      kind: "repeated-check", rules: [...sites.values()],
      suggestion: "Consider @each or a reusable @checks block. Preserve all state coverage, rule IDs and citations.",
    })),
    ...[...setups.values()].filter(names => names.size > 1).map(names => ({
      kind: "repeated-setup", setups: [...names],
      suggestion: "Reuse one @setup block via @prepare. Keep each execution mode, fixture and confirmation.",
    })),
  ];
}

// The independent ledger can ask for a route no rule even attempts. This is
// a lower bound. Only evaluation establishes coverage at every required cell.
export function missingRoutes(program: Program) {
  return program.obligations.obligations.flatMap(ob => ob.not_applicable ? [] :
    ob.verifier_kinds.flatMap(kind => {
      if (kind !== "measure" && kind !== "browser") return [];
      const linked = program.claims.some(c => c.source_obligation_id === ob.source_obligation_id &&
        c.source_revision === ob.source_revision && c.verifier_kind === kind);
      return linked ? [] : [{ clause: ob.source_obligation_id, kind }];
    }));
}

export function evidenceAdvice(reason: string) {
  switch (reason) {
    case "state-unreachable": case "readiness-timeout":
      return "Check fixture navigation, action targets and an independent readiness signal.";
    case "subject-missing": case "subject-ambiguous":
      return "Check the subject hook and cardinality in this state. Avoid selectors that match only a passing design.";
    case "contract-invalid": case "conflicting-expectations":
      return "Run lint on the design module and check on the linked case.";
    case "producer-unavailable":
      return "Check Chromium and the served fixture before judging the page.";
    case "capability-unsupported":
      return "Identify the unsupported observation and its required evidence route.";
    case "viewport-mismatch":
      return "Check the requested widths and the layout named in the brief.";
    default:
      return "Compare the cited requirement and its evidence route with the state and viewport in the report.";
  }
}

// Suggestions are diagnostic only. Never change a claim or turn a missing
// observation into a result because of the wording of an operator message.
export function repairHint(detail: string) {
  if (/resolved 0 elements/.test(detail)) return "Check whether this peer is absent in this state or row. Preserve required states.";
  if (/resolved \d+ elements.*expected exactly one/.test(detail)) return "First rule out a duplicate in the product. Keep required uniqueness. Only for intended repeats use every or @within ROW COUNT.";
  if (detail.includes("fails visible-text")) return "Check clipping and occlusion. Content alone cannot establish readability.";
  if (/region .* text "\//.test(detail)) return "Check the displayed path against its source. For a split path verify the directory and last-segment-with-slash separately.";
  return "";
}

// Keep the operator's explanation next to its source even when a row merges
// hundreds of observations. Never dump a transcript into the terminal here.
export function authorAdvice(program: Program, verdicts: readonly RuleVerdictEntry[], check?: EditCheck) {
  const failed = verdicts.filter(v => v.disposition !== RuleDisposition.Pass);
  if (!failed.length && !check?.uncovered.length && !check?.counts.missed && !check?.counts.broken) return [];
  const locations = new Map(program.claims.map(c => [c.rule_id, (c.span.path ?? "contract") + ":" + c.span.start]));
  const hints = new Set<string>();
  const groups = new Map<string, { rule: string; reason: string; cells: Set<string> }>();
  for (const v of failed) {
    const reason = v.disposition === RuleDisposition.Unverified ? (v.detail || v.reason)
      : v.detail || "Compare expected and observed measurements.";
    // Group only identical causes at the same site. Differing expected or
    // observed values, citations and failure dispositions stay separate.
    const key = JSON.stringify([v.rule_id, v.source_obligation_id, v.disposition, reason]);
    const group = groups.get(key) ?? { rule: v.rule_id, reason, cells: new Set<string>() };
    group.cells.add(v.applicability.state + " " + v.applicability.viewport);
    groups.set(key, group);
  }
  const repairs = new Map<string, Set<string>>();
  for (const { rule, reason, cells } of groups.values()) {
    const site = locations.get(rule) ?? rule;
    const repair = repairHint(reason);
    if (repair) {
      const sites = repairs.get(repair) ?? new Set<string>();
      sites.add(site);
      repairs.set(repair, sites);
    }
    const brief = reason.slice(0, 210).replace(/[\p{Cc}]/gu, " ") + (reason.length > 210 ? "…" : "");
    hints.add(`${site} ${rule} (${[...cells].join(", ")}): ${brief}`);
  }
  for (const e of check?.entries ?? []) {
    if (e.outcome === "caught") continue;
    if (e.outcome === "broken") {
      hints.add(`Broken defect ${e.edit_id}: ${e.error}. Verify the change reaches its target.`);
      continue;
    }
    const judged = e.judged ?? [];
    const passes = judged.filter(j => j.correct === "pass" && j.edited === "pass").length;
    hints.add(`Missed defect ${e.edit_id} (${e.cites?.id}, ${e.state}): ${passes}/${judged.length} instances passed both pages. ` +
      (passes === judged.length && passes ? "Check that the change violates the cited measurement." :
        "Check the clean verdict and missing evidence. Only a pass becoming a failure counts."));
  }
  for (const c of check?.uncovered ?? [])
    hints.add(`Uncovered ${c.rule_id} (${c.claim}) at ${locations.get(c.rule_id)}: add an independent failing example for this claim.`);
  return [...[...repairs].map(([hint, sites]) => [...sites].join(", ") + " — " + hint), ...hints];
}

// A fault that invalidates the state confirmation cannot demonstrate the
// sensitivity of a claim, even when a different assertion also fails.
export function mechanicalAdvice(check: {
  entries: readonly { edit_id: string | null; collection_failures?: readonly { state_id: string; reason: string }[] | undefined }[];
  incomplete: readonly { edit_id: string; rule_id: string; claim: string }[];
}) {
  const hints = new Set<string>();
  for (const e of check.entries) {
    for (const failure of e.collection_failures ?? []) {
      const hint = failure.reason === "state-unreachable"
        ? "Check whether this mutation invalidated the fixture confirmation. Preserve the required state and assertion."
        : "Inspect collection_failures before changing any assertion.";
      hints.add(`Automatic probe ${e.edit_id} in ${failure.state_id}: ${failure.reason}. ${hint}`);
    }
  }
  for (const target of check.incomplete)
    hints.add(`Automatic probe ${target.edit_id} did not exercise ${target.rule_id} (${target.claim}).`);
  return [...hints];
}
