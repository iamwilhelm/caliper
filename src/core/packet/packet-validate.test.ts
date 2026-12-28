// proves SIS-1340:AC4 (judge blind to defect labels, expected verdicts, prior complaints, implementation
//        conclusions) / R33 / I10 / AC31 (three negative controls) / AC32 (rubric does not identify the substitute)
// Plausible violators: a validator that scans only top-level keys (nested `note: "this one is the
// defect"` slips through); one that rejects the legitimate reader question "which representation…"
// (over-eager string scan — the faithful packet is the negative control); a rubric that names the
// artifact path so the judge knows which blinded artifact is the substitute.
import { describe, expect, test } from "bun:test";
import { without } from "../test-support";
import { buildPacket } from "./packet-build";
import { c15Input } from "./packet-fixtures";
import { validatePacket } from "./packet-validate";

function packet() {
  const res = buildPacket(c15Input());
  if (!res.ok) throw new Error("fixture packet must build");
  return JSON.parse(JSON.stringify(res.value)) as Record<string, unknown>;
}
function rejectedPath(p: unknown): string {
  const res = validatePacket(p);
  if (res.ok) return "";
  return JSON.stringify(res.error);
}

describe("packet-validate — faithful packets validate (negative control)", () => {
  test("the C15/V6 packet validates, including a reader question that legitimately says `which representation`", () => {
    const p = packet();
    expect(String(p["reader_question"])).toMatch(/which representation/i);
    expect(validatePacket(p).ok).toBe(true);
  });

  test("a rubric describing the forbidden representation without naming an artifact validates (AC32)", () => {
    expect(validatePacket({ ...packet(), rejected_substitute_rubric: "a serialized list of labeled buttons" }).ok).toBe(true);
  });
});

describe("packet-validate — the three AC31 negative controls, rejected naming the offending path", () => {
  test("a defect label is rejected", () => {
    expect(rejectedPath({ ...packet(), defect_label: "serialized" })).toMatch(/defect_label/);
  });

  test("an expected verdict is rejected", () => {
    expect(rejectedPath({ ...packet(), expected_verdict: "fail" })).toMatch(/expected_verdict/);
  });

  test("a mechanical verdict is rejected", () => {
    expect(rejectedPath({ ...packet(), mechanical_verdict: { status: "pass", rule_id: "map-4x4-cell-0-0-align" } })).toMatch(/mechanical_verdict/);
  });
});

describe("packet-validate — every excluded class, at any depth (R33 / I10)", () => {
  test("prior complaints are rejected", () => {
    expect(rejectedPath({ ...packet(), prior_complaints: ["reviewer said the grid looked like a list"] })).toMatch(/prior_complaints/);
  });

  test("an implementation conclusion is rejected", () => {
    expect(rejectedPath({ ...packet(), implementation_notes: "we render this with display:block so it is fine" })).toMatch(/implementation_notes/);
  });

  test("a nested annotation on the rendered evidence that leaks a verdict is rejected", () => {
    const p = packet();
    const evidence = (p["rendered_evidence"] as Record<string, unknown>[])[0]!;
    expect(rejectedPath({ ...p, rendered_evidence: [{ ...evidence, note: "this one is the defect case" }] })).toMatch(/rendered_evidence/);
  });

  test("a `rows`/`disposition` field (ledger rows smuggled in) is rejected", () => {
    expect(rejectedPath({ ...packet(), rows: [] })).toMatch(/rows/);
    expect(rejectedPath({ ...packet(), disposition: "pass" })).toMatch(/disposition/);
  });

  test("a rubric that names a rendered artifact path identifies the substitute and is rejected (AC32)", () => {
    expect(rejectedPath({ ...packet(), rejected_substitute_rubric: "the second artifact (runs/v1-serialized-list/map.png) is the serialized one" })).toMatch(/rubric/);
  });

  test("a rubric that names a manifest id is rejected (AC32)", () => {
    const p = packet();
    const manifest = String((p["rendered_evidence"] as Record<string, unknown>[])[0]!["manifest_ref"]);
    expect(rejectedPath({ ...p, rejected_substitute_rubric: `reject the artifact under manifest ${manifest}` })).toMatch(/rubric/);
  });

  test("a blinding attestation missing one of the five classes is rejected", () => {
    const p = packet();
    expect(validatePacket({ ...p, blinding_attestation: { excluded_field_classes: ["defect-labels"] } }).ok).toBe(false);
  });

  test("an unknown packet_version is rejected; a missing approved_reference is rejected", () => {
    expect(validatePacket({ ...packet(), packet_version: "2" }).ok).toBe(false);
    const noRef = without(packet(), "approved_reference");
    expect(validatePacket(noRef).ok).toBe(false);
  });

  test("a non-object is rejected", () => {
    expect(validatePacket("packet").ok).toBe(false);
  });
});
