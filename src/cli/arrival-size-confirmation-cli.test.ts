import { withBinding } from "../core/test-binding";
// proves ADR-0094:D101 (a capture taken at a viewport or text size other than the one its state was reached at is
//        judged only on a page that still holds the state's confirmation: checked against the snapshot collected for
//        that capture; when it fails, wait for it within the run's timeout and collect the snapshot and capture once
//        more; when it still fails, the cell is `state-unreachable`, naming the state, the size and the confirmation;
//        a capture at the arrival size is unchanged) · plan-0652 U14 (mayor ruling on polecat-issue-1, option A)
// The mechanism under test is the one race-evidence-0652.md observed on DSB-9200's `broken` state: the state is
// reached and confirmed at the widest viewport (1280), the resize to 375 crosses the product's layout breakpoint,
// the product remounts the element the confirmation names, and that element returns only after a delay longer than
// the engine's readiness settle (the snapshot is otherwise collected about 500 ms after the resize).
//
// ONE page shape, served once per scenario with its mode baked in (the markup is byte-identical across modes, so the
// screenshots of a returned page and a stable page are comparable):
//   - `.marker` is the confirmed subject (the state's confirmation is `{ subject: "marker", count: 1 }`).
//   - `.steady` never moves. A rule over it is the "is any row judged on an unconfirmed page?" probe.
//   - A media query in `rem` (`max-width: 70rem`) is the product's breakpoint: at 16px it is 1120px, so 1280 is the
//     wide layout and 375 the narrow one; at a 20px text size it is 1400px, so 1280@20 is narrow too. The page's own
//     sentinel poll (see the page's NOTE) removes `.marker` on entering the narrow layout and, in `returns` mode, re-adds it after
//     REMOUNT_DELAY_MS (a page-side timer; the Node test uses no timer).
//   - mode `returns`: the marker comes back after the delay (control 1).
//   - mode `never`:   the marker never comes back (control 2).
//   - mode `stable`:  the breakpoint touches nothing (controls 3 and 4).
//
// Plausible violators the assertions reject:
//   (a) today's engine — reuses the arrival confirmation: control 1's marker row reads `unverified: subject-missing`,
//       and control 2's steady row is judged `pass` on a page that does not hold the state.
//   (b) re-awaiting the confirmation right after the resize, before collecting (the eliminated option B): the old
//       subject may linger a moment, so the wait passes at once and the snapshot still misses the remount. Here the
//       removal runs on the resize event, so (b) would actually observe the absence — this fixture
//       does not distinguish (b) from (a) on its own; the 15 ms linger is QA's to witness on the real product (D27).
//   (c) re-collecting the snapshot but keeping the first screenshot: the returned page's mobile screenshot then
//       lacks the marker and its bytes differ from the stable page's.
//   (d) re-checking every capture, the arrival included, or re-collecting when the confirmation holds: the stable
//       run's captures and page loads move.
//   (e) marking the whole state unreachable (the arrival capture too): control 2's desktop rows stop passing.
//   (f) waiting without bound: the never run exceeds the spawn deadline.
//
// NOTE test_writer (SIS-1819 U14): how the failed cell is reported is read from today's wire shapes — the rows of the
// failed cell read `unverified` with reason `state-unreachable`, and `collection_failures` carries one entry per
// (state, text size) with a free-text `detail`. The summary's failure entry has no viewport field, so "naming the size"
// is asserted on `detail` (it must contain the width, `375`, or the text size, `20`). No row at the failed size may be
// judged pass or fail.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bounded, CLI_SPAWN_DEADLINE_MS } from "../browser/test-deadlines";
import { UnverifiedReason, ViewportClass } from "../core/enums";
import { RowStatus } from "../core/schema/ledger-row-schema";
import type { RunSummary } from "../core/schema/run-summary-schema";
import { profileV1 } from "../core/test-support";
import { screenshotName } from "./collect-page";
import { cli, closeCliBrowser, dvlHeader } from "./test-cli";

const SUMMARY = "design-verify.json";
const E2E_MS = 200_000;
const tmp = () => mkdtempSync(join(tmpdir(), "dv-arrival-"));
afterAll(bounded(closeCliBrowser));


// ---------------------------------------------------------------- the page
// NOTE: 2000 ms, not the ~900 ms the ticket suggests, so a capture slowed by a concurrent browser suite (the base
// branch's 1240 ms captures in race-evidence-0652.md) still collects before the marker returns. It stays well inside
// the state's readiness timeout (8000 ms), the only run-level bound the binding declares.
const REMOUNT_DELAY_MS = 2000;
enum Mode {
  Returns = "returns",
  Never = "never",
  Stable = "stable",
}
const page = (mode: Mode) => `<!doctype html><meta charset="utf-8"><style>
body{margin:0;font:14px/16px sans-serif}
#surface{padding:8px}
.steady,.marker{display:block;height:60px;width:120px;background:#cccccc}
.steady{margin:0 0 8px 0}
#slot{height:60px}
#probe{height:0;width:1px}
@media (max-width: 70rem){#probe{width:2px}}
</style><div id="probe"></div><main id="surface"><div class="steady">steady</div><div id="slot"><div class="marker">marker</div></div></main>
<script>
(() => {
  const mode = ${JSON.stringify(mode)};
  // NOTE: a MediaQueryList \`change\` event does not fire when only the browser's default font size changes (observed:
  // the 1280@20 capture kept the marker), so the page polls a CSS-driven sentinel each frame instead. The sentinel's
  // width is what the stylesheet's own media query says, at any viewport and any text size.
  const probe = document.getElementById("probe");
  const isNarrow = () => probe.getBoundingClientRect().width > 1.5;
  let wasNarrow = isNarrow();
  const onEnterNarrow = () => {
    if (mode === "stable") return;
    const slot = document.getElementById("slot");
    const old = slot.querySelector(".marker");
    if (old !== null) old.remove();
    if (mode !== "returns") return;
    setTimeout(() => {
      if (slot.querySelector(".marker") !== null) return;
      const m = document.createElement("div");
      m.className = "marker";
      m.textContent = "marker";
      slot.appendChild(m);
    }, ${REMOUNT_DELAY_MS});
  };
  const check = () => {
    const now = isNarrow();
    if (now && !wasNarrow) onEnterNarrow();
    wasNarrow = now;
  };
  const tick = () => {
    check();
    requestAnimationFrame(tick);
  };
  window.addEventListener("resize", check);
  requestAnimationFrame(tick);
})();
</script>`;

// ---------------------------------------------------------------- inputs
type Raw = Record<string, unknown>;
const CONSUMER = "arrival";
const STATE = "remount";
const one = { kind: "one" };
const READINESS = { policy_id: "fonts-raf2-stable:v1", timeout_ms: 8000 };
const MARKER_ID = "A:marker";
const STEADY_ID = "A:steady";
const header = dvlHeader("arrival", "A");
/** Each element is 60px high in every capture selected for its check. */
const tall = (id: string, semantic: string, scope = 'where: all;') => `
@state ${STATE} {
  ${scope}
  @rule ${id} ${id} { ${semantic} { height: >= 44px; } }
}
`;
const clause = (id: string, app: Raw, meaning: string): Raw => ({ source_obligation_id: id, source_revision: "r1", complete_meaning: meaning, applicability: { surface: "arrival", consumer: CONSUMER, state: STATE, ...app }, verifier_kinds: ["measure"] });
const binding: Raw = {
  schema_version: "1",
  binding_id: "arrival-binding",
  contract_id: "arrival",
  consumer_id: CONSUMER,
  subjects: [
    { semantic_id: "marker", locator: ".marker", expected_cardinality: one },
    { semantic_id: "steady", locator: ".steady", expected_cardinality: one },
  ],
  states: [{ state_id: STATE, setup: [{ kind: "navigate", fixture_id: "page" }], readiness: READINESS, confirmation: { subject: "marker", count: 1 } }],
  actions: [],
  native_control_inventory: { scope_locator: "#surface" },
  observed_assets: [],
  fault_triggers: [],
};

