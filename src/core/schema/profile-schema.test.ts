// proves ADR-0094:D2 / ADR-0094:C-legacy-4 / R5 / R7 / I8 / AC4
// Plausible violator: a profile schema with an open `source` (or none), so a role transcribed
// from `main.css` (`observed_from`) is representable. The schema must make it unrepresentable.
import { describe, expect, test } from "bun:test";
import { ProvenanceKind } from "../enums";
import { profileV1, without } from "../test-support";
import { decodeProfile } from "./profile-schema";

describe("profile-schema — approved-source provenance is mandatory (AC4 / I8)", () => {
  test("the v1 profile decodes and every role carries document_id, document_revision, section, content_hash", () => {
    const res = decodeProfile(JSON.parse(JSON.stringify(profileV1())));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    for (const [id, role] of Object.entries(res.value.roles)) {
      expect({ id, source: role.source }).toEqual({
        id,
        source: {
          kind: expect.any(String),
          document_id: expect.stringMatching(/\S/),
          document_revision: expect.stringMatching(/\S/),
          section: expect.stringMatching(/\S/),
          content_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        },
      });
    }
  });

  test("a role without `source` is rejected", () => {
    const p = profileV1();
    const bare = without(p.roles["ink"]!, "source");
    expect(decodeProfile({ ...p, roles: { ...p.roles, ink: bare } }).ok).toBe(false);
  });

  test("a role with `observed_from` provenance is rejected as an excess key", () => {
    const p = profileV1();
    const observed = { ...p.roles["ink"]!, observed_from: "frontend/styles/main.css" };
    expect(decodeProfile({ ...p, roles: { ...p.roles, ink: observed } }).ok).toBe(false);
  });

  test("source.kind outside the ProvenanceKind enum (e.g. `observed`) is rejected", () => {
    const p = profileV1();
    const role = p.roles["ink"]!;
    const observed = { ...role, source: { ...role.source, kind: "observed" } };
    expect(decodeProfile({ ...p, roles: { ...p.roles, ink: observed } }).ok).toBe(false);
    expect(Object.values(ProvenanceKind)).not.toContain("observed");
  });

  test("content_hash that is not a sha256 hex string is rejected", () => {
    const p = profileV1();
    const role = p.roles["ink"]!;
    const bad = { ...role, source: { ...role.source, content_hash: "abc" } };
    expect(decodeProfile({ ...p, roles: { ...p.roles, ink: bad } }).ok).toBe(false);
  });

  test("unknown schema_version is rejected", () => {
    expect(decodeProfile({ ...profileV1(), schema_version: "0" }).ok).toBe(false);
  });

  test("profile_version is a string, not coerced from a number", () => {
    expect(decodeProfile({ ...profileV1(), profile_version: 1 }).ok).toBe(false);
  });
});
