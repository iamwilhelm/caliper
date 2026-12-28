import { withBinding } from "../core/test-binding";
// proves ADR-0094:D29 (for each new form, a faithful and a violating control in the engine suite) / ADR-0094:D32 (the
//        two words change what a real run captures and judges; `independent` with no capture is never a pass) /
//        ADR-0094:D37 (one law citing C53 and C58, each judged in its own clause's range; the report groups the rows
//        under the rule that failed them) / ADR-0094:D33 (a state list is judged in every state) / ADR-0094:D54 and
//        ADR-0094:D57 (a text size is applied without editing the page, captured as its own snapshot and screenshot,
//        and a `by-size` part that breaks at 20 fails while an `independent` one passes) / ADR-0094:D53, ADR-0094:D58,
//        ADR-0094:D59 (the list refusals block before any browser) / ADR-0094:D28 (counts reach the summary) /
//        ADR-0092:D1 (one summary beside the screenshots, nothing else) · plan-0649 U10 / KTD15
// Each describe serves ONE inline page and writes its inputs once; each run checks one contract whose obligation list
// holds a faithful and a violating obligation for its word, so one Chromium launch proves both sides and a broken run
// fails the faithful row's `pass` assertion. The run happens once per describe (memoized); its tests read its summary.
// Plausible violators: `by-width` judged at one width (the 767 defect is missed); C53 and C58 judged at mobile only
// (C58's desktop row is not judged at 768/1280); a state list judged in its first state only; a text size applied by an
// inline root style (the page's `70rem` media query does not move, so the part never breaks at 20); a size that leaks
// into the next state (the `independent` control in `advanced` breaks); a contract with only a faithful control.
// NOTE D26's dropped-width control stays in cli.test.ts, unedited (ADR-0094:D29's first named false pass).
//
// NOTE test_writer (SIS-1816): field names read from the summary that this leaf adds — a capture record's
// `text_size_px` (absent reads as 16), a row's `evidence.counts`, the summary's `failures_by_rule` — follow
// plan-0649 KTD10 / KTD12; the screenshot name keeps today's form for one width per class at 16 and gains `text<n>`
// at another size (plan U7).
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bounded } from "../browser/test-deadlines";
import { DiagnosticSeverity, UnverifiedReason, ViewportClass } from "../core/enums";
import { RowStatus } from "../core/schema/ledger-row-schema";
import type { RunSummary } from "../core/schema/run-summary-schema";
import { profileV1 } from "../core/test-support";
import { cli, cliBrowserLaunches, closeCliBrowser, dvlHeader } from "./test-cli";

afterAll(bounded(closeCliBrowser));

const SUMMARY = "design-verify.json";
const E2E_MS = 180_000;
const tmp = () => mkdtempSync(join(tmpdir(), "dv-law-"));
const sha256File = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");


// ---------------------------------------------------------------- inputs in the law form
type Raw = Record<string, unknown>;
const CONSUMER = "law";
const one = { kind: "one" };
const READINESS = { policy_id: "fonts-raf2-stable:v1", timeout_ms: 8000 };

const header = (options = "") => dvlHeader("law", "LAW", "r1", options);
const tall = (id: string, cites: readonly string[], state: string | string[], scope = 'where: "all";') => `
@rule ${id} {
${cites.map((cite) => `  cite: "${cite}" "r1";`).join("\n")}
  fixture: "page";
  in: ${JSON.stringify(state)};
  ${scope}
  verify: measure;
  capability: layout-box;
  @range part { height: >= 44px; }
}
`;
const clause = (id: string, app: Raw, meaning: string): Raw => ({ source_obligation_id: id, source_revision: "r1", complete_meaning: meaning, applicability: { surface: "part", consumer: CONSUMER, ...app }, verifier_kinds: ["measure"] });
const obligations = (...entries: readonly Raw[]): Raw => ({ schema_version: "1", ledger_ref: "law", obligations: entries });

