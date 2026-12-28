// proves SIS-1340:AC4 (dispatch + transport the returned item-level verdict) / ADR-0094:D6 (amended by ADR-0092:D3) / R34 / R50 / AC33 / KTD10 / Q2
// Plausible violators: a transport that returns a verdict itself (the stub must NOT judge); a return path
// that accepts a verdict for an unknown packet or a known packet at the wrong version; a stub row
// that is not bound to (packet_id, packet_version).
import { describe, expect, test } from "bun:test";
import { Integration, OutcomeClass, UnverifiedReason, VerifierKind, ViewportClass } from "../enums";
import { RowStatus } from "../schema/ledger-row-schema";
import { CALIBRATION_CONSUMER, SAMPLE_REV } from "../test-support";
import { buildPacket } from "./packet-build";
import { c15Input } from "./packet-fixtures";
import { dispatchPacket, packetRegistry, perceptualUnverifiedRow, stubTransport, transportVerdict } from "./packet-transport";
import type { PerceptualVerdict, TransportContext } from "./packet-transport";

function packet() {
  const res = buildPacket(c15Input());
  if (!res.ok) throw new Error("fixture packet must build");
  return res.value;
}
const ctx = (): TransportContext => ({
  run_id: "run-1",
  instance_id: "f".repeat(64),
  engine_version: "0.1.0",
  collector_version: "1",
  profile_version: "1",
  command_or_session: "caliper run …",
  applicability: { surface: "outcome-grid", state: "default", viewport: ViewportClass.Mobile, consumer: CALIBRATION_CONSUMER },
  artifact: { build_sha: "c94a82bf4", artifact_revision: "1" },
});
const verdict = (overrides: Partial<PerceptualVerdict> = {}): PerceptualVerdict => ({
  packet_id: packet().packet_id,
  packet_version: "1",
  verdict: "pass",
  rationale: "the grid reads as one comparison space; group headers visibly span their columns",
  reviewer_identity: "sis-1342-reviewer:synthetic",
  answered_at: "2026-09-12T12:00:00.000Z",
  ...overrides,
});

describe("packet-transport — dispatch to the stub (AC33 / Q2)", () => {
  test("the stub transport refuses with reviewer-unavailable bound to the packet id and version — it never returns a verdict", () => {
    const res = dispatchPacket(packet(), stubTransport);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toEqual({ reason: UnverifiedReason.ReviewerUnavailable, packet_id: packet().packet_id, packet_version: "1" });
  });

  test("the resulting perceptual row is unverified: reviewer-unavailable, kind perceptual, bound to the packet", () => {
    const res = dispatchPacket(packet(), stubTransport);
    if (res.ok) throw new Error("stub must refuse");
    const row = perceptualUnverifiedRow(packet(), res.error, ctx());
    expect(row.status).toBe(RowStatus.Unverified);
    expect(row.unverified_reason).toBe(UnverifiedReason.ReviewerUnavailable);
    expect(row.verifier.kind).toBe(VerifierKind.Perceptual);
    expect(row.evidence.packet_ref).toEqual({ packet_id: packet().packet_id, packet_version: "1" });
    expect(row.contract).toEqual({ source_obligation_id: "DSB-9200:C15", source_revision: SAMPLE_REV, complete_meaning: c15Input().source_claim.complete_meaning });
    expect(row.limitations).toMatch(/\S/);
    expect(row.verifier.reviewer_identity).toBeUndefined();
  });

  test("a transport that answers is honored: the receipt carries the packet binding", () => {
    const answering = { send: () => ({ ok: true as const, value: { packet_id: packet().packet_id, packet_version: "1", accepted_at: "2026-09-12T12:00:00.000Z" } }) };
    const res = dispatchPacket(packet(), answering);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.packet_id).toBe(packet().packet_id);
  });
});

