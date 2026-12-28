// NOTE spec §5 / ADR-0094 D2 / AC4 — the shared approved profile. Every role
// carries provenance to an APPROVED document (design system or design brief);
// there is deliberately no `observed` provenance kind and no `observed_from`
// field, so a value transcribed from the implementation's CSS is unrepresentable
// (ADR-0094 C-legacy-4). Excess properties are rejected at decode.
import * as Schema from "effect/Schema";
import { ProvenanceKind } from "../enums";
import { Arr, decodeWith, FiniteNumber, NonEmptyString, SchemaVersion, Sha256Hex } from "./decode";

const RoleValue = Schema.Union(FiniteNumber, Schema.String, Schema.Record({ key: Schema.String, value: Schema.Union(FiniteNumber, Schema.String) }));

export const RoleSourceSchema = Schema.Struct({
  kind: Schema.Enums(ProvenanceKind),
  document_id: NonEmptyString,
  document_revision: NonEmptyString,
  section: NonEmptyString,
  content_hash: Sha256Hex,
});

export const RoleSchema = Schema.Struct({
  value: RoleValue,
  unit: Schema.optional(NonEmptyString),
  source: RoleSourceSchema,
});
export type Role = typeof RoleSchema.Type;

export const ProfileSchema = Schema.Struct({
  schema_version: SchemaVersion,
  profile_id: NonEmptyString,
  profile_version: NonEmptyString,
  source: Schema.Struct({ document_id: NonEmptyString, document_revision: NonEmptyString }),
  roles: Schema.Record({ key: Schema.String, value: RoleSchema }),
  transcriptions: Arr(Schema.Unknown),
});
export type Profile = typeof ProfileSchema.Type;

export const decodeProfile = decodeWith(ProfileSchema);
