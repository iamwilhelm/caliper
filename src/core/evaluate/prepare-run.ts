// NOTE R30 / T13 / IT13 — validation of the raw inputs happens BEFORE anything else
// (R15). An input too malformed to enumerate obligations produces a BLOCKING
// diagnostic and no rows; the diagnostic type deliberately has no `rows` field,
// so an empty array can never read as "nothing to check" downstream. Each input
// has its own code so the reader knows whether the contract or the ledger is
// unreadable.
import { compileSource, type CompiledCase } from "../dvl/compile";
import { readForCompilation, type ResolveImport } from "../dvl/source";
import { DiagnosticSeverity } from "../enums";
import { err, ok, type Result } from "../result";
import type { Binding } from "../schema/binding-schema";
import { decodeObligationList, type ObligationList } from "../schema/obligations-schema";
import { decodeProfile, type Profile } from "../schema/profile-schema";
import { RefusalScope } from "../validate/load-refusals";
import { validateObligationList } from "../validate/obligations-validate";

export type BlockingDiagnostic = { readonly severity: DiagnosticSeverity.Blocking; readonly code: string; readonly message: string };

// NOTE Rule-scoped refusals travel with the compiled instructions.
export type PreparedRun = CompiledCase & { readonly profile: Profile; readonly binding: Binding; readonly obligations: ObligationList };

export function prepareRun(input: { readonly dvl: string; readonly sourcePath?: string; readonly resolveImport?: ResolveImport; readonly profile: unknown; readonly obligations: unknown }): Result<PreparedRun, BlockingDiagnostic> {
  const block = (code: string, message: string): Result<PreparedRun, BlockingDiagnostic> => err({ severity: DiagnosticSeverity.Blocking, code, message });
  if (typeof input.dvl !== "string") return block("contract-unreadable", "expected DVL source");
  const profile = decodeProfile(input.profile);
  if (!profile.ok) return block("profile-unreadable", `${profile.error.path}: ${profile.error.message}`);
  const source = readForCompilation(input.dvl, input.resolveImport);
  if (!source.ok) return block("contract-unreadable", source.error);
  const reject = (code: string, message: string) => source.value.designErrors.length
    ? block("contract-unreadable", [...source.value.designErrors, message].join("\n"))
    : block(code, message);
  if ("binding" in input) return reject("binding-invalid", "declare or import the binding in DVL");
  const binding = source.value.binding;
  if (!binding) return reject("binding-unreadable", "missing binding: declare or import a binding");
  const obligations = decodeObligationList(input.obligations);
  if (!obligations.ok) return reject("obligations-unreadable", `${obligations.error.path}: ${obligations.error.message}`);
  // SIS-1341 KTD3 — the cross-entry matrix checks run after BOTH decodes: an unresolved trigger,
  // state, face, or healthy control is a malformed matrix, which blocks (zero rows), never "nothing to check".
  const matrix = validateObligationList(obligations.value, binding);
  if (!matrix.ok) return reject("obligations-invalid", `${matrix.error.path}: ${matrix.error.message}`);
  // SIS-1816 KTD6 — the one load hook, after both decodes. A contract-scoped refusal blocks (its own code, every
  // contract-scoped message named); a rule-scoped one travels on to the evaluator.
  const compiled = compileSource(source.value, { binding, profile: profile.value, obligations: matrix.value }, input.sourcePath);
  if (!compiled.ok) return block("contract-unreadable", String(compiled.error));
  const refusals = compiled.value.program.refusals;
  const blocked = refusals.filter((r) => r.scope === RefusalScope.Contract);
  const first = blocked[0];
  if (first !== undefined) return block(first.code, blocked.map((r) => r.message).join("; "));
  return ok({ ...compiled.value, profile: profile.value, binding, obligations: matrix.value });
}