/** Viewport scenario: arrival at 1280 (the widest), non-arrival capture at 375; text size 16 only. */
const WIDTH_APP: Raw = { where: "all" };
const widthInputs = {
  contract: header + tall(MARKER_ID, "marker") + tall(STEADY_ID, "steady"),
  obligations: { schema_version: "1", ledger_ref: "arrival", obligations: [clause(MARKER_ID, WIDTH_APP, "the confirmed marker is at least 44px tall"), clause(STEADY_ID, WIDTH_APP, "the steady element is at least 44px tall")] },
};
const WIDTH_RUN = ["--viewport", "1280x720,375x812", "--state", STATE];

/** Text-size scenario: one width (1280), arrival at 16, non-arrival capture at 20 (where 70rem = 1400 > 1280). */
const SIZE_APP: Raw = { where: "desktop", text_size: "by-size" };
const bySize = 'where: desktop;\n  text-size: by-size;';
const sizeInputs = {
  contract: dvlHeader("arrival", "A", "r1", "text-sizes: 16 20;") + tall(MARKER_ID, "marker", bySize) + tall(STEADY_ID, "steady", bySize),
  obligations: { schema_version: "1", ledger_ref: "arrival", obligations: [clause(MARKER_ID, SIZE_APP, "at every listed text size the confirmed marker is at least 44px tall"), clause(STEADY_ID, SIZE_APP, "at every listed text size the steady element is at least 44px tall")] },
};
const SIZE_RUN = ["--viewport", "1280x720", "--state", STATE];

// ---------------------------------------------------------------- the runs (one per scenario, memoized)
type Spawn = { readonly code: number | null; readonly stderr: string; readonly out: string; readonly wall_ms: number; readonly summary: RunSummary };
function scenario(name: string, mode: Mode, inputs: { readonly contract: string; readonly obligations: Raw }, args: readonly string[], fixture = { html: page(mode), binding }): () => Promise<Spawn> {
  let result: Spawn | undefined;
  return async () => {
    if (result !== undefined) return result;
    const dir = tmp();
    const file = (n: string) => join(dir, `${name}-${n}.${n === "contract" ? "dvl" : "json"}`);
    writeFileSync(file("contract"), withBinding(inputs.contract, fixture.binding));
    writeFileSync(file("obligations"), JSON.stringify(inputs.obligations));
    writeFileSync(file("profile"), JSON.stringify(profileV1()));
    const html = fixture.html;
    const server = Bun.serve({ port: 0, fetch: () => new Response(html, { headers: { "content-type": "text/html" } }) });
    try {
      const out = tmp();
      const started = Date.now();
      const r = await cli(["run", "--contract", file("contract"), "--profile", file("profile"), "--obligations", file("obligations"), "--url", `http://127.0.0.1:${server.port}/`, "--out", out, ...args]);
      const wall_ms = Date.now() - started;
      let summary: RunSummary;
      try {
        summary = JSON.parse(readFileSync(join(out, SUMMARY), "utf8")) as RunSummary;
      } catch {
        throw new Error(`${name}: no summary (exit ${r.code}): ${r.stderr.slice(0, 3000)}`);
      }
      result = { code: r.code, stderr: r.stderr, out, wall_ms, summary };
      return result;
    } finally {
      server.stop(true);
    }
  };
}
const rowOf = (s: Spawn, id: string, viewport: ViewportClass) => {
  const row = s.summary.rows.find((r) => r.contract.source_obligation_id === id && r.applicability.viewport === viewport);
  if (row === undefined) throw new Error(`no ${id} row at ${viewport}; rows: ${JSON.stringify(s.summary.rows.map((r) => [r.contract.source_obligation_id, r.applicability.viewport, r.status, r.unverified_reason]))}\n${s.stderr.slice(0, 2000)}`);
  return row;
};
const verdict = (s: Spawn, id: string, viewport: ViewportClass) => {
  const r = rowOf(s, id, viewport);
  return { id, viewport, status: r.status, reason: r.unverified_reason };
};
const sizeOf = (c: RunSummary["captures"][number]) => c.text_size_px ?? 16;
const captureKeys = (s: Spawn) => s.summary.captures.map((c) => `${c.state_id}|${c.viewport.w}@${sizeOf(c)}`).sort();
const failures = (s: Spawn) => s.summary.collection_failures ?? [];
const mobileCapture = (s: Spawn) => s.summary.captures.find((c) => c.state_id === STATE && c.viewport.w === 375);
const desktopCapture = (s: Spawn) => s.summary.captures.find((c) => c.state_id === STATE && c.viewport.w === 1280 && sizeOf(c) === 16);

const returnsRun = scenario("returns", Mode.Returns, widthInputs, WIDTH_RUN);
const neverRun = scenario("never", Mode.Never, widthInputs, WIDTH_RUN);
const stableRun = scenario("stable", Mode.Stable, widthInputs, WIDTH_RUN);
const sizeReturnsRun = scenario("size-returns", Mode.Returns, sizeInputs, SIZE_RUN);
const sizeNeverRun = scenario("size-never", Mode.Never, sizeInputs, SIZE_RUN);

test("settled confirmation rejects the arrival capture when the state disappears during acknowledgement", async () => {
  const html = page(Mode.Stable) + `<script>
    window.__caliperReady = ({ phase, generation }) => {
      if (phase === "capture") document.querySelector(".marker")?.remove();
      return generation;
    };
  </script>`;
  const s = await scenario("arrival-lost", Mode.Stable, widthInputs, [...SIZE_RUN, "--timeout-ms", "1500"], { html, binding })();
  expect(verdict(s, STEADY_ID, ViewportClass.Desktop)).toMatchObject({
    status: RowStatus.Unverified, reason: UnverifiedReason.StateUnreachable,
  });
  expect(failures(s)[0]?.detail).toContain("marker");
  expect(s.summary.captures).toHaveLength(0);
}, E2E_MS);

// ================================================================= control 1: the subject returns after the remount
describe("arrival-size confirmation CLI — a resize remounts the confirmed subject, which returns after a delay: the second collection stands (ADR-0094:D101)", () => {
  test("ADR-0094:D101: the 375 capture is judged on the re-collected snapshot — the rule over the confirmed subject passes, never `unverified: subject-missing`", async () => {
    const s = await returnsRun();
    expect(verdict(s, MARKER_ID, ViewportClass.Mobile)).toEqual({ id: MARKER_ID, viewport: ViewportClass.Mobile, status: RowStatus.Pass, reason: undefined });
    expect(verdict(s, STEADY_ID, ViewportClass.Mobile)).toEqual({ id: STEADY_ID, viewport: ViewportClass.Mobile, status: RowStatus.Pass, reason: undefined });
  }, E2E_MS);

  test("ADR-0094:D101: the run exits 0 with no collection failure — the cell was confirmed on its second collection, not reported unreachable", async () => {
    const s = await returnsRun();
    expect({ code: s.code, failures: failures(s) }).toEqual({ code: 0, failures: [] });
  }, E2E_MS);

  test("ADR-0094:D101: the second collection replaces the first — still one capture record per cell, one page load", async () => {
    const s = await returnsRun();
    expect(captureKeys(s)).toEqual([`${STATE}|1280@16`, `${STATE}|375@16`]);
    expect(s.summary.costs.page_loads).toEqual({ state_matrix: 1, transition_resets: 0, step_resets: 0 });
  }, E2E_MS);

  test("ADR-0094:D101 (plan-0652 U14 pitfall): the stored 375 screenshot is the one collected with the judged snapshot — its bytes equal the stable page's 375 screenshot, whose marker never left", async () => {
    const r = await returnsRun();
    const st = await stableRun();
    // precondition: the comparison is meaningful — the arrival screenshots of the two runs are byte-identical.
    expect(desktopCapture(r)?.screenshot_sha256).toBe(desktopCapture(st)!.screenshot_sha256);
    expect(mobileCapture(r)?.screenshot_sha256).toBe(mobileCapture(st)!.screenshot_sha256);
  }, E2E_MS);
});

