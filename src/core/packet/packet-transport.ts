// NOTE SIS-1340 AC4 / R34 / KTD10 / spec Q2 — dispatch and the return path. The only
// shipped transport is a STUB that refuses with `reviewer-unavailable` bound to
// (packet_id, packet_version): SIS-1342 (the perceptual reviewer) is not landed,
// and this package must never judge perception itself. The return path accepts a
// verdict only for a packet this run dispatched, at the version it was
// dispatched, with a named reviewer and a rationale — then projects it into a
// `perceptual` ledger row. Nothing here reads geometry to decide a verdict.
import { EvidenceState, UnverifiedReason, VerifierKind, type ViewportClass } from "../enums";
import { err, ok, type Result } from "../result";
import { RowStatus, type LedgerRow, type OutcomeRow } from "../schema/ledger-row-schema";
import type { Packet } from "./packet-build";

export type PacketReceipt = { readonly packet_id: string; readonly packet_version: string; readonly accepted_at: string };
export type DispatchFailure = { readonly reason: UnverifiedReason.ReviewerUnavailable; readonly packet_id: string; readonly packet_version: string };

export type PacketTransport = { readonly send: (packet: Packet) => Result<PacketReceipt, DispatchFailure> };

/** The stub: SIS-1342's review path is not available; it never returns a verdict. */
export const stubTransport: PacketTransport = {
  send: (packet) => err({ reason: UnverifiedReason.ReviewerUnavailable, packet_id: packet.packet_id, packet_version: packet.packet_version }),
};

export function dispatchPacket(packet: Packet, transport: PacketTransport): Result<PacketReceipt, DispatchFailure> {
  return transport.send(packet);
}

export type PerceptualVerdict = {
  readonly packet_id: string;
  readonly packet_version: string;
  readonly verdict: "pass" | "fail" | "unverified";
  readonly rationale: string;
  readonly reviewer_identity: string;
  readonly answered_at: string;
};

export type TransportContext = {
  readonly run_id: string;
  readonly instance_id: string;
  readonly engine_version: string;
  readonly collector_version: string;
  readonly profile_version: string;
  readonly command_or_session: string;
  readonly applicability: { readonly surface: string; readonly state: string; readonly viewport: ViewportClass; readonly consumer: string };
  readonly artifact: { readonly build_sha: string; readonly artifact_revision: string };
  /** SIS-1367 #5 — the matrix entry's outcome block when the obligation is a matrix entry: the packet row REPLACES the evaluator's routed row, and a classless row vanishes from the matrix reader. */
  readonly outcome?: OutcomeRow;
};

export type PacketRegistry = { readonly lookup: (packet_id: string, packet_version: string) => Packet | undefined };

export function packetRegistry(packets: readonly Packet[]): PacketRegistry {
  const byKey = new Map(packets.map((p) => [`${p.packet_id}@${p.packet_version}`, p] as const));
  return { lookup: (id, version) => byKey.get(`${id}@${version}`) };
}

const PERCEPTUAL_LIMITATIONS = "A perceptual verdict is a named reviewer's judgment against the approved reference; it is not a geometric measurement and does not certify the mechanical rows.";

function rowBase(packet: Packet, ctx: TransportContext): Omit<LedgerRow, "status" | "unverified_reason" | "rationale" | "verifier"> & { verifier: Omit<LedgerRow["verifier"], "reviewer_identity"> } {
  const manifest = packet.rendered_evidence[0]?.manifest_ref ?? "";
  return {
    contract: { source_obligation_id: packet.source_claim.obligation_id, source_revision: packet.source_claim.revision, complete_meaning: packet.source_claim.complete_meaning },
    applicability: { ...ctx.applicability },
    artifact: { build_sha: ctx.artifact.build_sha, artifact_revision: ctx.artifact.artifact_revision, manifest_ref: manifest },
    fixture: { fixture_id: packet.fixture.id, content_hash: packet.fixture.hash },
    verifier: { kind: VerifierKind.Perceptual, rule_id: "", operator: { id: "", version: "" } },
    evidence: {
      run_id: ctx.run_id,
      command_or_session: ctx.command_or_session,
      snapshot_refs: [],
      expected: packet.intended_relationship,
      observed: null,
      unit: "",
      tolerance: 0,
      artifact_paths: packet.rendered_evidence.map((e) => e.artifact_path),
      packet_ref: { packet_id: packet.packet_id, packet_version: packet.packet_version },
    },
    limitations: PERCEPTUAL_LIMITATIONS,
    ...(ctx.outcome !== undefined ? { outcome: ctx.outcome } : {}),
    engine: { instance_id: ctx.instance_id, engine_version: ctx.engine_version, collector_version: ctx.collector_version, profile_version: ctx.profile_version, evidence_state: EvidenceState.Current },
  };
}

export function perceptualUnverifiedRow(packet: Packet, failure: DispatchFailure, ctx: TransportContext): LedgerRow {
  const base = rowBase(packet, ctx);
  return Object.freeze({
    ...base,
    status: RowStatus.Unverified,
    unverified_reason: failure.reason,
    rationale: `No perceptual verdict: the SIS-1342 review path is not available for packet ${failure.packet_id}@${failure.packet_version}; the row stays open until a named reviewer answers.`,
  });
}

export type VerdictRejection = { readonly kind: "unknown-packet" | "invalid-verdict"; readonly packet_id: string; readonly message: string };

const VERDICTS = new Set(["pass", "fail", "unverified"]);

export function transportVerdict(verdict: PerceptualVerdict, registry: PacketRegistry, ctx: TransportContext): Result<LedgerRow, VerdictRejection> {
  const packet = registry.lookup(verdict.packet_id, verdict.packet_version);
  if (packet === undefined) return err({ kind: "unknown-packet", packet_id: verdict.packet_id, message: `no packet ${verdict.packet_id}@${verdict.packet_version} was dispatched in this run` });
  if (!VERDICTS.has(verdict.verdict)) return err({ kind: "invalid-verdict", packet_id: verdict.packet_id, message: `verdict "${String(verdict.verdict)}" is not pass|fail|unverified` });
  if (verdict.reviewer_identity.trim() === "" || verdict.rationale.trim() === "") return err({ kind: "invalid-verdict", packet_id: verdict.packet_id, message: "a perceptual verdict must name its reviewer and carry a rationale" });
  const base = rowBase(packet, ctx);
  const status = verdict.verdict === "pass" ? RowStatus.Pass : verdict.verdict === "fail" ? RowStatus.Fail : RowStatus.Unverified;
  const row: LedgerRow = {
    ...base,
    verifier: { ...base.verifier, reviewer_identity: verdict.reviewer_identity },
    status,
    ...(status === RowStatus.Unverified ? { unverified_reason: UnverifiedReason.ReviewerUnavailable } : {}),
    evidence: { ...base.evidence, observed: { verdict: verdict.verdict, answered_at: verdict.answered_at }, snapshot_refs: status === RowStatus.Pass ? [`packet:${packet.packet_id}`] : [] },
    rationale: `${verdict.reviewer_identity} (${verdict.answered_at}): ${verdict.rationale}`,
  };
  return ok(Object.freeze(row));
}
