import { withBinding } from "../core/test-binding";
// proves ADR-0094:D1 (glue outside the evaluator) / ADR-0094:D6 (amended by ADR-0092:D1) / SIS-1340:AC7 (producer half) / SIS-1340:AC11 / SIS-1346:AC3
//        R3 / R15 / R23 / R31 / R36 / R37 / R38 / S13 / S16 / T13 / IT13 / AC2 (repeat) / AC23 / AC36 / KTD7 / KTD8 (modes)
//        CRPS-0423: ADR-0092:D1 / ADR-0092:D2 / ADR-0092:D6 · R1 / R4 / R5 / R6 / R21 / R24 / R25 · C4 / C7 · AC5 / AC9 / AC11 / AC12 · 5.1 · KTD4 / KTD7
// Each test runs the real CLI `main` against the calibration fixture server (the engine's
// static `--fixture`/`--url` mode, preserved by R25) and inspects the ONE file a run writes:
// `design-verify.json` beside its screenshots (R6). Exit codes are the routing contract callers depend on;
// `6` is budget-exceeded (5.1).
// Plausible violators: exit 0 with rows=[] when the browser is unreachable; a run that still writes
// `run-result.json` / `rows.json` / `report.md` "for compatibility" (the archive model through the back
// door, C4); a matrix that reloads per viewport (page_loads reads 2 for one document); a budget that only
// warns (exit 0 with a slow capture); `repeat` comparing run ids (never identical) or costs (never semantic).
//
// NOTE test_writer (CRPS-0423): the archive-model tests this file carried (reruns append / exit 4 refusal;
// `--manifest` / `--freshness` / `--recapture` / `--prior-run`; the dev manifest; report.md contents) are
// superseded by ADR-0092:D1/ADR-0092:D2 and replaced below; see the test_writer return for the list.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, serveFixtures } from "../../fixtures/index";
import type { FixtureServer } from "../../fixtures/index";
import { DiagnosticSeverity, UnverifiedReason, ViewportClass } from "../core/enums";
import { RowStatus } from "../core/schema/ledger-row-schema";
import { decodeRunSummary } from "../core/schema/run-summary-schema";
import type { RunSummary } from "../core/schema/run-summary-schema";
import { controlsBinding, controlsObligations, profileV1 } from "../core/test-support";
import { bounded, CLI_SPAWN_DEADLINE_MS } from "../browser/test-deadlines";
import { main } from "./main";
import { cli, cliBrowserLaunches, closeCliBrowser, controlsDvl, dvlHeader } from "./test-cli";

const PKG = join(import.meta.dir, "..", "..");
const MAIN = join(PKG, "src", "cli", "main.ts");

// NOTE the engine is project-agnostic: it ships no contracts. The CLI's four inputs are the
// test-support builders written to disk once per suite, so these tests exercise the real
// file-reading producer path without reaching into any product's design-contracts dir.
const tmp = () => mkdtempSync(join(tmpdir(), "dv-cli-"));
const INPUTS = tmp();
const CONTRACT = join(INPUTS, "controls.dvl");
const OBLIGATIONS = join(INPUTS, "obligations.json");
const PROFILE = join(INPUTS, "profile.json");

let server: FixtureServer;
beforeAll(() => {
  writeFileSync(CONTRACT, withBinding(controlsDvl, controlsBinding()));
  writeFileSync(OBLIGATIONS, JSON.stringify(controlsObligations(), null, 2));
  writeFileSync(PROFILE, JSON.stringify(profileV1(), null, 2));
  server = serveFixtures();
});
afterAll(() => {
  server.stop();
});
afterAll(bounded(closeCliBrowser));
const readJson = <T,>(p: string) => JSON.parse(readFileSync(p, "utf8")) as T;
const SUMMARY = "design-verify.json";
const summaryOf = (out: string) => readJson<RunSummary>(join(out, SUMMARY));
const sha256File = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
const pngSize = (p: string) => {
  const bytes = readFileSync(p);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
};

