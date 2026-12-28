// proves ADR-0094:D4 (six-step collection; evidence not annotation) / ADR-0094:D1 (collector boundary) / ADR-0094:C-legacy-7
//        SIS-1340:AC11 (pin + stable rendering) / R2 / R13 / R16 / R17 / R18 / R20 / R21 / R22 / R23 / R47 / R52
//        T4 / T5 / I3 / AC15 / AC19 (confirmed viewport) / AC24 / AC25 / AC27 / KTD11 / KTD13
// Real browser, real fixtures served over HTTP (KTD11). A launch failure is the red gate (R52).
// Plausible violators: a collector that snapshots on readiness timeout; one that reports the caller's
// viewport label instead of innerWidth; one that takes the first of two matches; one that records
// `min-height`; one that calls a hidden element's textContent "visible"; one that retries until stable.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Browser, BrowserContext, Page } from "playwright";
import { fixture, fixtureHash, serveFixtures } from "../../fixtures/index";
import type { FixtureServer } from "../../fixtures/index";
import { closeVerifierBrowser, closeVerifierContext, createVerifierContext, createVerifierPage, launchVerifierBrowser } from "../cli/browser-launch";
import { DeliveryEvent, ObservationCapability, UnverifiedReason } from "../core/enums";
import { canonicalJson, sha256Hex } from "../core/identity";
import { OutcomeKind } from "../core/operators/outcome";
import { evaluateComputedStyle } from "../core/operators/computed-style";
import {
  atLeastOne,
  controlsBinding,
  ENVELOPE_V1,
  manifestRef,
  MODULE_SCRIPT_FIXTURES,
  MODULE_SCRIPT_STATES,
  modulePaintRules,
  moduleScriptBinding,
  one,
  resolved,
  STYLE_MEASUREMENT_FIXTURES,
  STYLE_MEASUREMENT_STATE,
  STYLE_MEASUREMENT_SUBJECTS,
  STYLE_RECORD,
  styleMeasurementsBinding,
} from "../core/test-support";
import type { Binding } from "../core/schema/binding-schema";
import { decodeSnapshot } from "../core/schema/snapshot-schema";
import { capabilityEnvelope } from "./capability-envelope";
import { resetScrollForCapture } from "./page-script";
import { collectSnapshot, COLLECTOR_VERSION } from "./snapshot";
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
  context = await createVerifierContext(browser, { viewport: { width: 375, height: 812 }, deviceScaleFactor: 1, locale: "en-US" });
  page = await createVerifierPage(context, browser);
}));
afterEach(bounded(async () => {
  await closeVerifierContext(context, browser);
}));

const binding = () => {
  const b = controlsBinding();
  return { ...b, states: b.states.map((s) => ({ ...s, setup: [] })) };
};
const manifestFor = (id: string) => manifestRef({ fixture_id: id, fixture_hash: fixtureHash(fixture(id)) });
async function snap(id: string, overrides: Partial<Parameters<typeof collectSnapshot>[1]> = {}) {
  await page.goto(server.url(id));
  return collectSnapshot(page, { binding: binding(), state_id: "default", manifest_ref: manifestFor(id), readiness: { timeout_ms: 5000 }, ...overrides });
}
const subjectOf = (s: { subjects: { semantic_id: string; resolved_count: number; elements: unknown[] }[] }, id: string) => s.subjects.find((x) => x.semantic_id === id);

describe("collector — environment is confirmed, not declared (R16 / AC19)", () => {
  test("the snapshot records the ACTUAL 375×812 viewport, scale 1, locale en-US, a Chromium build, fonts ready, and the readiness policy", async () => {
    const res = await snap("faithful");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const env = res.value.environment;
    expect(env.viewport).toEqual({ w: 375, h: 812 });
    expect(env.device_scale).toBe(1);
    expect(env.locale).toBe("en-US");
    expect(env.browser_build).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    expect(env.fonts_ready).toBe(true);
    expect(env.readiness_policy).toEqual({ id: expect.stringMatching(/\S/), timeout_ms: 5000 });
    expect(env.scroll_positions).toEqual({ x: 0, y: 0 });
    expect(res.value.collector_version).toMatch(/\S/);
  });

  test("a 1280×720 context yields a 1280×720 environment for the same call — the collector reads innerWidth, not a label", async () => {
    await closeVerifierContext(context, browser);
    context = await createVerifierContext(browser, { viewport: { width: 1280, height: 720 } });
    page = await createVerifierPage(context, browser);
    const res = await snap("faithful");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.environment.viewport).toEqual({ w: 1280, h: 720 });
  });
});

describe("collector — manifest identity on every snapshot (AC27 / R18)", () => {
  test("the snapshot carries the supplied manifest_ref and a content-derived snapshot_id", async () => {
    const res = await snap("faithful");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.manifest_ref).toEqual(manifestFor("faithful"));
    expect(res.value.snapshot_id).toMatch(/^[0-9a-f]{64}$/);
    expect(res.value.capability_envelope_ref).toBe(capabilityEnvelope.ref);
    expect(res.value.capability_envelope).toEqual(capabilityEnvelope.capabilities);
  });

  test("manifest_ref is a required parameter — there is no overload without it", async () => {
    await page.goto(server.url("faithful"));
    // @ts-expect-error manifest_ref is required (AC27)
    const call = () => collectSnapshot(page, { binding: binding(), state_id: "default", readiness: { timeout_ms: 5000 } });
    expect(typeof call).toBe("function");
  });
});

describe("collector — cardinality is recorded, never first-matched (R18 / R20 / T5)", () => {
  test("faithful: `control` (One) resolves to exactly one element with a fractional rect and computed style", async () => {
    const res = await snap("faithful");
    if (!res.ok) throw new Error("faithful must collect");
    const control = subjectOf(res.value, "control")!;
    expect(control.resolved_count).toBe(1);
    const el = control.elements[0] as { rect: { height: number; width: number }; computed_style: Record<string, string>; text: { text_content: string } };
    expect(el.rect.height).toBeGreaterThanOrEqual(44);
    expect(el.rect.width).toBeGreaterThanOrEqual(64);
    expect(el.computed_style["font_size"]).toBe("12px");
    expect(el.text.text_content).toBe("Next");
  });

  test("raw DOM attributes survive the page-observation to typed-snapshot boundary", async () => {
    const res = await snap("faithful");
    if (!res.ok) throw new Error("faithful must collect");
    const control = subjectOf(res.value, "control")!;
    const el = control.elements[0] as { attributes?: Record<string, string> };
    expect(el.attributes).toMatchObject({ "data-subject": "control", "data-ds": "button" });
  });

  test("absent-answer: `answer` resolves to zero elements and STILL appears with resolved_count 0", async () => {
    const res = await snap("absent-answer");
    if (!res.ok) throw new Error("absent-answer must collect (the missing subject is a row, not a collection failure)");
    expect(subjectOf(res.value, "answer")).toEqual({ semantic_id: "answer", resolved_count: 0, elements: [] });
  });

  test("unannotated: a singular locator that matches two buttons records resolved_count 2 with both elements", async () => {
    const b = binding();
    const ambiguous = { ...b, subjects: [{ semantic_id: "control", locator: "button", expected_cardinality: one }, ...b.subjects.slice(1)] };
    await page.goto(server.url("unannotated"));
    const res = await collectSnapshot(page, { binding: ambiguous, state_id: "default", manifest_ref: manifestFor("unannotated"), readiness: { timeout_ms: 5000 } });
    if (!res.ok) throw new Error("unannotated must collect");
    const control = subjectOf(res.value, "control")!;
    expect(control.resolved_count).toBe(2);
    expect(control.elements).toHaveLength(2);
  });

  test("AtLeastOne over the four sequence rows resolves all four with distinct rects", async () => {
    const b = binding();
    const rows = { ...b, subjects: [...b.subjects, { semantic_id: "rows", locator: ".sequence-row", expected_cardinality: atLeastOne }] };
    await page.goto(server.url("faithful"));
    const res = await collectSnapshot(page, { binding: rows, state_id: "default", manifest_ref: manifestFor("faithful"), readiness: { timeout_ms: 5000 } });
    if (!res.ok) throw new Error("faithful must collect");
    const subject = subjectOf(res.value, "rows")!;
    expect(subject.resolved_count).toBe(4);
    const tops = (subject.elements as { rect: { y: number } }[]).map((e) => e.rect.y);
    expect(new Set(tops).size).toBe(4);
  });
});

describe("collector — unbound native controls need disposition (R21 / AC15)", () => {
  test("unannotated: the extra 22px button is enumerated as unbound; the bound control is not", async () => {
    const res = await snap("unannotated");
    if (!res.ok) throw new Error("unannotated must collect");
    expect(res.value.unbound_native_controls).toHaveLength(1);
    const extra = res.value.unbound_native_controls[0]!;
    expect(extra.tag).toBe("button");
    expect(extra.text_content).toBe("Extra");
    expect(extra.rect.height).toBeGreaterThan(21);
    expect(extra.rect.height).toBeLessThan(23);
  });

  test("faithful: no unbound controls (negative control)", async () => {
    const res = await snap("faithful");
    if (!res.ok) throw new Error("faithful must collect");
    expect(res.value.unbound_native_controls).toEqual([]);
  });
});

