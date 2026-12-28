import { withBinding } from "../core/test-binding";
// proves ADR-0094:D29 (for each new form, a faithful control, a violating control, and the two false passes: the
//        dropped width and the condition that skipped its own violation) / ADR-0094:D42 + ADR-0094:D67 +
//        ADR-0094:D68 + ADR-0094:D69 (a data-change step asks the page through `window.__designFixture.applyChange`,
//        fails at the step when the page does not hold the change, its write touches no row, or the protocol is
//        missing, and a capture whose load identity differs from the arrival's is `state-unreachable` naming the
//        reload) / ADR-0094:D43 + ADR-0094:D71 + ADR-0094:D72 (a scroll step moves its subject by a distance, fails on
//        a subject that cannot scroll or a move past the end, and holds at every capture or fails that capture only)
//        / ADR-0094:D73 + ADR-0094:D74 (`same-as` compares boxes and collapsed text with the other state's capture at
//        the same width, and a comparison with itself or with an undeclared state is refused at load) /
//        ADR-0092:D17 + ADR-0092:D19 (the summary counts step resets; N stepped states on one document cost N−1 step
//        resets, and a contract with no steps costs none) · plan-0651 U7 / KTD16
// Each describe serves ONE engine-owned inline stand-in page (no product import, KTD1) and runs the CLI ONCE
// (memoized). Each contract holds faithful and violating obligations side by side, so one Chromium launch proves both
// sides and a run that never ran fails the faithful row's `pass` assertion.
// Plausible violators rejected here:
//   - data-change: a step whose `{ ok: false }` answer is ignored and the page captured as it is (D5's silent no-op);
//     a page whose protocol is missing treated as "nothing to apply"; a load identity checked only at the first
//     capture of a state (the page that reloads itself on the 320 resize then passes at 320); a reload the engine
//     never notices because the page shows the change after it (the sessionStorage violator); a failed step that
//     still leaves a screenshot under the state's label.
//   - scroll: a scroll on a non-scroller accepted as a no-op; a clamped move accepted at the clamped offset; a hold
//     never re-applied after the viewport change (the 375 capture would then be taken at offset 0 and pass); a
//     full-page shot taken after the origin reset with no re-hold (its bytes would equal the unscrolled state's).
//   - same-as: a comparison that reads only the first listed width; a comparison that skips an element that no
//     longer shows; an other state captured only at the requested viewports (the by-width rows would then be
//     unverified, not pass); a self-comparison or an undeclared other state that loads and passes vacuously; a
//     refusal that blocks the whole contract instead of the one rule.
//
// NOTE test_writer (SIS-1818): the per-capture snapshot environment (`load_identity`, `step_scroll_offsets`,
// ADR-0094:D69 / ADR-0094:D72) is not written to the run summary: the summary carries captures, rows, one
// `environment` and `collection_failures`. These tests therefore prove the load identity through the rows and the
// collection failures' `detail`, and the held offset through a judged geometry (a marker 300px down the scroller's
// content aligns with the scroller's top only when the 300px move holds at that capture). The environment fields
// themselves are U4's collector tests.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bounded } from "../browser/test-deadlines";
import { UnverifiedReason, ViewportClass } from "../core/enums";
import { RowStatus } from "../core/schema/ledger-row-schema";
import type { RunSummary } from "../core/schema/run-summary-schema";
import { profileV1 } from "../core/test-support";
import { cli, closeCliBrowser, dvlHeader } from "./test-cli";

afterAll(bounded(closeCliBrowser));

const SUMMARY = "design-verify.json";
const E2E_MS = 180_000;
const tmp = () => mkdtempSync(join(tmpdir(), "dv-steps-"));
const sha256File = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");


// ---------------------------------------------------------------- inputs
type Raw = Record<string, unknown>;
const CONSUMER = "steps";
const one = { kind: "one" };
const READINESS = { policy_id: "fonts-raf2-stable:v1", timeout_ms: 8000 };
const WIDTHS = [320, 375, 767, 768, 1280];
const DEFAULT_RUN = ["--viewport", "375x812,1280x720"];

