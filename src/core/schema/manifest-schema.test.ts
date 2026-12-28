// proves §5(e): the manifest reference a run cites decodes with every identity field, and a reference
// missing its fixture identity is rejected.
// NOTE This file also tested the SIS-1344 freshness-decision and recapture-request decoders (ADR-0094:D6's
// "transport SIS-1344 decisions"). ADR-0092:D1 retired that input ("previous evidence does not exist; the
// current run is the evidence"), and those tests were deleted. The decoders themselves are still in
// manifest-schema.ts with no caller; removing them is separate work.
import { describe, expect, test } from "bun:test";
import { manifestRef, without } from "../test-support";
import { decodeManifestRef } from "./manifest-schema";

describe("manifest-schema — manifest reference (§5 e)", () => {
  test("a faithful manifest reference decodes with all identity fields", () => {
    const res = decodeManifestRef(JSON.parse(JSON.stringify(manifestRef())));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Object.keys(res.value).sort()).toEqual(
      ["build_sha", "capture_time", "document_id", "document_revision", "fixture_hash", "fixture_id", "manifest_id", "producer", "state", "viewport"].sort(),
    );
  });

  test("a manifest without fixture_hash is rejected (fixture identity is content, R47)", () => {
    const m = without(manifestRef(), "fixture_hash");
    expect(decodeManifestRef(m).ok).toBe(false);
  });

  test("viewport must be numeric w/h", () => {
    expect(decodeManifestRef({ ...manifestRef(), viewport: "375x812" }).ok).toBe(false);
  });
});