// ================================================================= control 2: the subject never returns
describe("arrival-size confirmation CLI — a resize removes the confirmed subject for good: the cell is state-unreachable, never a judged row (ADR-0094:D101)", () => {
  test("ADR-0094:D101: no row of the 375 capture is judged pass or fail — both read `unverified: state-unreachable`, the steady element's included", async () => {
    const s = await neverRun();
    expect([verdict(s, STEADY_ID, ViewportClass.Mobile), verdict(s, MARKER_ID, ViewportClass.Mobile)]).toEqual([
      { id: STEADY_ID, viewport: ViewportClass.Mobile, status: RowStatus.Unverified, reason: UnverifiedReason.StateUnreachable },
      { id: MARKER_ID, viewport: ViewportClass.Mobile, status: RowStatus.Unverified, reason: UnverifiedReason.StateUnreachable },
    ]);
  }, E2E_MS);

  test("ADR-0094:D101: the collection failure names the state, the size (375) and the confirmation that failed (the `marker` subject)", async () => {
    const s = await neverRun();
    const f = failures(s).filter((x) => x.state_id === STATE);
    expect(f.map((x) => x.reason)).toEqual([UnverifiedReason.StateUnreachable]);
    const detail = f[0]!.detail;
    expect({ state: detail.includes(STATE), size: /\b375\b/.test(detail), confirmation: detail.includes("marker") }).toEqual({ state: true, size: true, confirmation: true });
  }, E2E_MS);

  // ADR-0094:D123 — the re-check follows the resize, not the size, so the size the state was confirmed at may be the
  // cell's own. The detail names that size and says the page was resized since; it never claims the cell is off arrival.
  test("ADR-0094:D123: the failure detail names the size the state was confirmed at (1280) and says the page was resized since", async () => {
    const detail = failures((await neverRun())).find((f) => f.state_id === STATE)?.detail ?? "";
    expect({ confirmed_at: /confirmed at width 1280\b/.test(detail), resized: /resized since/.test(detail), at_arrival: /at arrival/.test(detail) }).toEqual({ confirmed_at: true, resized: true, at_arrival: false });
  }, E2E_MS);

  test("ADR-0094:D101: the capture at the arrival size is unchanged — both desktop rows still pass", async () => {
    const s = await neverRun();
    expect([verdict(s, MARKER_ID, ViewportClass.Desktop).status, verdict(s, STEADY_ID, ViewportClass.Desktop).status]).toEqual([RowStatus.Pass, RowStatus.Pass]);
  }, E2E_MS);

  test("ADR-0094:D101: the wait is bounded by the run's timeout — the run finishes with a summary, never killed at the spawn deadline", async () => {
    const s = await neverRun();
    expect(s.code).not.toBeNull();
    expect(s.wall_ms).toBeLessThan(CLI_SPAWN_DEADLINE_MS - 10_000);
  }, E2E_MS);
});

// ================================================================= controls 3 and 4: nothing moves
describe("arrival-size confirmation CLI — negative controls: the arrival capture and a held confirmation are unchanged (ADR-0094:D101)", () => {
  test("ADR-0094:D101: the stable page passes every row at both sizes and exits 0 with no collection failure", async () => {
    const s = await stableRun();
    expect({ code: s.code, failures: failures(s) }).toEqual({ code: 0, failures: [] });
    for (const id of [MARKER_ID, STEADY_ID]) for (const v of [ViewportClass.Desktop, ViewportClass.Mobile]) expect(verdict(s, id, v)).toEqual({ id, viewport: v, status: RowStatus.Pass, reason: undefined });
  }, E2E_MS);

  test("ADR-0094:D101: a held confirmation is not re-collected — one capture record per cell and one page load, as before", async () => {
    const s = await stableRun();
    expect(captureKeys(s)).toEqual([`${STATE}|1280@16`, `${STATE}|375@16`]);
    expect(s.summary.costs.captures).toBe(2);
    expect(s.summary.costs.page_loads).toEqual({ state_matrix: 1, transition_resets: 0, step_resets: 0 });
  }, E2E_MS);

  test("ADR-0094:D101: a held confirmation adds no wait — the stable 375 capture finishes in less time than the page's remount delay", async () => {
    const s = await stableRun();
    expect(mobileCapture(s)!.wall_ms).toBeLessThan(REMOUNT_DELAY_MS);
  }, E2E_MS);

  test("ADR-0094:D101: the arrival capture of the returning page is unchanged — its desktop rows pass, and it took no longer than the stable page's own remount-free bound", async () => {
    const s = await returnsRun();
    expect([verdict(s, MARKER_ID, ViewportClass.Desktop).status, verdict(s, STEADY_ID, ViewportClass.Desktop).status]).toEqual([RowStatus.Pass, RowStatus.Pass]);
    expect(desktopCapture(s)!.wall_ms).toBeLessThan(REMOUNT_DELAY_MS);
  }, E2E_MS);
});

// ================================================================= the text-size half of D101
describe("arrival-size confirmation CLI — a text size other than the arrival size is re-checked too (ADR-0094:D101)", () => {
  test("ADR-0094:D101: returns at 1280@20 — the by-size rows pass with both sizes judged, no collection failure, one record per size", async () => {
    const s = await sizeReturnsRun();
    expect({ code: s.code, failures: failures(s) }).toEqual({ code: 0, failures: [] });
    expect(verdict(s, MARKER_ID, ViewportClass.Desktop)).toEqual({ id: MARKER_ID, viewport: ViewportClass.Desktop, status: RowStatus.Pass, reason: undefined });
    expect(Object.keys((rowOf(s, MARKER_ID, ViewportClass.Desktop).evidence.observed ?? {}) as Record<string, unknown>).sort()).toEqual(["1280x720", "1280x720@20px"]);
    expect(captureKeys(s)).toEqual([`${STATE}|1280@16`, `${STATE}|1280@20`]);
  }, E2E_MS);

  test("ADR-0094:D101: never at 1280@20 — the cell is state-unreachable at text size 20, naming the state, the size and the confirmation; no row reads pass", async () => {
    const s = await sizeNeverRun();
    // The steady element is present at 20; judging it there would be a row about a state the page does not hold.
    expect(verdict(s, STEADY_ID, ViewportClass.Desktop)).toEqual({ id: STEADY_ID, viewport: ViewportClass.Desktop, status: RowStatus.Unverified, reason: UnverifiedReason.StateUnreachable });
    const f = failures(s).filter((x) => x.state_id === STATE);
    expect(f.map((x) => ({ reason: x.reason, text_size_px: x.text_size_px }))).toEqual([{ reason: UnverifiedReason.StateUnreachable, text_size_px: 20 }]);
    const detail = f[0]!.detail;
    expect({ state: detail.includes(STATE), size: /\b20\b/.test(detail), confirmation: detail.includes("marker") }).toEqual({ state: true, size: true, confirmation: true });
    expect(verdict(s, MARKER_ID, ViewportClass.Desktop).status).not.toBe(RowStatus.Pass);
  }, E2E_MS);
});

