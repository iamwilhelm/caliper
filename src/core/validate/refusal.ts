// NOTE SIS-1816 KTD6 / ADR-0094:D62 — the one shape every load-time refusal takes, the engine's own forms' and a
// later leaf's alike. It lives in a leaf module (no imports) because the registry's form list and the load hook
// both need it: the builtin forms register their checks in the same list a later form uses (KTD7).
export enum RefusalScope {
  /** Blocks the run before any row: exit 2, zero rows, as a malformed contract does. */
  Contract = "contract",
  /** Stays on the rows of the clauses that rule names, as `unverified: contract-invalid` (ADR-0094:D60). */
  Rule = "rule",
}

export type LoadRefusal =
  | { readonly scope: RefusalScope.Contract; readonly code: string; readonly message: string }
  | { readonly scope: RefusalScope.Rule; readonly rule_id: string; readonly code: string; readonly message: string };
