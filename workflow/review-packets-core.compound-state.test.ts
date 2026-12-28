import { expect, test } from "bun:test";
import { buildPacket, VerifierKind, ViewportClass } from "caliper";
import type { Obligation } from "../src/core/schema/obligations-schema";
import { packetInputFor, reviewerKeys, sealedPrompt } from "./review-packets-core";

const obligation: Obligation = {
  source_obligation_id: "DSB-9200:C21",
  source_revision: "PROPOSED r2 2026-09-08",
  complete_meaning: "Before/after reveal composition remains perceptible.",
  applicability: { surface: "reveal", state: "uncommitted,committed", viewport: ViewportClass.Both, consumer: "consumer" },
  verifier_kinds: [VerifierKind.Rendered],
};

test("compound-state reviewer coverage keeps per-state reviewer keys", () => {
  expect(reviewerKeys([obligation]).map((key) => `${key.state}|${key.viewport}`)).toEqual([
    "uncommitted|mobile", "uncommitted|desktop", "committed|mobile", "committed|desktop",
  ]);
});

test("one compound-state packet can bind the before and after captures together", () => {
  const result = packetInputFor({
    obligation,
    kind: VerifierKind.Rendered,
    reference: { path_or_doc: "reference.html", content_hash: "a".repeat(64) },
    evidence: [
      { artifact_path: "uncommitted.png", manifest_ref: "manifest" },
      { artifact_path: "committed.png", manifest_ref: "manifest" },
    ],
    fixture: { id: "fixture", hash: "b".repeat(64) },
    state: "uncommitted,committed",
    viewport: { w: 1280, h: 720, class: ViewportClass.Desktop },
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.state).toBe("uncommitted,committed");
  expect(result.value.rendered_evidence.map((item) => item.artifact_path)).toEqual(["uncommitted.png", "committed.png"]);
});

test("the sealed prompt forbids anonymous requirements from illustrative reference content", () => {
  const input = packetInputFor({
    obligation,
    kind: VerifierKind.Rendered,
    reference: { path_or_doc: "reference.html", content_hash: "a".repeat(64) },
    evidence: [{ artifact_path: "uncommitted.png", manifest_ref: "manifest" }],
    fixture: { id: "fixture", hash: "b".repeat(64) },
    state: "uncommitted",
    viewport: { w: 375, h: 812, class: ViewportClass.Mobile },
  });
  expect(input.ok).toBe(true);
  if (!input.ok) return;
  const packet = buildPacket(input.value);
  expect(packet.ok).toBe(true);
  if (!packet.ok) return;
  expect(sealedPrompt(packet.value, null)).toContain(
    "do not invent requirements from illustrative copy, example data",
  );
});