// ================================================================= a TEXT confirmation off the arrival size
// NOTE test_writer (SIS-1819 review cycle 1, i-973a): ADR-0094:D101 re-checks "the state's confirmation" — every
// confirmation the binding schema admits, not only a count. Master's temporal binding confirms states by text
// (`{ subject: "temporal-step-count", text: "step 1 of 6" }`), so a page whose subject stays present but whose text moves
// off the confirmation at 375 must not be judged. The comparison, per the review: the subject's first element's trimmed
// text_content equals the confirmation text; zero elements means it does not hold.
//
// The page keeps both elements present at every size (so a count reading of the confirmation would hold), and changes
// only the step label's text on entering the narrow layout. While the text is off the confirmation the label is also
// short (20px, class `off`), so a capture judged on that first collection FAILS the label's height rule — the
// `returns` control is then red on an engine that does not re-check text, and green only on the re-collected snapshot.
//   - mode `returns`: the text reads "loading" (20px), then "step 1 of 6" (60px) again after REMOUNT_DELAY_MS.
//   - mode `never`:   the text reads "step 2 of 6" (20px) and never returns.
//   - mode `stable`:  the text never changes.
const textPage = (mode: Mode) => `<!doctype html><meta charset="utf-8"><style>
body{margin:0;font:14px/16px sans-serif}
#surface{padding:8px}
.steady,.step{display:block;height:60px;width:120px;background:#cccccc}
.steady{margin:0 0 8px 0}
.step.off{height:20px}
#probe{height:0;width:1px}
@media (max-width: 70rem){#probe{width:2px}}
</style><div id="probe"></div><main id="surface"><div class="steady">steady</div><div class="step">step 1 of 6</div></main>
<script>
(() => {
  const mode = ${JSON.stringify(mode)};
  // NOTE: the same CSS-driven sentinel poll as the remount page above (a MediaQueryList \`change\` is not reliable).
  const probe = document.getElementById("probe");
  const isNarrow = () => probe.getBoundingClientRect().width > 1.5;
  let wasNarrow = isNarrow();
  const onEnterNarrow = () => {
    if (mode === "stable") return;
    const step = document.querySelector(".step");
    step.classList.add("off");
    step.textContent = mode === "returns" ? "loading" : "step 2 of 6";
    if (mode !== "returns") return;
    setTimeout(() => {
      step.textContent = "step 1 of 6";
      step.classList.remove("off");
    }, ${REMOUNT_DELAY_MS});
  };
  const check = () => {
    const now = isNarrow();
    if (now && !wasNarrow) onEnterNarrow();
    wasNarrow = now;
  };
  const tick = () => {
    check();
    requestAnimationFrame(tick);
  };
  window.addEventListener("resize", check);
  requestAnimationFrame(tick);
})();
</script>`;

const STEP_SUBJECT = "step-count";
const STEP_TEXT = "step 1 of 6";
const STEP_ID = "A:step";
const textBinding: Raw = {
  ...binding,
  binding_id: "arrival-text-binding",
  subjects: [
    { semantic_id: STEP_SUBJECT, locator: ".step", expected_cardinality: one },
    { semantic_id: "steady", locator: ".steady", expected_cardinality: one },
  ],
  states: [{ state_id: STATE, setup: [{ kind: "navigate", fixture_id: "page" }], readiness: READINESS, confirmation: { subject: STEP_SUBJECT, text: STEP_TEXT } }],
};
const textInputs = {
  contract: header + tall(STEP_ID, STEP_SUBJECT) + tall(STEADY_ID, "steady"),
  obligations: { ...widthInputs.obligations, obligations: [clause(STEP_ID, WIDTH_APP, "the step label is at least 44px tall"), clause(STEADY_ID, WIDTH_APP, "the steady element is at least 44px tall")] },
};

/** `scenario` with the text page and the text-confirmed binding (the remount scenario's runner, other inputs). */
function textScenario(name: string, mode: Mode): () => Promise<Spawn> {
  let result: Spawn | undefined;
  return async () => {
    if (result !== undefined) return result;
    const dir = tmp();
    const file = (n: string) => join(dir, `${name}-${n}.${n === "contract" ? "dvl" : "json"}`);
    writeFileSync(file("contract"), withBinding(textInputs.contract, textBinding));
    writeFileSync(file("obligations"), JSON.stringify(textInputs.obligations));
    writeFileSync(file("profile"), JSON.stringify(profileV1()));
    const html = textPage(mode);
    const server = Bun.serve({ port: 0, fetch: () => new Response(html, { headers: { "content-type": "text/html" } }) });
    try {
      const out = tmp();
      const started = Date.now();
      const r = await cli(["run", "--contract", file("contract"), "--profile", file("profile"), "--obligations", file("obligations"), "--url", `http://127.0.0.1:${server.port}/`, "--out", out, ...WIDTH_RUN]);
      const wall_ms = Date.now() - started;
      let summary: RunSummary;
      try {
        summary = JSON.parse(readFileSync(join(out, SUMMARY), "utf8")) as RunSummary;
      } catch {
        throw new Error(`${name}: no summary (exit ${r.code}): ${r.stderr.slice(0, 3000)}`);
      }
      result = { code: r.code, stderr: r.stderr, out, wall_ms, summary };
      return result;
    } finally {
      server.stop(true);
    }
  };
}
const textNeverRun = textScenario("text-never", Mode.Never);
const textReturnsRun = textScenario("text-returns", Mode.Returns);
const textStableRun = textScenario("text-stable", Mode.Stable);

describe("arrival-size confirmation CLI — a TEXT confirmation is re-checked off the arrival size too (ADR-0094:D101 / review i-973a)", () => {
  test("ADR-0094:D101: the subject's text leaves the confirmation at 375 and never returns — the 375 cell is state-unreachable, no row judged", async () => {
    const s = await textNeverRun();
    expect([verdict(s, STEADY_ID, ViewportClass.Mobile), verdict(s, STEP_ID, ViewportClass.Mobile)]).toEqual([
      { id: STEADY_ID, viewport: ViewportClass.Mobile, status: RowStatus.Unverified, reason: UnverifiedReason.StateUnreachable },
      { id: STEP_ID, viewport: ViewportClass.Mobile, status: RowStatus.Unverified, reason: UnverifiedReason.StateUnreachable },
    ]);
  }, E2E_MS);

  test("ADR-0094:D101: the text-confirmation failure names the state, the size (375) and the confirmation's subject; the arrival rows still pass", async () => {
    const s = await textNeverRun();
    const f = failures(s).filter((x) => x.state_id === STATE);
    expect(f.map((x) => x.reason)).toEqual([UnverifiedReason.StateUnreachable]);
    const detail = f[0]!.detail;
    expect({ state: detail.includes(STATE), size: /\b375\b/.test(detail), subject: detail.includes(STEP_SUBJECT) }).toEqual({ state: true, size: true, subject: true });
    expect([verdict(s, STEP_ID, ViewportClass.Desktop).status, verdict(s, STEADY_ID, ViewportClass.Desktop).status]).toEqual([RowStatus.Pass, RowStatus.Pass]);
  }, E2E_MS);

  test("ADR-0094:D101: the subject's text returns to the confirmation after a delay — the re-collected 375 snapshot is judged and both rows pass, no collection failure", async () => {
    const s = await textReturnsRun();
    expect({ code: s.code, failures: failures(s) }).toEqual({ code: 0, failures: [] });
    expect([verdict(s, STEP_ID, ViewportClass.Mobile), verdict(s, STEADY_ID, ViewportClass.Mobile)]).toEqual([
      { id: STEP_ID, viewport: ViewportClass.Mobile, status: RowStatus.Pass, reason: undefined },
      { id: STEADY_ID, viewport: ViewportClass.Mobile, status: RowStatus.Pass, reason: undefined },
    ]);
    expect(captureKeys(s)).toEqual([`${STATE}|1280@16`, `${STATE}|375@16`]);
  }, E2E_MS);

  test("negative control (passes today and after): the text is unchanged at 375 — no wait, one capture per cell, every row passes", async () => {
    const s = await textStableRun();
    expect({ code: s.code, failures: failures(s) }).toEqual({ code: 0, failures: [] });
    for (const id of [STEP_ID, STEADY_ID]) for (const v of [ViewportClass.Desktop, ViewportClass.Mobile]) expect(verdict(s, id, v)).toEqual({ id, viewport: v, status: RowStatus.Pass, reason: undefined });
    expect(captureKeys(s)).toEqual([`${STATE}|1280@16`, `${STATE}|375@16`]);
    expect(mobileCapture(s)!.wall_ms).toBeLessThan(REMOUNT_DELAY_MS);
  }, E2E_MS);
});

