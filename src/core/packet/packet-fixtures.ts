// NOTE test_writer — the DSB-9200:C15 packet INPUT shared by the packet test files (data only;
// kept out of *.test.ts so importing it does not re-register another file's tests).
// knip: test-only module — see ../test-support.ts header.
import { ViewportClass } from "../enums";
import { SAMPLE_REV, manifestRef } from "../test-support";
import type { PacketInput } from "./packet-build";

export function c15Input(overrides: Partial<PacketInput> = {}): PacketInput {
  return {
    source_claim: {
      obligation_id: "DSB-9200:C15",
      revision: SAMPLE_REV,
      complete_meaning: "The outcome grid reads as a whole-space comparison across a grouped 4×4 map: cells sit under their column headers, rows label the left axis, group headers span their column pairs.",
    },
    approved_reference: { path_or_doc: "DSB-9200 prototype §Outcome grid", content_hash: "1".repeat(64) },
    rendered_evidence: [{ artifact_path: "runs/v6-map-4x4/map.png", manifest_ref: manifestRef({ fixture_id: "v6-map-4x4" }).manifest_id }],
    fixture: { id: "v6-map-4x4", hash: "426af2770a139b03713cef542d75e80a038144b3c27fa912199853bf5904b0ca" },
    state: "default",
    viewport: { w: 375, h: 812, class: ViewportClass.Mobile },
    reader_question: "Which representation lets a reader compare every outcome across both axes at once?",
    intended_relationship: {
      carrying_structure: "grouped column axes × row axis, dominant contiguous Allow region, one rare exception",
      binding_invariants: ["every cell under its column header", "every cell beside its row header", "group header spans its two columns"],
    },
    rejected_substitute_rubric: "a serialized list of labeled buttons, one per outcome, with no shared axes",
    ...overrides,
  };
}