describe("collector — visibility facts are separate and bounded (R22 / AC24)", () => {
  test("hidden-answer: textContent is present while css_visible=false and has_layout_box=false", async () => {
    const res = await snap("hidden-answer");
    if (!res.ok) throw new Error("hidden-answer must collect");
    const el = subjectOf(res.value, "answer")!.elements[0] as { text: { text_content: string }; facts: Record<string, boolean> };
    expect(el.text.text_content).toBe("The browser holds the token.");
    expect(el.facts["css_visible"]).toBe(false);
    expect(el.facts["has_layout_box"]).toBe(false);
    expect(el.facts["present"]).toBe(true);
  });

  test("faithful: the answer is css_visible with a layout box, unclipped, unoccluded, untransformed", async () => {
    const res = await snap("faithful");
    if (!res.ok) throw new Error("faithful must collect");
    const el = subjectOf(res.value, "answer")!.elements[0] as { facts: Record<string, boolean> };
    expect(el.facts).toEqual({ present: true, has_layout_box: true, css_visible: true, clipped_by_ancestor: false, occluded_sample: false, transformed: false });
  });

  test("the published envelope lists exactly the Q9 capabilities and excludes occlusion-proof", () => {
    // SIS-1769 (plan-0624 KTD4): the page script's facts changed meaning (drawn marks, raw paint, custom-property reads).
    // SIS-1815 (plan-0648 KTD3): they changed again (style values, vertical excess, boxes, backdrop walk).
    expect(capabilityEnvelope.ref as string).toBe("dv-envelope-7");
    expect(capabilityEnvelope.capabilities).toEqual(
      expect.arrayContaining([ObservationCapability.Presence, ObservationCapability.LayoutBox, ObservationCapability.CssVisible, ObservationCapability.ClippingSimple, ObservationCapability.OcclusionSample]),
    );
    expect(capabilityEnvelope.capabilities).not.toContain(ObservationCapability.OcclusionProof);
    expect(capabilityEnvelope.unsupported.join(" ")).toMatch(/occlusion/i);
  });
});

describe("collector — rendered bounds after transform; no min-height field (R13 / AC11)", () => {
  test("transformed: the control's rendered height is ≈22 with transformed=true, and computed_style has no min-height", async () => {
    const res = await snap("transformed");
    if (!res.ok) throw new Error("transformed must collect");
    const el = subjectOf(res.value, "control")!.elements[0] as { rect: { height: number }; facts: Record<string, boolean>; computed_style: Record<string, string> };
    expect(el.rect.height).toBeGreaterThan(21.5);
    expect(el.rect.height).toBeLessThan(22.5);
    expect(el.facts["transformed"]).toBe(true);
    expect(Object.keys(el.computed_style).filter((k) => /min/i.test(k))).toEqual([]);
  });

  test("rects are raw floats: every coordinate is a finite number and none is NaN", async () => {
    const res = await snap("map-4x4");
    if (!res.ok) throw new Error("map-4x4 must collect");
    for (const s of res.value.subjects) for (const e of s.elements as { rect: Record<string, number> }[]) for (const v of Object.values(e.rect)) expect(Number.isFinite(v)).toBe(true);
  });
});

describe("collector — bounded readiness; timeout is unavailable, never a snapshot (R17 / R23 / I3 / AC25)", () => {
  test("painted style changes keep readiness pending until the transition settles: same rects alone are insufficient", async () => {
    await page.goto(server.url("faithful"));
    await page.evaluate(() => {
      const control = document.querySelector("button") as HTMLElement;
      control.style.backgroundColor = "rgb(1, 2, 3)";
      control.style.transition = "background-color 100ms linear";
      requestAnimationFrame(() => { control.style.backgroundColor = "rgb(4, 5, 6)"; });
    });
    const started = Date.now();
    const res = await collectSnapshot(page, { binding: binding(), state_id: "default", manifest_ref: manifestFor("faithful"), readiness: { timeout_ms: 1500 } });
    expect(res.ok).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(70);
  }, 10000);

  test("a transition on an element that is NOT a measured subject also keeps readiness pending (SIS-1318: the rule row the pointer just left)", async () => {
    await page.goto(server.url("faithful"));
    await page.evaluate(() => {
      const bystander = document.createElement("div");
      bystander.textContent = "bystander";
      bystander.style.backgroundColor = "rgb(1, 2, 3)";
      bystander.style.transition = "background-color 400ms linear";
      document.body.append(bystander);
      requestAnimationFrame(() => { requestAnimationFrame(() => { bystander.style.backgroundColor = "rgb(4, 5, 6)"; }); });
    });
    const started = Date.now();
    const res = await collectSnapshot(page, { binding: binding(), state_id: "default", manifest_ref: manifestFor("faithful"), readiness: { timeout_ms: 3000 } });
    expect(res.ok).toBe(true);
    // the subjects' own rects and styles are still from the first frame; only the document-wide
    // running-animation count holds the streak back until the 400 ms transition finishes
    expect(Date.now() - started).toBeGreaterThanOrEqual(380);
  }, 10000);

  test("required explicit readiness waits for a late mount and fails closed if the handler disappears", async () => {
    await page.goto(server.url("faithful"));
    const b = binding();
    const required = { ...b, states: b.states.map(s => ({ ...s, readiness: { ...s.readiness, policy_id: "app-ack-stable:v1" } })) };
    const capture = () => collectSnapshot(page, { binding: required, state_id: "default", manifest_ref: manifestFor("faithful"), readiness: { timeout_ms: 800 } });
    await page.evaluate(() => {
      setTimeout(() => { window.__caliperReady = ({ generation }) => generation; }, 120);
    });
    const res = await capture();
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.environment.readiness_policy.id).toBe("app-ack-stable:v1");
    await page.evaluate(() => { delete window.__caliperReady; });
    expect((await capture()).ok).toBe(false);
  });

  test("explicit readiness waits for the application's delayed layout, even beyond the old quiet window", async () => {
    await page.goto(server.url("faithful"));
    await page.evaluate(() => {
      Object.assign(window, { __caliperReady: async ({ generation }: { generation: string }) => {
        await new Promise(resolve => setTimeout(resolve, 600));
        document.querySelector<HTMLElement>('[data-subject="control"]')!.style.transform = "translateX(47px)";
        return generation;
      } });
    });
    const res = await collectSnapshot(page, { binding: binding(), state_id: "default", manifest_ref: manifestFor("faithful"), readiness: { timeout_ms: 2000 } });
    if (!res.ok) throw Error(JSON.stringify(res.error));
    const control = subjectOf(res.value, "control")!.elements[0] as { rect: { x: number } };
    expect(control.rect.x).toBeGreaterThanOrEqual(47);
    expect(res.value.environment.readiness_policy.id).toBe("fonts-raf2-stable:v1");
    expect(res.value.diagnostics[0]?.message).toContain("app-ack-stable:v1");
  });

  for (const gap of [false, true]) test(`a component remounted on the resize frame acknowledges with the replacement handler (gap ${gap})`, async () => {
    await page.goto(server.url("faithful"));
    await page.evaluate(gap => {
      const frame = window.requestAnimationFrame.bind(window);
      window.__caliperReady = () => { throw Error("disposed"); };
      window.requestAnimationFrame = callback => frame(time => {
        window.requestAnimationFrame = frame;
        delete window.__caliperReady;
        const mount = () => { window.__caliperReady = ({ generation }) => generation; };
        if (gap) frame(mount);
        else mount();
        callback(time);
      });
    }, gap);
    const res = await collectSnapshot(page, { binding: binding(), state_id: "default", manifest_ref: manifestFor("faithful"), readiness: { timeout_ms: 1500 } });
    expect(res.ok).toBe(true);
  });

  test("explicit readiness rejects a previous acknowledgement after resize", async () => {
    await page.goto(server.url("faithful"));
    await page.evaluate(() => {
      let first: string | undefined;
      Object.assign(window, { __caliperReady: ({ generation }: { generation: string }) => first ??= generation });
    });
    const collect = () => collectSnapshot(page, { binding: binding(), state_id: "default", manifest_ref: manifestFor("faithful"), readiness: { timeout_ms: 1500 } });
    expect((await collect()).ok).toBe(true);
    await page.setViewportSize({ width: 768, height: 1024 });
    const res = await collect();
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.diagnostics[0]?.message).toMatch(/generation/);
  });

  test("explicit readiness cannot pass with a lost acknowledgement", async () => {
    await page.goto(server.url("faithful"));
    await page.evaluate(() => { Object.assign(window, { __caliperReady: () => new Promise(() => {}) }); });
    const res = await collectSnapshot(page, { binding: binding(), state_id: "default", manifest_ref: manifestFor("faithful"), readiness: { timeout_ms: 800 } });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.diagnostics[0]?.code).toBe("readiness-application");
      expect(res.error.page_disposition).toBe("discard");
    }
  });

  test("a delayed layout mutation after a new fixture document loads at desktop settles before its snapshot is captured (CRPS-0423 handoff §4)", async () => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.addInitScript(() => {
      addEventListener("DOMContentLoaded", () => {
        setTimeout(() => {
          const control = document.querySelector('[data-subject="control"]') as HTMLElement | null;
          if (control !== null) control.style.transform = "translateX(47px)";
        }, 300);
      }, { once: true });
    });
    await page.goto(server.url("faithful"));

    const started = Date.now();
    const res = await collectSnapshot(page, {
      binding: binding(),
      state_id: "default",
      manifest_ref: manifestFor("faithful"),
      readiness: { timeout_ms: 1500 },
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Date.now() - started).toBeGreaterThanOrEqual(240);
    const control = subjectOf(res.value, "control")!.elements[0] as { rect: { x: number } };
    expect(control.rect.x).toBeGreaterThanOrEqual(47);
  }, 10000);

  test("font-never-resolves: within a 1500 ms timeout the result is Err readiness-timeout with no snapshot value", async () => {
    await page.goto(server.url("font-never-resolves"));
    const res = await collectSnapshot(page, { binding: binding(), state_id: "default", manifest_ref: manifestFor("font-never-resolves"), readiness: { timeout_ms: 1500 } });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.reason).toBe(UnverifiedReason.ReadinessTimeout);
    expect("subjects" in res.error).toBe(false);
    expect(JSON.stringify(res.error.diagnostics)).toMatch(/font/i);
  }, 15000);

  test("unstable-geometry (subjects move every frame): readiness-timeout — the sampler never sees two equal frames and never retries for a convenient one", async () => {
    await page.goto(server.url("unstable-geometry"));
    const started = Date.now();
    const res = await collectSnapshot(page, { binding: binding(), state_id: "default", manifest_ref: manifestFor("unstable-geometry"), readiness: { timeout_ms: 1500 } });
    const elapsed = Date.now() - started;
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.reason).toBe(UnverifiedReason.ReadinessTimeout);
    expect(elapsed).toBeLessThan(6000); // bounded by the timeout, not by a retry loop
  }, 15000);

  // NOTE ADR-0094:D125 — a re-confirmation's collection observes only the confirmation's subject, but waits for the
  // readiness a full collection waits for. Plausible violators: narrowing the binding (readiness then watches only the
  // confirmed subject, and the page is left less settled than after a capture); observing everything anyway.
  test("confirmation_only still waits on every bound subject: a page whose other subject never holds still is readiness-timeout", async () => {
    await page.goto(server.url("unstable-geometry"));
    const res = await collectSnapshot(page, { binding: binding(), state_id: "default", manifest_ref: manifestFor("unstable-geometry"), readiness: { timeout_ms: 1500 }, confirmation_only: { subject: "answer" } });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.reason).toBe(UnverifiedReason.ReadinessTimeout);
  }, 15000);

  // `unannotated` holds one unbound native control (its "Extra" button), so a full collection's inventory is not empty
  // and the narrow one's `[]` can fail: on `faithful` both are `[]`, and a collector that kept the inventory passed.
  test("confirmation_only observes the one subject a confirmation reads, and no control inventory", async () => {
    const full = await snap("unannotated");
    const narrow = await snap("unannotated", { confirmation_only: { subject: "control" } });
    expect(full.ok && narrow.ok).toBe(true);
    if (!full.ok || !narrow.ok) return;
    expect(full.value.subjects.length).toBeGreaterThan(1);
    expect(full.value.unbound_native_controls).toHaveLength(1);
    expect(narrow.value.subjects.map((x) => x.semantic_id)).toEqual(["control"]);
    expect(subjectOf(narrow.value, "control")?.resolved_count).toBe(subjectOf(full.value, "control")?.resolved_count ?? -1);
    expect(narrow.value.subjects[0]?.elements[0]?.text).toEqual(full.value.subjects.find((x) => x.semantic_id === "control")?.elements[0]?.text ?? { text_content: "<absent>" });
    expect(narrow.value.unbound_native_controls).toEqual([]);
  }, 15000);

  test("faithful becomes ready well inside the timeout (negative control)", async () => {
    const res = await snap("faithful", { readiness: { timeout_ms: 1500 } });
    expect(res.ok).toBe(true);
  });
});