/** default (the page as loaded) and `advanced` (the button clicked: body.advanced), plus any extra states. */
function binding(extraSubjects: readonly Raw[] = [], extraStates: readonly Raw[] = []): Raw {
  return {
    schema_version: "1",
    binding_id: "law-binding",
    contract_id: "law",
    consumer_id: CONSUMER,
    subjects: [
      { semantic_id: "part", locator: ".part", expected_cardinality: one },
      { semantic_id: "advance", locator: "#advance", expected_cardinality: one },
      { semantic_id: "body", locator: "body", expected_cardinality: one },
      ...extraSubjects,
    ],
    states: [
      { state_id: "default", setup: [{ kind: "navigate", fixture_id: "page" }], readiness: READINESS, confirmation: { subject: "part", count: 1 } },
      { state_id: "advanced", setup: [], readiness: READINESS, confirmation: { subject: "body", attribute: "class", equals: "advanced" } },
      ...extraStates,
    ],
    actions: [{ action_id: "advance", action: { kind: "click", subject: "advance" }, expected_after_state: "advanced" }],
    native_control_inventory: { scope_locator: "#surface" },
    observed_assets: [],
    fault_triggers: [],
  };
}
/** The button sits outside `#surface`, so the native-control inventory has nothing unbound to report. */
const page = (css: string) =>
  `<!doctype html><meta charset="utf-8"><style>body{margin:0}.part{height:44px;width:120px}${css}</style><button id="advance" onclick="document.body.className='advanced'">Advance</button><main id="surface"><div class="part">part</div></main>`;

type Spawn = { readonly code: number | null; readonly stdout: string; readonly stderr: string; readonly out: string; readonly summary: RunSummary };
/** Serve `html`, write the four inputs once, run the CLI once; every test of the describe reads the same run. */
function scenario(name: string, html: string, inputs: { readonly contract: string; readonly binding: Raw; readonly obligations: Raw }, args: readonly string[]): () => Promise<Spawn> {
  let result: Spawn | undefined;
  return async () => {
    if (result !== undefined) return result;
    const dir = tmp();
    const file = (n: string) => join(dir, `${name}-${n}.${n === "contract" ? "dvl" : "json"}`);
    writeFileSync(file("contract"), withBinding(inputs.contract, inputs.binding));
    writeFileSync(file("obligations"), JSON.stringify(inputs.obligations));
    writeFileSync(file("profile"), JSON.stringify(profileV1()));
    const server = Bun.serve({ port: 0, fetch: () => new Response(html, { headers: { "content-type": "text/html" } }) });
    try {
      const out = tmp();
      const r = await cli(["run", "--contract", file("contract"), "--profile", file("profile"), "--obligations", file("obligations"), "--url", `http://127.0.0.1:${server.port}/`, "--out", out, ...args]);
      return (result = { ...r, out, summary: JSON.parse(readFileSync(join(out, SUMMARY), "utf8")) as RunSummary });
    } finally {
      server.stop(true);
    }
  };
}
const rowOf = (s: Spawn, id: string, viewport: ViewportClass) => {
  const row = s.summary.rows.find((r) => r.contract.source_obligation_id === id && r.applicability.viewport === viewport);
  if (row === undefined) throw new Error(`no ${id} row at ${viewport}; rows: ${JSON.stringify(s.summary.rows.map((r) => [r.contract.source_obligation_id, r.applicability.viewport, r.status]))}\n${s.stderr}`);
  return row;
};
const rowsOf = (s: Spawn, id: string) => s.summary.rows.filter((r) => r.contract.source_obligation_id === id);
const observedKeys = (row: ReturnType<typeof rowOf>) => Object.keys((row.evidence.observed ?? {}) as Record<string, unknown>).sort();
type Counts = { readonly rule_id: string; readonly states: number; readonly widths: number; readonly text_sizes: number; readonly elements: Readonly<Record<string, number>> };
const countsOf = (row: ReturnType<typeof rowOf>) => (row.evidence as unknown as { readonly counts?: readonly Counts[] }).counts ?? [];
const captureKeys = (s: Spawn, state: string) =>
  s.summary.captures.filter((c) => c.state_id === state).map((c) => `${c.viewport.w}x${c.viewport.h}@${(c as unknown as { text_size_px?: number }).text_size_px ?? 16}`).sort();
const DEFAULT_RUN = ["--viewport", "375x812,1280x720"];
const WIDTHS = [320, 375, 767, 768, 1280];