// NOTE most cases run `main` in this process on the file's one browser (src/cli/test-cli.ts). The cases marked
// "spawned" keep the real `bun src/cli/main.ts` process: they pin what only a process shows (the exit status the
// binary returns, a run with model credentials blanked in its environment), on the key flows (a faithful run, a usage
// error, an unreachable producer).
// NOTE the spawn is async: the fixture server is `Bun.serve` in THIS process, and `Bun.spawnSync` blocks this
// process's event loop for the whole run, so the server cannot answer the spawned CLI's page load. The CLI then
// times out reaching the fixture and exits 3 (producer unavailable), which reads as an environment failure.
async function spawnCli(args: string[], cwd = PKG) {
  const proc = Bun.spawn(["bun", MAIN, ...args], { cwd, env: { ...process.env, ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "" }, stdout: "pipe", stderr: "pipe", timeout: CLI_SPAWN_DEADLINE_MS, killSignal: "SIGKILL" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout, stderr };
}
// NOTE a singleton `--state`/`--viewport` is a one-cell matrix (KTD10): the calibration pack's spawned argv is unchanged.
const runArgs = (out: string, extra: string[], url: string) => ["run", "--contract", CONTRACT, "--profile", PROFILE, "--obligations", OBLIGATIONS, "--url", url, "--viewport", "375x812", "--state", "default", "--out", out, ...extra];
const run = (fixtureId: string, out: string, extra: string[] = [], url = server.url(fixtureId)) => cli(runArgs(out, extra, url));
const spawnRun = (fixtureId: string, out: string, extra: string[] = [], url = server.url(fixtureId)) => spawnCli(runArgs(out, extra, url));
const obligationCount = () => readJson<{ obligations: { verifier_kinds: string[] }[] }>(OBLIGATIONS).obligations.reduce((n, o) => n + o.verifier_kinds.length, 0);

describe("cli — a faithful run writes ONE summary beside its screenshots and nothing else (R5 / R6 / C4 / AC5 / 5.1 / KTD4)", () => {
  test("exit 0; the out dir holds exactly design-verify.json + screenshot-<state>-<class>.png; the summary decodes; rows = one per obligation×kind; missing = []", async () => {
    const out = tmp();
    const r = await spawnRun("faithful", out);
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: r.stderr });
    expect(readdirSync(out).sort()).toEqual([SUMMARY, "screenshot-default-mobile.png"]);
    for (const gone of ["run-result.json", "rows.json", "report.md", "dependencies.json", "invalidation.json", "packets"]) expect({ gone, exists: existsSync(join(out, gone)) }).toEqual({ gone, exists: false });
    const decoded = decodeRunSummary(JSON.parse(readFileSync(join(out, SUMMARY), "utf8")));
    expect(decoded.ok).toBe(true);
    const summary = summaryOf(out);
    expect(summary.rows.length).toBe(obligationCount());
    expect(summary.reconciliation.missing).toEqual([]);
  }, 60000);

  test("R5: the summary carries the head commit, the served identity, and the sha256 of every fixture file the run observed — identity is a property of the summary, not of a separate record", async () => {
    const out = tmp();
    await run("faithful", out);
    const summary = summaryOf(out);
    expect(summary.head.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(typeof summary.head.dirty).toBe("boolean");
    expect(summary.fixtures.map((f) => f.id)).toEqual(["faithful"]);
    expect(summary.fixtures[0]?.files.length).toBeGreaterThan(0);
    for (const f of summary.fixtures[0]!.files) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(summary.served).toBeDefined();
  }, 60000);

  test("R4: the summary records per-capture wall time and the run's captures, wall time, files written and bytes written — and the recorded screenshot sha256 equals the file's", async () => {
    const out = tmp();
    await run("faithful", out);
    const summary = summaryOf(out);
    expect(summary.captures).toHaveLength(1);
    const cap = summary.captures[0]!;
    expect(cap).toEqual(expect.objectContaining({ state_id: "default", viewport: { w: 375, h: 812 }, screenshot: "screenshot-default-mobile.png" }));
    expect(cap.wall_ms).toBeGreaterThan(0);
    expect(sha256File(join(out, cap.screenshot))).toBe(cap.screenshot_sha256);
    expect(summary.costs.captures).toBe(1);
    expect(summary.costs.wall_ms).toBeGreaterThanOrEqual(cap.wall_ms);
    expect(summary.costs.files).toBe(2);
    expect(summary.costs.bytes).toBeGreaterThan(0);
    expect(summary.costs.page_loads).toEqual({ state_matrix: 1, transition_resets: 1, step_resets: 0 });
  }, 60000);

  test("capture_subject frames evidence only: the evaluated viewport and complete row set stay unchanged", async () => {
    const out = tmp();
    const baselineOut = tmp();
    const framed = join(tmp(), "framed.dvl");
    const binding = controlsBinding();
    binding.states[0] = { ...binding.states[0]!, capture_subject: "control" };
    writeFileSync(framed, withBinding(controlsDvl, binding));
    const baseline = await run("faithful", baselineOut);
    const r = await cli(["run", "--contract", framed, "--profile", PROFILE, "--obligations", OBLIGATIONS, "--url", server.url("faithful"), "--viewport", "375x812", "--state", "default", "--out", out]);
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: baseline.code, stderr: baseline.stderr });
    const summary = summaryOf(out);
    const baselineSummary = summaryOf(baselineOut);
    expect(summary.captures[0]?.viewport).toEqual({ w: 375, h: 812 });
    expect(summary.rows).toHaveLength(obligationCount());
    expect(summary.reconciliation.missing).toEqual([]);
    const semanticRows = (rows: RunSummary["rows"]) => rows.map((row) => ({
      obligation: row.contract.source_obligation_id,
      applicability: row.applicability,
      status: row.status,
      reason: row.unverified_reason,
      verifier: row.verifier.kind,
      expected: row.evidence.expected,
      observed: row.evidence.observed,
    }));
    expect(semanticRows(summary.rows)).toEqual(semanticRows(baselineSummary.rows));
    const size = pngSize(join(out, summary.captures[0]!.screenshot));
    expect(size.width).toBeLessThan(375);
    expect(size.height).toBeLessThan(812);
  }, 60000);

  test("the summary carries the outcome matrix computed in the same run (SIS-1341:L-1 / 5.1) — there is no separate matrix command output", async () => {
    const out = tmp();
    await run("faithful", out);
    const summary = summaryOf(out);
    expect(Array.isArray(summary.matrix.entries)).toBe(true);
    expect(Array.isArray(summary.matrix.healthy_not_passing)).toBe(true);
    expect(existsSync(join(out, "matrix.json"))).toBe(false);
    expect(existsSync(join(out, "matrix.md"))).toBe(false);
  }, 60000);

  test("--out defaults to `.design-verify/<obligations basename>/` under the cwd (AC5: a repository-ignored location): a run with no --out writes there", async () => {
    const cwd = tmp();
    const r = await cli(["run", "--contract", CONTRACT, "--profile", PROFILE, "--obligations", OBLIGATIONS, "--url", server.url("faithful"), "--viewport", "375x812", "--state", "default"], cwd);
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: r.stderr });
    expect(existsSync(join(cwd, ".design-verify", "obligations", SUMMARY))).toBe(true);
  }, 60000);
});

