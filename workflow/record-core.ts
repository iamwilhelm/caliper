// NOTE ADR-0092 — the identity primitives the design-contract scripts share (relocated from the
// deleted SIS-1344 provenance layer, which was their only other home). `canonicalJson` is
// key-sorted at every depth with arrays kept in order (a sequence, not a set), so two records with
// the same meaning hash the same; `sha256Hex` over it is how a session seals its rows. `Result` is
// the scripts' local shape (CRH-0023: helpers
// return, never throw).
import { createHash } from "node:crypto";

export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };
export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

/** Key-sorted JSON at every depth; arrays keep their order. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export const SHA256_HEX = /^[0-9a-f]{64}$/;

const compactLines = (entries: readonly string[], open: string, close: string): string => (entries.length === 0 ? `${open}${close}` : `${open}\n${entries.map((e) => `    ${e}`).join(",\n")}\n  ${close}`);

const compactProperty = (value: unknown): string => {
  if (Array.isArray(value)) return compactLines(value.map((v) => JSON.stringify(v)), "[", "]");
  if (typeof value === "object" && value !== null) return compactLines(Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`), "{", "}");
  return JSON.stringify(value);
};

/**
 * NOTE a committed review session is read by its decoder and diffed by a person, never read line by line. Indented
 * JSON put every field of every judged row on its own line, about twenty lines a row, and one changed row was that
 * many changed lines. This form keeps one top-level key per line and one entry per
 * line inside each top-level array or object, so a row is one line and a changed row is one changed line. It is the
 * form the consumer writes compact obligation lists in, so the
 * two read alike. The round trip first gives a plain object JSON's own values (an `undefined` property is dropped),
 * so the bytes parse back to exactly what `JSON.stringify` would have written. A sealed session already on disk is
 * not rewritten into this form: the seal covers the rows' canonical JSON, not the file's bytes, but nothing needs it.
 */
export function compactJson(value: Readonly<Record<string, unknown>>): string {
  const body = Object.entries(JSON.parse(JSON.stringify(value)) as Record<string, unknown>).map(([k, v]) => `  ${JSON.stringify(k)}: ${compactProperty(v)}`);
  return body.length === 0 ? "{}\n" : `{\n${body.join(",\n")}\n}\n`;
}