// ================================================================= a state-unreachable cell writes no screenshot
// NOTE test_writer (SIS-1819, design-review F-1): ADR-0094:PA-33 (D101), as amended 2026-11-27, reads: "A
// `state-unreachable` cell writes no screenshot: rows may still be judged on another capture of the state at that
// size that was confirmed live (a transition's before snapshot), and a reviewer row that needs pixels for that key
// reads `unverified`, never a screenshot of the page that failed its confirmation."
// The observed defect: on the D101 failure path the engine still shoots the failed cell (and records a capture with
// that screenshot), so the record for (state, 375) points at pixels of a page that failed its confirmation, while the
// rows at 375 are judged on a transition's before snapshot.
//
// The page is the `never` remount page above plus one click: clicking `.steady` appends a `.done` element (state
// `advanced`). The state `remount` is reached and confirmed at 1280; the resize to 375 removes `.marker` for good, so the
// 375 cell is state-unreachable. A transition `remount —advance→ advanced` is planned too; its reset reloads the page
// AT 375, where the page starts narrow, keeps its marker and so confirms `remount` live — its before snapshot is a
// confirmed capture of `remount` at 375.
//
// How "writes no screenshot" is read (the summary's capture record requires a screenshot, so a record without one is
// not representable): the run's out directory holds no file for the 375 cell (named by the exported `screenshotName`),
// and the summary holds no capture record for (remount, 375). The arrival capture keeps its record and its file.
const transitionPage = (): string =>
  `${page(Mode.Never)}<script>
document.querySelector(".steady").addEventListener("click", () => {
  if (document.querySelector(".done") !== null) return;
  const d = document.createElement("div");
  d.className = "done";
  d.textContent = "done";
  document.getElementById("surface").appendChild(d);
});
</script>`;
const ADVANCED = "advanced";
const ADVANCE = "advance";
const TRANSITION_ID = "A:steady-stable";
const transitionBinding: Raw = {
  ...binding,
  binding_id: "arrival-transition-binding",
  subjects: [...(binding.subjects as Raw[]), { semantic_id: "done", locator: ".done", expected_cardinality: one }],
  states: [
    ...(binding.states as Raw[]),
    { state_id: ADVANCED, setup: [{ kind: "navigate", fixture_id: "page" }], readiness: READINESS, confirmation: { subject: "done", count: 1 } },
  ],
  actions: [{ action_id: ADVANCE, action: { kind: "click", subject: "steady" }, expected_after_state: ADVANCED }],
};
/** The steady element keeps its top and height across the click — the rule that makes the engine drive the transition. */
const transitionInputs = {
  contract: `${widthInputs.contract}
@from ${STATE} after ${ADVANCE} {
  @rule ${TRANSITION_ID} ${TRANSITION_ID} [measure] {
    @geometry steady { unchanged: y, height; }
  }
}
`,
  obligations: {
    ...widthInputs.obligations,
    obligations: [
      ...(widthInputs.obligations.obligations as Raw[]),
      { source_obligation_id: TRANSITION_ID, source_revision: "r1", complete_meaning: "the steady element does not move when it is clicked", applicability: { surface: "arrival", consumer: CONSUMER, state: STATE, where: "all" }, verifier_kinds: ["measure"] },
    ],
  },
};
const MOBILE_VP = { w: 375, h: 812 };
const DESKTOP_VP = { w: 1280, h: 720 };
const WIDTH_VIEWPORTS = [DESKTOP_VP, MOBILE_VP];

function transitionScenario(name: string): () => Promise<Spawn> {
  let result: Spawn | undefined;
  return async () => {
    if (result !== undefined) return result;
    const dir = tmp();
    const file = (n: string) => join(dir, `${name}-${n}.${n === "contract" ? "dvl" : "json"}`);
    writeFileSync(file("contract"), withBinding(transitionInputs.contract, transitionBinding));
    writeFileSync(file("obligations"), JSON.stringify(transitionInputs.obligations));
    writeFileSync(file("profile"), JSON.stringify(profileV1()));
    const html = transitionPage();
    const server = Bun.serve({ port: 0, fetch: () => new Response(html, { headers: { "content-type": "text/html" } }) });
    try {
      const out = tmp();
      const started = Date.now();
      const r = await cli(["run", "--contract", file("contract"), "--profile", file("profile"), "--obligations", file("obligations"), "--url", `http://127.0.0.1:${server.port}/`, "--out", out, ...WIDTH_RUN]);
      const wall_ms = Date.now() - started;
      let summary: RunSummary;
      try {
        summary = JSON.parse(readFileSync(join(out, SUMMARY), "utf8")) as RunSummary;
      } catch {
        throw new Error(`${name}: no summary (exit ${r.code}): ${r.stderr.slice(0, 3000)}`);
      }
      result = { code: r.code, stderr: r.stderr, out, wall_ms, summary };
      return result;
    } finally {
      server.stop(true);
    }
  };
}
const transitionNeverRun = transitionScenario("transition-never");
const shotOf = (vp: { w: number; h: number }) => screenshotName(STATE, vp, WIDTH_VIEWPORTS);
const pngsIn = (dir: string) => readdirSync(dir).filter((f) => f.endsWith(".png")).sort();

describe("arrival-size confirmation CLI — a state-unreachable cell writes no screenshot; its rows are judged on a live-confirmed before snapshot (ADR-0094:D101, PA-33 amended 2026-11-27)", () => {
  test("precondition: the 375 cell is state-unreachable in collection_failures, and the transition from the state at 375 was captured", async () => {
    const s = await transitionNeverRun();
    expect(failures(s).filter((x) => x.state_id === STATE).map((x) => x.reason)).toEqual([UnverifiedReason.StateUnreachable]);
    expect(verdict(s, TRANSITION_ID, ViewportClass.Mobile)).toEqual({ id: TRANSITION_ID, viewport: ViewportClass.Mobile, status: RowStatus.Pass, reason: undefined });
  }, E2E_MS);

  test("ADR-0094:D101: the state-unreachable 375 cell writes no screenshot — no file for it in the out directory and no capture record for (remount, 375)", async () => {
    const s = await transitionNeverRun();
    expect({
      file: existsSync(join(s.out, shotOf(MOBILE_VP))),
      records: s.summary.captures.filter((c) => c.state_id === STATE && c.viewport.w === 375).map((c) => c.screenshot),
    }).toEqual({ file: false, records: [] });
  }, E2E_MS);

  test("ADR-0094:D101: the rows over the state at 375 are judged on the transition's live-confirmed before snapshot — both pass, citing a snapshot the transition row cites", async () => {
    const s = await transitionNeverRun();
    expect([verdict(s, MARKER_ID, ViewportClass.Mobile), verdict(s, STEADY_ID, ViewportClass.Mobile)]).toEqual([
      { id: MARKER_ID, viewport: ViewportClass.Mobile, status: RowStatus.Pass, reason: undefined },
      { id: STEADY_ID, viewport: ViewportClass.Mobile, status: RowStatus.Pass, reason: undefined },
    ]);
    const transitionRefs = new Set(rowOf(s, TRANSITION_ID, ViewportClass.Mobile).evidence.snapshot_refs);
    for (const id of [MARKER_ID, STEADY_ID]) {
      const refs = rowOf(s, id, ViewportClass.Mobile).evidence.snapshot_refs;
      expect({ id, refs: refs.length, cited_by_transition: refs.every((r) => transitionRefs.has(r)) }).toEqual({ id, refs: 1, cited_by_transition: true });
    }
  }, E2E_MS);

  test("negative control: the arrival capture keeps its screenshot — the 1280 record and its file exist, and every stored png is named by a capture record", async () => {
    const s = await transitionNeverRun();
    const desktop = desktopCapture(s);
    expect(desktop?.screenshot).toBe(shotOf(DESKTOP_VP));
    expect(existsSync(join(s.out, shotOf(DESKTOP_VP)))).toBe(true);
    expect(pngsIn(s.out)).toEqual(s.summary.captures.map((c) => c.screenshot).sort());
  }, E2E_MS);

  test("negative control (passes today and after): a confirmed off-arrival cell keeps its screenshot — the stable page stores both captures' files", async () => {
    const s = await stableRun();
    expect(pngsIn(s.out)).toEqual([shotOf(DESKTOP_VP), shotOf(MOBILE_VP)].sort());
    expect(s.summary.captures.map((c) => c.screenshot).sort()).toEqual([shotOf(DESKTOP_VP), shotOf(MOBILE_VP)].sort());
  }, E2E_MS);
});