describe("cli — the matrix: every declared state × every viewport in one session (R1 / R24 / AC11 / KTD4)", () => {
  test("--state default,advanced --viewport 375x812,1280x720 → four captures, one page load, screenshots named per (state, class)", async () => {
    const out = tmp();
    const r = await cli(["run", "--contract", CONTRACT, "--profile", PROFILE, "--obligations", OBLIGATIONS, "--url", server.url("faithful"), "--viewport", "375x812,1280x720", "--state", "default,advanced", "--out", out]);
    expect([2, 3, 5]).not.toContain(r.code);
    const summary = summaryOf(out);
    expect(summary.captures.map((c) => `${c.state_id}|${c.viewport.w}`).sort()).toEqual(["advanced|1280", "advanced|375", "default|1280", "default|375"]);
    expect(summary.costs.page_loads.state_matrix).toBe(1);
    expect(readdirSync(out).filter((f) => f.endsWith(".png")).sort()).toEqual(["screenshot-advanced-desktop.png", "screenshot-advanced-mobile.png", "screenshot-default-desktop.png", "screenshot-default-mobile.png"]);
  }, 90000);

  test("two workers preserve real action-state verdicts, observations, screenshot bytes and coverage", async () => {
    const execute = async (workers: string) => {
      const out = tmp();
      const result = await run("faithful", out, ["--workers", workers, "--state", "default,advanced", "--viewport", "375x812,1280x720"]);
      expect([2, 3, 5, 6]).not.toContain(result.code);
      return { result, summary: summaryOf(out) };
    };
    const serial = await execute("1");
    const parallel = await execute("2");
    const semanticRows = (summary: RunSummary) => summary.rows.map((row) => ({ obligation: row.contract.source_obligation_id, applicability: row.applicability, kind: row.verifier.kind, status: row.status, reason: row.unverified_reason, expected: row.evidence.expected, observed: row.evidence.observed }));
    expect(parallel.result.code).toBe(serial.result.code);
    expect(semanticRows(parallel.summary)).toEqual(semanticRows(serial.summary));
    expect(parallel.summary.reconciliation).toEqual(serial.summary.reconciliation);
    expect(parallel.summary.captures.map((capture) => ({ state: capture.state_id, viewport: capture.viewport, hash: capture.screenshot_sha256 }))).toEqual(serial.summary.captures.map((capture) => ({ state: capture.state_id, viewport: capture.viewport, hash: capture.screenshot_sha256 })));
    expect(parallel.summary.costs.page_loads.state_matrix).toBe(2);
    expect(serial.summary.costs.page_loads.state_matrix).toBe(1);
  }, 90000);

  test("fixture runs default to two isolated lanes and record the effective worker count", async () => {
    const out = tmp();
    const result = await cli(["run", "--contract", CONTRACT, "--profile", PROFILE, "--obligations", OBLIGATIONS, "--fixture", "faithful", "--viewport", "375x812,1280x720", "--state", "default,advanced", "--out", out]);
    expect(result.code).toBe(0);
    const summary = summaryOf(out);
    expect(summary.costs.page_loads.state_matrix).toBe(2);
    expect(summary.command_or_session).toContain("--workers 2");
    expect(summary.captures).toHaveLength(4);
  }, 60000);

  test("worker bound is checked before browser launch", async () => {
    const launched = cliBrowserLaunches();
    for (const workers of ["0", "3", "1.5", "bad"]) expect((await run("faithful", tmp(), ["--workers", workers])).code).toBe(5);
    expect(cliBrowserLaunches()).toBe(launched);
  });

  test("adding a viewport adds no page load: --viewport 375x812,1280x720 on one state → two captures, page_loads.state_matrix = 1", async () => {
    const out = tmp();
    const r = await run("faithful", out, ["--viewport", "375x812,1280x720"]);
    expect([2, 3, 5]).not.toContain(r.code);
    const summary = summaryOf(out);
    expect(summary.captures).toHaveLength(2);
    expect(summary.costs.page_loads.state_matrix).toBe(1);
  }, 90000);
});

