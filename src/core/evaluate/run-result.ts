// NOTE spec §5(g) / R29 / R30 / KTD7 — assemble the run result. A blocked run (S16)
// carries a blocking diagnostic and ZERO rows, and its reconciliation names every
// obligation as missing so the ledger cannot read the empty array as success. The
// result has no scalar summary (I5). `integration` is `integrated` only when the
// caller supplied a real (non-dev) manifest AND at least one freshness decision;
// until SIS-1332/SIS-1344 land every run is `unverified`. The builder reads no
// clock: `started_at` and `run_id` are parameters (R1).
import { DiagnosticSeverity, Integration, type ObservationCapability } from "../enums";
import { toLedgerRow } from "../ledger/ledger-translate";
import type { ManifestRef } from "../schema/manifest-schema";
import type { ObligationList } from "../schema/obligations-schema";
import type { RunCosts, RunDiagnostic, RunInputs, RunResult, TriggerRecord } from "../schema/run-result-schema";
import type { Environment } from "../schema/snapshot-schema";
import type { Diagnostic, TerminalInstance } from "./instance";
import type { BlockingDiagnostic } from "./prepare-run";
import { reconcile } from "./reconcile";

export const DEV_PRODUCER = "caliper-dev";

type Common = {
  readonly run_id: string;
  readonly started_at: string;
  readonly inputs: RunInputs;
  readonly obligations: ObligationList;
  readonly costs: RunCosts;
  readonly engine_version: string;
  readonly collector_version: string;
  readonly command_or_session: string;
};

export type RunResultInput =
  | (Common & {
      readonly kind: "evaluated";
      readonly environment: Environment;
      readonly capability_envelope: ObservationCapability[];
      readonly instances: readonly TerminalInstance[];
      readonly diagnostics: readonly Diagnostic[];
      /** Target named by the request if the producer failed before collecting a manifest. */
      readonly requested_fixture_id?: string;
      readonly freshness_supplied?: boolean;
      readonly artifact_paths?: readonly string[];
      /** SIS-1341 — this run's trigger application records and the id of the dependency declaration it wrote. */
      readonly trigger_records?: readonly TriggerRecord[];
      readonly dependency_declaration_ref?: string;
    })
  | (Common & { readonly kind: "blocked"; readonly diagnostic: BlockingDiagnostic; readonly capability_envelope?: ObservationCapability[] });

function integrationOf(manifests: readonly ManifestRef[], freshnessSupplied: boolean): Integration {
  const real = manifests.length > 0 && manifests.every((m) => m.producer.name !== DEV_PRODUCER);
  return real && freshnessSupplied ? Integration.Integrated : Integration.Unverified;
}

export function buildRunResult(input: RunResultInput): RunResult {
  const common = {
    run_id: input.run_id,
    started_at: input.started_at,
    engine_version: input.engine_version,
    collector_version: input.collector_version,
    inputs: input.inputs,
    costs: input.costs,
  };
  switch (input.kind) {
    case "blocked": {
      const diagnostic: RunDiagnostic = { severity: DiagnosticSeverity.Blocking, code: input.diagnostic.code, message: input.diagnostic.message };
      return {
        ...common,
        // The envelope is a static property of the collector, so even a run that never reached
        // the browser can state what the producer WOULD have established.
        capability_envelope: [...(input.capability_envelope ?? [])],
        rows: [],
        run_diagnostics: [diagnostic],
        reconciliation: reconcile(input.obligations, []),
        integration: Integration.Unverified,
      };
    }
    case "evaluated": {
      const manifest = input.inputs.manifest_refs[0];
      const integration = integrationOf(input.inputs.manifest_refs, input.freshness_supplied === true);
      const ctx = {
        integration,
        run_id: input.run_id,
        command_or_session: input.command_or_session,
        engine_version: input.engine_version,
        collector_version: input.collector_version,
        profile_version: input.inputs.profile_version,
        build_sha: manifest?.build_sha ?? "",
        artifact_revision: manifest?.document_revision ?? "",
        fixture: { fixture_id: manifest?.fixture_id ?? input.requested_fixture_id ?? "unavailable", content_hash: manifest?.fixture_hash ?? "0".repeat(64) },
        artifact_paths: input.artifact_paths ?? [],
      };
      const rows = input.instances.map((i) => toLedgerRow(i, ctx));
      const reconciliation = reconcile(
        input.obligations,
        input.instances.map((i) => ({
          source_obligation_id: i.source_obligation_id,
          verifier_kind: i.verifier_kind,
          state: i.state,
          instance_id: i.instance_id,
          ...(i.not_applicable !== undefined ? { not_applicable: i.not_applicable } : {}),
        })),
      );
      const run_diagnostics: RunDiagnostic[] = input.diagnostics.map((d) => ({ severity: DiagnosticSeverity.Warning, code: d.code, message: d.message }));
      return {
        ...common,
        environment: input.environment,
        capability_envelope: [...input.capability_envelope],
        rows,
        run_diagnostics,
        reconciliation,
        integration,
        ...(input.trigger_records !== undefined ? { trigger_records: [...input.trigger_records] } : {}),
        ...(input.dependency_declaration_ref !== undefined ? { dependency_declaration_ref: input.dependency_declaration_ref } : {}),
      };
    }
  }
}
