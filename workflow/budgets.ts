#!/usr/bin/env bun
// NOTE ADR-0092 D6 / spec-0423 C7–C9 / KTD7 — the cost-of-carry numbers, in ONE place, read by tools
// and never copied. Caliper refuses a capture over `CAPTURE_BUDGET_MS` or a run over
// `RUN_BUDGET_MS` (exit 6); the review and landing gates refuse a PR over `PR_NON_CODE_FILE_BUDGET`
// non-code files without the founder's sign-off line. Shell gates read these through the CLI below
// (`bun budgets.ts <name>`), so no script carries its own literal. The two committed-evidence budgets
// were enforced only by the readiness decision, and went with it (2026-11-27).
//
// Raising ANY of these numbers — or adding one, which is a new per-leaf artifact class — is an
// amendment to ADR-0092 (its stop-loss), never a plan KTD, a flag default, or a per-leaf exception
// (C8/C9). A matrix that cannot meet the run budget is a defect of the single-session design; the fix
// is to the run, not to the number. Initial values are spec-0423 Q1's, to be tuned after the first
// two consumers by amendment — which happened 2026-09-19 (ADR-0092 D7/D8 clarifications, SIS-1389):
// under D7 a leaf's matrix carries every quantified row at every state (22–30 captures) and takes
// 30–80 s, so `RUN_BUDGET_MS` moved 15 000 → 120 000. `CAPTURE_BUDGET_MS` stays 3 000: the per-capture
// number is the regression detector (the wait-ordering class); the total merely scales with state count.
// A page must finish navigation and acknowledge initial application readiness before this limit.
export const PAGE_LOAD_BUDGET_MS = 500;
export const CAPTURE_BUDGET_MS = 3000;
export const RUN_BUDGET_MS = 120000;
export const PR_NON_CODE_FILE_BUDGET = 100;

export enum BudgetName {
  PageLoadMs = "page-load-ms",
  CaptureMs = "capture-ms",
  RunMs = "run-ms",
  PrNonCodeFiles = "pr-non-code-files",
}

export function budgetByName(name: BudgetName): number {
  switch (name) {
    case BudgetName.PageLoadMs:
      return PAGE_LOAD_BUDGET_MS;
    case BudgetName.CaptureMs:
      return CAPTURE_BUDGET_MS;
    case BudgetName.RunMs:
      return RUN_BUDGET_MS;
    case BudgetName.PrNonCodeFiles:
      return PR_NON_CODE_FILE_BUDGET;
  }
}

const isBudgetName = (s: string): s is BudgetName => (Object.values(BudgetName) as string[]).includes(s);

if (import.meta.main) {
  const name = process.argv[2];
  if (name === undefined || !isBudgetName(name)) {
    process.stderr.write(`usage: bun budgets.ts <${Object.values(BudgetName).join("|")}>\n`);
    process.exit(5);
  }
  process.stdout.write(`${budgetByName(name)}\n`);
}
