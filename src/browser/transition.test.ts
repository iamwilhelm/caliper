// proves ADR-0094:D4 step 5 (confirmed after state; adapter labels are not evidence) / R19 / R40
//        S8–S12 / T9 / IT9 / AC14 (evidence side) / AC26 (collector half) / AC27 (both captures share the manifest)
// Transition capture is STATE-BEARING (the sub-machine inside S3). The only legal path is
// S8 → S9 → S10 → S11; S9 → S12 on confirmation timeout. Real browser, real click through Playwright's
// input pipeline (SIS-1272).
// Plausible violators: a collector that snapshots `after` as soon as the click returns (IT9); one that
// trusts `expected_after_state` from the binding; one whose after snapshot gets a fresh manifest.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Browser, BrowserContext, Page } from "playwright";
import { fixture, fixtureHash, serveFixtures } from "../../fixtures/index";
import type { FixtureServer } from "../../fixtures/index";
import {
  closeVerifierBrowser,
  closeVerifierContext,
  createVerifierContext,
  createVerifierPage,
  launchVerifierBrowser,
} from "../cli/browser-launch";
import { CardinalityKind, UnverifiedReason } from "../core/enums";
import { OutcomeKind } from "../core/operators/outcome";
import { evaluateStableGeometry, RectField } from "../core/operators/stable-geometry";
import { controlsBinding, manifestRef, MODULE_ASSET_ID, MODULE_SCRIPT_FIXTURES, moduleObservedAsset, resolved, rowsStableRule } from "../core/test-support";
import { ActionKind } from "../core/schema/binding-schema";
import type { Snapshot } from "../core/schema/snapshot-schema";
import { observeServedAssets } from "./assets";
import { captureTransition, performAction } from "./transition";
import { bounded } from "./test-deadlines";

let browser: Browser;
let server: FixtureServer;
let context: BrowserContext;
let page: Page;

beforeAll(bounded(async () => {
  browser = await launchVerifierBrowser();
  server = serveFixtures();
}));
afterAll(bounded(async () => {
  server.stop();
  await closeVerifierBrowser(browser);
}));
beforeEach(bounded(async () => {
  context = await createVerifierContext(browser, { viewport: { width: 375, height: 812 } });
  page = await createVerifierPage(context, browser);
}));
afterEach(bounded(async () => {
  await closeVerifierContext(context, browser);
}));

const binding = () => {
  const b = controlsBinding();
  return { ...b, states: b.states.map((s) => ({ ...s, setup: [] })) };
};
const manifestFor = (id: string) =>
  manifestRef({ fixture_id: id, fixture_hash: fixtureHash(fixture(id)) });
async function capture(id: string, timeout_ms = 5000) {
  await page.goto(server.url(id));
  return captureTransition(page, {
    binding: binding(),
    from_state: "default",
    action_id: "advance",
    manifest_ref: manifestFor(id),
    readiness: { timeout_ms },
  });
}

test("a positioned click reaches the scrim outside a panel that covers its center", async () => {
  await page.setContent(`<div data-subject="control" style="position:fixed;inset:0" onclick="this.remove()">
    <div style="position:absolute;inset:10px" onclick="event.stopPropagation()"></div>
  </div>`);
  const locator = '[data-subject="control"]';
  const b = controlsBinding({ subjects: [{ semantic_id: "control", locator, expected_cardinality: { kind: CardinalityKind.One } }] });
  const declaration = b.actions[0]!;
  const scrim = page.locator(locator);
  expect((await performAction(page, b, declaration, 1000)).ok).toBe(true);
  expect(await scrim.count()).toBe(1);
  const action = { kind: ActionKind.Click as const, subject: "control", position: { x: 2, y: 2 } };
  expect((await performAction(page, b, { ...declaration, action }, 1000)).ok).toBe(true);
  expect(await scrim.count()).toBe(0);
});