// ================================================================= the width words and the citation list
describe("law words CLI — by-width, by-layout and a law citing C53 + C58, one run (ADR-0094:D32 / ADR-0094:D37 / ADR-0094:D29)", () => {
  // The part holds at every width except exactly 767px.
  const run = scenario(
    "widths",
    page("@media (width: 767px){.part{height:30px}}"),
    {
      contract: header(`widths: ${WIDTHS.join(" ")};`)
        + tall("w-c1", ["W:C1"], "default", 'where: "all";\n  width: "by-width";')
        + tall("w-law", ["W:C53", "W:C58"], "default", 'where: "all";\n  width: "by-width";')
        + tall("w-c2", ["W:C2"], "advanced"),
      binding: binding(),
      obligations: obligations(
        clause("W:C1", { state: "default", where: "all", width: "by-width" }, "the part is at least 44px tall at every listed width (violating control: it breaks at 767)"),
        clause("W:C53", { state: "default", where: "mobile", width: "by-width" }, "at every phone width the part is at least 44px tall"),
        clause("W:C58", { state: "default", where: "all", width: "by-width" }, "at every width the part is at least 44px tall"),
        clause("W:C2", { state: "advanced", where: "all", width: "by-layout" }, "the part is at least 44px tall at one width per layout (faithful control)"),
      ),
    },
    [...DEFAULT_RUN, "--state", "default,advanced"],
  );

  test("violating control: the by-width obligation fails its mobile row naming 767, and its desktop row passes; the run exits 1", async () => {
    const s = await run();
    expect({ code: s.code, stderr: s.stderr }).toEqual({ code: 1, stderr: s.stderr });
    const mobile = rowOf(s, "W:C1", ViewportClass.Mobile);
    expect(mobile.status).toBe(RowStatus.Fail);
    expect((mobile.evidence.observed as Record<string, unknown>)["767x812"]).toEqual({ "rect.height": 30 });
    expect(rowOf(s, "W:C1", ViewportClass.Desktop).status).toBe(RowStatus.Pass);
  }, E2E_MS);

  test("faithful control: a by-layout obligation on the same part, in a state no by-width rule is judged in, passes both rows", async () => {
    const s = await run();
    expect(rowsOf(s, "W:C2").map((r) => [r.applicability.viewport, r.status]).sort()).toEqual([[ViewportClass.Desktop, RowStatus.Pass], [ViewportClass.Mobile, RowStatus.Pass]]);
  }, E2E_MS);

  test("ADR-0094:D37: C53 (mobile, by-width) is one row judged at every listed mobile width; C58 (all, by-width) fails its mobile row and passes its desktop row, judged at 768 and 1280", async () => {
    const s = await run();
    expect(rowsOf(s, "W:C53").map((r) => r.applicability.viewport)).toEqual([ViewportClass.Mobile]);
    const c53 = rowOf(s, "W:C53", ViewportClass.Mobile);
    expect(c53.status).toBe(RowStatus.Fail);
    expect(observedKeys(c53)).toEqual(["320x812", "375x812", "767x812"]);
    expect(rowOf(s, "W:C58", ViewportClass.Mobile).status).toBe(RowStatus.Fail);
    const c58d = rowOf(s, "W:C58", ViewportClass.Desktop);
    expect(c58d.status).toBe(RowStatus.Pass);
    expect(observedKeys(c58d)).toEqual(["1280x720", "768x720"]);
    for (const r of [c53, c58d]) expect(r.verifier.rule_id).toBe("w-law");
  }, E2E_MS);

  test("ADR-0094:D32: the state a by-width rule is judged in is captured at every listed width; the other state at one width per layout", async () => {
    const s = await run();
    expect(captureKeys(s, "default")).toEqual(["1280x720@16", "320x812@16", "375x812@16", "767x812@16", "768x720@16"]);
    expect(captureKeys(s, "advanced")).toEqual(["1280x720@16", "375x812@16"]);
  }, E2E_MS);

  test("ADR-0094:D28: each row's evidence reports what the law was judged over (3 mobile widths for C53, 2 desktop widths for C58)", async () => {
    const s = await run();
    expect(countsOf(rowOf(s, "W:C53", ViewportClass.Mobile))).toEqual([{ rule_id: "w-law", states: 1, widths: 3, text_sizes: 1, elements: { part: 1 } }]);
    expect(countsOf(rowOf(s, "W:C58", ViewportClass.Desktop))).toEqual([{ rule_id: "w-law", states: 1, widths: 2, text_sizes: 1, elements: { part: 1 } }]);
  }, E2E_MS);

  test("ADR-0094:D37: the summary groups failing rows under the rule that failed them — the law once with its two rows, the by-width rule with its one", async () => {
    const s = await run();
    const groups = (s.summary as unknown as { failures_by_rule?: { rule_id: string; rows: { source_obligation_id: string; viewport: string }[] }[] }).failures_by_rule ?? [];
    const byRule = new Map(groups.map((g) => [g.rule_id, g.rows.map((r) => `${r.source_obligation_id}|${r.viewport}`).sort()]));
    expect([...byRule.keys()].sort()).toEqual(["w-c1", "w-law"]);
    expect(byRule.get("w-law")).toEqual(["W:C53|mobile", "W:C58|mobile"]);
    expect(byRule.get("w-c1")).toEqual(["W:C1|mobile"]);
    for (const id of ["w-law", "w-c1"]) expect(s.stdout).toContain(id);
  }, E2E_MS);

  test("ADR-0092:D1: the run writes one summary and one screenshot per capture — each its own file, each hash the recorded one", async () => {
    const s = await run();
    expect(s.summary.captures).toHaveLength(7);
    const files = readdirSync(s.out).sort();
    expect(files.filter((f) => !f.endsWith(".png"))).toEqual([SUMMARY]);
    expect(new Set(s.summary.captures.map((c) => c.screenshot)).size).toBe(s.summary.captures.length);
    expect(files.filter((f) => f.endsWith(".png")).length).toBe(s.summary.captures.length);
    for (const c of s.summary.captures) expect(sha256File(join(s.out, c.screenshot))).toBe(c.screenshot_sha256);
  }, E2E_MS);
});