// 2026-11-24 — the widest capture of a class was the only one judged: `.row` is half the window, so "at least 400px"
// is false at 768 (384) and true at 1280 (640), and a run over both exited 0 with no diagnostic.
describe("cli — several widths of one class in one run are each judged", () => {
  let page: ReturnType<typeof Bun.serve>;
  const inputs = tmp();
  const file = (name: string) => join(inputs, name === "contract" ? "contract.dvl" : `${name}.json`);
  beforeAll(() => {
    page = Bun.serve({ port: 0, fetch: () => new Response('<!doctype html><meta charset="utf-8"><style>body{margin:0}.row{width:50vw;height:40px}</style><main id="surface"><div class="row">row</div></main>', { headers: { "content-type": "text/html" } }) });
    const write = (name: string, value: unknown) => writeFileSync(file(name), JSON.stringify(value));
    writeFileSync(file("contract"), `${dvlHeader("widths", "WIDTHS")}
@state default { @rule row-width C1 [desktop] { row { width: >= 400px; } } }
@binding widths-binding for widths {
  inventory: #surface;
  readiness: fonts-raf2-stable:v1 8000ms;
  assets: none;
  triggers: none;
}
@bind { row: .row; }
@scene default { navigate: page; confirm: row count 1; }
`);
    write("obligations", { schema_version: "1", ledger_ref: "widths", obligations: [{ source_obligation_id: "WIDTHS:C1", source_revision: "r1", complete_meaning: "the row is at least 400px wide", applicability: { surface: "row", state: "default", viewport: ViewportClass.Desktop, consumer: "widths" }, verifier_kinds: ["measure"] }] });
  });
  afterAll(() => {
    page.stop(true);
  });
  const at = async (viewport: string) => {
    const out = tmp();
    const r = await cli(["run", "--contract", file("contract"), "--profile", PROFILE, "--obligations", file("obligations"), "--url", `http://127.0.0.1:${page.port}/`, "--viewport", viewport, "--state", "default", "--out", out]);
    return { code: r.code, out, summary: summaryOf(out) };
  };

  test("the row fails in either request order, names the failing width, and each capture keeps its own screenshot", async () => {
    expect((await at("768x1024")).code).toBe(1);
    expect((await at("1280x720")).code).toBe(0);
    for (const viewport of ["1280x720,768x1024", "768x1024,1280x720"]) {
      const { code, out, summary } = await at(viewport);
      expect(code).toBe(1);
      expect(summary.rows).toHaveLength(1);
      expect(summary.rows[0]!.status).toBe(RowStatus.Fail);
      expect(summary.rows[0]!.evidence.observed).toEqual({ "1280x720": { "rect.width": 640 }, "768x1024": { "rect.width": 384 } });
      expect(summary.captures.map((c) => c.screenshot).sort()).toEqual(["screenshot-default-desktop-1280x720.png", "screenshot-default-desktop-768x1024.png"]);
      for (const c of summary.captures) expect(sha256File(join(out, c.screenshot))).toBe(c.screenshot_sha256);
    }
  }, 90000);
});