describe("transition — T9: S8 → S9 → S10 → S11 on the faithful fixture", () => {
  test("stable: before is `default`, after is `advanced`, the after confirmation is OBSERVED, and both snapshots share the manifest", async () => {
    const res = await capture("stable");
    if (!res.ok) throw new Error(`stable capture failed: ${JSON.stringify(res.error)}`);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const cap = res.value;
    expect(cap.before.state_id).toBe("default");
    expect(cap.after.state_id).toBe("advanced");
    expect(cap.action_id).toBe("advance");
    expect(cap.after_confirmation).toMatchObject({
      confirmation: { subject: "body", attribute: "class", equals: "advanced" },
      observed: expect.stringContaining("advanced"),
    });
    expect(cap.after.manifest_ref).toEqual(cap.before.manifest_ref);
    expect(cap.after.snapshot_id).not.toBe(cap.before.snapshot_id);
  });

  test("stable: the stable-geometry operator over the real capture is satisfied", async () => {
    const res = await capture("stable");
    if (!res.ok) throw new Error("stable must capture");
    expect(
      evaluateStableGeometry(resolved(rowsStableRule()), res.value.before, res.value.after).kind,
    ).toBe(OutcomeKind.Satisfied);
  });

  test("shifting: the same nodes, moved rects — the operator over the real capture is violated naming the rows that moved (AC14)", async () => {
    const res = await capture("shifting");
    if (!res.ok)
      throw new Error(
        "shifting must capture (the transition completes; the geometry is what changed)",
      );
    const out = evaluateStableGeometry(
      resolved(rowsStableRule()),
      res.value.before,
      res.value.after,
    );
    expect(out.kind).toBe(OutcomeKind.Violated);
    const text = JSON.stringify(out);
    expect(text).toContain("sequence-row-1");
    expect(text).toContain("sequence-row-2");
    expect(text).toContain("sequence-row-3");
    // NOTE the real `shifting` fixture applies `.advanced .sequence-row{height:64px}` to EVERY row:
    // row-0 grows in height but its top does not move (it is the first row). The declared stable
    // fields are y AND height, so row-0 must appear as a HEIGHT violation only — never a Y drift.
    if (out.kind !== OutcomeKind.Violated) return;
    const moved = out.observed as {
      subject: string;
      field: RectField;
      before: number;
      after: number;
    }[];
    const row0 = moved.filter((m) => m.subject === "sequence-row-0");
    expect(row0.map((m) => m.field)).toEqual([RectField.Height]);
    expect(row0[0]).toMatchObject({ before: 44, after: 64 });
    expect(
      moved
        .filter((m) => m.subject === "sequence-row-1")
        .map((m) => m.field)
        .sort(),
    ).toEqual([RectField.Height, RectField.Y].sort());
  });
});