// ================================================================= independent with no capture
describe("law words CLI — `independent` with no capture is `unverified`, never a pass (ADR-0094:D32)", () => {
  const run = scenario(
    "independent",
    page(""),
    {
      contract: header()
        + tall("i-c1", ["I:C1"], "default", 'where: "all";\n  width: "independent";')
        + tall("i-c2", ["I:C2"], "ghost", 'where: "all";\n  width: "independent";'),
      binding: binding([{ semantic_id: "ghost", locator: ".ghost", expected_cardinality: one }], [{ state_id: "ghost", setup: [{ kind: "navigate", fixture_id: "page" }], readiness: { ...READINESS, timeout_ms: 1500 }, confirmation: { subject: "ghost", count: 1 } }]),
      obligations: obligations(
        clause("I:C1", { state: "default", where: "all", width: "independent" }, "the part is at least 44px tall (faithful control: width cannot affect it)"),
        clause("I:C2", { state: "ghost", where: "all", width: "independent" }, "the part is at least 44px tall in a state that never confirms"),
      ),
    },
    [...DEFAULT_RUN, "--state", "default,ghost"],
  );

  test("faithful control: the `independent` obligation in a state that confirms is one `any` row and passes", async () => {
    const s = await run();
    expect(rowsOf(s, "I:C1").map((r) => [r.applicability.viewport, r.status])).toEqual([[ViewportClass.Any, RowStatus.Pass]]);
  }, E2E_MS);

  test("violating control: the `independent` obligation whose state never confirms is `unverified` with the collection's reason, and the run exits 1, never 0", async () => {
    const s = await run();
    expect(s.code).toBe(1);
    const ghost = rowsOf(s, "I:C2");
    expect(ghost.map((r) => r.status)).toEqual([RowStatus.Unverified]);
    expect([UnverifiedReason.StateUnreachable, UnverifiedReason.ReadinessTimeout]).toContain(ghost[0]!.unverified_reason!);
  }, E2E_MS);
});

// ================================================================= state lists
describe("law words CLI — a rule's state list is judged in every listed state (ADR-0094:D33 / ADR-0094:D29)", () => {
  // The part holds in `default` and breaks in `advanced` (body.advanced).
  const run = scenario(
    "states",
    page("body.advanced .part{height:30px}"),
    {
      contract: header()
        + tall("s-both", ["S:C1"], ["default", "advanced"], 'where: "mobile";')
        + tall("s-all", ["S:C2"], "all", 'where: "mobile";')
        + tall("s-first", ["S:C3"], ["default"], 'where: "mobile";'),
      binding: binding(),
      obligations: obligations(
        clause("S:C1", { state: "default", where: "mobile" }, "in default and advanced the part is at least 44px tall"),
        clause("S:C2", { state: "default", where: "mobile" }, "in every state the part is at least 44px tall"),
        clause("S:C3", { state: "default", where: "mobile" }, "in default the part is at least 44px tall (faithful control)"),
      ),
    },
    ["--viewport", "375x812", "--state", "default,advanced"],
  );

  test("violating control: a rule listing [default, advanced] fails when only the second state breaks, and reports two states", async () => {
    const s = await run();
    const r = rowOf(s, "S:C1", ViewportClass.Mobile);
    expect(r.status).toBe(RowStatus.Fail);
    expect(countsOf(r)).toEqual([{ rule_id: "s-both", states: 2, widths: 1, text_sizes: 1, elements: { part: 1 } }]);
  }, E2E_MS);

  test("the same rule with `all` fails the same way (every state the binding declares)", async () => {
    expect(rowOf((await run()), "S:C2", ViewportClass.Mobile).status).toBe(RowStatus.Fail);
  }, E2E_MS);

  test("faithful control: a rule listing only [default] passes on the same run", async () => {
    const s = await run();
    expect(rowOf(s, "S:C3", ViewportClass.Mobile).status).toBe(RowStatus.Pass);
    expect(s.code).toBe(1);
  }, E2E_MS);
});

