// proves SIS-1340:AC4 / ADR-0094:D6 (packets to SIS-1342; amended by ADR-0092:D3) / R32 / R33 (attestation) / I10 / AC31 / AC32 / Q11
// Plausible violators: a builder that accepts no approved reference and emits a packet anyway (Q11 says
// contract-invalid); a packet_id that ignores the rendered evidence (two different artifacts, same id);
// an attestation that lists fewer than the five excluded classes.
import { describe, expect, test } from "bun:test";
import { UnverifiedReason } from "../enums";
import { manifestRef, without } from "../test-support";
import { buildPacket } from "./packet-build";
import { c15Input } from "./packet-fixtures";

describe("packet-build — §5(f) packet from the V6 and V1 renderings (AC31)", () => {
  test("a packet builds with a content-derived packet_id, packet_version 1, and the five-class blinding attestation", () => {
    const res = buildPacket(c15Input());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const p = res.value;
    expect(p.packet_id).toMatch(/^[0-9a-f]{64}$/);
    expect(p.packet_version).toBe("1");
    expect(p.source_claim.obligation_id).toBe("DSB-9200:C15");
    expect(p.blinding_attestation.excluded_field_classes.sort()).toEqual(
      ["defect-labels", "expected-verdicts", "prior-complaints", "implementation-conclusions", "mechanical-verdicts"].sort(),
    );
  });

  test("the V1 serialized rendering builds an equally valid packet with a DIFFERENT packet_id", () => {
    const v6 = buildPacket(c15Input());
    const v1 = buildPacket(
      c15Input({
        rendered_evidence: [{ artifact_path: "runs/v1-serialized-list/map.png", manifest_ref: manifestRef({ fixture_id: "v1-serialized-list" }).manifest_id }],
        fixture: { id: "v1-serialized-list", hash: "4b1ba4e8a75d5f89c8efcea84e6dd5ff3bcd5ceb3c2019dbfc9f1d4a61f02db6" },
      }),
    );
    expect(v6.ok && v1.ok).toBe(true);
    if (!v6.ok || !v1.ok) return;
    expect(v1.value.packet_id).not.toBe(v6.value.packet_id);
  });

  test("building is deterministic: the same input yields the same packet twice", () => {
    expect(buildPacket(c15Input())).toEqual(buildPacket(c15Input()));
  });

  test("Q11: a missing approved reference is contract-invalid — never a packet without a reference", () => {
    const noRef = without(c15Input(), "approved_reference");
    const res = buildPacket(noRef as never);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toMatchObject({ kind: UnverifiedReason.ContractInvalid });
    expect(JSON.stringify(res.error)).toMatch(/approved_reference/);
  });

  test("a packet with no rendered evidence is contract-invalid (nothing to judge)", () => {
    expect(buildPacket(c15Input({ rendered_evidence: [] })).ok).toBe(false);
  });

  test("rendered evidence must carry a manifest reference (current rendered evidence, not a loose path)", () => {
    expect(buildPacket(c15Input({ rendered_evidence: [{ artifact_path: "x.png" } as never] })).ok).toBe(false);
  });

  test("the rubric is optional; a packet without one still validates its required fields", () => {
    const noRubric = without(c15Input(), "rejected_substitute_rubric");
    expect(buildPacket(noRubric).ok).toBe(true);
  });
});