describe("transition — S12: confirmation never observed (IT9 / AC26)", () => {
  for (const side of ["before", "after"] as const) {
    test(`settled confirmation rejects a stale ${side} state even when the live read succeeded`, async () => {
      await page.setContent('<main><button data-subject="control">Next</button></main>');
      await page.evaluate(side => {
        const button = document.querySelector("button")!;
        button.onclick = () => { document.body.className = "advanced"; };
        window.__caliperReady = ({ generation }) => {
          if (side === "before") button.textContent = "Loading";
          else if (document.body.className === "advanced") document.body.className = "reverted";
          return generation;
        };
      }, side);
      const b = binding();
      const res = await captureTransition(page, {
        binding: { ...b, states: [{ ...b.states[0]!, confirmation: { subject: "control", text: "Next" } }, b.states[1]!] },
        from_state: "default",
        action_id: "advance",
        readiness: { timeout_ms: 2000 },
        manifest_ref: manifestRef(),
      });
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.error.reason).toBe(UnverifiedReason.StateUnreachable);
      expect(res.error.diagnostics[0]?.code).toBe(`${side}-unconfirmed`);
      expect(res.error.diagnostics[0]?.message).toContain(side === "before" ? "text=Loading" : "class=reverted");
      expect(await page.evaluate(() => document.body.className)).toBe(side === "before" ? "" : "reverted");
    });
  }

  test("settled confirmation requires actual text even for an empty expected string", async () => {
    await page.goto(server.url("stable"));
    await page.evaluate(() => { document.querySelector("button")!.textContent = ""; });
    const b = binding();
    const res = await captureTransition(page, {
      binding: { ...b, states: [{ ...b.states[0]!, confirmation: { subject: "control", text: "" } }, b.states[1]!] },
      from_state: "default",
      action_id: "advance",
      readiness: { timeout_ms: 2000 },
      manifest_ref: manifestRef(),
      fieldsFor: () => ({ control: ["resolved_count"], body: ["attribute:class"] }),
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.diagnostics[0]?.code).toBe("before-unconfirmed");
  });

  test("state-unreachable: the click never adds body.advanced → Err state-unreachable, and no after snapshot exists", async () => {
    const res = await capture("state-unreachable", 1500);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.reason).toBe(UnverifiedReason.StateUnreachable);
    expect("after" in res.error).toBe(false);
    expect(JSON.stringify(res.error.diagnostics)).toMatch(/advanced/);
  }, 15000);

  test("IT9: the binding's expected_after_state label cannot stand in for the confirmation — no option accepts it", async () => {
    await page.goto(server.url("state-unreachable"));
    const call = () =>
      captureTransition(page, {
        binding: binding(),
        from_state: "default",
        action_id: "advance",
        manifest_ref: manifestFor("state-unreachable"),
        readiness: { timeout_ms: 500 },
        // @ts-expect-error there is no way to assert the after state from the adapter side
        assume_after_state: true,
      });
    expect(typeof call).toBe("function");
  });

  test("an action id the binding does not declare is a contract-invalid capture, not a click on nothing", async () => {
    await page.goto(server.url("stable"));
    const res = await captureTransition(page, {
      binding: binding(),
      from_state: "default",
      action_id: "teleport",
      manifest_ref: manifestFor("stable"),
      readiness: { timeout_ms: 1000 },
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.reason).toBe(UnverifiedReason.ContractInvalid);
  });

  test("a before state whose confirmation is not observed is state-unreachable before any action is performed", async () => {
    // NOTE the `default` confirmation is `count(control) == 1`; absent-answer still has one control,
    // so use a binding whose default confirmation cannot hold on this fixture.
    const b = binding();
    const impossible = {
      ...b,
      states: [{ ...b.states[0]!, confirmation: { subject: "answer", count: 1 } }, b.states[1]!],
    };
    await page.goto(server.url("absent-answer"));
    const res = await captureTransition(page, {
      binding: impossible,
      from_state: "default",
      action_id: "advance",
      manifest_ref: manifestFor("absent-answer"),
      readiness: { timeout_ms: 1000 },
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.reason).toBe(UnverifiedReason.StateUnreachable);
    expect(await page.evaluate(() => document.body.classList.contains("advanced"))).toBe(false);
  }, 15000);
});

describe("transition — native disabled activation", () => {
  test("uses the browser activation algorithm and observes no click on a disabled button", async () => {
    await page.setContent(
      '<button id="locked" disabled>Locked</button><output id="count">0</output><script>locked.addEventListener("click",()=>count.textContent=String(Number(count.textContent)+1))</script>',
    );
    const base = binding();
    const b = {
      ...base,
      subjects: [
        ...base.subjects,
        {
          semantic_id: "locked",
          locator: "#locked",
          expected_cardinality: { kind: CardinalityKind.One } as const,
        },
      ],
      actions: [
        {
          action_id: "activate-locked",
          action: { kind: ActionKind.NativeDisabledActivate, subject: "locked" } as const,
          expected_after_state: "default",
        },
      ],
    };
    const out = await performAction(page, b, b.actions[0]!, 1000);
    expect(out.ok).toBe(true);
    expect(await page.locator("#count").textContent()).toBe("0");
  });

  test("rejects an enabled control instead of manufacturing no-op evidence", async () => {
    await page.setContent('<button id="enabled">Enabled</button>');
    const base = binding();
    const b = {
      ...base,
      subjects: [
        ...base.subjects,
        {
          semantic_id: "enabled",
          locator: "#enabled",
          expected_cardinality: { kind: CardinalityKind.One } as const,
        },
      ],
      actions: [
        {
          action_id: "activate-enabled",
          action: { kind: ActionKind.NativeDisabledActivate, subject: "enabled" } as const,
          expected_after_state: "default",
        },
      ],
    };
    const out = await performAction(page, b, b.actions[0]!, 1000);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.reason).toBe(UnverifiedReason.ContractInvalid);
  });
});