describe("collector — repeatability (R47)", () => {
  test("a late optional handler cannot change the identity of an identical rendering", async () => {
    await page.goto(server.url("faithful"));
    const collect = () => collectSnapshot(page, { binding: binding(), state_id: "default", manifest_ref: manifestFor("faithful"), readiness: { timeout_ms: 2000 } });
    const a = await collect();
    await page.evaluate(() => { window.__caliperReady = ({ generation }) => generation; });
    const b = await collect();
    if (!a.ok || !b.ok) throw Error("both renderings should collect");
    expect(b.value.snapshot_id).toBe(a.value.snapshot_id);
    expect(b.value.diagnostics[0]?.message).toContain("app-ack-stable:v1");
    const { manifest_ref, state_id, subjects, unbound_native_controls } = b.value;
    const { load_identity: _load, ...recorded } = b.value.environment;
    const body = { manifest_id: manifest_ref.manifest_id, state_id, subjects, unbound_native_controls, environment: { ...recorded, timings: {} } };
    expect(sha256Hex(canonicalJson(body))).toBe(b.value.snapshot_id);
  });

  test("three snapshots of faithful are semantically identical: same subjects and same snapshot_id", async () => {
    const a = await snap("faithful");
    const b = await snap("faithful");
    const c = await snap("faithful");
    if (!a.ok || !b.ok || !c.ok) throw new Error("faithful must collect");
    expect(b.value.subjects).toEqual(a.value.subjects);
    expect(c.value.subjects).toEqual(a.value.subjects);
    expect(b.value.snapshot_id).toBe(a.value.snapshot_id);
    expect(c.value.snapshot_id).toBe(a.value.snapshot_id);
  });
});

// ------------------------------------------------------------------ SIS-1341
// proves SIS-1341:AC3 (R17: served-asset identity on the snapshot) / R47 / KTD5 (the observer sits BESIDE the environment)
// The collector accepts the observer's records as an option and stamps them verbatim; it does not derive
// them from the page (F5: the network layer is a different witness). The literal record below is the
// ServedAssetRecord shape; assets.test.ts exercises the real observer.
describe("collector — served_assets option is stamped into the environment (R17 / KTD5)", () => {
  const record = { asset_id: "layout-worker", url: `${server?.url("faithful") ?? "http://127.0.0.1"}/layout-worker.js`, delivery: DeliveryEvent.Response, status: 200, sha256: "d2".repeat(32), size: 1024, worker_started: true };

  test("with served_assets the environment carries the records verbatim; without, the field is absent", async () => {
    const withAssets = await snap("faithful", { served_assets: [record] } as never);
    const without = await snap("faithful");
    if (!withAssets.ok || !without.ok) throw new Error("faithful must collect");
    expect(withAssets.value.environment.served_assets).toEqual([record]);
    expect(without.value.environment.served_assets).toBeUndefined();
  });

  test("R47: served_assets change the snapshot_id (identity covers everything the run observed)", async () => {
    const withAssets = await snap("faithful", { served_assets: [record] } as never);
    const without = await snap("faithful");
    if (!withAssets.ok || !without.ok) throw new Error("faithful must collect");
    expect(withAssets.value.snapshot_id).not.toBe(without.value.snapshot_id);
    expect(withAssets.value.subjects).toEqual(without.value.subjects);
  });

  test("an empty served_assets list is recorded as an empty list, distinct from 'not observed' (undefined)", async () => {
    const empty = await snap("faithful", { served_assets: [] } as never);
    if (!empty.ok) throw new Error("faithful must collect");
    expect(empty.value.environment.served_assets).toEqual([]);
  });
});

// SIS-1367 #8 — a stroked straight SVG segment has a zero-thickness bounding box (getBoundingClientRect
// excludes the stroke) yet paints; requiring both dimensions made every straight edge unmeasurable, so a
// `connects` rule could never judge it. FAILED on master.
describe("collector — SVG geometry: a straight stroked path has a layout box (SIS-1367 #8)", () => {
  test("worker-outcomes-faithful: a horizontal edge path reports has_layout_box true with a zero-height, positive-width rect; the node rect and its label keep both dimensions", async () => {
    const { workerOutcomesBinding, WORKER_OUTCOMES_STATES } = await import("../core/test-support");
    const b = workerOutcomesBinding();
    const healthy = b.states.find((s) => s.state_id === WORKER_OUTCOMES_STATES.healthy)!;
    await page.goto(server.url("worker-outcomes-faithful"));
    await page.waitForSelector('figure[data-diagram-face="rendered"]', { timeout: 5000 });
    const res = await collectSnapshot(page, { binding: { ...b, states: [{ ...healthy, setup: [] }] }, state_id: WORKER_OUTCOMES_STATES.healthy, manifest_ref: manifestFor("worker-outcomes-faithful"), readiness: { timeout_ms: 5000 } });
    if (!res.ok) throw new Error(`worker-outcomes-faithful must collect: ${JSON.stringify(res.error)}`);
    const edge = subjectOf(res.value, "edge-browser-sync")!.elements[0] as { rect: { width: number; height: number }; facts: Record<string, boolean>; svg_subpaths?: number };
    expect(edge.rect.width).toBeGreaterThan(0);
    expect(edge.rect.height).toBe(0);
    expect(edge.facts["has_layout_box"]).toBe(true);
    // One continuous `M … L …` path; a non-SVG element records no subpath count.
    expect(edge.svg_subpaths).toBe(1);
    expect((subjectOf(res.value, "block-host")!.elements[0] as { svg_subpaths?: number }).svg_subpaths).toBeUndefined();
    const node = subjectOf(res.value, "node-browser")!.elements[0] as { rect: { width: number; height: number }; facts: Record<string, boolean> };
    expect(node.rect.height).toBeGreaterThan(0);
    expect(node.facts["has_layout_box"]).toBe(true);
    const label = subjectOf(res.value, "node-browser-label")!.elements[0] as { text: { text_content: string }; facts: Record<string, boolean> };
    expect(label.text.text_content).toBe("Browser");
    expect(label.facts["css_visible"]).toBe(true);
  });
});

// ------------------------------------------------------------------ SIS-1769
// proves ADR-0094:D11 (the envelope declares the drawn-mark fact and its limit; the collector records a count on
//        every observed element) / ADR-0094:D15 (the raw paint strings ride in the same capture) / ADR-0094:D17
//        (the rules' custom-property names are read on their subjects) / ADR-0094:D4 / ADR-0094:D7 (real browser,
//        real served module) / ADR-0092:D2 (one capture, one session) / plan-0624 U3 / U5 / U6 / KTD3 / KTD4
// Plausible violators: a new ObservationCapability for the count (a rule could "require" a fact no operator reads,
// and every stamped capability list would change); an envelope that keeps its old ref while its facts change
// meaning; a collector whose count never reaches the snapshot.
describe("collector — the envelope and version declare the new facts without a new capability (ADR-0094:D11 / KTD4)", () => {
  test("collector version 8, envelope ref dv-envelope-7, and the capabilities list unchanged", () => {
    expect(COLLECTOR_VERSION as string).toBe("8");
    expect(capabilityEnvelope.ref as string).toBe("dv-envelope-7");
    expect([...capabilityEnvelope.capabilities]).toEqual(ENVELOPE_V1);
  });

  test("the envelope declares the drawn-mark count as a fact, and its limit as one unsupported line: canvas, images and closed shadow roots are not counted", () => {
    const declared = Object.entries(capabilityEnvelope).filter(([k]) => !["ref", "capabilities", "unsupported"].includes(k));
    expect(JSON.stringify(declared)).toMatch(/drawn[ _-]?marks?/i);
    const limit = capabilityEnvelope.unsupported.filter((line) => /canvas/i.test(line) && /image|img/i.test(line) && /closed shadow/i.test(line));
    expect(limit).toHaveLength(1);
  });
});

