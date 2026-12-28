// proves ADR-0094:D3 (closed versioned set; unknown ids do not execute) / R11 / R12 / IT4 / AC9 (unknown version) / KTD12 / KTD15
// Plausible violators: a registry that falls back to the latest version; one keyed by prefix match;
// an operator file that rounds (`Math.round`/`toFixed`) — the static scan is the only test that
// covers every operator file, including ones added later.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OperatorId, OperatorVersion, UnverifiedReason } from "../enums";
import { lookupOperator } from "./registry";

describe("registry — closed set (R11)", () => {
  test.each(Object.values(OperatorId))("%s @ version 1 resolves to an evaluator", (id) => {
    const res = lookupOperator({ id, version: OperatorVersion.V1 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(typeof res.value).toBe("function");
  });

  test("an unknown id is unknown-operator carrying the id and version", () => {
    const res = lookupOperator({ id: "regex-match", version: "1" });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toMatchObject({ kind: UnverifiedReason.UnknownOperator, id: "regex-match", version: "1" });
  });

  test.each(["2", "1.0", "latest", "", "01"])("numeric-range @ version %p is unknown-operator (no fallback to latest)", (version) => {
    const res = lookupOperator({ id: OperatorId.NumericRange, version });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toMatchObject({ kind: UnverifiedReason.UnknownOperator, id: OperatorId.NumericRange, version });
  });

  test("ids are matched exactly, never by prefix or case", () => {
    expect(lookupOperator({ id: "numeric-range-v2", version: "1" }).ok).toBe(false);
    expect(lookupOperator({ id: "Numeric-Range", version: "1" }).ok).toBe(false);
    expect(lookupOperator({ id: "numeric", version: "1" }).ok).toBe(false);
  });

  test("there is no expression-language operator (no `expression`, `script`, `js`, `custom` id)", () => {
    for (const id of ["expression", "script", "js", "custom", "callback"]) {
      expect(lookupOperator({ id, version: "1" }).ok).toBe(false);
    }
  });
});

describe("registry — operator files use no integer rounding (KTD12 / R13)", () => {
  test("no src/core/operators/*.ts source calls Math.round/floor/ceil/trunc or toFixed", () => {
    const dir = import.meta.dir;
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
    expect(files.length).toBeGreaterThanOrEqual(6);
    const offenders = files
      .map((f) => ({ f, src: readFileSync(join(dir, f), "utf8") }))
      .filter(({ src }) => /\bMath\.(round|floor|ceil|trunc)\(|\.toFixed\(/.test(src))
      .map(({ f }) => f);
    expect(offenders).toEqual([]);
  });
});