describe("cli — budgets are executed by the tool (R4 / C7 / AC9 / KTD7)", () => {
  test("page-load budget includes the first app acknowledgement, excluding later captures", async () => {
    const host = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch: () => new Response(fixture("faithful") + `<script>
        window.__caliperReady = async ({ phase, generation }) => {
          if (phase === "load") await new Promise(resolve => setTimeout(resolve, 600));
          return generation;
        };
      </script>`, { headers: { "Content-Type": "text/html" } }),
    });
    try {
      const out = tmp();
      const r = await run("faithful", out, [], host.url.href);
      expect(r.code).toBe(6);
      expect(r.stderr).toContain("budget 500 ms");
      const s = summaryOf(out);
      expect(s.costs.page_loads).toEqual({ state_matrix: 1, transition_resets: 1, step_resets: 0 });
      expect(s.page_load_timings).toHaveLength(2);
      for (const load of s.page_load_timings!) {
        expect(load.wall_ms).toBeGreaterThanOrEqual(600);
        expect(load.explicit).toBe(true);
      }
      expect(s.rows.every(row => row.status === "pass")).toBe(true);
      expect((await run("faithful", tmp(), ["--page-load-budget-ms", "3000"], host.url.href)).code).toBe(0);
    } finally {
      host.stop(true);
    }
  }, 15000);

  test("page-load budget reports a specific slow navigation and keeps the visual evidence", async () => {
    const out = tmp();
    const r = await run("faithful", out, ["--page-load-budget-ms", "1"]);
    expect(r.code).toBe(6);
    expect(r.stderr).toMatch(/budget-exceeded: page load .*375x812.*took .*budget 1 ms/);
    const summary = summaryOf(out);
    expect(summary.budget).toMatchObject({ ok: false, page_load_ms: 1 });
    expect(summary.run_diagnostics.some(d => d.code === "slow-page-load")).toBe(true);
    expect(summary.captures.length).toBeGreaterThan(0);
    expect(summary.rows.every(row => row.status === "pass")).toBe(true);
    expect(decodeRunSummary(summary).ok).toBe(true);
  });

  test("page-load budget is configurable for inspect and repeat, with invalid limits rejected", async () => {
    expect((await run("faithful", tmp(), ["--page-load-budget-ms", "-1"])).code).toBe(5);
    for (const mode of ["inspect", "repeat"]) {
      const out = tmp();
      const args = runArgs(out, ["--page-load-budget-ms", "1"], server.url("faithful"));
      args[0] = mode;
      if (mode === "repeat") args.push("--times", "2");
      const r = await cli(args);
      expect(r.code).toBe(6);
      expect(r.stderr).toMatch(/budget-exceeded: page load/);
      if (mode === "repeat") {
        const report = readJson<{runs: string[]; timings: { peak_load_ms: number; over_limit: number }[]}>(join(out, "repeat.json"));
        expect(report.runs).toHaveLength(2);
        expect(report.timings).toHaveLength(2);
        expect(report.timings.every(t => t.peak_load_ms > 1 && t.over_limit > 0)).toBe(true);
        expect(summaryOf(join(out, "run-2")).budget.ok).toBe(false);
      }
    }
  });

  test("--capture-budget-ms 1 → exit 6, `budget-exceeded` named on stderr, summary written with budget.ok false", async () => {
    const out = tmp();
    const r = await run("faithful", out, ["--capture-budget-ms", "1"]);
    expect(r.code).toBe(6);
    // NOTE each stream on its own: the stdout exit sentence also names `budget-exceeded`, so a combined check passes when
    // the stderr message goes somewhere other than the invocation's stderr (in process, to the test runner's own stream).
    expect(r.stderr).toMatch(/^budget-exceeded: capture /m);
    expect(r.stdout).toMatch(/^exit 6 — budget-exceeded: capture /m);
    const summary = summaryOf(out);
    expect(summary.budget).toEqual(expect.objectContaining({ capture_ms: 1, ok: false }));
  }, 60000);

  test("--run-budget-ms 1 → exit 6 as well (the total budget is a separate check)", async () => {
    const out = tmp();
    const r = await run("faithful", out, ["--run-budget-ms", "1"]);
    expect(r.code).toBe(6);
    expect(summaryOf(out).budget.ok).toBe(false);
  }, 60000);

  test("the same matrix under generous budgets exits by its rows (control against a refuse-all budget); no budget flags → default page load limit and ok", async () => {
    const out = tmp();
    const r = await run("faithful", out, ["--capture-budget-ms", "30000", "--run-budget-ms", "120000"]);
    expect(r.code).toBe(0);
    expect(summaryOf(out).budget).toEqual({ page_load_ms: 500, capture_ms: 30000, run_ms: 120000, ok: true });
    const none = tmp();
    await run("faithful", none);
    expect(summaryOf(none).budget).toEqual({ page_load_ms: 500, capture_ms: null, run_ms: null, ok: true });
  }, 90000);
});

