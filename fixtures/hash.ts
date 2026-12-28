// NOTE R47 — fixture identity is CONTENT: the sha256 of the served HTML. It is what
// the manifest's `fixture_hash` carries, so a fixture edit is detectable as a
// different artifact rather than silently reusing prior evidence.
import { sha256Hex } from "../src/core/identity";

export function fixtureHash(html: string): string {
  return sha256Hex(html);
}