// ------------------------------------------------------------------ SIS-1769
// proves ADR-0094:D17 (the rules' names are read on their subject's elements in EVERY snapshot — a transition's
//        before and after included) / ADR-0094:D18 / ADR-0092:D2 (no extra navigation) / plan-0624 U6 / KTD9
// Plausible violator: a transition capture that forwards custom_property_reads to one of its two snapshots only
// (the after state's token change would go unread, or the before state's).
describe("transition — custom-property reads ride on both captures (ADR-0094:D17 / KTD9)", () => {
  test("before and after each record the requested reads; the click's token change is observed; the unset name is missing in both", async () => {
    await page.setContent(
      `<!DOCTYPE html><html><body><main>
        <button data-subject="control" style="--dv-tone: #356233" onclick="document.body.className = 'advanced'; this.style.setProperty('--dv-tone', '#634813')">Next</button>
      </main></body></html>`,
    );
    const b = {
      schema_version: "1",
      binding_id: "cp-transition",
      contract_id: "cp-transition",
      consumer_id: "calibration",
      subjects: [
        { semantic_id: "control", locator: 'button[data-subject="control"]', expected_cardinality: { kind: CardinalityKind.One } },
        { semantic_id: "body", locator: "body", expected_cardinality: { kind: CardinalityKind.One } },
      ],
      states: [
        { state_id: "default", setup: [], readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 5000 }, confirmation: { subject: "control", count: 1 } },
        { state_id: "advanced", setup: [], readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 5000 }, confirmation: { subject: "body", attribute: "class", equals: "advanced" } },
      ],
      actions: [{ action_id: "advance", action: { kind: ActionKind.Click, subject: "control" }, expected_after_state: "advanced" }],
      native_control_inventory: { scope_locator: "main" },
    };
    const navigations: string[] = [];
    page.on("framenavigated", (f) => navigations.push(f.url()));
    const res = await captureTransition(page, {
      binding: b as never,
      from_state: "default",
      action_id: "advance",
      manifest_ref: manifestRef(),
      readiness: { timeout_ms: 5000 },
      custom_property_reads: { control: ["--dv-tone", "--dv-unset"] },
    });
    if (!res.ok) throw new Error(`capture failed: ${JSON.stringify(res.error)}`);
    const readsOf = (snap: typeof res.value.before) => (snap.subjects.find((x) => x.semantic_id === "control")?.elements[0] as { custom_properties?: Record<string, { kind: string; value?: string }> } | undefined)?.custom_properties;
    const before = readsOf(res.value.before);
    const after = readsOf(res.value.after);
    expect(before?.["--dv-tone"]?.kind).toBe("value");
    expect(before?.["--dv-tone"]?.value?.trim()).toBe("#356233");
    expect(after?.["--dv-tone"]?.value?.trim()).toBe("#634813");
    expect(before?.["--dv-unset"]).toEqual({ kind: "missing" });
    expect(after?.["--dv-unset"]).toEqual({ kind: "missing" });
    expect(navigations).toEqual([]);
  });
});