describe("cli — the archive-model flags are gone: their presence is a usage error, not a silent no-op (R21 / KTD4)", () => {
  test.each([["--manifest", "{}"], ["--freshness", "/tmp/x.json"], ["--recapture", "/tmp/x.json"], ["--prior-run", "/tmp/prior"]])("%s → exit 5 and nothing written", async (flag, value) => {
    const out = tmp();
    const r = await run("faithful", out, [flag, value]);
    expect(r.code).toBe(5);
    expect(existsSync(join(out, SUMMARY))).toBe(false);
  }, 60000);

  test("--url, --fixture and --base-url are mutually exclusive page sources (KTD4): two of them → exit 5", async () => {
    const out = tmp();
    const r = await spawnRun("faithful", out, ["--base-url", "http://127.0.0.1:1"]);
    expect(r.code).toBe(5);
  }, 60000);
});

describe("cli — S16 blocked run (T13 / IT13 / AC23)", () => {
  test("a malformed contract → exit 2, a summary with rows = [] and a blocking diagnostic, reconciliation naming every obligation", async () => {
    const out = tmp();
    const bad = join(out, "bad-contract.dvl");
    writeFileSync(bad, controlsDvl.replace("@dvl 2", "@dvl 9"));
    const r = await cli(["run", "--contract", bad, "--profile", PROFILE, "--obligations", OBLIGATIONS, "--url", server.url("faithful"), "--viewport", "375x812", "--state", "default", "--out", out]);
    expect(r.code).toBe(2);
    const summary = summaryOf(out);
    expect(summary.rows).toEqual([]);
    expect(summary.run_diagnostics.some((d) => d.severity === DiagnosticSeverity.Blocking)).toBe(true);
    expect(summary.reconciliation.missing.length).toBeGreaterThan(0);
  }, 60000);

  test("R15: validation happens before the browser — a malformed contract against an unreachable URL is still exit 2 (blocked), not 3", async () => {
    const out = tmp();
    const bad = join(out, "bad-contract.dvl");
    writeFileSync(bad, "@dvl 2;\n@contract");
    const r = await cli(["run", "--contract", bad, "--profile", PROFILE, "--obligations", OBLIGATIONS, "--url", "http://127.0.0.1:1/", "--viewport", "375x812", "--state", "default", "--out", out]);
    expect(r.code).toBe(2);
  }, 60000);
});

