// NOTE SIS-1340 AC4 / R32 / spec §5(f) — build the version-bound perceptual packet
// for an obligation the engine cannot decide. The packet carries the source claim,
// the APPROVED reference (required — a packet with nothing to compare against is
// contract-invalid, spec Q11), the current rendered evidence bound to its
// manifest, the fixture/state/viewport, the reader question, and the intended
// relationship. `packet_id` is a content hash so two different artifacts never
// share an id and the return path can bind a verdict to exactly what was judged.
import { UnverifiedReason, type ViewportClass } from "../enums";
import { canonicalJson, sha256Hex } from "../identity";
import { err, ok, type Result } from "../result";

export const PACKET_VERSION = "1";

/** The five field classes a blinded packet must not carry (R33). */
export const EXCLUDED_FIELD_CLASSES = ["defect-labels", "expected-verdicts", "prior-complaints", "implementation-conclusions", "mechanical-verdicts"] as const;
export type ExcludedFieldClass = (typeof EXCLUDED_FIELD_CLASSES)[number];

export type PacketInput = {
  readonly source_claim: { readonly obligation_id: string; readonly revision: string; readonly complete_meaning: string };
  readonly approved_reference: { readonly path_or_doc: string; readonly content_hash: string };
  readonly rendered_evidence: readonly { readonly artifact_path: string; readonly manifest_ref: string }[];
  readonly fixture: { readonly id: string; readonly hash: string };
  readonly state: string;
  readonly viewport: { readonly w: number; readonly h: number; readonly class: ViewportClass };
  readonly reader_question: string;
  readonly intended_relationship: { readonly carrying_structure: string; readonly binding_invariants: readonly string[] };
  readonly rejected_substitute_rubric?: string;
};

export type Packet = PacketInput & {
  readonly packet_id: string;
  readonly packet_version: string;
  readonly blinding_attestation: { readonly excluded_field_classes: string[] };
};

export type PacketBuildError = { readonly kind: UnverifiedReason.ContractInvalid; readonly path: string; readonly message: string };

function invalid(path: string, message: string): Result<Packet, PacketBuildError> {
  return err({ kind: UnverifiedReason.ContractInvalid, path, message });
}

function nonEmpty(s: unknown): s is string {
  return typeof s === "string" && s.trim().length > 0;
}

export function buildPacket(input: PacketInput): Result<Packet, PacketBuildError> {
  if (input.source_claim === undefined || !nonEmpty(input.source_claim.obligation_id) || !nonEmpty(input.source_claim.complete_meaning)) return invalid("source_claim", "source claim needs an obligation id and its complete meaning");
  if (input.approved_reference === undefined || !nonEmpty(input.approved_reference.path_or_doc) || !nonEmpty(input.approved_reference.content_hash)) return invalid("approved_reference", "an approved reference is required — a packet without one has nothing to compare against (Q11)");
  if (!Array.isArray(input.rendered_evidence) || input.rendered_evidence.length === 0) return invalid("rendered_evidence", "a packet needs current rendered evidence");
  for (const [i, e] of input.rendered_evidence.entries()) {
    if (!nonEmpty(e.artifact_path) || !nonEmpty(e.manifest_ref)) return invalid(`rendered_evidence.${i}`, "rendered evidence must carry an artifact path and its manifest reference");
  }
  if (input.fixture === undefined || !nonEmpty(input.fixture.id) || !nonEmpty(input.fixture.hash)) return invalid("fixture", "fixture identity and hash are required");
  if (!nonEmpty(input.state)) return invalid("state", "state is required");
  if (input.viewport === undefined || !Number.isFinite(input.viewport.w) || !Number.isFinite(input.viewport.h)) return invalid("viewport", "viewport w/h are required");
  if (!nonEmpty(input.reader_question)) return invalid("reader_question", "a reader question is required");
  if (input.intended_relationship === undefined || !nonEmpty(input.intended_relationship.carrying_structure)) return invalid("intended_relationship", "the intended relationship needs its carrying structure");

  const body: Omit<Packet, "packet_id"> = {
    ...input,
    packet_version: PACKET_VERSION,
    blinding_attestation: { excluded_field_classes: [...EXCLUDED_FIELD_CLASSES] },
  };
  const packet_id = sha256Hex(canonicalJson(body));
  return ok({ ...body, packet_id });
}