const clause = (id: string, app: Raw, meaning: string): Raw => ({ source_obligation_id: id, source_revision: "r1", complete_meaning: meaning, applicability: { surface: "page", consumer: CONSUMER, ...app }, verifier_kinds: ["measure"] });
const obligations = (ref: string, ...entries: readonly Raw[]): Raw => ({ schema_version: "1", ledger_ref: ref, obligations: entries });
const subject = (semantic_id: string, locator: string): Raw => ({ semantic_id, locator, expected_cardinality: one });
const state = (state_id: string, setup: readonly Raw[], confirmation: Raw): Raw => ({ state_id, setup, readiness: READINESS, confirmation });
const NAV = { kind: "navigate", fixture_id: "page" };
function binding(id: string, subjects: readonly Raw[], states: readonly Raw[], actions: readonly Raw[] = []): Raw {
  return { schema_version: "1", binding_id: `${id}-binding`, contract_id: id, consumer_id: CONSUMER, subjects, states, actions, native_control_inventory: { scope_locator: "#surface" }, observed_assets: [], fault_triggers: [] };
}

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
      let summary: RunSummary;
      try {
        summary = JSON.parse(readFileSync(join(out, SUMMARY), "utf8")) as RunSummary;
      } catch {
        throw new Error(`no ${SUMMARY} (exit ${r.code})\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
      }
      return (result = { ...r, out, summary });
    } finally {
      server.stop(true);
    }
  };
}

const rowsOf = (s: Spawn, id: string) => s.summary.rows.filter((r) => r.contract.source_obligation_id === id);
const rowOf = (s: Spawn, id: string, viewport: ViewportClass) => {
  const row = rowsOf(s, id).find((r) => r.applicability.viewport === viewport);
  if (row === undefined) throw new Error(`no ${id} row at ${viewport}; rows: ${JSON.stringify(s.summary.rows.map((r) => [r.contract.source_obligation_id, r.applicability.viewport, r.status, r.unverified_reason]))}\ndiagnostics: ${JSON.stringify(s.summary.run_diagnostics)}\n${s.stderr}`);
  return row;
};
/** Each row of an obligation as `viewport status reason`, sorted, so one assertion shows the whole outcome. */
const outcomes = (s: Spawn, id: string) => {
  const rows = rowsOf(s, id);
  // NOTE an empty list would read as "no row passed and none failed": name why the run judged nothing instead.
  if (rows.length === 0) throw new Error(`no ${id} rows (exit ${s.code}); diagnostics: ${JSON.stringify(s.summary.run_diagnostics)}\n${s.stderr}`);
  return rowsList(rows);
};
const rowsList = (rows: ReturnType<typeof rowsOf>) => rows.map((r) => `${r.applicability.viewport} ${r.status}${r.unverified_reason === undefined ? "" : ` ${r.unverified_reason}`}`).sort();
const capturesOf = (s: Spawn, stateId: string) => s.summary.captures.filter((c) => c.state_id === stateId);
const captureKeys = (s: Spawn, stateId: string) => capturesOf(s, stateId).map((c) => `${c.viewport.w}x${c.viewport.h}`).sort();
const failuresOf = (s: Spawn, stateId: string) => (s.summary.collection_failures ?? []).filter((f) => f.state_id === stateId);
const stepResets = (s: Spawn) => (s.summary.costs.page_loads as unknown as { readonly step_resets?: number }).step_resets;
const BOTH_UNREACHABLE = [`${ViewportClass.Desktop} ${RowStatus.Unverified} ${UnverifiedReason.StateUnreachable}`, `${ViewportClass.Mobile} ${RowStatus.Unverified} ${UnverifiedReason.StateUnreachable}`];
const BOTH_PASS = [`${ViewportClass.Desktop} ${RowStatus.Pass}`, `${ViewportClass.Mobile} ${RowStatus.Pass}`];

// ================================================================= the data-change step
// The stand-in page implements ADR-0094:D68's protocol. `#status` shows "old"; the phase attribute records which change landed.
// The rule checks the visible status independently. A pending change in sessionStorage is shown and
// cleared on load, which is how the reload violators show their change after reloading.
const DATA_PAGE = `<!doctype html><meta charset="utf-8"><style>body{margin:0}#status{margin:0;height:44px;width:200px}</style>
<button id="strip" onclick="delete window.__designFixture;document.body.dataset.stripped='1'">Strip</button>
<main id="surface"><p id="status" data-phase="initial">old</p></main>
<script>
const statusEl = document.getElementById("status");
const pending = sessionStorage.getItem("dv-change");
if (pending !== null) { sessionStorage.removeItem("dv-change"); statusEl.dataset.phase = pending; statusEl.textContent = pending; }
window.__designFixture = {
  applyChange: async (id) => {
    switch (id) {
      case "lands": statusEl.dataset.phase = "lands"; statusEl.textContent = "lands"; return { ok: true };
      case "reloads": sessionStorage.setItem("dv-change", "reloads"); setTimeout(() => location.reload(), 50); return { ok: true };
      case "no-row": return { ok: false, error: "update touched no row: messages/m-404" };
      case "resize-reloads":
        statusEl.dataset.phase = "resized"; statusEl.textContent = "resized";
        addEventListener("resize", () => { if (innerWidth < 360) { sessionStorage.setItem("dv-change", "resized"); location.reload(); } });
        return { ok: true };
      default: return { ok: false, error: "no change named " + id };
    }
  },
};
</script>`;
const dc = (change_id: string) => ({ kind: "data-change", change_id });
const STATUS_HERE = { subject: "status", count: 1 };
// Six states hold a step, all on one document: lands, reloads, no-row, not-held, stripped, resized.
const STEPPED_DATA_STATES = ["lands", "reloads", "no-row", "not-held", "stripped", "resized"];

describe("data-change step CLI — the page protocol, the failed step and the load identity (ADR-0094:D67 / ADR-0094:D68 / ADR-0094:D69 / ADR-0094:D29 / ADR-0092:D19)", () => {
  const all = { where: "all" };
  const run = scenario(
    "data-change",
    DATA_PAGE,
    {
      contract: `${dvlHeader("dc", "DC", "r1", `widths: ${WIDTHS.join(" ")}; fixture: page;`)}

@state default { @rule dc-default C0 { status { text: "old"; } } }

@state lands { @rule dc-lands C1 { status { text: "lands"; } } }

@state reloads { @rule dc-reloads C2 { status { text: "reloads"; } } }

@state no-row { @rule dc-no-row C3 { status { height: >= 1px; } } }

@state not-held { @rule dc-not-held C4 { status { height: >= 1px; } } }

@state stripped { @rule dc-stripped C5 { status { height: >= 1px; } } }

@state resized { width: by-width; @rule dc-resized C6 { status { text: "resized"; } } }
`,
      binding: binding(
        "dc",
        [subject("status", "#status"), subject("strip", "#strip"), subject("body", "body")],
        [
          state("default", [NAV], { subject: "status", attribute: "data-phase", equals: "initial" }),
          state("lands", [NAV, dc("lands")], { subject: "status", attribute: "data-phase", equals: "lands" }),
          // The reload violator: the change is visible only after the page reloads itself.
          state("reloads", [NAV, dc("reloads")], { subject: "status", attribute: "data-phase", equals: "reloads" }),
          // The failing steps confirm on the page as it is, so only the step's own failure can stop the capture.
          state("no-row", [NAV, dc("no-row")], STATUS_HERE),
          state("not-held", [NAV, dc("not-held")], STATUS_HERE),
          // Reached by an action that deletes the protocol, then the step runs (ADR-0094:D70).
          state("stripped", [dc("lands")], { subject: "body", attribute: "data-stripped", equals: "1" }),
          state("resized", [NAV, dc("resize-reloads")], { subject: "status", attribute: "data-phase", equals: "resized" }),
        ],
        [{ action_id: "strip", action: { kind: "click", subject: "strip" }, expected_after_state: "stripped" }],
      ),
      obligations: obligations(
        "dc",
        clause("DC:C0", { state: "default", ...all }, "the status reads old before any change"),
        clause("DC:C1", { state: "lands", ...all }, "the status reads lands once the change lands (faithful control)"),
        clause("DC:C2", { state: "reloads", ...all }, "the status reads reloads once the change lands (violating control: the page reloads to show it)"),
        clause("DC:C3", { state: "no-row", ...all }, "the status is shown after a change whose write touches no row"),
        clause("DC:C4", { state: "not-held", ...all }, "the status is shown after a change the page does not hold"),
        clause("DC:C5", { state: "stripped", ...all }, "the status is shown after a change on a page without the protocol"),
        clause("DC:C6", { state: "resized", where: "all", width: "by-width" }, "the status reads resized at every listed width (dropped-width control: the page reloads at 320)"),
      ),
    },
    [...DEFAULT_RUN, "--state", ["default", ...STEPPED_DATA_STATES].join(",")],
  );

  test("ADR-0094:D69 faithful control: a change the page applies in place passes its rule on the changed text at both layouts, with no collection failure", async () => {
    const s = await run();
    expect(outcomes(s, "DC:C0")).toEqual(BOTH_PASS);
    expect(outcomes(s, "DC:C1")).toEqual(BOTH_PASS);
    expect(failuresOf(s, "lands")).toEqual([]);
    expect(captureKeys(s, "lands")).toEqual(["1280x720", "375x812"]);
    expect(s.code).toBe(1);
  }, E2E_MS);

  test("ADR-0094:D69 violating control: a stand-in whose applyChange reloads, and shows the change after the reload, is state-unreachable at both layouts, and the detail names the reload", async () => {
    const s = await run();
    expect(outcomes(s, "DC:C2")).toEqual(BOTH_UNREACHABLE);
    const failures = failuresOf(s, "reloads");
    expect(failures.length).toBeGreaterThan(0);
    for (const f of failures) {
      expect(f.reason).toBe(UnverifiedReason.StateUnreachable);
      expect(f.detail).toMatch(/reload/i);
    }
    expect(capturesOf(s, "reloads")).toEqual([]);
  }, E2E_MS);

  test("ADR-0094:D67 / ADR-0094:D69: a write that touches no row fails at the step — state-unreachable, and the detail names the step, the change and the page's error", async () => {
    const s = await run();
    expect(outcomes(s, "DC:C3")).toEqual(BOTH_UNREACHABLE);
    const failures = failuresOf(s, "no-row");
    expect(failures.length).toBeGreaterThan(0);
    for (const f of failures) {
      expect(f.reason).toBe(UnverifiedReason.StateUnreachable);
      expect(f.detail).toContain("data-change");
      expect(f.detail).toContain("no-row");
      expect(f.detail).toContain("update touched no row: messages/m-404");
    }
  }, E2E_MS);

  test("ADR-0094:D67 / ADR-0094:D69: a change the page does not hold fails at the step — state-unreachable, naming the change", async () => {
    const s = await run();
    expect(outcomes(s, "DC:C4")).toEqual(BOTH_UNREACHABLE);
    const failures = failuresOf(s, "not-held");
    expect(failures.length).toBeGreaterThan(0);
    for (const f of failures) {
      expect(f.reason).toBe(UnverifiedReason.StateUnreachable);
      expect(f.detail).toContain("not-held");
    }
  }, E2E_MS);

  test("ADR-0094:D68 / ADR-0094:D69: a page without the protocol (its arrival action deleted window.__designFixture) fails at the step — state-unreachable, never a no-op", async () => {
    const s = await run();
    expect(outcomes(s, "DC:C5")).toEqual(BOTH_UNREACHABLE);
    const failures = failuresOf(s, "stripped");
    expect(failures.length).toBeGreaterThan(0);
    for (const f of failures) {
      expect(f.reason).toBe(UnverifiedReason.StateUnreachable);
      expect(f.detail).toContain("lands");
    }
  }, E2E_MS);

  test("ADR-0094:D29 skipped condition / ADR-0094:D67: a failed step leaves no capture and no screenshot under its state's label", async () => {
    const s = await run();
    // The guard: a run that captured nothing at all (a blocked binding) cannot pass this control vacuously.
    expect(captureKeys(s, "lands")).toEqual(["1280x720", "375x812"]);
    const files = readdirSync(s.out);
    for (const id of ["no-row", "not-held", "stripped"]) {
      expect({ id, captures: capturesOf(s, id) }).toEqual({ id, captures: [] });
      expect({ id, shots: files.filter((f) => f.startsWith(`screenshot-${id}-`)) }).toEqual({ id, shots: [] });
    }
  }, E2E_MS);

  test("ADR-0094:D29 dropped width / ADR-0094:D69: a change state captured at every listed width, whose page reloads itself only at the 320 resize, fails its mobile row; the widths before the reload are captured and its desktop row passes", async () => {
    const s = await run();
    expect(rowOf(s, "DC:C6", ViewportClass.Mobile).status).not.toBe(RowStatus.Pass);
    expect(rowOf(s, "DC:C6", ViewportClass.Desktop).status).toBe(RowStatus.Pass);
    const keys = captureKeys(s, "resized");
    expect(keys).toEqual(expect.arrayContaining(["1280x720", "767x812", "768x720", "375x812"]));
    expect(keys).not.toContain("320x812");
    const failures = failuresOf(s, "resized");
    expect(failures.map((f) => f.reason)).toContain(UnverifiedReason.StateUnreachable);
    expect(failures.some((f) => /reload/i.test(f.detail))).toBe(true);
  }, E2E_MS);

  test("ADR-0092:D17 / ADR-0092:D19: the summary counts step resets — six stepped states on one document cost five step resets, one state-matrix load and no transition reset", async () => {
    const s = await run();
    expect(stepResets(s)).toBe(STEPPED_DATA_STATES.length - 1);
    expect(s.summary.costs.page_loads.state_matrix).toBe(1);
    expect(s.summary.costs.page_loads.transition_resets).toBe(0);
  }, E2E_MS);
});

// ================================================================= the data-change step, a page error that is not a string
// NOTE test_writer (SIS-1818 review i-j57v): ADR-0094:D67 says a failed step's detail names the step, the change and
// the page's error. ADR-0094:D68's `error` has no stated type, and a page may answer an error object (the product's
// mount once answered an `Error`). The engine must keep its message rather than drop every error that is not a
// string. Violator: `reply.error` kept only when `typeof === "string"`, so the detail loses the page's reason.
const OBJECT_ERROR_PAGE = `<!doctype html><meta charset="utf-8"><style>body{margin:0}#status{margin:0;height:44px;width:200px}</style>
<main id="surface"><p id="status">old</p></main>
<script>
window.__designFixture = { applyChange: async () => ({ ok: false, error: { message: "write refused: UNIQUE constraint failed: realms.id" } }) };
</script>`;

describe("data-change step CLI — a page error answered as an object keeps its message in the failure's detail (ADR-0094:D67, i-j57v)", () => {
  const all = { where: "all" };
  const run = scenario(
    "data-change-object-error",
    OBJECT_ERROR_PAGE,
    {
      contract: `${dvlHeader("oe", "OE")}
@state refused { @rule oe-refused C1 { status { height: >= 1px; } } }
`,
      binding: binding("oe", [subject("status", "#status")], [state("default", [NAV], STATUS_HERE), state("refused", [NAV, dc("clash")], STATUS_HERE)]),
      obligations: obligations("oe", clause("OE:C1", { state: "refused", ...all }, "the status is shown after a change whose write the page refuses")),
    },
    [...DEFAULT_RUN, "--state", "default,refused"],
  );

  test("ADR-0094:D67: the step fails state-unreachable, and each failure's detail carries the page's error message and names the change", async () => {
    const s = await run();
    expect(outcomes(s, "OE:C1")).toEqual(BOTH_UNREACHABLE);
    const failures = failuresOf(s, "refused");
    expect(failures.length).toBeGreaterThan(0);
    for (const f of failures) {
      expect(f.reason).toBe(UnverifiedReason.StateUnreachable);
      expect(f.detail).toContain("clash");
      expect(f.detail).toContain("UNIQUE constraint failed: realms.id");
    }
  }, E2E_MS);
});

// ================================================================= the scroll step
// `#scroller` scrolls (200px tall, 1000px content; a marker sits 300px down the content). `#still` does not scroll
// (overflow visible). `#narrow` scrolls at 1280 (500px content in 200px) and fits at 375 (150px content), so a
// 200px move reached at 1280 cannot be held at 375. The content is striped so a scrolled shot differs in pixels.
const SCROLL_PAGE = `<!doctype html><meta charset="utf-8"><style>
body{margin:0}
#scroller{height:200px;width:300px;overflow:auto}
#scroller .content{height:1000px;position:relative;background:repeating-linear-gradient(#d00 0 40px,#00d 40px 80px)}
#mark{position:absolute;top:300px;left:0;height:20px;width:20px;background:#fff}
#still{height:100px;width:300px;overflow:visible}
#narrow{height:200px;width:300px;overflow:auto}
#narrow .content{height:500px;background:repeating-linear-gradient(#0a0 0 40px,#aa0 40px 80px)}
@media (max-width:767px){#narrow .content{height:150px}}
</style><main id="surface"><div id="scroller"><div class="content"><div id="mark"></div></div></div><div id="still"><p>still</p></div><div id="narrow"><div class="content"></div></div></main>`;
const scroll = (subjectId: string, dy: number) => ({ kind: "scroll", subject: subjectId, dy });
const STEPPED_SCROLL_STATES = ["scrolled", "stuck", "clamped", "narrow"];

describe("scroll step CLI — the move, the refused subjects and the hold at every capture (ADR-0094:D71 / ADR-0094:D72 / ADR-0094:D29)", () => {
  const all = { where: "all" };
  const run = scenario(
    "scroll",
    SCROLL_PAGE,
    {
      contract: `${dvlHeader("sc", "SC")}
@state default { @rule sc-default C0 { scroller { height: >= 1px; } } }

@state scrolled { @rule sc-moved C1 { mark { align-top: scroller ± 0.5px; } } }

@state stuck { @rule sc-stuck C2 { still { height: >= 1px; } } }

@state clamped { @rule sc-clamped C3 { scroller { height: >= 1px; } } }

@state narrow { @rule sc-narrow C4 { narrow { height: >= 1px; } } }
`,
      binding: binding(
        "sc",
        [subject("scroller", "#scroller"), subject("mark", "#mark"), subject("still", "#still"), subject("narrow", "#narrow")],
        [
          state("default", [NAV], { subject: "scroller", count: 1 }),
          state("scrolled", [NAV, scroll("scroller", 300)], { subject: "mark", count: 1 }),
          state("stuck", [NAV, scroll("still", 50)], { subject: "still", count: 1 }),
          state("clamped", [NAV, scroll("scroller", 5000)], { subject: "scroller", count: 1 }),
          state("narrow", [NAV, scroll("narrow", 200)], { subject: "narrow", count: 1 }),
        ],
      ),
      obligations: obligations(
        "sc",
        clause("SC:C0", { state: "default", ...all }, "the scroller is shown, unscrolled"),
        clause("SC:C1", { state: "scrolled", ...all }, "after a 300px move the marker 300px down sits at the scroller's top (faithful control)"),
        clause("SC:C2", { state: "stuck", ...all }, "the block is shown after a move on a block that cannot scroll"),
        clause("SC:C3", { state: "clamped", ...all }, "the scroller is shown after a move past its end (skipped-condition control)"),
        clause("SC:C4", { state: "narrow", ...all }, "the container is shown after a 200px move (dropped-width control: 375 cannot hold it)"),
      ),
    },
    [...DEFAULT_RUN, "--state", ["default", ...STEPPED_SCROLL_STATES].join(",")],
  );

  test("ADR-0094:D72 faithful control: a step that moves its subject by the declared amount passes at both layouts — the held offset puts the marker at the scroller's top in each capture", async () => {
    const s = await run();
    expect(outcomes(s, "SC:C0")).toEqual(BOTH_PASS);
    expect(outcomes(s, "SC:C1")).toEqual(BOTH_PASS);
    expect(failuresOf(s, "scrolled")).toEqual([]);
    expect(captureKeys(s, "scrolled")).toEqual(["1280x720", "375x812"]);
    expect(s.code).toBe(1);
  }, E2E_MS);

  test("ADR-0094:D71 / ADR-0094:D72: a step on a subject that cannot scroll fails — state-unreachable at both layouts, naming the subject, with no capture", async () => {
    const s = await run();
    expect(outcomes(s, "SC:C2")).toEqual(BOTH_UNREACHABLE);
    const failures = failuresOf(s, "stuck");
    expect(failures.length).toBeGreaterThan(0);
    for (const f of failures) {
      expect(f.reason).toBe(UnverifiedReason.StateUnreachable);
      expect(f.detail).toContain("still");
    }
    expect(capturesOf(s, "stuck")).toEqual([]);
  }, E2E_MS);

  test("ADR-0094:D29 skipped condition / ADR-0094:D71 / ADR-0094:D72: a move past the end (clamped) fails — state-unreachable at both layouts, never captured at the clamped offset", async () => {
    const s = await run();
    expect(outcomes(s, "SC:C3")).toEqual(BOTH_UNREACHABLE);
    expect(failuresOf(s, "clamped").map((f) => f.reason)).toContain(UnverifiedReason.StateUnreachable);
    expect(capturesOf(s, "clamped")).toEqual([]);
  }, E2E_MS);

  test("ADR-0094:D29 dropped width / ADR-0094:D72: a narrower capture that cannot hold the offset fails at that width only — the 1280 capture passes, the 375 one is state-unreachable and not taken at another offset", async () => {
    const s = await run();
    expect(outcomes(s, "SC:C4")).toEqual([`${ViewportClass.Desktop} ${RowStatus.Pass}`, `${ViewportClass.Mobile} ${RowStatus.Unverified} ${UnverifiedReason.StateUnreachable}`]);
    expect(captureKeys(s, "narrow")).toEqual(["1280x720"]);
    expect(failuresOf(s, "narrow").map((f) => f.reason)).toEqual([UnverifiedReason.StateUnreachable]);
  }, E2E_MS);

  test("ADR-0094:D72: the scrolled state's screenshot differs from the unscrolled state's at each width — the shot re-applies the scroll after the origin reset", async () => {
    const s = await run();
    for (const w of [375, 1280]) {
      const shot = (id: string) => {
        const c = capturesOf(s, id).find((x) => x.viewport.w === w);
        if (c === undefined) throw new Error(`no ${id} capture at ${w}: ${JSON.stringify(s.summary.captures.map((x) => [x.state_id, x.viewport.w]))}`);
        expect(sha256File(join(s.out, c.screenshot))).toBe(c.screenshot_sha256);
        return c.screenshot_sha256;
      };
      expect({ w, differs: shot("scrolled") !== shot("default") }).toEqual({ w, differs: true });
    }
  }, E2E_MS);

  test("ADR-0092:D19: four stepped states on one document cost three step resets", async () => {
    const s = await run();
    expect(stepResets(s)).toBe(STEPPED_SCROLL_STATES.length - 1);
    expect(s.summary.costs.page_loads.state_matrix).toBe(1);
  }, E2E_MS);
});

// ================================================================= the scroll step, subject by a Playwright locator
// NOTE test_writer (SIS-1818 review i-9dzc): a binding subject's locator is a Playwright locator string (binding.md),
// and ADR-0094:D71 says only that the subject is one element that can scroll. `:has-text()` is a Playwright-only
// selector: `document.querySelectorAll` throws on it, while `page.locator` resolves it to exactly `#scroller`. The
// scroll and its hold must resolve the subject as the rest of the engine does. Violator: the step and the hold resolve
// the locator with the DOM's own selector engine, so a valid single subject reads as state-unreachable.
const LOCATOR_SCROLL_PAGE = `<!doctype html><meta charset="utf-8"><style>
body{margin:0}
#scroller{height:200px;width:300px;overflow:auto}
#scroller .content{height:1000px;position:relative;background:repeating-linear-gradient(#d00 0 40px,#00d 40px 80px)}
#mark{position:absolute;top:300px;left:0;height:20px;width:20px;background:#fff}
</style><main id="surface"><div id="scroller"><div class="content"><span>scroll here</span><div id="mark"></div></div></div></main>`;

describe("scroll step CLI — a subject written as a Playwright-only locator scrolls and is held (ADR-0094:D71 / ADR-0094:D72, i-9dzc)", () => {
  const all = { where: "all" };
  const run = scenario(
    "scroll-locator",
    LOCATOR_SCROLL_PAGE,
    {
      contract: `${dvlHeader("sl", "SL")}
@state scrolled { @rule sl-moved C1 { mark { align-top: scroller ± 0.5px; } } }
`,
      binding: binding(
        "sl",
        [subject("scroller", 'div#scroller:has-text("scroll here")'), subject("mark", "#mark")],
        [state("default", [NAV], { subject: "scroller", count: 1 }), state("scrolled", [NAV, scroll("scroller", 300)], { subject: "mark", count: 1 })],
      ),
      obligations: obligations("sl", clause("SL:C1", { state: "scrolled", ...all }, "after a 300px move of the :has-text subject the marker sits at the scroller's top")),
    },
    [...DEFAULT_RUN, "--state", "default,scrolled"],
  );

  test("ADR-0094:D71 / ADR-0094:D72: a scroll whose subject is a `:has-text()` locator moves it and holds at both layouts — no state-unreachable failure", async () => {
    const s = await run();
    expect(failuresOf(s, "scrolled")).toEqual([]);
    expect(captureKeys(s, "scrolled")).toEqual(["1280x720", "375x812"]);
    expect(outcomes(s, "SL:C1")).toEqual(BOTH_PASS);
  }, E2E_MS);
});

// ================================================================= same as <state>
// `opened` (the button clicked: body.opened) against `default`. Each part sits at its own absolute position so one
// part's change cannot move another. `#same` never changes; `#moved` grows; `#text` changes its text; `#late` grows
// only between 360 and 400px wide (only at 375, the second listed width); `#shown` stops showing (visibility).
const SAME_PAGE = `<!doctype html><meta charset="utf-8"><style>
body{margin:0}
.box{position:absolute;left:0;width:120px;height:44px}
#same{top:60px}#moved{top:120px}#text{top:200px}#late{top:280px}#shown{top:360px}
body.opened #moved{height:60px}
@media (min-width:360px) and (max-width:400px){body.opened #late{height:60px}}
body.opened #shown{visibility:hidden}
</style><button id="open" onclick="document.body.className='opened';document.getElementById('text').textContent='after'">Open</button>
<main id="surface"><div id="same" class="box">same</div><div id="moved" class="box">moved</div><div id="text" class="box">before</div><div id="late" class="box">late</div><div id="shown" class="box">shown</div></main>`;
function sameAs(id: string, cite: string, subject: string, state: string | string[], other: string, byWidth = false) {
  return `@state ${Array.isArray(state) ? state.join(", ") : state} {${byWidth ? "\n  width: by-width;" : ""}
  @rule ${id} ${cite} { @same-as ${subject} { state: ${other}; } }
}`;
}

describe("same-as CLI — boxes and collapsed text against the other state's capture at the same width, and the load refusals (ADR-0094:D73 / ADR-0094:D74 / ADR-0094:D29)", () => {
  const wide = { where: "all", width: "by-width" };
  const layout = { where: "all" };
  const run = scenario(
    "same-as",
    SAME_PAGE,
    {
      contract: [
        dvlHeader("sa", "STEPS", "r1", `widths: ${WIDTHS.join(" ")}; fixture: page;`),
        sameAs("sa-same", "SA:C1", "same", "opened", "default", true),
        sameAs("sa-moved", "SA:C2", "moved", "opened", "default"),
        sameAs("sa-text", "SA:C3", "text", "opened", "default"),
        sameAs("sa-late", "SA:C4", "late", "opened", "default", true),
        sameAs("sa-shown", "SA:C5", "shown", "opened", "default"),
        sameAs("sa-self", "SA:C6", "same", "default", "default"),
        sameAs("sa-list", "SA:C7", "same", ["default", "opened"], "opened"),
        sameAs("sa-ghost", "SA:C8", "same", "opened", "ghost"),
      ].join("\n\n"),
      binding: binding(
        "sa",
        [subject("same", "#same"), subject("moved", "#moved"), subject("text", "#text"), subject("late", "#late"), subject("shown", "#shown"), subject("open", "#open"), subject("body", "body")],
        [state("default", [NAV], { subject: "same", count: 1 }), state("opened", [], { subject: "body", attribute: "class", equals: "opened" })],
        [{ action_id: "open", action: { kind: "click", subject: "open" }, expected_after_state: "opened" }],
      ),
      obligations: obligations(
        "sa",
        clause("SA:C1", { state: "opened", ...wide }, "the untouched part is the same as in default at every width (faithful control)"),
        clause("SA:C2", { state: "opened", ...layout }, "the grown part is the same as in default (violating control: its box differs)"),
        clause("SA:C3", { state: "opened", ...layout }, "the relabeled part is the same as in default (violating control: its text differs)"),
        clause("SA:C4", { state: "opened", ...wide }, "the part is the same as in default at every width (dropped-width control: it differs only at 375)"),
        clause("SA:C5", { state: "opened", ...layout }, "the part is the same as in default (skipped-condition control: it shows in default only)"),
        clause("SA:C6", { state: "default", ...layout }, "default is the same as default (refused: a comparison with itself)"),
        clause("SA:C7", { state: "default", ...layout }, "default and opened are the same as opened (refused: the state list holds the other state)"),
        clause("SA:C8", { state: "opened", ...layout }, "opened is the same as ghost (refused: the binding declares no ghost)"),
      ),
    },
    [...DEFAULT_RUN, "--state", "default,opened"],
  );
  const CONTRACT_INVALID = (s: Spawn, id: string) => rowsOf(s, id).map((r) => `${r.status} ${r.unverified_reason ?? ""}`);

  test("ADR-0094:D74 faithful control: matching captures pass at every listed width of both layouts — the other state is captured at every width the rule needs", async () => {
    const s = await run();
    expect(outcomes(s, "SA:C1")).toEqual(BOTH_PASS);
    expect(captureKeys(s, "default")).toEqual(["1280x720", "320x812", "375x812", "767x812", "768x720"]);
    expect(captureKeys(s, "opened")).toEqual(["1280x720", "320x812", "375x812", "767x812", "768x720"]);
    expect(s.code).toBe(1);
  }, E2E_MS);

  test("ADR-0094:D73 / ADR-0094:D74 violating control: a box that differs fails at both layouts, and the observation names the field", async () => {
    const s = await run();
    expect(outcomes(s, "SA:C2")).toEqual([`${ViewportClass.Desktop} ${RowStatus.Fail}`, `${ViewportClass.Mobile} ${RowStatus.Fail}`]);
    expect(JSON.stringify(rowOf(s, "SA:C2", ViewportClass.Mobile).evidence.observed)).toContain("height");
  }, E2E_MS);

  test("ADR-0094:D73 / ADR-0094:D74: a text that differs fails at both layouts, and the observation carries the differing text", async () => {
    const s = await run();
    expect(outcomes(s, "SA:C3")).toEqual([`${ViewportClass.Desktop} ${RowStatus.Fail}`, `${ViewportClass.Mobile} ${RowStatus.Fail}`]);
    expect(JSON.stringify(rowOf(s, "SA:C3", ViewportClass.Mobile).evidence.observed)).toContain("after");
  }, E2E_MS);

  test("ADR-0094:D29 dropped width / ADR-0094:D74: a difference only at the second listed width (375) fails the mobile row; the desktop row, where nothing differs, passes", async () => {
    const s = await run();
    expect(outcomes(s, "SA:C4")).toEqual([`${ViewportClass.Desktop} ${RowStatus.Pass}`, `${ViewportClass.Mobile} ${RowStatus.Fail}`]);
  }, E2E_MS);

  test("ADR-0094:D29 skipped condition / ADR-0094:D73 / ADR-0094:D74: a part that shows in one capture only fails, never skipped", async () => {
    const s = await run();
    expect(outcomes(s, "SA:C5")).toEqual([`${ViewportClass.Desktop} ${RowStatus.Fail}`, `${ViewportClass.Mobile} ${RowStatus.Fail}`]);
  }, E2E_MS);

  test("ADR-0094:D74: a same-as rule comparing a state with itself is refused at load — its clause's rows are unverified: contract-invalid, and the other rules are still judged", async () => {
    const s = await run();
    const self = CONTRACT_INVALID(s, "SA:C6");
    expect(self.length).toBeGreaterThan(0);
    for (const r of self) expect(r).toBe(`${RowStatus.Unverified} ${UnverifiedReason.ContractInvalid}`);
    const list = CONTRACT_INVALID(s, "SA:C7");
    expect(list.length).toBeGreaterThan(0);
    for (const r of list) expect(r).toBe(`${RowStatus.Unverified} ${UnverifiedReason.ContractInvalid}`);
    expect(outcomes(s, "SA:C1")).toEqual(BOTH_PASS);
  }, E2E_MS);

  test("ADR-0094:D74: a same-as rule whose other state the binding does not declare is refused the same way", async () => {
    const s = await run();
    const ghost = CONTRACT_INVALID(s, "SA:C8");
    expect(ghost.length).toBeGreaterThan(0);
    for (const r of ghost) expect(r).toBe(`${RowStatus.Unverified} ${UnverifiedReason.ContractInvalid}`);
  }, E2E_MS);

  test("ADR-0092:D19: a contract with no steps costs no step reset", async () => {
    expect(stepResets((await run()))).toBe(0);
  }, E2E_MS);
});
