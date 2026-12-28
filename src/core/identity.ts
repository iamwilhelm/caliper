// NOTE The three primitives every content-addressed identity in this package is built
// from. They live in ONE place because each feeds a hash input (snapshot_id, packet_id,
// instance_id, fixture_hash) or an immutability invariant (I6): two copies that drift
// would make identical artifacts stop sharing ids, and nothing downstream would notice.
import { createHash } from "node:crypto";

/** Key-sorted JSON at every depth, so an id covers nested content (a replacer ARRAY only filters top-level keys and silently drops nested ones). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Placeholder for an identity that could not be computed — kept a recognizable constant so it is greppable and never mistaken for a real hash. */
export const ZERO_SHA256 = "0".repeat(64);

export function freezeDeep<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  for (const v of Object.values(value as Record<string, unknown>)) freezeDeep(v);
  return Object.freeze(value);
}
