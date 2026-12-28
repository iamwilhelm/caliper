import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { bounded } from "../browser/test-deadlines";
import type { RunSummary } from "../core/schema/run-summary-schema";
import { cli, closeCliBrowser } from "./test-cli";

afterAll(bounded(closeCliBrowser));

// The six transfer tasks are now regression data. Keep the independent probes
// separate from the mutations the compiler derives from each candidate.
const cases = { ballot: 20, ferry: 12, pantry: 9, parcel: 11, radio: 11, tide: 11 };
for (const [task, count] of Object.entries(cases)) {
  test("host verifies final " + task + " even when its author never asks", async () => {
    const dir = join(import.meta.dir, "../../calibration/authoring", task);
    const out = mkdtempSync("/tmp/dvl-regression-");
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        return path === "/clean" || path === "/alternate"
          ? new Response(Bun.file(join(dir, path.slice(1) + ".html")))
          : new Response(null, { status: 404 });
      },
    });
    try {
      const args = ["--contract", join(dir, "contract.dvl"), "--obligations", join(dir, "obligations.json"),
        "--profile", "calibration/profile/frozen-profile-v1.json", "--edit-workers", "4", "--out", out];
      for (const page of ["clean", "alternate"]) {
        const target = [...args, "--url", new URL(page, server.url).href];
        const result = await cli(page === "clean"
          ? ["author", ...target, "--edits", join(dir, "defects.dvl"), "--", "bun", "-e", "process.exit(0)"]
          : ["run", ...target, "--page-load-budget-ms", "500"]);
        expect(result.code, result.stderr + result.stdout).toBe(0);
        const report: RunSummary = JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8"));
        expect(report.rows).toHaveLength(3);
        expect(report.rows.every(r => r.status === "pass")).toBe(true);
        const states = task === "radio" ? ["ready", "playing"] : ["ready"];
        expect(report.captures).toHaveLength(4 * states.length);
        for (const state of states) {
          const captures = report.captures.filter(c => c.confirmed && c.state_id === state);
          expect(captures.map(c => c.viewport.w).sort((a, b) => a - b)).toEqual([375, 767, 768, 1280]);
        }
        expect(report.budget).toMatchObject({ ok: true, page_load_ms: 500 });
        if (page === "alternate") continue;
        expect(report.mechanical_check?.counts.caught).toBeGreaterThan(0);
        expect(report.edit_check?.counts).toEqual({ caught: count, missed: 0, broken: 0, uncovered: 0 });
        for (const edit of report.edit_check!.entries) {
          expect(edit.failing?.some(f => f.cites === edit.cites?.id && f.failed_claims.length > 0), edit.edit_id ?? task).toBe(true);
          if (edit.edit_id?.startsWith("extra-") && task === "ballot")
            expect(edit.failing?.flatMap(f => f.failed_claims)).toContain("group count");
        }
      }
    } finally {
      server.stop(true);
      rmSync(out, { recursive: true, force: true });
    }
  }, 60_000);
}

test("host refuses a stale pass when the author changes the final bytes or exits unsuccessfully", async () => {
  const dir = mkdtempSync("/tmp/dvl-submission-");
  try {
    const fixture = "calibration/authoring/ferry/";
    const contract = join(dir, "contract.dvl");
    await Bun.write(contract, Bun.file(fixture + "contract.dvl"));
    const args = ["author", "--contract", contract, "--profile", "calibration/profile/frozen-profile-v1.json",
      "--obligations", fixture + "obligations.json", "--fixture", "faithful", "--out", dir];
    const edits = ["--edits", fixture + "defects.dvl"];
    const author = ["--", "bun", "-e", "await Bun.write(process.argv[1], 'not DVL')", contract];
    expect((await cli([...args, ...author])).code).toBe(5);
    expect((await cli([...args, ...edits, "--state", "ready", ...author])).code).toBe(5);
    const receipt = join(dir, "design-verify.json");
    const pass = '{"rows":[{"status":"pass"}]}';
    await Bun.write(receipt, pass);
    expect((await cli([...args, ...edits, "--", "bun", "-e", "process.exit(7)"])).code).toBe(2);
    expect(existsSync(receipt)).toBe(false);

    // A successful draft may itself write a passing report, followed by an
    // unknown fixture at final verification (usage exit without a report).
    const unknown = args.map(arg => arg === "faithful" ? "@binding" : arg);
    const draft = ["--", "bun", "-e", "await Bun.write(process.argv[1], process.argv[2])", receipt, pass];
    expect((await cli([...unknown, ...edits, ...draft])).code).toBe(5);
    expect(existsSync(receipt)).toBe(false);
    await Bun.write(receipt, pass);
    expect((await cli([...args, ...edits, "--", join(dir, "nonexistent-author")])).code).toBe(2);
    expect(existsSync(receipt)).toBe(false);
    expect(readFileSync(contract, "utf8")).toContain("@contract");
    await Bun.write(receipt, pass);
    const result = await cli([...args, ...edits, ...author]);
    expect(readFileSync(contract, "utf8")).toBe("not DVL");
    expect(result.code, result.stderr).toBe(2);
    expect(readFileSync(receipt, "utf8")).not.toBe(pass);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