describe("collector — the module-script family's figure, captured for real (ADR-0094:D11 / D15 / D17 / U1 pages)", () => {
  const MODULE_BLOCK = 'section[data-component-block-id="component-fixture-0"]';
  const moduleBinding = () => {
    const b = moduleScriptBinding();
    return { ...b, states: b.states.map((st) => ({ ...st, setup: [] })) };
  };
  const reads = { "block-host": ["--dv-accent", "--dv-surface", "--dv-unset"] };
  async function moduleSnap(id: string, face: "rendered" | "error" = "rendered") {
    await page.goto(server.url(id));
    await page.waitForSelector(`${MODULE_BLOCK}[data-diagram-face="${face}"]`, { timeout: 8000 });
    const res = await collectSnapshot(page, { binding: moduleBinding(), state_id: MODULE_SCRIPT_STATES.healthy, manifest_ref: manifestRef({ fixture_id: id, fixture_hash: fixtureHash(fixture(id)), state: MODULE_SCRIPT_STATES.healthy }), readiness: { timeout_ms: 5000 }, custom_property_reads: reads });
    if (!res.ok) throw new Error(`${id} must collect: ${JSON.stringify(res.error)}`);
    return res.value;
  }
  const marksOf = (snap: Awaited<ReturnType<typeof moduleSnap>>, id: string) => snap.subjects.find((x) => x.semantic_id === id)?.elements.map((el) => (el as { drawn_marks?: number }).drawn_marks);

  test("faithful: the figure subject holds the module's drawn marks (≥ the four authored marks); the snapshot carries collector 8 / dv-envelope-7 and decodes", async () => {
    const snap = await moduleSnap(MODULE_SCRIPT_FIXTURES.faithful);
    const [count] = marksOf(snap, "rendered-face") ?? [];
    expect(count).toBeGreaterThanOrEqual(4);
    expect(marksOf(snap, "mark-accent")).toEqual([1]);
    expect(snap.collector_version).toBe("8");
    expect(snap.capability_envelope_ref).toBe("dv-envelope-7");
    expect(decodeSnapshot(JSON.parse(JSON.stringify(snap))).ok).toBe(true);
  });

  test("empty-figure: the rendered face and its sized svg are present, the count is 0 (an HTML element with no mark counts 0, never undefined)", async () => {
    const snap = await moduleSnap(MODULE_SCRIPT_FIXTURES.emptyFigure);
    expect(marksOf(snap, "rendered-face")).toEqual([0]);
    expect(snap.subjects.find((x) => x.semantic_id === "figure-svg")?.resolved_count).toBe(1);
    expect(marksOf(snap, "block-host")).toEqual([0]);
  });

  test("the stub-at-another-hash and fetched-bytes pages draw a canned figure (count > 0) — so they stay open for the hash and resource-type reasons, not for drawing", async () => {
    for (const id of [MODULE_SCRIPT_FIXTURES.stubOtherHash, MODULE_SCRIPT_FIXTURES.fetchedBytes]) {
      const [count] = marksOf(await moduleSnap(id), "rendered-face") ?? [];
      expect({ id, drew: (count ?? 0) > 0 }).toEqual({ id, drew: true });
    }
  });

  test("the stub-on-its-error-face page shows the error face and no figure", async () => {
    const snap = await moduleSnap(MODULE_SCRIPT_FIXTURES.stubErrorFace, "error");
    expect(snap.subjects.find((x) => x.semantic_id === "rendered-face")?.resolved_count).toBe(0);
    expect(snap.subjects.find((x) => x.semantic_id === "error-face")?.resolved_count).toBe(1);
  });

  test("ADR-0094:D15 / D16 on the strings real Chromium recorded: accent fill, dashed and solid strokes pass; the paint-server fill is capability-unsupported", async () => {
    const snap = await moduleSnap(MODULE_SCRIPT_FIXTURES.faithful);
    const outcome = (rule_id: string) => evaluateComputedStyle(resolved(modulePaintRules().find((r) => r.rule_id === rule_id)!), snap);
    expect(outcome("ms-accent-fill").kind).toBe(OutcomeKind.Satisfied);
    expect(outcome("ms-dashed-stroke").kind).toBe(OutcomeKind.Satisfied);
    expect(outcome("ms-solid-stroke").kind).toBe(OutcomeKind.Satisfied);
    expect(outcome("ms-gradient-fill")).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported });
    const gradient = snap.subjects.find((x) => x.semantic_id === "mark-gradient")?.elements[0]?.computed_style as Record<string, string | undefined> | undefined;
    expect(gradient?.["fill"] ?? "").toMatch(/^url\(/);
  });

  test("ADR-0094:D17 / D18 on the faithful page: the host's token reads pass and the requested unset name is recorded missing, so its rule fails", async () => {
    const snap = await moduleSnap(MODULE_SCRIPT_FIXTURES.faithful);
    const host = snap.subjects.find((x) => x.semantic_id === "block-host")?.elements[0] as { custom_properties?: Record<string, unknown> } | undefined;
    expect(host?.custom_properties?.["--dv-unset"]).toEqual({ kind: "missing" });
    expect(evaluateComputedStyle(resolved(modulePaintRules().find((r) => r.rule_id === "ms-tokens")!), snap).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(resolved(modulePaintRules().find((r) => r.rule_id === "ms-unset-token")!), snap).kind).toBe(OutcomeKind.Violated);
  });
});

// ------------------------------------------------------------------ SIS-1816
// proves ADR-0094:D54 (as D4 confirms the viewport, the run confirms the text size before it captures, reading the
//        confirmation from the page without editing it; a size it cannot confirm is a collection failure for that
//        capture, never a capture at another size; each snapshot's environment records its text size) / ADR-0094:D53
//        (the browser default is 16) · plan-0649 U7 / KTD10
// Real Chromium, one page per test (the suite's shared browser). The size is applied HERE with the DevTools call the
// run uses (`Page.setFontSizes`, `standard` only), so the test isolates the collector's confirmation from the driver.
// Plausible violators: a collector that stamps the requested size into the environment without reading the page
// (the "expects 20 on a page at 16" case passes as 20); a probe that edits the page (an inline root font size —
// media queries do not move, ADR-0094:PA-8); a failure that falls back to a capture at 16.
describe("collector — a text size is confirmed from the page, never assumed (ADR-0094:D54 / KTD10)", () => {
  const collectExpecting = (text_size_px: number) =>
    collectSnapshot(page, { binding: binding(), state_id: "default", manifest_ref: manifestFor("faithful"), readiness: { timeout_ms: 5000 }, text_size_px } as Parameters<typeof collectSnapshot>[1]);
  const applySize = async (standard: number) => {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Page.setFontSizes", { fontSizes: { standard } });
  };
  const sizeOf = (env: unknown) => (env as { readonly text_size_px?: number }).text_size_px;

  test("after the DevTools call sets 20, a collection expecting 20 confirms it and records environment.text_size_px = 20", async () => {
    await page.goto(server.url("faithful"));
    await applySize(20);
    const res = await collectExpecting(20);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(sizeOf(res.value.environment)).toBe(20);
    expect(decodeSnapshot(JSON.parse(JSON.stringify(res.value))).ok).toBe(true);
    // the confirmation reads the page and leaves it unedited (no inline root font size, ADR-0094:PA-8 (b))
    expect(await page.evaluate(() => document.documentElement.getAttribute("style"))).toBeNull();
  });

  test("a collection expecting 20 on a page still at 16 is a capability-unsupported failure — never a snapshot recorded at 16 or at 20", async () => {
    await page.goto(server.url("faithful"));
    const res = await collectExpecting(20);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.reason).toBe(UnverifiedReason.CapabilityUnsupported);
  });

  test("a collection expecting 16 on a page set to 20 is refused the same way (the probe reads the page, not the request)", async () => {
    await page.goto(server.url("faithful"));
    await applySize(20);
    const res = await collectExpecting(16);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.reason).toBe(UnverifiedReason.CapabilityUnsupported);
  });

  test("ADR-0094:D53: at the browser default a collection expecting 16 confirms and records 16, with no DevTools call", async () => {
    await page.goto(server.url("faithful"));
    const res = await collectExpecting(16);
    expect(res.ok).toBe(true);
    if (res.ok) expect(sizeOf(res.value.environment)).toBe(16);
  });
});

// ------------------------------------------------------------------ SIS-1815
// proves ADR-0094:D45 (the envelope changes its ref and declares the new facts and their limits; its capability list
//        does not change) / ADR-0094:D48 (an excess under 1 px can read 0, and the envelope says so) / ADR-0094:D51 (the
//        sample's limit: seen only by the sample, only on screen, not under pointer-events: none) / ADR-0094:D52 (the
//        calibration pages, captured for real, carry every record) / ADR-0094:D4 / ADR-0094:D7 / plan-0648 U3 / U4 / KTD3
// Plausible violators: a new ObservationCapability for the records (a rule could "require" a fact no operator checks,
// and every stamped capability list would change); an envelope that keeps its ref while its facts change meaning; a
// collector whose new records never reach the snapshot; a calibration page whose subject renders the wrong shape.
describe("collector — the envelope declares collector 4's facts and limits without a new capability (ADR-0094:D45 / plan-0648 KTD3)", () => {
  test("the envelope declares the user-select record, the vertical excess, the content and padding boxes, and the contrast observation as facts", () => {
    const declared = JSON.stringify(Object.entries(capabilityEnvelope).filter(([k]) => !["ref", "capabilities", "unsupported"].includes(k)));
    for (const fact of [/user[ _-]?select/i, /overflow[ _-]?y|vertical/i, /content[ _-]?box/i, /padding[ _-]?box/i, /contrast/i]) expect({ fact: String(fact), declared: fact.test(declared) }).toEqual({ fact: String(fact), declared: true });
  });

  test("the envelope's unsupported list names the sample's limit and the whole-pixel excess, and still names canvas, images and closed shadow roots together on exactly one line", () => {
    const lines = capabilityEnvelope.unsupported;
    expect(lines.filter((l) => /sample/i.test(l) && /pointer-events/i.test(l))).toHaveLength(1);
    expect(lines.filter((l) => /excess/i.test(l) && /1\s?px|whole[ -]pixel/i.test(l))).toHaveLength(1);
    expect(lines.filter((l) => /canvas/i.test(l) && /image|img/i.test(l) && /closed shadow/i.test(l))).toHaveLength(1);
    expect([...capabilityEnvelope.capabilities]).toEqual(ENVELOPE_V1);
  });
});

