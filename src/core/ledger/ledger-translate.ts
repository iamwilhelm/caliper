// NOTE ADR-0094 D6 / spec §5(d) — translate a terminal instance into the SIS-1332
// evidence-ledger row. Translation is a PROJECTION: the row's status is the
// instance's state (InstanceState and RowStatus agree on the three dispositions),
// a transported N/A becomes `not-applicable`, and nothing is re-decided here.
// Rows are frozen on emission (R26) and `limitations` is never empty (I12).
// `compareSemanticRows` is KTD14's repeatability comparison: identity fields
// that legitimately differ between runs (run id, instance id, session, paths)
// are excluded; everything else — observed values, status, evidence state —
// counts, because a rerun that differs there is a finding, not noise.
import { InstanceState, Integration, type UnverifiedReason } from "../enums";
import type { OutcomeAnnotation, TerminalInstance } from "../evaluate/instance";
import { freezeDeep } from "../identity";
import { RowStatus, type LedgerRow, type OutcomeRow } from "../schema/ledger-row-schema";

export type LedgerContext = {
  readonly run_id: string;
  readonly command_or_session: string;
  readonly engine_version: string;
  readonly collector_version: string;
  readonly profile_version: string;
  readonly build_sha: string;
  readonly artifact_revision: string;
  readonly fixture: { readonly fixture_id: string; readonly content_hash: string };
  readonly artifact_paths: readonly string[];
  /** SIS-1341 R27 — the run's integration state, stated on every outcome row so `rows.json` alone carries it. Defaults to unverified. */
  readonly integration?: Integration;
};

/** SIS-1341 KTD4 — the row's outcome block: the instance's run-agnostic `<state>:<trigger>` ref gains the run id here (`<run>/<state>/<trigger>`). */
function outcomeRowOf(annotation: OutcomeAnnotation, ctx: LedgerContext): OutcomeRow {
  const ref = annotation.trigger_record_ref;
  return {
    outcome_class: annotation.outcome_class,
    ...(annotation.healthy_control_ref !== undefined ? { healthy_control_ref: annotation.healthy_control_ref } : {}),
    ...(ref !== undefined ? { trigger_record_ref: `${ctx.run_id}/${ref.replace(":", "/")}` } : {}),
    ...(annotation.failure_tag !== undefined ? { failure_tag: annotation.failure_tag } : {}),
    integration: ctx.integration ?? Integration.Unverified,
  };
}