// ================================================================= D101's second collection holds the scroll (SIS-1829)
// proves ADR-0094:D101 × ADR-0094:D72 (SIS-1829, review finding i-n4po): when D101 collects a capture a second time,
// that collection is taken at the scroll offsets the state's scroll step set, like every other collection of the
// state (D72: "holds at every capture or fails that capture only"). The page reaches `scrolled` at 1280 with a 300px
// move on `#scroller`; `#mark` sits 300px down the scroller's content, so it aligns with the scroller's top only when
// the 300px move holds. Entering the narrow layout removes the confirmed `.marker`; when it returns REMOUNT_DELAY_MS
// later, the page also resets the scroller to the top (the remount resets its scroll, as a re-rendered list does).
//   - mode `returns`: the scroller can still hold 300px after the remount.
//   - mode `short`:   the remount also shrinks the content to 150px, so the 300px move cannot be held there.
// Plausible violators the assertions reject:
//   (a) today's engine — collects again without re-holding: `returns`' 375 row is judged at offset 0 and fails, and
//       `short`'s 375 row is judged too (fail) instead of the cell failing as state-unreachable.
//   (b) re-holding without checking the hold: `short`'s 375 row is judged at a clamped offset.
//   (c) failing the whole state on a failed hold: `short`'s desktop row stops passing.
enum RemountScroll {
  Returns = "returns",
  Short = "short",
}
const REHOLD_STATE = "scrolled";
const reholdPage = (mode: RemountScroll) => `<!doctype html><meta charset="utf-8"><style>
body{margin:0;font:14px/16px sans-serif}
#surface{padding:8px}
#scroller{height:200px;width:300px;overflow:auto}
#scroller .content{height:1000px;position:relative;background:repeating-linear-gradient(#d00 0 40px,#00d 40px 80px)}
#scroller .content.short{height:150px}
#mark{position:absolute;top:300px;left:0;height:20px;width:20px;background:#fff}
.marker{display:block;height:60px;width:120px;background:#cccccc}
#slot{height:60px}
#probe{height:0;width:1px}
@media (max-width: 70rem){#probe{width:2px}}
</style><div id="probe"></div><main id="surface"><div id="scroller"><div class="content"><div id="mark"></div></div></div><div id="slot"><div class="marker">marker</div></div></main>
<script>
(() => {
  const mode = ${JSON.stringify(mode)};
  // NOTE: the same CSS-driven sentinel poll as the remount page above.
  const probe = document.getElementById("probe");
  const isNarrow = () => probe.getBoundingClientRect().width > 1.5;
  let wasNarrow = isNarrow();
  const onEnterNarrow = () => {
    const slot = document.getElementById("slot");
    const old = slot.querySelector(".marker");
    if (old !== null) old.remove();
    setTimeout(() => {
      if (slot.querySelector(".marker") !== null) return;
      const scroller = document.getElementById("scroller");
      if (mode === "short") scroller.querySelector(".content").classList.add("short");
      scroller.scrollTop = 0;
      const m = document.createElement("div");
      m.className = "marker";
      m.textContent = "marker";
      slot.appendChild(m);
    }, ${REMOUNT_DELAY_MS});
  };
  const check = () => {
    const now = isNarrow();
    if (now && !wasNarrow) onEnterNarrow();
    wasNarrow = now;
  };
  const tick = () => {
    check();
    requestAnimationFrame(tick);
  };
  window.addEventListener("resize", check);
  requestAnimationFrame(tick);
})();
</script>`;
const REHOLD_ID = "R:mark-at-top";
const REHOLD_APP: Raw = { where: "all" };
const reholdInputs = {
  contract: `${header}
@state ${REHOLD_STATE} {
  @rule ${REHOLD_ID} ${REHOLD_ID} { mark { align-top: scroller ± 0.5px; } }
}
`,
  obligations: {
    schema_version: "1",
    ledger_ref: "arrival",
    obligations: [{ source_obligation_id: REHOLD_ID, source_revision: "r1", complete_meaning: "after the 300px move the marker 300px down sits at the scroller's top, at every capture", applicability: { surface: "arrival", consumer: CONSUMER, state: REHOLD_STATE, ...REHOLD_APP }, verifier_kinds: ["measure"] }],
  },
};
const reholdBinding: Raw = {
  ...binding,
  subjects: [
    { semantic_id: "scroller", locator: "#scroller", expected_cardinality: one },
    { semantic_id: "mark", locator: "#mark", expected_cardinality: one },
    { semantic_id: "marker", locator: ".marker", expected_cardinality: one },
  ],
  states: [{ state_id: REHOLD_STATE, setup: [{ kind: "navigate", fixture_id: "page" }, { kind: "scroll", subject: "scroller", dy: 300 }], readiness: READINESS, confirmation: { subject: "marker", count: 1 } }],
};
function reholdScenario(name: string, mode: RemountScroll): () => Promise<Spawn> {
  let result: Spawn | undefined;
  return async () => {
    if (result !== undefined) return result;
    const dir = tmp();
    const file = (n: string) => join(dir, `${name}-${n}.${n === "contract" ? "dvl" : "json"}`);
    writeFileSync(file("contract"), withBinding(reholdInputs.contract, reholdBinding));
    writeFileSync(file("obligations"), JSON.stringify(reholdInputs.obligations));
    writeFileSync(file("profile"), JSON.stringify(profileV1()));
    const html = reholdPage(mode);
    const server = Bun.serve({ port: 0, fetch: () => new Response(html, { headers: { "content-type": "text/html" } }) });
    try {
      const out = tmp();
      const started = Date.now();
      const r = await cli(["run", "--contract", file("contract"), "--profile", file("profile"), "--obligations", file("obligations"), "--url", `http://127.0.0.1:${server.port}/`, "--out", out, "--viewport", "1280x720,375x812", "--state", REHOLD_STATE]);
      const wall_ms = Date.now() - started;
      let summary: RunSummary;
      try {
        summary = JSON.parse(readFileSync(join(out, SUMMARY), "utf8")) as RunSummary;
      } catch {
        throw new Error(`${name}: no summary (exit ${r.code}): ${r.stderr.slice(0, 3000)}`);
      }
      result = { code: r.code, stderr: r.stderr, out, wall_ms, summary };
      return result;
    } finally {
      server.stop(true);
    }
  };
}
const reholdReturnsRun = reholdScenario("rehold-returns", RemountScroll.Returns);
const reholdShortRun = reholdScenario("rehold-short", RemountScroll.Short);
const reholdCaptures = (s: Spawn) => s.summary.captures.filter((c) => c.state_id === REHOLD_STATE).map((c) => c.viewport.w).sort((a, b) => a - b);