describe("cli — producer unavailable is a blocking ROW, not a skip (R36 / AC36)", () => {
  test.each([
    { source: ["--fixture", "small"], requested: "small" },
    { source: ["--base-url", "http://127.0.0.1:1/"], requested: "faithful" },
    { source: ["--base-url", "http://127.0.0.1:1/", "--document", "custom"], requested: "custom" },
    { source: ["--url", "http://127.0.0.1:1/?case=wrapper"], requested: "wrapper" },
  ])("a launch failure identifies the requested $requested document without claiming a capture", async ({ source, requested }) => {
    const out = tmp();
    const code = await main(["run", "--contract", CONTRACT, "--profile", PROFILE, "--obligations", OBLIGATIONS, ...source, "--viewport", "375x812", "--state", "default", "--out", out], {
      cwd: PKG, stdout: () => {}, stderr: () => {}, browser: async () => { throw new Error("launch failed"); },
    });
    expect(code).toBe(3);
    const summary = summaryOf(out);
    expect(decodeRunSummary(summary).ok).toBe(true);
    expect(summary.rows.map(r => r.fixture.fixture_id)).toEqual(Array(obligationCount()).fill(requested));
    expect(summary.fixtures).toEqual([]);
    expect(summary.captures).toEqual([]);
  });

  test("an unreachable URL → exit 3, one unverified: producer-unavailable row per obligation×kind, missing = []", async () => {
    const out = tmp();
    const r = await spawnRun("faithful", out, [], "http://127.0.0.1:1/");
    expect(r.code).toBe(3);
    const summary = summaryOf(out);
    expect(decodeRunSummary(summary).ok).toBe(true);
    expect(summary.fixtures).toEqual([]);
    expect(summary.captures).toEqual([]);
    expect(summary.rows.length).toBe(obligationCount());
    for (const row of summary.rows) {
      expect(row.fixture).toEqual({ fixture_id: "url", content_hash: "0".repeat(64) });
      expect(row.status).toBe(RowStatus.Unverified);
      expect(row.unverified_reason).toBe(UnverifiedReason.ProducerUnavailable);
      expect(row.limitations).toMatch(/\S/);
    }
    expect(summary.reconciliation.missing).toEqual([]);
  }, 60000);

  test("a reachable fixture yields no producer-unavailable rows (negative control)", async () => {
    const out = tmp();
    await run("faithful", out);
    expect(summaryOf(out).rows.filter((r) => r.unverified_reason === UnverifiedReason.ProducerUnavailable)).toEqual([]);
  }, 60000);
});