// ------------------------------------------------------------------ SIS-1769 review cycle 2 (finding i-nvaw)
// proves ADR-0094:D21 ("refreshes the field each time the session's served-asset records are settled before a
//        capture" — a transition's two snapshots are captures) / ADR-0094:D22 (the faithful case closes, including when
//        a transition action is what imports the module) / plan-0624 PA-5 interface (`settle_served_assets`)
// The on-click page imports the genuine module only when its Draw button is clicked, so the evaluation happens
// between the before and after snapshots; only a settle before the after snapshot can see it.
// Plausible violator: a capture that reads `served_assets()` with no settle — the after snapshot then carries the
// record as filed at response time (not evaluated) and the faithful figure stays open forever.
describe("transition — the served-asset records are settled before EACH snapshot (ADR-0094:D21 / i-nvaw)", () => {
  const BLOCK = 'section[data-component-block-id="component-fixture-0"]';
  const onClickBinding = () => ({
    schema_version: "1",
    binding_id: "module-on-click",
    contract_id: "module-on-click",
    consumer_id: "module-script-outcomes",
    subjects: [
      { semantic_id: "block-host", locator: BLOCK, expected_cardinality: { kind: CardinalityKind.One } },
      { semantic_id: "draw-button", locator: `${BLOCK} button[data-action="draw"]`, expected_cardinality: { kind: CardinalityKind.One } },
    ],
    states: [
      { state_id: "rest", setup: [], readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 8000 }, confirmation: { subject: "block-host", attribute: "data-diagram-face", equals: "pending" } },
      { state_id: "rendered", setup: [], readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 8000 }, confirmation: { subject: "block-host", attribute: "data-diagram-face", equals: "rendered" } },
    ],
    actions: [{ action_id: "draw", action: { kind: ActionKind.Click, subject: "draw-button" }, expected_after_state: "rendered" }],
    native_control_inventory: { scope_locator: BLOCK },
    observed_assets: [moduleObservedAsset()],
  });
  const moduleRecordsOf = (snap: Snapshot) => (snap.environment.served_assets ?? []).filter((r) => r.asset_id === MODULE_ASSET_ID);
  const evaluatedOf = (r: unknown) => (r as { module_evaluated?: boolean }).module_evaluated;
  async function captureOnClick(withSettle: boolean) {
    const observer = observeServedAssets(page, [moduleObservedAsset()]);
    await observer.ready;
    const id = MODULE_SCRIPT_FIXTURES.onClick;
    await page.goto(server.url(id));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="pending"]`, { timeout: 8000 });
    const base = {
      binding: onClickBinding() as never,
      from_state: "rest",
      action_id: "draw",
      manifest_ref: manifestRef({ fixture_id: id, fixture_hash: fixtureHash(fixture(id)), state: "rest" }),
      readiness: { timeout_ms: 8000 },
      served_assets: () => observer.records(),
    };
    const res = withSettle ? await captureTransition(page, { ...base, settle_served_assets: () => observer.settled(5000) }) : await captureTransition(page, base);
    if (!res.ok) throw new Error(`capture failed: ${JSON.stringify(res.error)}`);
    return res.value;
  }

  test("with settle_served_assets: the after snapshot's module record is module_evaluated: true; the before snapshot holds no evaluated module record", async () => {
    const cap = await captureOnClick(true);
    expect(cap.after.state_id).toBe("rendered");
    const after = moduleRecordsOf(cap.after);
    expect(after.length).toBeGreaterThan(0);
    expect(after.some((r) => evaluatedOf(r) === true && (r as { resource_type?: string }).resource_type === "script")).toBe(true);
    for (const r of moduleRecordsOf(cap.before)) expect(evaluatedOf(r)).not.toBe(true);
  });

  test("negative control: the same capture WITHOUT settle_served_assets leaves the after record unevaluated — the hook is what refreshes it", async () => {
    const cap = await captureOnClick(false);
    expect(cap.after.state_id).toBe("rendered");
    const after = moduleRecordsOf(cap.after);
    expect(after.length).toBeGreaterThan(0);
    for (const r of after) expect(evaluatedOf(r)).not.toBe(true);
  });
});

test("an edit cannot carry the live destination confirmation across a change of state", async () => {
  await page.goto(server.url("stable"));
  const result = await captureTransition(page, {
    binding: binding(),
    from_state: "default",
    action_id: "advance",
    manifest_ref: manifestFor("stable"),
    readiness: { timeout_ms: 2000 },
    after_confirmed: () => page.evaluate(() => { document.body.className = "reverted"; }),
  });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.diagnostics[0]).toMatchObject({ code: "after-unconfirmed", message: expect.stringContaining("class=reverted") });
});