/** A value as a human reads it in a rationale or report: strings verbatim, everything else as JSON. */
export function describe(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function toLedgerRow(instance: TerminalInstance, ctx: LedgerContext): LedgerRow {
  const rule = instance.rule;
  const operator = rule === undefined ? { id: "", version: "" } : { id: rule.operator.id, version: rule.operator.version };
  const ruleId = rule?.rule_id ?? "";
  const base = {
    contract: { source_obligation_id: instance.source_obligation_id, source_revision: instance.source_revision, complete_meaning: instance.complete_meaning },
    applicability: { ...instance.applicability },
    artifact: { build_sha: ctx.build_sha, artifact_revision: ctx.artifact_revision, manifest_ref: "" },
    fixture: { ...ctx.fixture },
    verifier: { kind: instance.verifier_kind, rule_id: ruleId, operator, ...(instance.rule_sha256 !== undefined ? { rule_sha256: instance.rule_sha256 } : {}) },
    engine: {
      instance_id: instance.instance_id,
      engine_version: ctx.engine_version,
      collector_version: ctx.collector_version,
      profile_version: rule?.profile_version ?? ctx.profile_version,
      evidence_state: instance.evidence_state,
    },
    limitations: instance.limitations,
    ...(instance.outcome !== undefined ? { outcome: outcomeRowOf(instance.outcome, ctx) } : {}),
  };
  const oe = instance.outcome_evidence;
  const evidenceBase = {
    run_id: ctx.run_id,
    command_or_session: ctx.command_or_session,
    artifact_paths: [...ctx.artifact_paths],
    ...(oe?.evidence_class !== undefined ? { evidence_class: oe.evidence_class } : {}),
    ...(oe?.served_asset !== undefined ? { served_asset: oe.served_asset } : {}),
    ...(oe?.drawn_marks !== undefined ? { drawn_marks: [...oe.drawn_marks] } : {}),
    ...(oe?.supporting !== undefined && oe.supporting.length > 0 ? { supporting: [...oe.supporting] } : {}),
    // SIS-1816 KTD12 — the judged set rides on every row a rule reached the captures of, the unverified ones
    // included (a `subject-missing` row shows the zero that made it).
    ...(instance.counts !== undefined ? { counts: [...instance.counts] } : {}),
  };

  const rowFor = (): LedgerRow => {
    switch (instance.state) {
      case InstanceState.Pass:
      case InstanceState.Fail: {
        const ev = instance.evidence;
        const status = instance.state === InstanceState.Pass ? RowStatus.Pass : RowStatus.Fail;
        return {
          ...base,
          status,
          artifact: { ...base.artifact, manifest_ref: ev.manifest_ref.manifest_id },
          // The fixture a judged row cites is the one its observation was taken on (the evidence
          // manifest), so a drifted snapshot cannot hide behind the run's nominal fixture (§8.8).
          fixture: { fixture_id: ev.manifest_ref.fixture_id, content_hash: ev.manifest_ref.fixture_hash },
          evidence: { ...evidenceBase, snapshot_refs: [...ev.snapshot_refs], expected: ev.expected, observed: ev.observed, unit: ev.unit, tolerance: ev.tolerance },
          rationale:
            status === RowStatus.Pass
              ? `Rule ${ruleId} (${operator.id}@${operator.version}) satisfied: observed ${describe(ev.observed)} meets expected ${describe(ev.expected)} (${ev.unit}, tolerance ${ev.tolerance}) on manifest ${ev.manifest_ref.manifest_id}; the observation entails the obligation because the rule is the source promise transcribed with its approved role values.`
              : `Rule ${ruleId} (${operator.id}@${operator.version}) violated: observed ${describe(ev.observed)} does not meet expected ${describe(ev.expected)} (${ev.unit}, tolerance ${ev.tolerance}) on manifest ${ev.manifest_ref.manifest_id}.`,
        };
    }
      case InstanceState.Unverified: {
        const reason: UnverifiedReason = instance.reason;
        const diag = instance.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ");
        const na = instance.not_applicable;
        return {
          ...base,
          status: na !== undefined ? RowStatus.NotApplicable : RowStatus.Unverified,
          ...(na !== undefined ? { not_applicable: { ...na } } : { unverified_reason: reason }),
          evidence: { ...evidenceBase, snapshot_refs: [], expected: null, observed: null, unit: "", tolerance: 0 },
          rationale: na !== undefined ? `Source-approved not-applicable (authority: ${na.authority}): ${na.rationale}. ${diag}` : `No verdict (${reason}): ${diag || "no diagnostics"}`,
        };
      }
    }
  };
  return freezeDeep(structuredClone(rowFor()));
}

const IDENTITY_PATHS: ReadonlySet<string> = new Set(["evidence.run_id", "engine.instance_id", "evidence.command_or_session", "evidence.artifact_paths", "outcome.trigger_record_ref", "evidence.served_asset.url"]);

function flatten(value: unknown, path: string, out: Map<string, string>): void {
  if (IDENTITY_PATHS.has(path)) return;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) flatten(v, path === "" ? k : `${path}.${k}`, out);
    return;
  }
  out.set(path, JSON.stringify(value));
}

export type SemanticComparison = { readonly identical: boolean; readonly differences: readonly string[] };

export function compareSemanticRows(a: LedgerRow, b: LedgerRow): SemanticComparison {
  const fa = new Map<string, string>();
  const fb = new Map<string, string>();
  flatten(a, "", fa);
  flatten(b, "", fb);
  const differences: string[] = [];
  for (const k of new Set([...fa.keys(), ...fb.keys()])) {
    const va = fa.get(k);
    const vb = fb.get(k);
    if (va !== vb) differences.push(`${k}: ${va ?? "<absent>"} ≠ ${vb ?? "<absent>"}`);
  }
  return { identical: differences.length === 0, differences };
}