describe("cli — a failing row is self-sufficient without report.md (R6 / R7 / SIS-1346:AC3)", () => {
  test("small: the fail row in the summary names the rule, the obligation, expected ≥44, observed 22, the state and the class; no report.md exists", async () => {
    const out = tmp();
    const r = await run("small", out);
    expect([2, 3]).not.toContain(r.code);
    const summary = summaryOf(out);
    const fail = summary.rows.find((row) => row.status === RowStatus.Fail);
    expect(fail).toBeDefined();
    expect(fail!.verifier.rule_id).toMatch(/\S/);
    expect(fail!.contract.source_obligation_id).toMatch(/\S/);
    expect(JSON.stringify(fail!.evidence.expected)).toMatch(/44/);
    expect(JSON.stringify(fail!.evidence.observed)).toMatch(/\b22(\.\d+)?\b/);
    expect(fail!.applicability.state).toBe("default");
    expect(fail!.applicability.viewport).toBe(ViewportClass.Mobile);
    expect(existsSync(join(out, "report.md"))).toBe(false);
  }, 60000);
});

describe("cli — the out dir is overwritten by the next run: last run wins, there is no archive (ADR-0092:D1 / KTD4)", () => {
  test("running twice into the same out dir exits 0 both times and leaves exactly one summary + one screenshot", async () => {
    const out = tmp();
    expect((await run("faithful", out)).code).toBe(0);
    const first = summaryOf(out);
    // The second run borrows the browser the first left open: a run never closes a browser it was handed.
    const launched = cliBrowserLaunches();
    expect((await run("faithful", out)).code).toBe(0);
    expect(cliBrowserLaunches()).toBe(launched);
    const second = summaryOf(out);
    expect(first.captures).toHaveLength(1);
    expect(second.captures[0]?.screenshot).toBe(first.captures[0]!.screenshot);
    expect(readdirSync(out).sort()).toEqual([SUMMARY, "screenshot-default-mobile.png"]);
  }, 90000);
});

describe("cli — repeat: three runs, identical semantic rows (AC2 / I1 / KTD14)", () => {
  test("repeat --times 3 on faithful writes repeat.json with identical: true for every row and 3 run ids", async () => {
    const out = tmp();
    const r = await cli(["repeat", "--times", "3", "--contract", CONTRACT, "--profile", PROFILE, "--obligations", OBLIGATIONS, "--url", server.url("faithful"), "--viewport", "375x812", "--state", "default", "--out", out]);
    expect(r.code).toBe(0);
    const repeat = readJson<{ runs: string[]; rows: { identical: boolean; differences: string[] }[] }>(join(out, "repeat.json"));
    expect(repeat.runs).toHaveLength(3);
    expect(new Set(repeat.runs).size).toBe(3);
    expect(repeat.rows.length).toBe(obligationCount());
    for (const row of repeat.rows) expect(row).toEqual({ ...row, identical: true, differences: [] });
  }, 180000);
});

describe("cli — no model call on the mechanical path (R48 / AC3)", () => {
  test("the run succeeds with model credentials blanked and the summary records no model calls", async () => {
    const out = tmp();
    const r = await spawnRun("faithful", out);
    expect(r.code).toBe(0);
    const text = readFileSync(join(out, SUMMARY), "utf8");
    expect(text).not.toMatch(/model_calls|anthropic|openai/i);
  }, 60000);
});