// ================================================================= text sizes
describe("law words CLI — a text size is applied, captured and judged (ADR-0094:D54 / ADR-0094:D57 / ADR-0094:D53)", () => {
  // The part breaks only where 1000px ≤ width ≤ 70rem: never at 375; at 1280 only when the browser's default font size
  // is 20 (70rem = 1400px). An inline root font size would not move the media query, so the part would not break.
  const run = scenario(
    "sizes",
    page("@media (min-width: 1000px) and (max-width: 70rem){.part{height:30px}}"),
    {
      contract: header("text-sizes: 16 20;")
        + tall("t-c1", ["T:C1"], "default", 'where: "all";\n  text-size: "by-size";')
        + tall("t-c2", ["T:C2"], "advanced"),
      binding: binding(),
      obligations: obligations(
        clause("T:C1", { state: "default", where: "all", text_size: "by-size" }, "at every listed text size the part is at least 44px tall (violating control: it breaks at 20 on desktop)"),
        clause("T:C2", { state: "advanced", where: "all" }, "the part is at least 44px tall; text size cannot affect it (faithful control, in another state)"),
      ),
    },
    [...DEFAULT_RUN, "--state", "default,advanced"],
  );

  test("violating control: the by-size obligation fails its desktop row at 1280@20 and passes its mobile row", async () => {
    const s = await run();
    expect({ code: s.code, stderr: s.stderr }).toEqual({ code: 1, stderr: s.stderr });
    const desktop = rowOf(s, "T:C1", ViewportClass.Desktop);
    expect(desktop.status).toBe(RowStatus.Fail);
    expect((desktop.evidence.observed as Record<string, unknown>)["1280x720@20px"]).toEqual({ "rect.height": 30 });
    expect(rowOf(s, "T:C1", ViewportClass.Mobile).status).toBe(RowStatus.Pass);
  }, E2E_MS);

  test("faithful control: an independent-size obligation in the next state passes — the size went back to 16 before that state", async () => {
    const s = await run();
    expect(rowsOf(s, "T:C2").map((r) => [r.applicability.viewport, r.status]).sort()).toEqual([[ViewportClass.Desktop, RowStatus.Pass], [ViewportClass.Mobile, RowStatus.Pass]]);
  }, E2E_MS);

  test("the by-size state is captured at both sizes at each width; the other state at 16 only", async () => {
    const s = await run();
    expect(captureKeys(s, "default")).toEqual(["1280x720@16", "1280x720@20", "375x812@16", "375x812@20"]);
    expect(captureKeys(s, "advanced")).toEqual(["1280x720@16", "375x812@16"]);
  }, E2E_MS);

  test("two sizes at one width are two snapshots and two screenshots: the 16 one keeps today's name, the 20 one names its size, and their bytes differ", async () => {
    const s = await run();
    const at1280 = s.summary.captures.filter((c) => c.state_id === "default" && c.viewport.w === 1280);
    expect(at1280).toHaveLength(2);
    const sixteen = at1280.find((c) => ((c as unknown as { text_size_px?: number }).text_size_px ?? 16) === 16)!;
    const twenty = at1280.find((c) => (c as unknown as { text_size_px?: number }).text_size_px === 20)!;
    expect(sixteen.screenshot).toBe("screenshot-default-desktop.png");
    expect(twenty.screenshot).toMatch(/^screenshot-default-desktop.*text20.*\.png$/);
    expect(twenty.screenshot_sha256).not.toBe(sixteen.screenshot_sha256);
    for (const c of [sixteen, twenty]) expect(sha256File(join(s.out, c.screenshot))).toBe(c.screenshot_sha256);
  }, E2E_MS);
});

