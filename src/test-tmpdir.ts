// NOTE Preloaded by `bun test` (bunfig.toml): one temp root per test run, removed after the last file (an afterAll in
// a preload is global; bun test does not run process "exit" handlers). Bun runs every test file in this one process
// and os.tmpdir() reads TMPDIR on each call, so every mkdtemp the tests make, and every CLI or browser they spawn
// (children inherit the environment), lands here. Twelve test files never removed their own, and runs had left
// ~13,700 dv-* directories in the OS temp dir (2026-11-29). The root goes under /tmp, never the OS temp dir: a run
// killed before the afterAll leaves it where macOS sweeps old files (AGENT.md: agents and tests create files only in
// the repository or /tmp).
import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";

const runTmp = mkdtempSync("/tmp/dv-run-");
process.env["TMPDIR"] = runTmp;
afterAll(() => rmSync(runTmp, { recursive: true, force: true }));