describe("collector — the style-measurements calibration pages, captured for real (ADR-0094:D52 / plan-0648 U1)", () => {
  const smBinding = () => {
    const b = styleMeasurementsBinding();
    return { ...b, states: b.states.map((st) => ({ ...st, setup: [] })) };
  };
  async function smSnap(id: string) {
    await page.goto(server.url(id));
    const res = await collectSnapshot(page, { binding: smBinding(), state_id: STYLE_MEASUREMENT_STATE, manifest_ref: manifestRef({ fixture_id: id, fixture_hash: fixtureHash(fixture(id)), state: STYLE_MEASUREMENT_STATE }), readiness: { timeout_ms: 5000 } });
    if (!res.ok) throw new Error(`${id} must collect: ${JSON.stringify(res.error)}`);
    return res.value;
  }
  type Rec = { user_select?: { computed: string; resolved: string }; boxes?: { kind: string; reason?: string; content_box?: { width: number; height: number }; padding_box?: { width: number; height: number } }; contrast?: { kind: string; reason?: string; sample?: string }; computed_style: Record<string, string | undefined> };
  const recOf = (snap: Awaited<ReturnType<typeof smSnap>>, id: string) => snap.subjects.find((x) => x.semantic_id === id)?.elements[0] as unknown as Rec | undefined;

  test("faithful: every subject resolves exactly one element, the snapshot is collector 8 / dv-envelope-7 and decodes", async () => {
    const snap = await smSnap(STYLE_MEASUREMENT_FIXTURES.faithful);
    for (const id of STYLE_MEASUREMENT_SUBJECTS) expect({ id, count: snap.subjects.find((x) => x.semantic_id === id)?.resolved_count }).toEqual({ id, count: 1 });
    expect(snap.collector_version).toBe("8");
    expect(snap.capability_envelope_ref).toBe("dv-envelope-7");
    expect(decodeSnapshot(JSON.parse(JSON.stringify(snap))).ok).toBe(true);
  });

  test("faithful: the gutter's auto resolves none, the boxes subject measures 200×40 inside 220×60, the rotation subject records rotate 90deg, and every contrast subject is walked over its solid wrapper", async () => {
    const snap = await smSnap(STYLE_MEASUREMENT_FIXTURES.faithful);
    expect(recOf(snap, "user-select")?.user_select).toEqual({ computed: "auto", resolved: "none" });
    const boxes = recOf(snap, "boxes")?.boxes;
    expect({ kind: boxes?.kind, content: [boxes?.content_box?.width, boxes?.content_box?.height], padding: [boxes?.padding_box?.width, boxes?.padding_box?.height] }).toEqual({ kind: STYLE_RECORD.boxKind.measured, content: [200, 40], padding: [220, 60] });
    expect(recOf(snap, "rotation")?.computed_style["rotate"]).toBe("90deg");
    for (const id of ["contrast-pair", "contrast-translucent", "over-gradient", "over-image", "translucent-stack", "opacity-ancestor", "positioned-sibling", "zero-size", "color-mix-backdrop"]) {
      expect({ id, kind: recOf(snap, id)?.contrast?.kind }).toEqual({ id, kind: STYLE_RECORD.contrastKind.walked });
    }
    expect(recOf(snap, "positioned-sibling")?.contrast?.sample).toBe(STYLE_RECORD.contrastSample.ran);
  });

  test("violating: each refusal subject records its own reason, and the zero-size subject measures zero boxes", async () => {
    const snap = await smSnap(STYLE_MEASUREMENT_FIXTURES.violating);
    const C = STYLE_RECORD.contrastRefusal;
    for (const [id, reason] of [["over-gradient", C.backgroundImage], ["over-image", C.backgroundImage], ["translucent-stack", C.noOpaqueLayer], ["opacity-ancestor", C.compositing], ["positioned-sibling", C.foreignPainter], ["zero-size", C.notPainted]] as const) {
      expect({ id, kind: recOf(snap, id)?.contrast?.kind, reason: recOf(snap, id)?.contrast?.reason }).toEqual({ id, kind: STYLE_RECORD.contrastKind.refused, reason });
    }
    const zero = recOf(snap, "zero-size")?.boxes;
    expect({ kind: zero?.kind, width: zero?.content_box?.width, height: zero?.content_box?.height }).toEqual({ kind: STYLE_RECORD.boxKind.measured, width: 0, height: 0 });
    expect(recOf(snap, "user-select")?.user_select?.resolved).toBe("text");
    expect(recOf(snap, "max-height-infinite")?.computed_style["max_height"]).toBe("3.35544e+07px");
  });
});

// ======================================================= SIS-1817 scope membership (ADR-0094:D75 / ADR-0094:D4 / plan-0650 U2 / KTD4)
// proves ADR-0094:D75 (membership is DOM containment in the composed tree, crossing open shadow roots) / ADR-0094:D4
// (a new collected fact, declared in the envelope with its limit) · plan-0650 KTD4 (recorded only for the scope
// subjects the rules name; a run naming none records no `scopes` key).
// Plausible violators: containment by rect overlap (the part drawn outside its row's box loses its row, and the
// overlapping sibling-row element gains one); `parentElement` only (the shadow part loses its host row); recording for
// every subject whatever the rules name (the no-scope snapshot gains a key and its snapshot_id moves).
// NOTE test_writer (SIS-1817): the collector receives the scope ids as `scope_reads` (plan-0650 KTD4); the cast adds it
// until `CollectOptions` declares it. The page is set inline (no fixture file: the bytes are this test's own).
const SCOPE_PAGE = `<!doctype html><meta charset="utf-8"><style>body{margin:0}.row{position:relative;height:40px;width:300px}.name{display:inline-block;width:60px;height:20px}</style>
<button data-subject="control">Next</button>
<main>
  <div class="row" id="r0"><span class="name" data-subject="name">a</span></div>
  <div class="row" id="r1"><span class="name" data-subject="name" style="position:absolute;top:200px;left:0">drawn outside its row</span></div>
  <div class="row" id="r2"><div class="row" id="r2-inner"><span class="name" data-subject="name">nested</span></div></div>
  <div class="row" id="r3"><span id="host"></span></div>
  <span class="name" data-subject="name" style="position:absolute;top:0;left:0">outside every row, drawn over row 0</span>
</main>
<script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = '<span class="name" data-subject="name">in shadow</span>';</script>`;
const scopeBindingForCollector = () => {
  const b = binding();
  return { ...b, subjects: [...b.subjects, { semantic_id: "row", locator: ".row", expected_cardinality: atLeastOne }, { semantic_id: "name", locator: '[data-subject="name"]', expected_cardinality: atLeastOne }] };
};
type ScopedEl = { readonly text: { readonly text_content: string }; readonly scopes?: Readonly<Record<string, readonly number[]>> };
async function scopeSnap(scope_reads: readonly string[] | undefined, html: string = SCOPE_PAGE) {
  await page.setContent(html);
  const opts = { binding: scopeBindingForCollector(), state_id: "default", manifest_ref: manifestRef(), readiness: { timeout_ms: 5000 }, ...(scope_reads === undefined ? {} : { scope_reads }) };
  const res = await collectSnapshot(page, opts as Parameters<typeof collectSnapshot>[1]);
  if (!res.ok) throw new Error(`collection failed: ${JSON.stringify(res.error)}`);
  return res.value;
}
const elementsOf = (s: { subjects: readonly { semantic_id: string; elements: readonly unknown[] }[] }, id: string) => (s.subjects.find((x) => x.semantic_id === id)?.elements ?? []) as readonly ScopedEl[];
const scopesByText = (s: Parameters<typeof elementsOf>[0]) => Object.fromEntries(elementsOf(s, "name").map((e) => [e.text.text_content, e.scopes?.["row"]]));