// ================================================================= refusals that block before the browser
describe("law words CLI — the list refusals block before any browser (ADR-0094:D53 / ADR-0094:D55 / ADR-0094:D58 / ADR-0094:D59 / ADR-0094:D57)", () => {
  const control = tall("b-1", ["B:C1"], "default");
  const UNREACHABLE = "http://127.0.0.1:1/";
  const run = async (name: string, c: string, o: Raw) => {
    const dir = tmp();
    const file = (n: string) => join(dir, `${name}-${n}.${n === "contract" ? "dvl" : "json"}`);
    writeFileSync(file("contract"), withBinding(c, binding()));
    writeFileSync(file("obligations"), JSON.stringify(o));
    writeFileSync(file("profile"), JSON.stringify(profileV1()));
    const out = tmp();
    const launched = cliBrowserLaunches();
    const r = await cli(["run", "--contract", file("contract"), "--profile", file("profile"), "--obligations", file("obligations"), "--url", UNREACHABLE, "--out", out, ...DEFAULT_RUN, "--state", "default"]);
    return { ...r, launches: cliBrowserLaunches() - launched, summary: JSON.parse(readFileSync(join(out, SUMMARY), "utf8")) as RunSummary };
  };
  // NOTE each refusal must NAME what is wrong: an exit 2 from any decode error (an unknown key) would otherwise pass these.
  // `launches` counts the browsers the run started: a refusal that blocks before the browser starts none.
  const blocked = (r: Awaited<ReturnType<typeof run>>, names: RegExp) => {
    const messages = r.summary.run_diagnostics.filter((d) => d.severity === DiagnosticSeverity.Blocking).map((d) => `${d.code} ${d.message}`).join(" | ");
    return { code: r.code, rows: r.summary.rows.length, launches: r.launches, names: names.test(messages) ? "named" : `not named: ${messages}` };
  };
  const BLOCKED = { code: 2, rows: 0, launches: 0, names: "named" };
  const sized = clause("B:C1", { state: "default", where: "all", text_size: "by-size" }, "at every text size the part is tall");
  const wide = clause("B:C1", { state: "default", where: "all", width: "by-width" }, "at every width the part is tall");
  const plainClause = clause("B:C1", { state: "default", where: "all" }, "the part is tall");

  test("negative control: the same faithful listed contract against the unreachable page is producer-unavailable (exit 3) — the refusal, not the page, is what blocks below", async () => {
    const source = header(`widths: ${WIDTHS.join(" ")}; text-sizes: 16 20;`)
      + tall("b-1", ["B:C1"], "default", 'where: "all";\n  width: "by-width";\n  text-size: "by-size";');
    const r = await run("faithful", source, obligations(clause("B:C1", { state: "default", where: "all", width: "by-width", text_size: "by-size" }, "the part is tall")));
    expect(r.code).toBe(3);
  }, E2E_MS);

  test("ADR-0094:D57 / ADR-0094:D55: a by-size clause in a contract with no text sizes does not load — exit 2, zero rows, a blocking diagnostic", async () => {
    expect(blocked(await run("no-sizes", header() + control, obligations(sized)), /by-size/)).toEqual(BLOCKED);
  }, E2E_MS);

  test("ADR-0094:D57 / ADR-0094:D53: a list of text sizes without 16 does not load", async () => {
    expect(blocked(await run("no-16", header("text-sizes: 20;") + control, obligations(plainClause)), /\b16\b/)).toEqual(BLOCKED);
  }, E2E_MS);

  test("ADR-0094:D59: a by-width clause in a contract with no widths does not load", async () => {
    expect(blocked(await run("no-widths", header() + control, obligations(wide)), /by-width/)).toEqual(BLOCKED);
  }, E2E_MS);

  test("ADR-0094:D58: a widths list without a layout's default width (375) does not load", async () => {
    expect(blocked(await run("no-375", header("widths: 320 767 768 1280;") + control, obligations(plainClause)), /\b375\b/)).toEqual(BLOCKED);
  }, E2E_MS);

  test("ADR-0094:D32: a widths list without the width on each side of the 768 breakpoint does not load", async () => {
    expect(blocked(await run("no-767", header("widths: 320 375 768 1280;") + control, obligations(plainClause)), /\b767\b/)).toEqual(BLOCKED);
  }, E2E_MS);
});