describe("arrival-size confirmation CLI — D101's second collection is taken at the state's held scroll (ADR-0094:D101 × ADR-0094:D72, SIS-1829)", () => {
  test("ADR-0094:D72: the remount reset the scroller, and the second collection re-holds the 300px move — the marker sits at the scroller's top at 375 as at 1280", async () => {
    const s = await reholdReturnsRun();
    expect(verdict(s, REHOLD_ID, ViewportClass.Desktop)).toEqual({ id: REHOLD_ID, viewport: ViewportClass.Desktop, status: RowStatus.Pass, reason: undefined });
    expect(verdict(s, REHOLD_ID, ViewportClass.Mobile)).toEqual({ id: REHOLD_ID, viewport: ViewportClass.Mobile, status: RowStatus.Pass, reason: undefined });
    expect({ code: s.code, failures: failures(s) }).toEqual({ code: 0, failures: [] });
    expect(reholdCaptures(s)).toEqual([375, 1280]);
  }, E2E_MS);

  test("ADR-0094:D72: a held offset the remounted page cannot hold fails that capture only — the 375 cell is state-unreachable with no capture, naming the state and the size; the 1280 row still passes", async () => {
    const s = await reholdShortRun();
    expect(verdict(s, REHOLD_ID, ViewportClass.Mobile)).toEqual({ id: REHOLD_ID, viewport: ViewportClass.Mobile, status: RowStatus.Unverified, reason: UnverifiedReason.StateUnreachable });
    expect(verdict(s, REHOLD_ID, ViewportClass.Desktop).status).toBe(RowStatus.Pass);
    const f = failures(s).filter((x) => x.state_id === REHOLD_STATE);
    expect(f.map((x) => x.reason)).toEqual([UnverifiedReason.StateUnreachable]);
    const detail = f[0]!.detail;
    expect({ state: detail.includes(REHOLD_STATE), size: /\b375\b/.test(detail), scroll: /scroll/i.test(detail) }).toEqual({ state: true, size: true, scroll: true });
    expect(reholdCaptures(s)).toEqual([1280]);
  }, E2E_MS);
});

// ================================================================= the edit run's arrival capture after its round trip
// proves ADR-0094:D123 (D101's re-check applies to every capture taken after the page's viewport or text size changed
// since its state was confirmed; review finding i-h2xt on PR #1134). ADR-0094:D108 has an edit run take a
// before-fingerprint at every key, which resizes the page through 375 and back to the arrival size (1280) before the
// edit is applied and S is captured. On the remount page, entering the narrow layout at 375 removes `.marker`, which
// returns REMOUNT_DELAY_MS later, so right after the round trip the 1280 page does not hold S. The rule over `#slot`'s
// text ("marker") fails on that page. The edit only recolors the marker, so no rule over the slot's text can catch it:
// the faithful outcome is `missed`. Plausible violators the assertions reject:
//   (a) the size-difference trigger of D101 alone (before D123): the 1280 capture is not re-checked, the slot reads
//       empty, the rule fails on the edited page and passes on the correct one, and the edit reads `caught`.
//   (b) re-checking every capture, the correct-page arrival included: the correct run's captures and page loads move
//       (the controls above).
//
// NOTE ADR-0094:D124 (closes D123's named limit; review follow-up of release 2026.11.27.2) — the round trip also left the
// edit APPLIED to that mid-rebuild 1280 page, and its after-fingerprint taken there. So the run now re-confirms S, as
// D101 re-checks a capture, before it applies the edit (on a collected snapshot) and after each before-fingerprint at a
// key the page was resized to (on the live page first, since that fingerprint waited for readiness: ADR-0094:D126).
// Each fingerprint pair is then taken by the same sequence: the page held S at the previous key
// (or was just confirmed), moved to this key, and was fingerprinted. Plausible violators the assertions below reject:
//   (c) the round trip as it was (no re-confirmation): the no-op edit reads `missed` with two widths and with three,
//       because a fingerprint pair is read at different points of the rebuild. With three widths the script edit reads
//       `broken`, because it ran while the page had no `.marker` to rename. With two widths the page may not have
//       handled the resize before the run returned to 1280 (observed: `caught` before the fix), so that case is a
//       control, not a red test.
//   (d) re-confirming only before the edit is applied (not after each before-fingerprint): with three widths the 768
//       before-fingerprint leaves the page mid-rebuild, so the 375 before-fingerprint lacks the marker while the 375
//       after-fingerprint, taken after the 768 capture's re-check, holds it; the no-op edit reads `missed` again.
//   (e) re-confirming only before the after-fingerprint: the script edit still runs on the mid-rebuild page.
const SLOT_TEXT_ID = "A:slot-text";
const editContract = `${header}
@state ${STATE} {
  @rule ${SLOT_TEXT_ID} ${SLOT_TEXT_ID} { @text slot { text: "marker"; normalize-whitespace: true; } }
}
`;
const editBinding: Raw = { ...binding, subjects: [...(binding["subjects"] as Raw[]), { semantic_id: "slot", locator: "#slot", expected_cardinality: one }] };
const editObligations: Raw = { ...widthInputs.obligations, obligations: [clause(SLOT_TEXT_ID, WIDTH_APP, "the slot reads \"marker\" at every capture")] };
const editOf = (edit_id: string, builds: string, body: { readonly css: string } | { readonly script: string }): Raw => ({ edit_id, cites: { id: SLOT_TEXT_ID, revision: "r1" }, builds, state: STATE, ...body });
const RECOLORED = "marker-recolored";
const NOTHING = "nothing-changed";
const RENAMED = "marker-renamed";
const slotEdits = {
  schema_version: "1",
  edits: [
    editOf(RECOLORED, "The marker is drawn red; its text is unchanged (ADR-0094:D123 control).", { css: ".marker{background:#ff0000}" }),
    // A rule that matches no element: valid CSS that changes nothing, so ADR-0094:D107 reads it `broken` (D108).
    editOf(NOTHING, "Nothing on the page changes (ADR-0094:D124 control).", { css: ".nowhere{background:#ff0000}" }),
    // A wrong build the slot rule does catch at 1280: only a page that holds `.marker` when the script runs can rename it.
    editOf(RENAMED, "The marker reads \"renamed\" (ADR-0094:D124 control).", { script: "document.querySelector(\".marker\").textContent = \"renamed\";" }),
  ],
};
/** Three widths: 768 and 375 are both narrow, so the remount happens on entering 768 and not again at 375. */
const THREE_WIDTH_RUN = ["--viewport", "1280x720,768x1024,375x812", "--state", STATE];
type EditSpawn = Spawn & { readonly raw: Raw };
function editScenario(name: string, args: readonly string[]): () => Promise<EditSpawn> {
  let result: EditSpawn | undefined;
  return async () => {
    if (result !== undefined) return result;
    const dir = tmp();
    const file = (n: string) => join(dir, `${name}-${n}.${n === "contract" ? "dvl" : "json"}`);
    writeFileSync(file("contract"), withBinding(editContract, editBinding));
    writeFileSync(file("obligations"), JSON.stringify(editObligations));
    writeFileSync(file("profile"), JSON.stringify(profileV1()));
    writeFileSync(file("edits"), JSON.stringify(slotEdits));
    const html = page(Mode.Returns);
    const server = Bun.serve({ port: 0, fetch: () => new Response(html, { headers: { "content-type": "text/html" } }) });
    try {
      const out = tmp();
      const started = Date.now();
      const r = await cli(["run", "--contract", file("contract"), "--profile", file("profile"), "--obligations", file("obligations"), "--url", `http://127.0.0.1:${server.port}/`, "--out", out, ...args, "--edits", file("edits")]);
      const wall_ms = Date.now() - started;
      let raw: Raw;
      try {
        raw = JSON.parse(readFileSync(join(out, SUMMARY), "utf8")) as Raw;
      } catch {
        throw new Error(`edit run: no summary (exit ${r.code}): ${r.stderr.slice(0, 3000)}`);
      }
      result = { code: r.code, stderr: r.stderr, out, wall_ms, summary: raw as unknown as RunSummary, raw };
      return result;
    } finally {
      server.stop(true);
    }
  };
}
const editRun = editScenario("edit", WIDTH_RUN);
const threeWidthEditRun = editScenario("edit-three", THREE_WIDTH_RUN);
type EditEntrySeen = { readonly edit_id: string | null; readonly outcome: string; readonly error?: string; readonly failing?: readonly Raw[] };
const entryOf = (s: EditSpawn, edit_id: string): EditEntrySeen => {
  const ec = s.raw["edit_check"] as { readonly entries: readonly EditEntrySeen[] } | undefined;
  if (ec === undefined) throw new Error(`no edit_check (exit ${s.code}): ${s.stderr.slice(0, 2000)}`);
  const entry = ec.entries.find((e) => e.edit_id === edit_id);
  if (entry === undefined) throw new Error(`no edit_check entry for ${edit_id}: ${JSON.stringify(ec.entries)}`);
  return entry;
};
const failingIds = (e: EditEntrySeen) => (e.failing ?? []).map((f) => `${String(f["rule_id"])}@${String(f["viewport"])}`);