describe("collector — scope membership is DOM containment in the composed tree (ADR-0094:D75 / plan-0650 KTD4)", () => {
  // `.row` in document order: r0, r1, r2, r2-inner, r3 → indexes 0..4.
  test("each name lists the rows that contain it: r0's [0]; the one drawn outside r1's box still [1]; the nested one [2, 3]; the shadow one its host's row [4]; the one outside every row []", async () => {
    const s = await scopeSnap(["row"]);
    expect(scopesByText(s)).toEqual({ a: [0], "drawn outside its row": [1], nested: [2, 3], "in shadow": [4], "outside every row, drawn over row 0": [] });
  });

  test("a scope element lists its own index, and a nested one also its ancestor's (r2-inner: [2, 3])", async () => {
    const rows = elementsOf(await scopeSnap(["row"]), "row");
    expect(rows.map((e) => e.scopes?.["row"])).toEqual([[0], [1], [2], [2, 3], [4]]);
  });

  test("KTD4: a run naming no scope records no `scopes` key on any element, and its snapshot id equals the one with scope_reads []", async () => {
    const none = await scopeSnap(undefined);
    const empty = await scopeSnap([]);
    expect(none.subjects.flatMap((sub) => sub.elements).some((e) => "scopes" in (e as object))).toBe(false);
    expect(none.snapshot_id).toBe(empty.snapshot_id);
    const scoped = await scopeSnap(["row"]);
    expect(scoped.snapshot_id).not.toBe(none.snapshot_id);
  });

  test("the scoped snapshot decodes, stamped collector 8", async () => {
    const s = await scopeSnap(["row"]);
    expect(s.collector_version).toBe("8");
    expect(decodeSnapshot(JSON.parse(JSON.stringify(s))).ok).toBe(true);
  });

  // NOTE review finding i-0v9s — the composed tree places a slotted light-DOM node at its assigned slot. A host's open
  // shadow root holds two `.row`s, each wrapping a named slot; the host's light children are assigned to them. In the
  // DOM their parent is the host (no row), so a walk that ignores slot assignment loses the row.
  const SLOT_PAGE = `<!doctype html><meta charset="utf-8"><style>body{margin:0}</style><button data-subject="control">Next</button>
<main><div id="list"><span data-subject="name" slot="first">slotted into row 0</span><span data-subject="name" slot="second">slotted into row 1</span></div>
<span data-subject="name">outside the list</span></main>
<script>document.getElementById("list").attachShadow({ mode: "open" }).innerHTML = '<div class="row"><slot name="first"></slot></div><div class="row"><slot name="second"></slot></div>';</script>`;
  test("ADR-0094:D75: a light-DOM part assigned to a slot inside a shadow-root row belongs to that row (row 0 / row 1 by its slot), and a part outside the host belongs to none", async () => {
    const s = await scopeSnap(["row"], SLOT_PAGE);
    expect(elementsOf(s, "row")).toHaveLength(2);
    expect(scopesByText(s)).toEqual({ "slotted into row 0": [0], "slotted into row 1": [1], "outside the list": [] });
  });

  test("ADR-0094:D4: the envelope dv-envelope-7 declares scope membership and its closed-shadow-root limit, with the capability list unchanged", () => {
    expect(capabilityEnvelope.ref as string).toBe("dv-envelope-7");
    expect(capabilityEnvelope.declared_facts.some((f) => f.startsWith("scopes"))).toBe(true);
    expect(capabilityEnvelope.unsupported.some((u) => /closed shadow root/.test(u) && /scope/.test(u))).toBe(true);
    expect(capabilityEnvelope.capabilities).toEqual(ENVELOPE_V1);
  });
});

// ======================================================= SIS-1819 the fade, the accessibility snapshot and document order
// proves ADR-0094:D97 (as amended in place by ADR-0094:PA-30: the computed `mask-image` and the seven mask-geometry
//        properties of each observed element, as the browser serializes them; a geometry-only mask is recorded too) /
//        ADR-0094:D100 (`scroll_left_px`, the browser's `scrollLeft`, on each observed element, read in the observation,
//        so a reset scroller reads 0 on the next collection) / ADR-0094:D88 (for each element of each subject an
//        accessibility-outline rule names, the string `locator.ariaSnapshot()` returns for that element, at most 65,536
//        UTF-16 code units, beside `aria_snapshot_truncated`; the collector version and the envelope ref change, and the
//        envelope declares the fact and its limits: `false` states are not written, and nothing the browser excludes
//        from the accessibility tree is seen) / ADR-0094:D84 (document order, recorded for the subjects a text form
//        names) / ADR-0094:D4 (facts collected for the rules that read them: a run naming no text form gains no key) /
//        ADR-0094:D1 · plan-0652 U4 / KTD4 / KTD5 / KTD7
// Plausible violators: the mask recorded only on requested subjects, or only where `mask-image` is not `none` (the
// geometry-only element would record nothing, and a sized mask over an image-less element would hide unread);
// `scroll_left_px` read after a capture reset (always 0); one page snapshot cut up by position, or every subject
// snapshotted (the `card` and `m-plain` elements would gain a key, ADR-0094:PA-25); snapshots paired to elements by
// position after the DOM moved; `ariaSnapshot()` with no timeout (a hang under the deadline); a truncated snapshot
// kept whole or dropped; `document_order` written on every element (the master snapshots' ids would move).
//
// NOTE test_writer (SIS-1819): the collector receives `text_reads` (subject ids: they gain `document_order`)
// and `aria_reads` (subject ids: they gain `aria_snapshot`) beside SIS-1817's `scope_reads`; the casts add
// them until `CollectOptions` declares them. The field names on the element are the shared wire shapes
// (`computed_style.mask_image`, `mask_geometry.{mask_size, mask_repeat, mask_position, mask_origin, mask_clip,
// mask_composite, mask_mode}`, `scroll_left_px`, `aria_snapshot`, `aria_snapshot_truncated`, `document_order`). The
// initial geometry strings and the three gradients' serializations below were probed in this repo's Chromium
// (Playwright 1.58.2, `launchVerifierBrowser`) on 2026-11-26 by getComputedStyle, not taken from memory (KTD7).
const START = "linear-gradient(to right, black calc(100% - 28px), transparent)";
const START_SERIALIZED = "linear-gradient(to right, rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0))";
const SCROLLER = "width:200px;height:40px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;white-space:nowrap";
const GEOMETRY_PROPS = ["mask-size", "mask-repeat", "mask-position", "mask-origin", "mask-clip", "mask-composite", "mask-mode"] as const;
const geometryKey = (p: string) => p.replaceAll("-", "_");
/** Chromium 145's initial serialization of the seven properties (probed, see the NOTE). */
const INITIAL_GEOMETRY = { mask_size: "auto", mask_repeat: "repeat", mask_position: "0% 0%", mask_origin: "border-box", mask_clip: "border-box", mask_composite: "add", mask_mode: "match-source" };
const FADE_PAGE = `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:14px/20px sans-serif}</style>
<button data-subject="control">Next</button>
<main>
  <div data-subject="m-start" style="${SCROLLER};mask-image:${START}"><div style="width:600px;height:40px"></div></div>
  <div data-subject="m-sized" style="mask-image:${START};mask-size:1px 100%;mask-repeat:no-repeat">sized</div>
  <div data-subject="m-geometry-only" style="mask-position:10px 0px">geometry only</div>
  <div data-subject="m-plain">plain</div>
  <div data-subject="m-scroller" style="${SCROLLER}"><div style="width:600px;height:40px"></div></div>
  <div data-subject="card"><span data-subject="card-title">Quarterly plan</span> <span data-subject="card-count">3 items</span></div>
  <div data-subject="toolbar" role="toolbar" aria-label="Formatting"><button aria-pressed="true">Bold</button><button>Italic</button></div>
  <ul><li data-subject="item">first item</li><li data-subject="item">second item</li></ul>
</main>
<script>document.querySelector('[data-subject="m-scroller"]').scrollLeft = 120;</script>`;
const FADE_IDS = ["m-start", "m-sized", "m-geometry-only", "m-plain", "m-scroller", "card", "card-title", "card-count", "toolbar", "item"] as const;
const TEXT_IDS = ["card", "card-title", "card-count"];
const ARIA_IDS = ["toolbar", "item"];
const fadeBinding = () => {
  const b = binding();
  return { ...b, subjects: [...b.subjects, ...FADE_IDS.map((id) => ({ semantic_id: id, locator: `[data-subject="${id}"]`, expected_cardinality: atLeastOne }))] };
};
type TextFormEl = {
  readonly computed_style: Readonly<Record<string, string | undefined>>;
  readonly mask_geometry?: Readonly<Record<string, string>>;
  readonly scroll_left_px?: number;
  readonly aria_snapshot?: string;
  readonly aria_snapshot_truncated?: boolean;
  readonly document_order?: number;
  readonly text: { readonly text_content: string };
};
type Reads = { readonly text_reads?: readonly string[]; readonly aria_reads?: readonly string[]; readonly scope_reads?: readonly string[] };
async function textFormSnap(reads: Reads, html: string = FADE_PAGE, b: Binding = fadeBinding()) {
  await page.setContent(html);
  const opts = { binding: b, state_id: "default", manifest_ref: manifestRef(), readiness: { timeout_ms: 5000 }, ...reads };
  const res = await collectSnapshot(page, opts as Parameters<typeof collectSnapshot>[1]);
  if (!res.ok) throw new Error(`collection failed: ${JSON.stringify(res.error)}`);
  return res.value;
}
const elsOf = (s: { subjects: readonly { semantic_id: string; elements: readonly unknown[] }[] }, id: string) => (s.subjects.find((x) => x.semantic_id === id)?.elements ?? []) as readonly TextFormEl[];
const allEls = (s: { subjects: readonly { semantic_id: string; elements: readonly unknown[] }[] }) => s.subjects.flatMap((sub) => sub.elements.map((e) => ({ id: sub.semantic_id, el: e as TextFormEl })));
/** The browser's own computed values for the first element of a hook, read in a separate evaluate. */
const computedOf = (id: string, props: readonly string[]) =>
  page.evaluate(([sel, names]) => {
    const cs = getComputedStyle(document.querySelector(sel)!);
    return Object.fromEntries(names.map((n) => [n, cs.getPropertyValue(n)]));
  }, [`[data-subject="${id}"]`, [...props]] as [string, string[]]);
const ARIA_KEYS = ["aria_snapshot", "aria_snapshot_truncated"];

