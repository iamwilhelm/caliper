// NOTE I11 / AC1 / ADR-0094:D1 — a static import scan is the only test that can
// prove "the core has no browser import" for EVERY file, including ones added
// later; a runtime check would only cover the modules a given test happened to
// load. The scan also rejects fs/net/clock/LLM seams so the determinism claim
// (I1) stays auditable. `src/browser/**` may name Playwright as a TYPE only.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const HERE = import.meta.dir; // src/core
const SRC = join(HERE, "..");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

const FORBIDDEN_CORE_IMPORTS = [
  /from\s+["']playwright(-core)?["']/,
  /from\s+["']node:(fs|http|https|net|child_process|dns)["']/,
  /from\s+["']bun["']/,
];
const FORBIDDEN_CORE_CALLS = [/\bDate\.now\(/, /\bfetch\(/, /\bEffect\.run/, /\bBun\./, /\bprocess\.env\b/];

/** Exported so the negative control can exercise the exact rule set the scan applies. */
export function coreViolations(source: string): string[] {
  const hits: string[] = [];
  for (const re of FORBIDDEN_CORE_IMPORTS) if (re.test(source)) hits.push(`import ${re}`);
  for (const re of FORBIDDEN_CORE_CALLS) if (re.test(source)) hits.push(`call ${re}`);
  return hits;
}

describe("dependency boundaries (ADR-0094:D1)", () => {
  test("src/core/** and src/index.ts import no browser, fs, network, clock, or Effect runtime", () => {
    const files = [...walk(join(SRC, "core")), join(SRC, "index.ts")];
    expect(files.length).toBeGreaterThan(0);
    const offenders = files
      .map((f) => ({ f, hits: coreViolations(readFileSync(f, "utf8")) }))
      .filter((x) => x.hits.length > 0);
    expect(offenders).toEqual([]);
  });

  test("src/browser/** references playwright only as `import type`", () => {
    const files = walk(join(SRC, "browser"));
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      const valueImports = src.match(/^import\s+(?!type\s)[^;]*from\s+["']playwright(-core)?["']/gm) ?? [];
      expect({ f, valueImports }).toEqual({ f, valueImports: [] });
    }
  });

  test("negative control: the scan rejects a value import of playwright", () => {
    expect(coreViolations('import { chromium } from "playwright";')).not.toEqual([]);
    expect(coreViolations('const t = Date.now();')).not.toEqual([]);
    expect(coreViolations('export const x = 1;')).toEqual([]);
  });
});
