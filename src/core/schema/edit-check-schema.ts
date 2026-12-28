// NOTE SIS-1820 U6 / ADR-0094:D112, D113, D114 — the run summary's `edit_check`, present only when the run was given
// an edits file (ADR-0094:D27: without one the key is absent, so every summary written before it still decodes and
// says the same thing). It is the edit run's whole result: nothing of the edit run reaches the rows, the ledger, the
// outcome matrix, the captures or `costs.page_loads` (ADR-0094:D106, ADR-0092:D21).
//
// The member names are the wire contract the CLI tests fix (`edit-check-cli.test.ts`). An entry carries the members
// of its outcome only: `failing` for a caught edit, `judged` for a missed one, `error` for a broken one. An edit the
// loader broke may have no readable citation or state, so those two are nullable; an edit that ran always has both.
import * as Schema from "effect/Schema";
import { ViewportClass } from "../enums";
import { Arr, NonNegativeInteger, NonEmptyString, PositiveInteger } from "./decode";

export enum EditCheckStatus {
  /** The edits file was enumerated and every runnable edit ran (or broke) on its own load. */
  Ran = "ran",
  /** The file could not be enumerated (ADR-0094:D104): a blocking run diagnostic, exit 2. */
  Invalid = "invalid",
  /** The correct-page run was blocked or unavailable, so no edit could be judged against it (ADR-0094:D114). */
  NotRun = "not-run",
}

export enum EditOutcome {
  Caught = "caught",
  Missed = "missed",
  Broken = "broken",
}

/** ADR-0094:D106's disposition of one rule instance on one page. */
export enum EditDisposition {
  Pass = "pass",
  Fail = "fail",
  Unverified = "unverified",
}

const CitationSchema = Schema.Struct({ id: NonEmptyString, revision: NonEmptyString });

/** A rule instance that failed on the edited page and passed on the correct one, with the claims it failed. */
export const FailingInstanceSchema = Schema.Struct({
  rule_id: NonEmptyString,
  cites: NonEmptyString,
  viewport: Schema.Enums(ViewportClass),
  failed_claims: Arr(NonEmptyString),
});

/** A rule instance of a missed edit, with its disposition on each page. */
export const JudgedInstanceSchema = Schema.Struct({
  rule_id: NonEmptyString,
  cites: NonEmptyString,
  viewport: Schema.Enums(ViewportClass),
  edited: Schema.Enums(EditDisposition),
  correct: Schema.Enums(EditDisposition),
});

export const CollectionFailuresSchema = Arr(Schema.Struct({
  state_id: NonEmptyString, text_size_px: Schema.optional(PositiveInteger), reason: NonEmptyString, detail: Schema.String,
}));

export const EditEntrySchema = Schema.Struct({
  collection_failures: Schema.optional(CollectionFailuresSchema),
  edit_id: Schema.NullOr(NonEmptyString),
  cites: Schema.NullOr(CitationSchema),
  state: Schema.NullOr(NonEmptyString),
  outcome: Schema.Enums(EditOutcome),
  failing: Schema.optional(Arr(FailingInstanceSchema)),
  judged: Schema.optional(Arr(JudgedInstanceSchema)),
  error: Schema.optional(Schema.String),
});
export type EditEntry = typeof EditEntrySchema.Type;

export const UncoveredClaimSchema = Schema.Struct({ rule_id: NonEmptyString, claim: NonEmptyString });
export type UncoveredClaim = typeof UncoveredClaimSchema.Type;

/** ADR-0094:D113 — the edit run's loads by reason, never summed into `costs.page_loads` (ADR-0092:D21). */
export const EditPageLoadsSchema = Schema.Struct({ edit_loads: NonNegativeInteger, transition_resets: NonNegativeInteger, step_resets: NonNegativeInteger });
export type EditPageLoads = typeof EditPageLoadsSchema.Type;

export const EditCheckSchema = Schema.Struct({
  path: Schema.String,
  // The sha256 of the file's bytes; empty when the file could not be read at all.
  sha256: Schema.String,
  status: Schema.Enums(EditCheckStatus),
  diagnostic: Schema.optional(Schema.String),
  entries: Arr(EditEntrySchema),
  uncovered: Arr(UncoveredClaimSchema),
  counts: Schema.Struct({ caught: NonNegativeInteger, missed: NonNegativeInteger, broken: NonNegativeInteger, uncovered: NonNegativeInteger }),
  wall_ms: NonNegativeInteger,
  page_loads: EditPageLoadsSchema,
});
export type EditCheck = typeof EditCheckSchema.Type;