describe("collector — mask-image and the seven mask-geometry values on every observed element (ADR-0094:D97 / ADR-0094:PA-30 / plan-0652 KTD7)", () => {
  test("every element of every subject (body and the control included) records a mask_image string and all seven geometry strings", async () => {
    const s = await textFormSnap({});
    const els = allEls(s);
    expect(els.length).toBeGreaterThan(FADE_IDS.length);
    for (const { id, el } of els) {
      expect({ id, mask_image: typeof el.computed_style["mask_image"], geometry: Object.keys(el.mask_geometry ?? {}).sort() }).toEqual({ id, mask_image: "string", geometry: GEOMETRY_PROPS.map(geometryKey).sort() });
      for (const v of Object.values(el.mask_geometry ?? {})) expect({ id, type: typeof v }).toEqual({ id, type: "string" });
    }
  });

  test("each recorded string is the browser's own getComputedStyle value, on each mask shape", async () => {
    const s = await textFormSnap({});
    for (const id of ["m-start", "m-sized", "m-geometry-only", "m-plain"]) {
      const truth = await computedOf(id, ["mask-image", ...GEOMETRY_PROPS]);
      const el = elsOf(s, id)[0]!;
      expect({ id, mask_image: el.computed_style["mask_image"] }).toEqual({ id, mask_image: truth["mask-image"] });
      for (const p of GEOMETRY_PROPS) expect({ id, p, v: el.mask_geometry?.[geometryKey(p)] }).toEqual({ id, p, v: truth[p] });
    }
  });

  test("the start gradient is recorded as Chromium serializes it; an unstyled element records none and the seven initial values", async () => {
    const s = await textFormSnap({});
    expect(elsOf(s, "m-start")[0]?.computed_style["mask_image"]).toBe(START_SERIALIZED);
    expect(elsOf(s, "m-start")[0]?.mask_geometry).toEqual(INITIAL_GEOMETRY);
    expect(elsOf(s, "m-plain")[0]?.computed_style["mask_image"]).toBe("none");
    expect(elsOf(s, "m-plain")[0]?.mask_geometry).toEqual(INITIAL_GEOMETRY);
  });

  test("ADR-0094:D97: the audit's substitute (the start gradient with mask-size 1px 100% and mask-repeat no-repeat) records both values beside the gradient", async () => {
    const el = elsOf(await textFormSnap({}), "m-sized")[0]!;
    expect(el.computed_style["mask_image"]).toBe(START_SERIALIZED);
    expect(el.mask_geometry).toEqual({ ...INITIAL_GEOMETRY, mask_size: "1px 100%", mask_repeat: "no-repeat" });
  });

  test("a geometry-only mask (mask-image none, mask-position moved) still records its geometry — the geometry is not read only where an image is set", async () => {
    const el = elsOf(await textFormSnap({}), "m-geometry-only")[0]!;
    expect(el.computed_style["mask_image"]).toBe("none");
    expect(el.mask_geometry?.["mask_position"]).not.toBe(INITIAL_GEOMETRY.mask_position);
    expect(el.mask_geometry?.["mask_position"]).toBe((await computedOf("m-geometry-only", ["mask-position"]))["mask-position"] ?? "(unread)");
  });
});

describe("collector — scroll_left_px is the browser's scrollLeft, read in the observation (ADR-0094:D100 / ADR-0094:PA-32 / plan-0652 KTD7)", () => {
  test("every element records a number; the scroller the page set to 120 records 120 and an unscrolled one 0", async () => {
    const s = await textFormSnap({});
    for (const { id, el } of allEls(s)) expect({ id, type: typeof el.scroll_left_px }).toEqual({ id, type: "number" });
    expect(elsOf(s, "m-scroller")[0]?.scroll_left_px).toBe(120);
    expect(elsOf(s, "m-start")[0]?.scroll_left_px).toBe(0);
  });

  test("the value is the live offset: after resetScrollForCapture moves the scroller to the origin, the next collection records 0 (so the order of observation and reset is what decides it)", async () => {
    const before = await textFormSnap({});
    expect(elsOf(before, "m-scroller")[0]?.scroll_left_px).toBe(120);
    await page.evaluate(resetScrollForCapture as unknown as (a: unknown) => Promise<unknown>, 5);
    const res = await collectSnapshot(page, { binding: fadeBinding(), state_id: "default", manifest_ref: manifestRef(), readiness: { timeout_ms: 5000 } });
    if (!res.ok) throw new Error("must collect");
    expect(elsOf(res.value, "m-scroller")[0]?.scroll_left_px).toBe(0);
  });
});

describe("collector — the accessibility snapshot, only for the subjects accessibility outlines name (ADR-0094:D88 / ADR-0094:PA-25 / plan-0652 KTD5)", () => {
  test("each element of an aria subject records its own ariaSnapshot() string, untruncated; the toolbar's is the line form Playwright writes", async () => {
    const s = await textFormSnap({ aria_reads: ARIA_IDS });
    const toolbar = elsOf(s, "toolbar")[0]!;
    expect(toolbar.aria_snapshot).toBe(await page.locator('[data-subject="toolbar"]').ariaSnapshot({ timeout: 2000 }));
    expect(toolbar.aria_snapshot).toBe('- toolbar "Formatting":\n  - button "Bold" [pressed]\n  - button "Italic"');
    expect(toolbar.aria_snapshot_truncated).toBe(false);
    const items = elsOf(s, "item");
    expect(items.map((e) => [e.aria_snapshot, e.aria_snapshot_truncated])).toEqual([["- listitem: first item", false], ["- listitem: second item", false]]);
  });

  test("ADR-0094:PA-25: no element of any other subject records an aria key", async () => {
    const s = await textFormSnap({ aria_reads: ARIA_IDS, text_reads: TEXT_IDS, scope_reads: TEXT_IDS });
    // NOTE the aria subjects must carry the key, or this would pass vacuously on a collector that records none.
    expect(typeof elsOf(s, "toolbar")[0]?.aria_snapshot).toBe("string");
    for (const { id, el } of allEls(s)) {
      if (ARIA_IDS.includes(id)) continue;
      expect({ id, keys: ARIA_KEYS.filter((k) => k in (el as object)) }).toEqual({ id, keys: [] });
    }
  });

  test("ADR-0094:D88: a snapshot longer than 65,536 UTF-16 code units is kept at its first 65,536 and marked truncated", async () => {
    const rows = Array.from({ length: 3000 }, (_, i) => `<li>row ${String(i).padStart(4, "0")} of the long list, padded so the snapshot runs long</li>`).join("");
    const html = `<!doctype html><meta charset="utf-8"><button data-subject="control">Next</button><main><ul data-subject="long">${rows}</ul></main>`;
    const b = binding();
    const s = await textFormSnap({ aria_reads: ["long"] }, html, { ...b, subjects: [...b.subjects, { semantic_id: "long", locator: '[data-subject="long"]', expected_cardinality: atLeastOne }] });
    const truth = await page.locator('[data-subject="long"]').ariaSnapshot({ timeout: 5000 });
    expect(truth.length).toBeGreaterThan(65536);
    const el = elsOf(s, "long")[0]!;
    expect({ length: el.aria_snapshot?.length, truncated: el.aria_snapshot_truncated, prefix: el.aria_snapshot === truth.slice(0, 65536) }).toEqual({ length: 65536, truncated: true, prefix: true });
  });

  // NOTE the Locator prototype is patched, then restored, so the test sees the calls the collector makes (KTD5: one
  // `ariaSnapshot({ timeout })` per element of an aria subject, never one without a timeout).
  async function withLocatorPatch<T>(patch: (proto: Record<string, (...a: unknown[]) => unknown>) => () => void, run: () => Promise<T>): Promise<T> {
    const proto = Object.getPrototypeOf(page.locator("body")) as Record<string, (...a: unknown[]) => unknown>;
    const restore = patch(proto);
    try {
      return await run();
    } finally {
      restore();
    }
  }

  test("ADR-0094:D88 / KTD5: every ariaSnapshot call carries a finite timeout no longer than the readiness timeout, and there is one call per element of the aria subjects (three), none for another subject", async () => {
    const calls: { target: string; timeout: unknown }[] = [];
    await withLocatorPatch((proto) => {
      const original = proto["ariaSnapshot"]!;
      proto["ariaSnapshot"] = function (this: unknown, ...a: unknown[]) {
        calls.push({ target: String(this), timeout: (a[0] as { timeout?: unknown } | undefined)?.timeout });
        return original.apply(this, a);
      };
      return () => {
        proto["ariaSnapshot"] = original;
      };
    }, () => textFormSnap({ aria_reads: ARIA_IDS, text_reads: TEXT_IDS }));
    expect(calls.length).toBe(3);
    for (const c of calls) {
      expect({ target: /toolbar|item/.test(c.target), finite: typeof c.timeout === "number" && Number.isFinite(c.timeout) && c.timeout > 0 && c.timeout <= 5000 }).toEqual({ target: true, finite: true });
    }
  });

  test("ADR-0094:D88 / KTD5: when the locator's count differs from the resolved count (the DOM moved), the subject records no snapshot, never one paired by position; another subject keeps its own", async () => {
    const s = await withLocatorPatch((proto) => {
      const original = proto["count"]!;
      proto["count"] = async function (this: unknown, ...a: unknown[]) {
        const n = (await original.apply(this, a)) as number;
        return String(this).includes("item") ? n + 1 : n;
      };
      return () => {
        proto["count"] = original;
      };
    }, () => textFormSnap({ aria_reads: ARIA_IDS }));
    expect(elsOf(s, "item").map((e) => "aria_snapshot" in (e as object))).toEqual([false, false]);
    expect(typeof elsOf(s, "toolbar")[0]?.aria_snapshot).toBe("string");
  });

  test("KTD5: a snapshot call that throws records nothing for that element and adds a collector diagnostic naming the subject; the collection still succeeds and the other subject keeps its snapshots", async () => {
    const s = await withLocatorPatch((proto) => {
      const original = proto["ariaSnapshot"]!;
      proto["ariaSnapshot"] = function (this: unknown, ...a: unknown[]) {
        if (String(this).includes("toolbar")) return Promise.reject(new Error("induced ariaSnapshot failure (SIS-1819 test)"));
        return original.apply(this, a);
      };
      return () => {
        proto["ariaSnapshot"] = original;
      };
    }, () => textFormSnap({ aria_reads: ARIA_IDS }));
    expect("aria_snapshot" in (elsOf(s, "toolbar")[0] as object)).toBe(false);
    expect(s.diagnostics.some((d) => d.message.includes("toolbar"))).toBe(true);
    expect(elsOf(s, "item").map((e) => typeof e.aria_snapshot)).toEqual(["string", "string"]);
  });
});

