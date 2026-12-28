// NOTE SIS-1769 — bun 1.2.21's `--timeout` bounds a test BODY only. A beforeAll/afterAll/beforeEach/afterEach
// that never settles hangs the whole run with no failure line and no summary, and `Bun.spawnSync` blocks the
// event loop, so a test's own timeout cannot fire while a spawned CLI runs. This suite hung twice that way on
// 2026-11-15 (a 902 s stall and a 7 h hang), each time a page that stopped answering protocol calls while
// another session's Chromium loaded the machine. A static scan is the only check that covers every test file,
// including ones added later; a runtime check covers only the hooks a given run happens to reach.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const PKG = join(import.meta.dir, "..");
const SELF = join(import.meta.dir, "hook-deadlines.test.ts");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (p.endsWith(".test.ts") && p !== SELF) out.push(p);
  }
  return out;
}

// An allow-list, not a deny-list: a hook's callback is `bounded(...)` (src/browser/test-deadlines.ts) or a
// synchronous block `() => { … }`, which cannot wait. Anything else (an async body, a concise arrow that may
// return a promise, a function reference) is flagged, because bun gives none of them a deadline. Residual:
// a synchronous block that `return`s a promise is not caught by a line scan.
const HOOK_OPEN = /\b(beforeAll|afterAll|beforeEach|afterEach)\(\s*/g;
const ALLOWED_HOOK_BODY = /^(bounded\(|\(\)\s*=>\s*\{)/;
/** A synchronous spawn of the CLI: only the spawn's own `timeout` can end it. */
const CLI_SPAWN_SYNC = /Bun\.spawnSync\(\[\s*"bun"/;

function hookDeadlineViolations(source: string): string[] {
  const hits: string[] = [];
  source.split("\n").forEach((line, i) => {
    for (const m of line.matchAll(HOOK_OPEN)) {
      if (!ALLOWED_HOOK_BODY.test(line.slice(m.index + m[0].length))) hits.push(`${i + 1}: ${m[1]} body is neither bounded(...) nor a synchronous block`);
    }
    if (CLI_SPAWN_SYNC.test(line) && !/\btimeout:/.test(line)) hits.push(`${i + 1}: Bun.spawnSync of the CLI with no timeout`);
  });
  return hits;
}

describe("every wait a test file starts outside a test body has a deadline (bun bounds test bodies only)", () => {
  test("no test file in the package has an async hook body or a CLI Bun.spawnSync without a timeout", () => {
    const files = walk(PKG);
    expect(files.length).toBeGreaterThan(0);
    const offenders = files
      .map((f) => ({ file: relative(PKG, f), hits: hookDeadlineViolations(readFileSync(f, "utf8")) }))
      .filter((x) => x.hits.length > 0);
    expect(offenders).toEqual([]);
  });

  test("negative control: the scan flags each unbounded shape and passes each bounded one", () => {
    expect(hookDeadlineViolations("beforeAll(async () => { await launch(); });")).not.toEqual([]);
    expect(hookDeadlineViolations("  afterEach( async () => {")).not.toEqual([]);
    expect(hookDeadlineViolations("afterAll(() => browser.close());")).not.toEqual([]);
    expect(hookDeadlineViolations("beforeAll(launchEverything);")).not.toEqual([]);
    expect(hookDeadlineViolations('const p = Bun.spawnSync(["bun", MAIN, ...args], { cwd });')).not.toEqual([]);
    expect(hookDeadlineViolations("beforeAll(bounded(async () => { await launch(); }));")).toEqual([]);
    expect(hookDeadlineViolations("beforeAll(() => { written = true; });")).toEqual([]);
    expect(hookDeadlineViolations('const p = Bun.spawnSync(["bun", MAIN], { cwd, timeout: CLI_SPAWN_DEADLINE_MS, killSignal: "SIGKILL" });')).toEqual([]);
    expect(hookDeadlineViolations('Bun.spawnSync(["mkdir", "-p", dir]);')).toEqual([]);
  });
});