describe("packet-transport — the return path (AC33)", () => {
  test("a synthetic verdict for a KNOWN (packet_id, packet_version) becomes a perceptual row with reviewer identity, rationale, and packet binding", () => {
    const registry = packetRegistry([packet()]);
    const res = transportVerdict(verdict(), registry, ctx());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const row = res.value;
    expect(row.status).toBe(RowStatus.Pass);
    expect(row.verifier.kind).toBe(VerifierKind.Perceptual);
    expect(row.verifier.reviewer_identity).toBe("sis-1342-reviewer:synthetic");
    expect(row.rationale).toContain("one comparison space");
    expect(row.evidence.packet_ref).toEqual({ packet_id: packet().packet_id, packet_version: "1" });
    expect(row.limitations).toMatch(/\S/);
  });

  test("a fail verdict transports as a fail row; an unverified verdict transports as unverified: reviewer-unavailable", () => {
    const registry = packetRegistry([packet()]);
    const fail = transportVerdict(verdict({ verdict: "fail", rationale: "reads as a list" }), registry, ctx());
    expect(fail.ok && fail.value.status).toBe(RowStatus.Fail);
    const unv = transportVerdict(verdict({ verdict: "unverified", rationale: "artifact unreadable" }), registry, ctx());
    expect(unv.ok && unv.value.status).toBe(RowStatus.Unverified);
  });

  test("a verdict for an UNKNOWN packet id is rejected and produces no row", () => {
    const res = transportVerdict(verdict({ packet_id: "0".repeat(64) }), packetRegistry([packet()]), ctx());
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toMatchObject({ kind: "unknown-packet", packet_id: "0".repeat(64) });
  });

  test("a verdict for a known id at an unknown version is rejected", () => {
    expect(transportVerdict(verdict({ packet_version: "2" }), packetRegistry([packet()]), ctx()).ok).toBe(false);
  });

  test("a verdict outside pass|fail|unverified is rejected", () => {
    expect(transportVerdict(verdict({ verdict: "looks-fine" as never }), packetRegistry([packet()]), ctx()).ok).toBe(false);
  });

  test("a verdict without reviewer identity or rationale is rejected (the row must carry both)", () => {
    expect(transportVerdict(verdict({ reviewer_identity: "" }), packetRegistry([packet()]), ctx()).ok).toBe(false);
    expect(transportVerdict(verdict({ rationale: "" }), packetRegistry([packet()]), ctx()).ok).toBe(false);
  });

  test("an empty registry rejects every verdict (no packet was dispatched in this run)", () => {
    expect(transportVerdict(verdict(), packetRegistry([]), ctx()).ok).toBe(false);
  });
});

// SIS-1367 #5 — the perceptual row of an outcome-matrix entry replaces the evaluator's routed row in
// `rows.json`; without the entry's outcome block the matrix reader skipped it and a healthy obligation
// requiring [measure, perceptual] lost its unverified perceptual sibling. FAILED on master.
describe("SIS-1367 #5 — packet rows carry the matrix entry's outcome block", () => {
  const withOutcome = (): TransportContext => ({ ...ctx(), outcome: { outcome_class: OutcomeClass.Healthy, integration: Integration.Unverified } });

  test("perceptualUnverifiedRow with an outcome in the context → the row's outcome.outcome_class is the entry's class", () => {
    const res = dispatchPacket(packet(), stubTransport);
    if (res.ok) throw new Error("stub must refuse");
    const row = perceptualUnverifiedRow(packet(), res.error, withOutcome());
    expect(row.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
    expect(row.outcome?.integration).toBe(Integration.Unverified);
    expect(row.status).toBe(RowStatus.Unverified);
  });

  test("transportVerdict likewise keeps the outcome block on the verdict row", () => {
    const row = transportVerdict(verdict(), packetRegistry([packet()]), withOutcome());
    expect(row.ok).toBe(true);
    if (!row.ok) return;
    expect(row.value.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
  });

  test("negative control: a non-matrix row (no outcome in the context) carries no outcome block", () => {
    const res = dispatchPacket(packet(), stubTransport);
    if (res.ok) throw new Error("stub must refuse");
    expect(perceptualUnverifiedRow(packet(), res.error, ctx()).outcome).toBeUndefined();
  });
});