describe("arrival-size confirmation CLI — the edit run re-checks its arrival capture after the fingerprints' resize round trip (ADR-0094:D123)", () => {
  test("ADR-0094:D123: the correct-page run passes the slot's text at both sizes, with no collection failure", async () => {
    const s = await editRun();
    expect(verdict(s, SLOT_TEXT_ID, ViewportClass.Desktop)).toEqual({ id: SLOT_TEXT_ID, viewport: ViewportClass.Desktop, status: RowStatus.Pass, reason: undefined });
    expect(verdict(s, SLOT_TEXT_ID, ViewportClass.Mobile)).toEqual({ id: SLOT_TEXT_ID, viewport: ViewportClass.Mobile, status: RowStatus.Pass, reason: undefined });
    expect(failures(s)).toEqual([]);
  }, E2E_MS);

  test("ADR-0094:D123: an edit that only recolors the marker is `missed`, never `caught` by the page's own remount", async () => {
    const entry = entryOf((await editRun()), RECOLORED);
    expect({ outcome: entry.outcome, failing: entry.failing ?? [] }).toEqual({ outcome: "missed", failing: [] });
  }, E2E_MS);
});

describe("arrival-size confirmation CLI — the edit run re-confirms S after the fingerprints' resize round trip, so a no-op edit is `broken` and a script edit runs on S (ADR-0094:D124)", () => {
  test("ADR-0094:D124: an edit that changes nothing is `broken` (D108), not `missed` because the rebuild moved the 1280 after-fingerprint", async () => {
    const entry = entryOf((await editRun()), NOTHING);
    expect({ outcome: entry.outcome, changed_nothing: /changed nothing/.test(entry.error ?? "") }).toEqual({ outcome: "broken", changed_nothing: true });
  }, E2E_MS);

  test("control (passed before the fix and after): a script edit that renames the marker runs on a page that holds it, and is `caught` by the slot's text at 1280", async () => {
    const entry = entryOf((await editRun()), RENAMED);
    expect({ outcome: entry.outcome, error: entry.error, failing: failingIds(entry) }).toEqual({ outcome: "caught", error: undefined, failing: [`${SLOT_TEXT_ID}@${ViewportClass.Desktop}`] });
  }, E2E_MS);

  test("ADR-0094:D124: with three widths, the before-fingerprints re-confirm S after each resized key, so the no-op edit is still `broken`", async () => {
    const s = await threeWidthEditRun();
    expect(failures(s)).toEqual([]);
    const entry = entryOf(s, NOTHING);
    expect({ outcome: entry.outcome, changed_nothing: /changed nothing/.test(entry.error ?? "") }).toEqual({ outcome: "broken", changed_nothing: true });
  }, E2E_MS);

  test("ADR-0094:D124: with three widths, the renaming script edit is `caught` at 1280 only (it read `broken` before the fix), and the recoloring edit is still `missed`", async () => {
    const s = await threeWidthEditRun();
    expect(entryOf(s, RECOLORED).outcome).toBe("missed");
    const renamed = entryOf(s, RENAMED);
    expect({ outcome: renamed.outcome, failing: failingIds(renamed) }).toEqual({ outcome: "caught", failing: [`${SLOT_TEXT_ID}@${ViewportClass.Desktop}`] });
  }, E2E_MS);
});

test("hover lost to scroll after arrival must be measured again over the intended target", async () => {
  const fixture = {
    binding: {
      ...binding,
      subjects: [
        { semantic_id: "steady", locator: ".steady", expected_cardinality: one },
        { semantic_id: "target", locator: ".target", expected_cardinality: one },
        { semantic_id: "marker", locator: ".target:hover", expected_cardinality: one },
      ],
      states: ["rest", STATE].map(state_id => ({
        state_id, setup: [{ kind: "navigate", fixture_id: "page" }], readiness: READINESS,
        confirmation: { subject: state_id === STATE ? "marker" : "steady", count: 1 },
      })),
      actions: [{ action_id: "point", action: { kind: "hover", subject: "target" }, expected_after_state: STATE }],
    },
    html: `<div id="surface"><div class="steady" style="height:60px"></div>
      <div class="target" style="height:60px">point here</div></div>
      <script>
        const target = document.querySelector(".target")
        target.addEventListener("mouseenter", () => {
          setTimeout(() => { target.style.marginTop = "120px" }, 120)
        }, { once: true })
      </script>`,
  };
  const s = await scenario("pointer", Mode.Stable, widthInputs, SIZE_RUN, fixture)();
  expect(s.summary.collection_failures).toEqual([]);
  expect(verdict(s, MARKER_ID, ViewportClass.Desktop).status).toBe(RowStatus.Pass);
  expect(s.summary.captures[0]?.confirmed).toBe(true);
}, E2E_MS);

test("application acknowledgement, state identity and design text have separate verdicts", async () => {
  const proof = {
    ...binding,
    states: [{ state_id: STATE, setup: [{ kind: "navigate", fixture_id: "page" }],
      readiness: { policy_id: "app-ack-stable:v1", timeout_ms: 1500 },
      confirmation: { subject: "marker", attribute: "data-phase", equals: "settled" } }],
  };
  const check = {
    contract: header + `
@state ${STATE} { @rule title C { marker { text: "Inbox"; } } }
@defect rename for C in ${STATE} {
  builds: "The title changed.";
  script: """document.querySelector('.marker').textContent = 'Other'""";
}
@defect leave for C in ${STATE} {
  builds: "The fixture left this state.";
  script: """document.querySelector('.marker').dataset.phase = 'loading'
    document.querySelector('.marker').textContent = 'Other'""";
}
`,
    obligations: { ...widthInputs.obligations, obligations: [clause("A:C", WIDTH_APP, "the marker reads Inbox")] },
  };
  const html = page(Mode.Stable).replace('class="marker">marker', 'class="marker" data-phase="settled">Inbox')
    + '<script>window.__caliperReady = ({ generation }) => generation;</script>';
  const run = await scenario("proof", Mode.Stable, check, [...SIZE_RUN, "--edits", "@inline"], { html, binding: proof })();
  expect(run.summary.rows.map(r => r.status)).toEqual([RowStatus.Pass]);
  expect(run.summary.edit_check?.entries).toMatchObject([
    { edit_id: "rename", outcome: "caught" },
    { edit_id: "leave", outcome: "missed", collection_failures: [{ reason: "state-unreachable", detail: expect.stringContaining("data-phase=loading") }] },
  ]);
  const wrong = await scenario("wrong-text", Mode.Stable, check, WIDTH_RUN, { html: html.replace(">Inbox", ">Other"), binding: proof })();
  expect(wrong.summary.rows.map(r => r.status)).toEqual([RowStatus.Fail, RowStatus.Fail]);
  expect(wrong.summary.collection_failures ?? []).toHaveLength(0);
}, E2E_MS);
