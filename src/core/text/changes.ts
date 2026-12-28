// NOTE SIS-1819 U2 / ADR-0094:D94 (PA-28) / ADR-0094:D-legacy-1 — the changes a value the product transforms
// before showing it may take. A value carries at most ONE `change` object (`value-source.ts` decodes it as a single
// struct), so combining changes has no shape at all: the stop-loss holds by representation, not by a count. Each
// change does one fixed thing to one field. An input a change cannot change is a `ChangeFailure`, which the operator
// reports as `unverified: subject-missing` naming the field and the change — never the unchanged input, which would
// compare a value the product never shows.
import { err, ok, type Result } from "../result";

export enum ChangeKind {
  LastSegmentWithSlash = "last-segment-with-slash",
  LastSegment = "last-segment",
  AllButLastSegment = "all-but-last-segment",
  FirstChars = "first-chars",
  UnderscoresAsSpaces = "underscores-as-spaces",
  JsonPretty = "json-pretty",
  NumbersFromTo = "numbers-from-to",
}

export const CHANGE_KINDS: readonly string[] = Object.values(ChangeKind);

/** One decoded change: its kind and the one parameter some kinds take. */
export type Change =
  | { readonly kind: ChangeKind.LastSegmentWithSlash | ChangeKind.LastSegment | ChangeKind.AllButLastSegment | ChangeKind.UnderscoresAsSpaces | ChangeKind.JsonPretty }
  | { readonly kind: ChangeKind.FirstChars; readonly n: number }
  | { readonly kind: ChangeKind.NumbersFromTo; readonly to: readonly string[] };

export type ChangeFailure = { readonly detail: string };

/** ADR-0094:D94 — at most 10,000 numbers; a longer range cannot be changed (never a truncated list). */
export const MAX_NUMBERS_FROM_TO = 10_000;

const asIntegerEnd = (v: unknown): number | undefined => {
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "string" && /^[0-9]+$/.test(v)) return Number(v);
  return undefined;
};

const notString = (kind: ChangeKind, value: unknown): ChangeFailure => ({ detail: `${kind} needs a string; the value is ${JSON.stringify(value) ?? String(value)}` });

/**
 * Apply one change. `to` is the value read at `numbers-from-to`'s second path (undefined for every other kind; the
 * caller resolves it from the same record or row). Returns the changed string, or the integer list `numbers-from-to`
 * gives, which feeds only `numbers` (the load hook refuses it on any other mode).
 */
export function applyChange(value: unknown, change: Change, to?: unknown): Result<string | readonly number[], ChangeFailure> {
  switch (change.kind) {
    case ChangeKind.LastSegmentWithSlash: {
      if (typeof value !== "string") return err(notString(change.kind, value));
      const slash = value.lastIndexOf("/");
      if (slash < 0 || slash === value.length - 1) return err({ detail: "no slash followed by a filename" });
      return ok(value.slice(slash));
    }
    case ChangeKind.LastSegment: {
      if (typeof value !== "string") return err(notString(change.kind, value));
      const last = value.split("/").at(-1) ?? "";
      if (last === "") return err({ detail: `last-segment: ${JSON.stringify(value)} ends in "/", so its last segment is empty` });
      return ok(last);
    }
    case ChangeKind.AllButLastSegment: {
      if (typeof value !== "string") return err(notString(change.kind, value));
      const segments = value.split("/");
      if (segments.length < 2) return err({ detail: `all-but-last-segment: ${JSON.stringify(value)} holds no "/"` });
      return ok(segments.slice(0, -1).join("/"));
    }
    case ChangeKind.FirstChars:
      // UTF-16 code units, as the product's TypeScript cuts (`String.prototype.slice`), not code points.
      return typeof value === "string" ? ok(value.slice(0, change.n)) : err(notString(change.kind, value));
    case ChangeKind.UnderscoresAsSpaces:
      return typeof value === "string" ? ok(value.replaceAll("_", " ")) : err(notString(change.kind, value));
    case ChangeKind.JsonPretty: {
      // As `tool-use-view.ts` prints a tool input: `JSON.stringify(value, null, 2)`, a string of JSON text parsed first.
      let parsed: unknown = value;
      if (typeof value === "string") {
        try {
          parsed = JSON.parse(value) as unknown;
        } catch {
          return err({ detail: `json-pretty: ${JSON.stringify(value)} is not JSON text` });
        }
      }
      const printed = JSON.stringify(parsed, null, 2) as string | undefined;
      return printed === undefined ? err({ detail: "json-pretty: the value is not a JSON value" }) : ok(printed);
    }
    case ChangeKind.NumbersFromTo: {
      const a = asIntegerEnd(value);
      const b = asIntegerEnd(to);
      if (a === undefined || b === undefined) return err({ detail: `numbers-from-to: ${JSON.stringify(value) ?? String(value)} and ${JSON.stringify(to) ?? String(to)} must each be an integer or a string of ASCII digits` });
      if (a > b) return err({ detail: `numbers-from-to: ${a} is greater than ${b}` });
      if (b - a + 1 > MAX_NUMBERS_FROM_TO) return err({ detail: `numbers-from-to: ${a} to ${b} is ${b - a + 1} numbers, more than ${MAX_NUMBERS_FROM_TO}` });
      return ok(Array.from({ length: b - a + 1 }, (_, i) => a + i));
    }
  }
}
