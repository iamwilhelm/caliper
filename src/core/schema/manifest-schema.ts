// NOTE spec §5(e) / ADR-0094 D6 / KTD7 — SIS-1344's artifact identity, freshness,
// and recapture shapes as DECLARED INPUTS. The engine consumes these; it never
// computes a freshness decision (R49) — that is why `decided_at` and
// `affected_obligation_ids` are required: a decision the engine could mint for
// itself would have no author. Until SIS-1344 lands, runs carry a development
// manifest and `integration: "unverified"`.
import * as Schema from "effect/Schema";
import { DependencyKind, FreshnessDecision as FreshnessDecisionValue, VerifierKind } from "../enums";
import { Arr, decodeWith, NonEmptyString, PositiveInteger, SchemaVersion, Sha256Hex } from "./decode";

export const ManifestRefSchema = Schema.Struct({
  manifest_id: NonEmptyString,
  build_sha: NonEmptyString,
  document_id: NonEmptyString,
  document_revision: NonEmptyString,
  fixture_id: NonEmptyString,
  fixture_hash: Sha256Hex,
  viewport: Schema.Struct({ w: PositiveInteger, h: PositiveInteger }),
  state: NonEmptyString,
  capture_time: NonEmptyString,
  producer: Schema.Struct({ name: NonEmptyString, version: NonEmptyString }),
});
export type ManifestRef = typeof ManifestRefSchema.Type;

export const FreshnessDecisionSchema = Schema.Struct({
  manifest_id: NonEmptyString,
  decision: Schema.Enums(FreshnessDecisionValue),
  reason: Schema.String,
  affected_obligation_ids: Arr(NonEmptyString),
  decided_at: NonEmptyString,
});
export type FreshnessDecisionRecord = typeof FreshnessDecisionSchema.Type;
// The tests import this record type under the enum's name; keep both names.
export type { FreshnessDecisionRecord as FreshnessDecision };

export const RecaptureRequestSchema = Schema.Struct({
  request_id: NonEmptyString,
  affected_obligation_ids: Arr(NonEmptyString).pipe(Schema.minItems(1)),
  required_kinds: Arr(Schema.Enums(VerifierKind)),
  reason: Schema.String,
  superseded_manifest_ids: Arr(NonEmptyString),
});
export type RecaptureRequest = typeof RecaptureRequestSchema.Type;

export const decodeManifestRef = decodeWith(ManifestRefSchema);
export const decodeFreshnessDecision = decodeWith(FreshnessDecisionSchema);
export const decodeRecaptureRequest = decodeWith(RecaptureRequestSchema);

// NOTE SIS-1341 KTD1 / R25 / FM-13 — the dependency declaration a run writes for the SIS-1344
// freshness owner. It NAMES what a row's evidence depends on (served asset identity, source and
// invalid fixture hashes, build) and which obligations are affected; it carries no decision
// (`stale`/`fresh`/`ready` are unrepresentable — excess keys are rejected). `ManifestRef` itself
// is not widened: the declaration references manifest ids instead.
export const DependencyDeclarationSchema = Schema.Struct({
  schema_version: SchemaVersion,
  declaration_id: NonEmptyString,
  manifest_ids: Arr(NonEmptyString),
  build_sha: NonEmptyString,
  dependencies: Arr(Schema.Struct({ kind: Schema.Enums(DependencyKind), identity: NonEmptyString, ref: NonEmptyString })),
  affected_obligation_ids: Arr(NonEmptyString),
});
export type DependencyDeclaration = typeof DependencyDeclarationSchema.Type;
export const decodeDependencyDeclaration = decodeWith(DependencyDeclarationSchema);