describe("collector — document order, only for the subjects text forms name (ADR-0094:D84 / plan-0652 KTD4)", () => {
  test("the region and its parts record integer positions in document order: card before its title, the title before the count", async () => {
    const s = await textFormSnap({ text_reads: TEXT_IDS, scope_reads: TEXT_IDS });
    const [card, title, count] = TEXT_IDS.map((id) => elsOf(s, id)[0]?.document_order);
    for (const v of [card, title, count]) expect(Number.isInteger(v)).toBe(true);
    expect(card! < title! && title! < count!).toBe(true);
  });

  test("ADR-0094:D4: no element of another subject records document_order (the aria subjects and the mask shapes included)", async () => {
    const s = await textFormSnap({ text_reads: TEXT_IDS, aria_reads: ARIA_IDS, scope_reads: TEXT_IDS });
    // NOTE the text subjects must carry the key, or this would pass vacuously on a collector that records none.
    expect(Number.isInteger(elsOf(s, "card")[0]?.document_order)).toBe(true);
    for (const { id, el } of allEls(s)) {
      if (TEXT_IDS.includes(id)) continue;
      expect({ id, has: "document_order" in (el as object) }).toEqual({ id, has: false });
    }
  });

  test("negative control (ADR-0094:D4): a run naming no text form records no aria_snapshot, aria_snapshot_truncated or document_order key, and its snapshot id equals the one with empty reads", async () => {
    const none = await textFormSnap({});
    const empty = await textFormSnap({ text_reads: [], aria_reads: [] });
    for (const { id, el } of allEls(none)) expect({ id, keys: [...ARIA_KEYS, "document_order"].filter((k) => k in (el as object)) }).toEqual({ id, keys: [] });
    expect(none.snapshot_id).toBe(empty.snapshot_id);
    const read = await textFormSnap({ text_reads: TEXT_IDS, aria_reads: ARIA_IDS });
    expect(read.snapshot_id).not.toBe(none.snapshot_id);
  });
});

describe("collector — version 8 and dv-envelope-7 declare the new facts and their limits (ADR-0094:D88 / ADR-0094:D97 / ADR-0094:D100 / plan-0652 KTD7)", () => {
  test("a snapshot with every new fact decodes, stamped collector 8 and dv-envelope-7", async () => {
    const s = await textFormSnap({ text_reads: TEXT_IDS, aria_reads: ARIA_IDS, scope_reads: TEXT_IDS });
    expect({ version: s.collector_version, ref: s.capability_envelope_ref }).toEqual({ version: "8", ref: "dv-envelope-7" });
    expect(decodeSnapshot(JSON.parse(JSON.stringify(s))).ok).toBe(true);
  });

  test("the envelope declares mask_image (the declared mask, not its pixels), mask_geometry, scroll_left_px, aria_snapshot and document_order as facts, with the capability list unchanged", () => {
    const facts = capabilityEnvelope.declared_facts as readonly string[];
    for (const name of ["mask_image", "mask_geometry", "scroll_left_px", "aria_snapshot", "document_order"]) expect({ name, declared: facts.some((f) => f.startsWith(name)) }).toEqual({ name, declared: true });
    expect(facts.find((f) => f.startsWith("mask_image")) ?? "").toMatch(/declar/i);
    expect(facts.find((f) => f.startsWith("mask_image")) ?? "").toMatch(/pixel/i);
    expect([...capabilityEnvelope.capabilities]).toEqual(ENVELOPE_V1);
  });

  test("ADR-0094:D88: the envelope declares the accessibility snapshot's limits: a false state is not written (it cannot be told from a node with no such state), and nothing excluded from the accessibility tree is seen", () => {
    const limits = (capabilityEnvelope.unsupported as readonly string[]).join("\n");
    expect(limits).toMatch(/false/);
    expect(limits).toMatch(/state/);
    expect(limits).toMatch(/accessibility tree/i);
  });
});

// ================================================================ SIS-1818: load identity and step scroll offsets
// proves ADR-0094:D69 (a capture's load identity is its document's performance.timeOrigin, recorded on the snapshot's
//        environment as an optional field) / ADR-0094:D72 (each snapshot records the scroll offset, x and y in css px,
//        of every subject a step scrolled, as an optional environment field) / ADR-0094:D27 (an old snapshot decodes)
//        · plan-0651 U4 / KTD4 / KTD14
// Plausible violators: `timeOrigin` hashed into the snapshot id (two renderings of one page stop sharing an id, and
// every run's ids change); an identity read from the run's own load counter (a reload the page makes itself is
// invisible); scroll offsets recorded for every scroller rather than the stepped subjects; an offset read before the
// hold (the recorded offset and the judged geometry disagree).
// NOTE test_writer (SIS-1818): `CollectOptions` gains `scrolled_subjects?: readonly string[]` (the semantic ids a
// step scrolled) — the plan says the driver "passes the scrolled subjects to collectSnapshot" without naming it.
// `environment.load_identity` is a number (ms); `environment.step_scroll_offsets` maps a semantic id to `{ x, y }`.
type SteppedEnvironment = { readonly load_identity?: number; readonly step_scroll_offsets?: Readonly<Record<string, { readonly x: number; readonly y: number }>> };

describe("collector — ADR-0094:D69: the snapshot records its document's load identity outside its id", () => {
  test("ADR-0094:D69: environment.load_identity equals the page's performance.timeOrigin", async () => {
    const res = await snap("faithful");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const origin = await page.evaluate(() => performance.timeOrigin);
    expect((res.value.environment as SteppedEnvironment).load_identity).toBe(origin);
  });

  test("ADR-0094:D69: two collections of one load share one snapshot id and one identity (negative control)", async () => {
    const a = await snap("faithful");
    const b = await collectSnapshot(page, { binding: binding(), state_id: "default", manifest_ref: manifestFor("faithful"), readiness: { timeout_ms: 5000 } });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(b.value.snapshot_id).toBe(a.value.snapshot_id);
    expect(typeof (a.value.environment as SteppedEnvironment).load_identity).toBe("number");
    expect((b.value.environment as SteppedEnvironment).load_identity).toBe((a.value.environment as SteppedEnvironment).load_identity!);
  });

  test("ADR-0094:D69, ADR-0094:D27: after a reload the identity differs but the snapshot id does not — timeOrigin is outside the hash", async () => {
    const a = await snap("faithful");
    await page.reload();
    const b = await collectSnapshot(page, { binding: binding(), state_id: "default", manifest_ref: manifestFor("faithful"), readiness: { timeout_ms: 5000 } });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    const ia = (a.value.environment as SteppedEnvironment).load_identity;
    const ib = (b.value.environment as SteppedEnvironment).load_identity;
    expect(typeof ia).toBe("number");
    expect(ib).not.toBe(ia);
    expect(b.value.snapshot_id).toBe(a.value.snapshot_id);
  });

  test("ADR-0094:D69, ADR-0094:D27: the recorded snapshot round-trips through decodeSnapshot with load_identity kept", async () => {
    const res = await snap("faithful");
    if (!res.ok) throw new Error("collection failed");
    const decoded = decodeSnapshot(JSON.parse(JSON.stringify(res.value)));
    expect(decoded.ok).toBe(true);
    expect(typeof (res.value.environment as SteppedEnvironment).load_identity).toBe("number");
    if (decoded.ok) expect((decoded.value.environment as SteppedEnvironment).load_identity).toBe((res.value.environment as SteppedEnvironment).load_identity!);
  });
});

describe("collector — ADR-0094:D72: the snapshot records the offset of each subject a step scrolled", () => {
  const scrollBinding = () => {
    const b = binding();
    return { ...b, subjects: [...b.subjects, { semantic_id: "scroller", locator: "#scroller", expected_cardinality: one }, { semantic_id: "other-scroller", locator: "#other", expected_cardinality: one }] };
  };
  const scrollPage = async () => {
    await page.goto(server.url("faithful"));
    await page.evaluate(() => {
      const make = (id: string) => {
        const el = document.createElement("div");
        el.id = id;
        el.style.cssText = "height:120px; overflow:auto;";
        el.innerHTML = '<div style="height:900px; width:1200px"></div>';
        document.body.appendChild(el);
        return el;
      };
      make("scroller").scrollTo({ top: 240, left: 30, behavior: "instant" });
      make("other").scrollTo({ top: 50, behavior: "instant" });
    });
  };
  const collect = (extra: Record<string, unknown>) =>
    collectSnapshot(page, { binding: scrollBinding(), state_id: "default", manifest_ref: manifestFor("faithful"), readiness: { timeout_ms: 5000 }, ...extra } as Parameters<typeof collectSnapshot>[1]);

  test("ADR-0094:D72: a scrolled subject's offset is recorded as { x, y } in css px — only for the stepped subjects", async () => {
    await scrollPage();
    const res = await collect({ scrolled_subjects: ["scroller"] });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect((res.value.environment as SteppedEnvironment).step_scroll_offsets).toEqual({ scroller: { x: 30, y: 240 } });
  });

  test("ADR-0094:D72: two different offsets of a stepped subject give two different snapshot ids (the offset is part of what was judged)", async () => {
    await scrollPage();
    const a = await collect({ scrolled_subjects: ["scroller"] });
    await page.evaluate(() => document.querySelector("#scroller")?.scrollTo({ top: 300, behavior: "instant" }));
    const b = await collect({ scrolled_subjects: ["scroller"] });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect((b.value.environment as SteppedEnvironment).step_scroll_offsets).toEqual({ scroller: { x: 30, y: 300 } });
    expect(b.value.snapshot_id).not.toBe(a.value.snapshot_id);
  });

  test("ADR-0094:D27: with no stepped subject the environment carries no step_scroll_offsets (old snapshots are unchanged)", async () => {
    await scrollPage();
    const res = await collect({});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect("step_scroll_offsets" in res.value.environment).toBe(false);
    expect((res.value.environment as SteppedEnvironment).load_identity).toBeGreaterThan(0);
  });
});
