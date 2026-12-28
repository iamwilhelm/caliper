// NOTE KTD5 / F1 / IT13 — reconciliation is computed from the OBLIGATION LIST, never
// from the rows alone: zero rows against three obligations is "three missing",
// not "nothing to check". Accounting is per (obligation, verifier kind); a row for
// an obligation the list does not carry is `unlisted` (R25 — rows cannot invent
// applicability). Any terminal row covers its (obligation, kind) for accounting —
// unverified included — because the gap this catches is ABSENCE, and a
// source-approved N/A is covered only by its transported N/A row.
import type { InstanceState, VerifierKind } from "../enums";
import type { ObligationList } from "../schema/obligations-schema";
import type { NotApplicable } from "./instance";

export type ReconcileRow = {
  readonly source_obligation_id: string;
  readonly verifier_kind: VerifierKind;
  readonly state: InstanceState;
  readonly instance_id: string;
  readonly not_applicable?: NotApplicable;
};

export type Reconciliation = {
  readonly obligations_in: number;
  readonly rows_out: number;
  readonly missing: string[];
  readonly unlisted: string[];
};

/** Rows the evaluator emits for R21 unbound controls are accounted separately, never as unlisted obligations. */
/** Prefix that marks an R21 disposition row minted by the evaluator (not a source obligation); the evaluator mints with it, reconcile and the reports key on it. */
export const UNBOUND_CONTROL_PREFIX = "unbound-native-control:";

const key = (id: string, kind: VerifierKind, na: boolean): string => `${id} :: ${kind} :: ${na ? "na" : "row"}`;

export function reconcile(obligations: ObligationList, rows: readonly ReconcileRow[]): Reconciliation {
  const listed = new Set(obligations.obligations.map((o) => o.source_obligation_id));
  const covered = new Set(rows.map((r) => key(r.source_obligation_id, r.verifier_kind, r.not_applicable !== undefined)));
  const missing: string[] = [];
  for (const o of obligations.obligations) {
    const needsNa = o.not_applicable !== undefined;
    const complete = o.verifier_kinds.every((k) => covered.has(key(o.source_obligation_id, k, needsNa)));
    if (!complete) missing.push(o.source_obligation_id);
  }
  const unlisted = [...new Set(rows.filter((r) => !listed.has(r.source_obligation_id) && !r.source_obligation_id.startsWith(UNBOUND_CONTROL_PREFIX)).map((r) => r.source_obligation_id))];
  return { obligations_in: obligations.obligations.length, rows_out: rows.length, missing, unlisted };
}
