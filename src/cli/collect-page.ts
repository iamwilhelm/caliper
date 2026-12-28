import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type CDPSession, type ElementHandle, type JSHandle, type Page } from "playwright";
import { preparePage } from "../browser/setup";
import { type SetupInstruction } from "../core/dvl/setup";
import { BrowserDeadlineError, phaseBudget, withinDeadline } from "../browser/deadline";
import { observeServedAssets, type ServedAssetObserver } from "../browser/assets";
import { confirmEnvironment, TEXT_SIZE_UNCONFIRMED } from "../browser/environment";
import { installFaultTrigger, type InstalledFaultTrigger } from "../browser/fault";
import { applicationReadiness, createCaptureGuard, requiresApplicationReadiness, type CaptureGuard } from "../browser/application-readiness";
import { READINESS_POLICY_ID, awaitReadiness } from "../browser/readiness";
import { withSnapshotPresentation } from "../browser/presentation";
import { holdScrollAt, resetScrollForCapture, scrollSubjectBy, type ScrollHoldArg, type ScrollResetObservation, type ScrollSubjectArg, type ScrollSubjectResult } from "../browser/page-script";
import { isDomSelector, awaitBoundReadiness, collectSnapshot, type CollectFailure } from "../browser/snapshot";
import { awaitConfirmation, captureTransition, confirmationInSnapshot, observeConfirmation, performAction } from "../browser/transition";
import { awaitScenarioReadiness, performMeasuredAction } from "../browser/interaction";
import { DeliveryEvent, FaultMechanism, OutcomeClass, UnverifiedReason } from "../core/enums";
import { type CollectionFailure } from "../core/evaluate/evaluate";
import { sha256Hex, ZERO_SHA256 } from "../core/identity";
import { type Program } from "../core/dvl/program";
import { fieldsFor } from "../core/plan/batch";
import { err, ok, type Result } from "../core/result";
import { ActionKind, scrollAmountOf, SetupStepKind, TRIGGER_WITNESS_PREFIX, type Binding, type Confirmation, type FaultTrigger } from "../core/schema/binding-schema";
import { type ManifestRef } from "../core/schema/manifest-schema";
import { type ObligationList } from "../core/schema/obligations-schema";
import { type TriggerRecord } from "../core/schema/run-result-schema";
import { type CaptureRecord, type PageLoadTiming } from "../core/schema/run-summary-schema";
import { viewportLabel } from "../core/plan/capture-plan";
import { DEFAULT_TEXT_SIZE_PX, layoutOfWidth } from "../core/scope/scope";
import { type Environment, type InteractionReceipt, type ServedAssetRecord, type Snapshot, type TransitionCapture } from "../core/schema/snapshot-schema";
import { ENGINE_VERSION } from "../index";
import { closeVerifierContext } from "./browser-launch";
import { fixture, fixtureTables } from "../../fixtures/index";
import { devManifest } from "./dev-manifest";
import { applyHarness, type Harness } from "./harness";
import { applyMechanical } from "../browser/mechanical";
import { applyChange, checkAndApplyCss, pageFingerprint, runScriptEdit } from "../browser/edit-page";
import { EditBodyKind, type RunnableEdit } from "./edits-load";
import { type Viewport, type Target, type ScrollHold, type MatrixDriver, type MatrixPlan, type EditHooks, ReconfirmAfter, reconfirmSteps, runMatrix } from "./matrix";
import { withDriverDeadlines, browserQueues } from "./browser-scheduler";
import { sha256File, type RecordedCapture } from "./run-report";
import { type RunOptions } from "./run-command";

/** An in-page scroll argument as the driver sends it: the subject's element as a handle, which Playwright passes in as the element. */
type InPageArg<T extends { element?: HTMLElement }> = Omit<T, "element"> & { readonly element: ElementHandle };

/** SIS-1820 KTD2 — the edit an edit run applies, and the errors of applications the driver made itself (into S). */
export type EditSession = { readonly judges: Program; readonly edit: RunnableEdit; readonly apply_errors: string[] };

/**
 * One file per capture: two captures of one class under one name overwrote each other's pixels. `viewports` are the
 * viewports the state captures: the class alone while it captures one width of that class, the size too when it
 * captures several. SIS-1816 KTD10: a capture at a text size other than 16 adds `-text<n>`, so two sizes at one width
 * are two files, and a run with no sizes keeps every name it had.
 */
export const screenshotName = (state: string, viewport: Viewport, viewports: readonly Viewport[], text_size_px: number = DEFAULT_TEXT_SIZE_PX): string =>
  `screenshot-${state}-${viewportLabel(viewport, viewports)}${text_size_px === DEFAULT_TEXT_SIZE_PX ? "" : `-text${text_size_px}`}.png`;

type SetupOutcome = { readonly installed: InstalledFaultTrigger[]; readonly refused: { readonly trigger: FaultTrigger; readonly message: string }[] };

/** Whether an installed trigger actually took (KTD2): a real route hit AND the session's own network record of the effect — never the fact that it was installed. */
function triggerRecordOf(stateId: string, installed: InstalledFaultTrigger, observer: ServedAssetObserver): TriggerRecord {
  const t = installed.trigger;
  const invocations = installed.invocations();
  const mine = observer.records().filter((r) => r.asset_id === `${TRIGGER_WITNESS_PREFIX}${t.trigger_id}`);
  let applied = false;
  let effect = "";
  switch (t.mechanism) {
    case FaultMechanism.RouteFulfillStub: {
      const stub = mine.find((r) => r.delivery === DeliveryEvent.Response && r.sha256 === installed.stubSha256);
      applied = invocations >= 1 && stub !== undefined;
      effect = stub !== undefined ? `response sha256 ${stub.sha256} = generated stub` : `no response carrying the stub sha256 ${installed.stubSha256 ?? "?"} (${mine.length} record(s) for the pattern)`;
      break;
    }
    case FaultMechanism.RouteAbort: {
      const failed = mine.find((r) => r.delivery === DeliveryEvent.RequestFailed);
      applied = invocations >= 1 && failed !== undefined;
      effect = failed !== undefined ? `request failed: ${failed.failure_text ?? "aborted"}` : `no request failure recorded for the pattern (${mine.length} record(s))`;
      break;
    }
  }
  return { state_id: stateId, trigger_id: t.trigger_id, fault_kind: t.fault_kind, mechanism: t.mechanism, applied, observation: `route invoked ${invocations}×; ${effect}`, route_invocations: invocations };
}

type AwaitedState = { readonly confirmed: boolean; readonly observed: string; readonly outcome_face: string | undefined };

/**
 * SIS-1341 KTD7 — confirm the requested state up to the run's timeout; for a healthy-class matrix
 * state also watch the entry's declared error face, which is the observation the T10 guard classifies
 * (an ambient failure of the success promise). Neither is a label: both are read from the page.
 */
async function awaitRequestedState(page: Page, binding: Binding, obligations: ObligationList, stateId: string, timeoutMs: number): Promise<AwaitedState> {
  const state = binding.states.find((s) => s.state_id === stateId);
  if (state === undefined) return { confirmed: false, observed: "state is not declared in the binding", outcome_face: undefined };
  const healthy = obligations.obligations.find((ob) => ob.outcome?.outcome_class === OutcomeClass.Healthy && ob.outcome.expected_outcome.state === stateId);
  const errorFace = healthy?.outcome?.expected_outcome.faces?.error;
  const errorLocator = errorFace === undefined ? undefined : binding.subjects.find((s) => s.semantic_id === errorFace)?.locator;
  const errorFaceShown = errorLocator === undefined ? undefined : async () => (await page.locator(errorLocator).count().catch(() => 0)) > 0;
  const awaited = await awaitConfirmation(page, binding, state.confirmation, timeoutMs, errorFaceShown);
  if (awaited.holds) return { confirmed: true, observed: awaited.observed, outcome_face: undefined };
  return { confirmed: false, observed: awaited.observed, outcome_face: awaited.interrupted ? errorFace : undefined };
}

function confirmationText(confirmation: Confirmation): string {
  if ("count" in confirmation) return `"${confirmation.subject}" count ${confirmation.count}`;
  if ("attribute" in confirmation) return `"${confirmation.subject}" ${confirmation.attribute}=${confirmation.equals}`;
  return `"${confirmation.subject}" text "${confirmation.text}"`;
}

/**
 * Every declared state whose confirmation holds on the page, in declaration order (the page's own
 * word, not a label). Right after a load the page holds nothing yet, so the read waits — bounded by
 * the run's timeout — until at least one declared confirmation holds; an empty answer means the
 * deadline passed with the page in no declared state.
 */
export async function detectStates(page: Page, binding: Binding, timeoutMs: number): Promise<string[]> {
  const budget = phaseBudget(timeoutMs);
  const checks = binding.states.flatMap(({ confirmation, state_id }) => {
    const selector = binding.subjects.find(s => s.semantic_id === confirmation.subject)?.locator;
    return selector && isDomSelector(selector) && "count" in confirmation ? [{ state_id, selector, count: confirmation.count }] : [];
  });
  while (!budget.expired()) {
    if (checks.length === binding.states.length && checks.length) {
      const matches = await page.evaluate(entries => {
        if (Array.from(document.querySelectorAll("*")).some(el => el.shadowRoot)) return null;
        const counts = new Map<string, number>();
        try {
          return entries.flatMap(({ state_id, selector, count }) => {
            const n = counts.get(selector) ?? document.querySelectorAll(selector).length;
            counts.set(selector, n);
            return n === count ? [state_id] : [];
          });
        } catch { return null; }
      }, checks);
      if (budget.expired()) return [];
      if (matches?.length) return matches;
      if (matches) {
        await page.waitForTimeout(Math.min(50, budget.remaining()));
        continue;
      }
    }
    const holding: string[] = [];
    for (const state of binding.states) {
      if (budget.expired()) return holding;
      const observed = await observeConfirmation(page, binding, state.confirmation, budget.remaining());
      if (budget.expired()) return holding;
      if (observed.holds) holding.push(state.state_id);
    }
    if (holding.length > 0 || budget.expired()) return holding;
    await page.waitForTimeout(Math.min(50, budget.remaining()));
  }
  return [];
}

export function placeholderEnvironment(viewport: Viewport, timeoutMs: number): Environment {
  return { browser_build: "unavailable", viewport: { w: viewport.w, h: viewport.h }, device_scale: 1, locale: "", fonts_ready: false, font_identities: [], asset_identities: [], scroll_positions: { x: 0, y: 0 }, readiness_policy: { id: READINESS_POLICY_ID, timeout_ms: timeoutMs }, timings: {} };
}

/** Fixture files the run observed, keyed by fixture id — the fixture-mount host publishes a manifest; the calibration server serves one generated HTML per id; an explicit URL is hashed by its content. */
export type FixtureRecord = {
  readonly id: string;
  readonly files: { readonly path: string; readonly sha256: string }[];
  /** The bytes whose sha256 is the fixture's identity (`manifest_ref.fixture_hash`, compared by the SIS-1341 classifier): the served HTML for a calibration/url document, the canonical `path:sha256` listing for a fixture-mount fixture. */
  readonly identity_source: string;
  /** SIS-1817 KTD8 — the fixture's records by table, from the same read as its identity; absent = records unavailable. */
  readonly tables?: FixtureTableSet;
};

/** One fixture's records: per table, its rows. */
export type FixtureTableSet = Readonly<Record<string, readonly unknown[]>>;

/**
 * NOTE SIS-1817 KTD8 / ADR-0092:D4 / ADR-0094:D81 — the fixture endpoint's payload (`{ id, rows, bodies, manifest }`,
 * `rows` the fixture's checked-in rows verbatim) carries its records in `rows.tables`. They are kept from the read
 * the run already makes for the manifest, so the records and the fixture's identity come from one response, and the
 * engine never names the product's path. A payload with no `tables` object gives NO tables (records unavailable),
 * never `{}`: an empty table would report every key as matching no record. A table whose value is not a list is
 * left out, so it too reads as unavailable.
 */
export function fixtureTablesOfPayload(payload: unknown): FixtureTableSet | undefined {
  const rows = typeof payload === "object" && payload !== null ? (payload as { readonly rows?: unknown }).rows : undefined;
  const tables = typeof rows === "object" && rows !== null ? (rows as { readonly tables?: unknown }).tables : undefined;
  if (typeof tables !== "object" || tables === null || Array.isArray(tables)) return undefined;
  return Object.fromEntries(Object.entries(tables as Readonly<Record<string, unknown>>).filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1])));
}

/** Pin fallback initial document identity once, just as the serial matrix does.
 * Later responsive DOMs are observations, not new fixture-source identities.
 */
export function pinFixtureRecord(cache: Map<string, Promise<FixtureRecord>>, id: string, observe: () => Promise<FixtureRecord>): Promise<FixtureRecord> {
  let pending = cache.get(id);
  if (pending === undefined) {
    pending = Promise.resolve().then(observe);
    cache.set(id, pending);
  }
  return pending;
}

/** A host deadline leaves protocol work pending; the page owner must abort its lane. */
export function throwIfPageDeadline(failure: CollectFailure, timeoutMs: number): void {
  if (failure.page_disposition === "discard") throw new BrowserDeadlineError("page-discard-required", timeoutMs + 1000);
}

export async function fetchFixtureManifest(baseUrl: string, fixtureId: string): Promise<Result<FixtureRecord, string>> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/design/fixtures/${encodeURIComponent(fixtureId)}`);
    if (!res.ok) return err(`fixture endpoint returned ${res.status} for "${fixtureId}"`);
    const payload: unknown = await res.json();
    const body = payload as { manifest?: { path?: unknown; sha256?: unknown }[] };
    const files = (body.manifest ?? []).filter((f) => typeof f.path === "string" && typeof f.sha256 === "string").map((f) => ({ path: f.path as string, sha256: f.sha256 as string }));
    if (files.length === 0) return err(`fixture endpoint published no file manifest for "${fixtureId}"`);
    const tables = fixtureTablesOfPayload(payload);
    return ok({ id: fixtureId, files, identity_source: files.map((f) => `${f.path}:${f.sha256}`).join("\n"), ...(tables === undefined ? {} : { tables }) });
  } catch (e) {
    return err(`fixture endpoint unreachable for "${fixtureId}": ${String(e).split("\n")[0]}`);
  }
}

type PageSession = {
  o: RunOptions;
  build: { sha: string; dirty: boolean };
  mounts: boolean;
  binding: Binding;
  obligations: ObligationList;
  program: Program;
  browser: Browser;
  queues: ReturnType<typeof browserQueues>;
  record: (key: string, duration: number) => void;
  timing: boolean;
  inspect?: (page: Page, state: string, viewport: Viewport) => Promise<void>;
  scriptBudgetMs: number;
  urlFor: (target: Target) => string;
  harness: Harness | undefined;
  stateViewports: Map<string, Viewport[]>;
  fixtureSources: Map<string, Promise<FixtureRecord>>;
  manifests: Map<string, ReturnType<typeof fetchFixtureManifest>>;
  pageLoads: PageLoadTiming[];
};

export function pageCollector(sessionConfig: PageSession) {
  const { o, mounts, build, binding, obligations, program, browser, queues: scheduler, record, timing, scriptBudgetMs,
    urlFor, harness, stateViewports, fixtureSources, manifests, pageLoads } = sessionConfig;
  return async (plan: MatrixPlan, session?: EditSession, isolated = false) => {
    const queues = scheduler.forPage(session === undefined ? "clean" : isolated ? "isolated-edit" : "ordered-edit");
    const activeProgram = session?.judges ?? program;
    const first = plan.arrival_viewport ?? [...plan.viewports].sort((a, b) => b.w - a.w || b.h - a.h)[0]!;
    const tContext = Date.now();
    const context = await withinDeadline("context creation", o.timeout_ms + 1000, () => browser.newContext({ viewport: { width: first.w, height: first.h }, deviceScaleFactor: 1, locale: "en-US" }));
    try {
      const page = await queues.provision(() => withinDeadline("page creation", o.timeout_ms + 1000, () => context.newPage()));
      record("new_page", Date.now() - tContext);
      if (o.base_url && mounts) {
        await withinDeadline("application readiness request", o.timeout_ms, () => page.addInitScript(() => {
          window.__caliperRequestsReadiness = true;
        }));
      }
      // SIS-1341 KTD5 — the network witness is attached before anything navigates: the declared assets
      // (stamped into the snapshot) and, separately, every trigger's pattern (the record `applied` is
      // computed from), so a trigger's stub response never masquerades as a declared asset.
      const observer = observeServedAssets(page, [...(binding.observed_assets ?? []), ...(binding.fault_triggers ?? []).map((t) => ({ asset_id: `${TRIGGER_WITNESS_PREFIX}${t.trigger_id}`, url_pattern: t.url_pattern }))]);
      const servedAssets = (): ServedAssetRecord[] => observer.records().filter((r) => !r.asset_id.startsWith(TRIGGER_WITNESS_PREFIX));
      // SIS-1769 / ADR-0094:D21 — the module-evaluation witness must be running before the first navigation.
      await withinDeadline("served-asset witness", o.timeout_ms + 1000, () => observer.ready);

      // ---- the real driver: page state lives here; the loop only orders the calls -----------
      const snapshots: Snapshot[] = [];
      const transitions: TransitionCapture[] = [];
      const interactionReceipts: InteractionReceipt[] = [];
      const arrivalFailures = new Map<string, CollectionFailure>();
      const diagnostics: { code: string; message: string }[] = [];
      const captures: RecordedCapture[] = [];
      const fixtures = new Map<string, FixtureRecord>();
      const faults: SetupOutcome = { installed: [], refused: [] };
      const trigger_records: TriggerRecord[] = [];
      let environment: Environment | undefined;
      let currentTarget: Target | undefined;
      let currentUrl = "";
      let currentViewport: Viewport = first;
      // SIS-1816 KTD10 — the size the driver last applied (16 is the browser's default), and the one DevTools
      // session per page that applies it; opened on the first size other than 16, so a run with none opens none.
      let currentTextSize = DEFAULT_TEXT_SIZE_PX;
      let fontSession: CDPSession | undefined;
      let awaited: AwaitedState = { confirmed: false, observed: "", outcome_face: undefined };
      let acknowledgedOrigin: number | undefined;
      let currentTargetState: string | undefined;
      // ADR-0094:D101 — the viewport and text size the requested state was last confirmed at (its arrival, or a
      // hover's re-arrival); a capture anywhere else re-checks the confirmation against its own snapshot.
      let arrivedAt: { readonly viewport: Viewport; readonly text_size_px: number } | undefined;
      // NOTE ADR-0094:D123 (review i-h2xt) — whether the viewport or text size changed since that confirmation. A
      // page resized away and back (the edit run's before-fingerprints, ADR-0094:D108) is at its arrival size again
      // but may be mid-rebuild, so the re-check follows the resize, not the size: an ordinary run's arrival capture
      // follows its own load and is unchanged, and every later key is at another size anyway.
      let resizedSinceConfirmation = false;
      /** ADR-0094:D101, D123 — whether a capture at this size follows a viewport or text-size change since the state's last confirmation, and so is re-checked. */
      const sizeChangedSinceConfirmation = (viewport: Viewport, text_size_px: number): boolean =>
        arrivedAt !== undefined && (resizedSinceConfirmation || arrivedAt.viewport.w !== viewport.w || arrivedAt.viewport.h !== viewport.h || arrivedAt.text_size_px !== text_size_px);
      /** A size as the failure details write it, with spaces around its numbers so a reader (and a test) finds "375" or "20". */
      const sizeText = (viewport: Viewport, text_size_px: number): string => `width ${viewport.w} (viewport ${viewport.w}x${viewport.h}), text size ${text_size_px} px`;
      const transitionFailures: CollectionFailure[] = [];
      /** Capture presentation is scoped. It must never erase an authored interaction. */
      const capturePresentation = <T>(operation: () => Promise<T>): Promise<T> =>
        withSnapshotPresentation(page, o.base_url === undefined ? "authored" : "deterministic", o.timeout_ms, operation);
      const manifestFor = (state: string, viewport: Viewport): ManifestRef => {
        const record = currentTarget === undefined ? undefined : fixtures.get(currentTarget.fixture_id);
        return devManifest({ build, document_id: currentUrl, fixture_id: currentTarget?.fixture_id ?? "url", content: record?.identity_source ?? "", viewport, state, capture_time: new Date().toISOString(), engine_version: ENGINE_VERSION });
      };
      // A confirmation can still be true after a remount. The prefix is
      // eligible only when the same unique element still owns that role.
      let anchor: { locator: string; node: ElementHandle } | undefined;
      const releaseAnchor = async () => {
        const previous = anchor;
        anchor = undefined;
        await previous?.node.dispose();
      };
      const setupScrolls: SetupInstruction[] = [];
      /**
       * Takes the state's screenshot. `onShot` receives the viewport the pixels were produced at when it differs
       * from the declared one (see `capture_viewport`) THE MOMENT the file exists — before the declared viewport
       * is restored — so the record of the geometry never depends on the restoration succeeding.
       */
      const screenshotState = async (stateId: string, path: string, holds: readonly ScrollHold[], onShot: (captureViewport: { w: number; h: number } | undefined) => void): Promise<{ capture_kind: "fullpage" | "subject"; scroll_reset?: ScrollResetObservation }> => {
        const captureSubject = binding.states.find((state) => state.state_id === stateId)?.capture_subject;
        const options = { path, timeout: o.timeout_ms, animations: "disabled" as const, caret: "hide" as const };
        if (captureSubject === undefined) {
          // SIS-1403 — a fullPage capture must start from a deterministic origin: anchor the
          // window and every inner scroller to the top and let async scroll scheduling settle,
          // so the pixels never depend on the state sequence's scroll history. A give-up
          // (still-dirty origin) is a HARD failure: capturing non-deterministic pixels would
          // silently break the readiness identity's reproducibility again — fail the capture
          // instead, deterministically.
          const evaluate = page.evaluate.bind(page) as (fn: typeof resetScrollForCapture, arg: { maxAttempts: number; timeoutMs: number }) => ReturnType<typeof resetScrollForCapture>;
          const { moved, ...settled } = await withinDeadline("scroll reset", o.timeout_ms + 1000,
            () => evaluate(resetScrollForCapture, { maxAttempts: 5, timeoutMs: o.timeout_ms }));
          if (moved && anchor) await releaseAnchor();
          if (settled.dirty_containers > 0 || settled.window_y !== 0) {
            throw new Error(`fullPage capture origin did not settle after ${settled.attempts} passes (dirty containers: ${settled.dirty_containers}, window y: ${settled.window_y}) — the capture would be scroll-history-dependent (SIS-1403)`);
          }
          // NOTE SIS-1818 KTD14 / ADR-0094:D72 — the origin reset anchors every scroller, the stepped ones too; the
          // scrolls a step declared are set back before the shot, so the pixels show the state that was judged.
          if (holds.length > 0 || setupScrolls.length) {
            const held = await holdInPage(holds);
            if (!held.ok) throw new Error(`fullPage capture could not re-hold the step's scroll: ${held.error}`);
          }
          await page.screenshot({ ...options, fullPage: true });
          onShot(undefined);
          // SIS-1407: the observation is recorded per capture, not discarded — a scroll-class
          // anomaly is diagnosable from the summary alone, and the kind tags the framing.
          return { capture_kind: "fullpage", scroll_reset: settled };
        }
        const subject = binding.subjects.find((candidate) => candidate.semantic_id === captureSubject);
        if (subject === undefined) throw new Error(`state "${stateId}" names missing capture subject "${captureSubject}"`);
        const locator = page.locator(subject.locator).first();
        const originalViewport = page.viewportSize();
        const box = await locator.boundingBox();
        const neededHeight = box === null ? originalViewport?.height : Math.ceil(Math.max(0, box.y) + box.height + 16);
        const mustExpand = originalViewport !== null && neededHeight !== undefined && neededHeight > originalViewport.height;
        try {
          // A semantic surface can extend below an app-owned viewport scroller. Expanding only the
          // capture viewport exposes the complete element without changing the snapshot already
          // collected for evaluation; the declared viewport is restored before the next cell, and the
          // geometry the pixels were produced at is RECORDED on the capture (`capture_viewport`) —
          // never left for a reader to infer from the image (adversarial review, PR #628, rounds 1–2).
          if (mustExpand) {
            await page.setViewportSize({ width: originalViewport.width, height: neededHeight });
            if (setupScrolls.length) {
              const held = await holdInPage(holds);
              if (!held.ok) throw new Error(held.error);
            }
          }
          await locator.screenshot(options);
          onShot(mustExpand ? { w: originalViewport.width, h: neededHeight } : undefined);
          return { capture_kind: "subject" };
        } finally {
          if (mustExpand) await page.setViewportSize(originalViewport);
        }
      };
      const recordFixture = async (target: Target): Promise<void> => {
        if (fixtures.has(target.fixture_id)) return;
        const fallback = () => pinFixtureRecord(fixtureSources, target.fixture_id, async () => {
          const html = await page.content();
          return { id: target.fixture_id, files: [{ path: currentUrl, sha256: sha256Hex(html) }], identity_source: html };
        });
        if (o.fixture !== undefined) {
          const html = fixture(target.fixture_id);
          // SIS-1817 KTD8 — a calibration family may give its page records; most give none (records unavailable).
          const tables = fixtureTables(target.fixture_id);
          fixtures.set(target.fixture_id, { id: target.fixture_id, files: [{ path: `${target.fixture_id}.html`, sha256: sha256Hex(html) }], identity_source: html, ...(tables === undefined ? {} : { tables }) });
        } else if (o.base_url !== undefined) {
          const shared = manifests.get(target.fixture_id) ?? fetchFixtureManifest(o.base_url, target.fixture_id);
          manifests.set(target.fixture_id, shared);
          const manifest = await shared;
          if (manifest.ok) fixtures.set(target.fixture_id, manifest.value);
          else {
            diagnostics.push({ code: "fixture-manifest", message: manifest.error });
            fixtures.set(target.fixture_id, await fallback());
          }
        } else {
          fixtures.set(target.fixture_id, await fallback());
        }
      };
      /**
       * NOTE SIS-1818 review i-9dzc / ADR-0094:D71 — a scroll subject resolved as every other subject is: by the
       * binding's Playwright locator, in the real driver. It must be exactly one element; any other count fails the
       * step (or the hold) naming the count, so a locator that matches two scrollers never scrolls the first.
       */
      const oneElementOf = async (locator: string, role: string): Promise<Result<ElementHandle, string>> => {
        const handles = await page.locator(locator).elementHandles();
        if (handles.length === 1) return ok(handles[0]!);
        await Promise.all(handles.map((h) => h.dispose().catch(() => undefined)));
        return err(handles.length === 0 ? `no element matches "${locator}"` : `${handles.length} elements match "${locator}"; ${role} is one element`);
      };
      /** The scrolled subjects' binding locators with their offsets, held in the page (KTD14). */
      const holdInPage = async (holds: readonly ScrollHold[]): Promise<Result<void, string>> => {
        if (setupScrolls.length) {
          const restored = await preparePage(page, setupScrolls, o.timeout_ms, record, "restore");
          if (!restored.ok) return restored;
        }
        if (!holds.length) return ok(undefined);
        const args: InPageArg<ScrollHoldArg>[] = [];
        const resolved: ElementHandle[] = [];
        try {
          for (const h of holds) {
            const subject = binding.subjects.find((s) => s.semantic_id === h.subject);
            if (subject === undefined) return err(`scroll subject "${h.subject}" is not declared`);
            const element = await oneElementOf(subject.locator, "a held subject");
            if (!element.ok) return element;
            resolved.push(element.value);
            args.push({ locator: subject.locator, x: h.offset.x, y: h.offset.y, element: element.value });
          }
          const evaluate = page.evaluate.bind(page) as (fn: typeof holdScrollAt, arg: readonly InPageArg<ScrollHoldArg>[]) => Promise<{ ok: true } | { ok: false; error: string }>;
          const held = await evaluate(holdScrollAt, args);
          return held.ok ? ok(undefined) : err(held.error);
        } catch (e) {
          return err(`the page could not be held: ${String(e).split("\n")[0]}`);
        } finally {
          await Promise.all(resolved.map((h) => h.dispose().catch(() => undefined)));
        }
      };
      /**
       * NOTE SIS-1818 KTD4 / ADR-0094:D69 — the document's load identity, read the way the loop reads it at arrival.
       * A page that is mid-reload rejects the read (its context is destroyed); the read then waits for the new
       * document's load and asks again, so a reload is reported as a new identity, never as a crash of the run.
       */
      const readLoadIdentity = async (): Promise<number> => {
        for (let attempt = 0; ; attempt += 1) {
          try {
            return await page.evaluate(() => performance.timeOrigin);
          } catch (e) {
            if (attempt >= 2) throw e;
            await page.waitForLoadState("load", { timeout: o.timeout_ms }).catch(() => undefined);
          }
        }
      };
      /** Whether the page's document is no longer the load a cell was established on; an unreadable page is not judged a reload. */
      const reloadedSince = async (load_identity: number): Promise<boolean> => {
        const now = await withinDeadline("load identity", o.timeout_ms + 1000, readLoadIdentity).catch(() => load_identity);
        return now !== load_identity;
      };
      const reloadDetail = (stateId: string, arrival: number, now: number | undefined) =>
        `requested state "${stateId}" was established on load ${arrival}, but the page now holds load ${now ?? "another"}: the document reloaded after the state's arrival, so its capture is not of that state (ADR-0094:D69)`;
      /**
       * NOTE SIS-1820 KTD10, KTD11 / ADR-0094:D105, D107 — apply the session's edit to the page as it is: a CSS edit
       * parse-checked and inserted as the one marked sheet, a script edit run as an async body within the capture
       * budget; then D4's readiness, as before any capture. Every failure is the edit's own error, never a throw.
       */
      const applyEdit = async (edit: RunnableEdit): Promise<Result<void, string>> => {
        const body = edit.body;
        let applied: Result<void, string>;
        switch (body.kind) {
          case EditBodyKind.Mechanical:
            applied = await withinDeadline("mechanical edit", o.timeout_ms + 1000, () => applyMechanical(page, body.operation)).catch((e: unknown) => err(String(e)));
            break;
          case EditBodyKind.Change:
            applied = await withinDeadline("edit change", o.timeout_ms + 1000, () => applyChange(page, body.change)).catch((e: unknown) => err(String(e)));
            break;
          case EditBodyKind.Css:
            applied = await withinDeadline("edit stylesheet", o.timeout_ms + 1000, () => checkAndApplyCss(page, body.css)).catch((e: unknown) => err(`the CSS edit could not be applied: ${String(e).split("\n")[0]}`));
            break;
          case EditBodyKind.Script:
            applied = await runScriptEdit(page, body.script, scriptBudgetMs);
            break;
        }
        if (!applied.ok || isolated) return applied; // An isolated capture immediately performs its own readiness check.
        // NOTE SIS-1807 — the settle wait runs under the capture presentation, as every capture's readiness does. A page
        // with an infinite animation (a running row's pulsing caret) never holds still under its authored presentation:
        // the sampler's running-animation count never reaches 0, so every edit on it, correct or not, read `broken`
        // while the correct-page run captured it fine. This presentation is released before the after fingerprint, which
        // applies its own, as the before fingerprint did, so the two prints are taken alike.
        const ready = await capturePresentation(() => awaitReadiness(page, [], o.timeout_ms)).catch((e: unknown) => ({ ready: false as const, detail: String(e).split("\n")[0] ?? String(e) }));
        return ready.ready ? ok(undefined) : err(`the page did not settle after the edit: ${ready.detail}`);
      };
      /** ADR-0094:D105 — a transition into S: the edit is applied after the after-state confirmation; an error breaks it. */
      const applyIntoState = async (): Promise<void> => {
        if (session === undefined) return;
        const applied = await applyEdit(session.edit);
        if (!applied.ok) session.apply_errors.push(applied.error);
      };
      /**
       * NOTE ADR-0094:D124 — D101's re-check of a capture, without the capture: read S's confirmation, and when it
       * does not hold wait for it on the page and collect once more, so the page has settled as it does after a
       * capture's second collection. ADR-0094:D126 — the first read depends on what the re-confirmation follows
       * (`reconfirmSteps`). After a before-fingerprint, which just waited for D4's readiness, it is a live read. After a
       * resize it is a collected snapshot, never a live read straight after the resize, for the reason D101 gives (the
       * old element lingers a moment). ADR-0094:D125 — each collection observes only the confirmation's subject
       * (`confirmation_only`), after the readiness a full collection waits for, since nothing else in it is read (on
       * PR #1096 the re-confirmations took each edit from 3.5 s to 6-9 s). Best effort: S that never returns is the
       * capture's to report, under its own re-check.
       */
      const reconfirmState = async (state_id: string, after: ReconfirmAfter): Promise<void> => {
        const confirmation = binding.states.find((st) => st.state_id === state_id)?.confirmation;
        if (confirmation === undefined || !awaited.confirmed || !sizeChangedSinceConfirmation(currentViewport, currentTextSize)) return;
        // NOTE SIS-1807 — the snapshot is collected under the capture presentation, as a capture's own collection is. The
        // snapshot's readiness waits for animations to end, and a page with an infinite one (a running row's pulsing
        // caret) never settles under its authored presentation: each collection waited out its whole timeout and read as
        // a miss, so every re-check cost two timeouts and a 77-edit run went from about 5 minutes to about an hour.
        await reconfirmSteps(after, {
          readLive: async () => (await observeConfirmation(page, binding, confirmation)).holds,
          holdsInSnapshot: async () => {
            const collected = await capturePresentation(() => collectSnapshot(page, { binding, state_id, manifest_ref: manifestFor(state_id, currentViewport), readiness: { timeout_ms: o.timeout_ms }, text_size_px: currentTextSize, confirmation_only: { subject: confirmation.subject } }));
            if (!collected.ok) throwIfPageDeadline(collected.error, o.timeout_ms);
            return collected.ok && confirmationInSnapshot(collected.value, confirmation).holds;
          },
          awaitHolds: async () => (await awaitConfirmation(page, binding, confirmation, o.timeout_ms)).holds,
        });
      };
      const readFingerprint = async (guard?: JSHandle<CaptureGuard>): Promise<Result<string, string>> => {
        try {
          return ok(await withinDeadline("page fingerprint", o.timeout_ms + 1000, () => pageFingerprint(page, guard)));
        } catch (e) {
          if (e instanceof BrowserDeadlineError) throw e;
          return err(`the page could not be fingerprinted: ${String(e).split("\n")[0]}`);
        }
      };
      const editHooksOf = (s: EditSession): EditHooks => ({
        fingerprint_on_ready: readFingerprint,
        state_id: s.edit.state,
        confirmed: async () => awaited.confirmed,
        // NOTE ADR-0094:D124 — a fingerprint straight after a resize races the page's own handling of it (its resize
        // listener, media-query listener or frame loop): one fingerprint of a pair may see the old layout's elements
        // and the other the rebuilt page's, so an edit that changed nothing reads as changed. D4's readiness first, as
        // after an edit is applied, lets those frames run before the page is read.
        // NOTE SIS-1807 — that wait and the fingerprint both run under the capture presentation, so "changed nothing"
        // compares the page the captures see. Under the authored presentation a page with an infinite animation (a
        // running row's pulsing caret) never settles, so every fingerprint failed, and a running animation changes the
        // computed style between the before and after prints, so an edit that changed nothing read as changed. One
        // scope for both, as a capture's: the read follows the settle with no style change between them.
        fingerprint: () => queues.measure(async () => {
          let guard: JSHandle<CaptureGuard> | undefined;
          try {
            return await capturePresentation(async (): Promise<Result<string, string>> => {
              const ready = await withinDeadline("fingerprint readiness", o.timeout_ms + 1000, async () => {
                guard = await page.evaluateHandle(createCaptureGuard);
                return awaitBoundReadiness(page, binding, o.timeout_ms, {}, s.edit.state, guard);
              }).catch((e: unknown) => ({ ready: false as const, detail: String(e).split("\n")[0] ?? String(e) }));
              if (!ready.ready) return err(`the page did not settle before its fingerprint: ${ready.detail}`);
              return readFingerprint(guard);
            });
          } catch (e) {
            return err(`the page could not be fingerprinted: ${String(e).split("\n")[0]}`);
          } finally {
            void guard?.dispose().catch(() => {});
          }
        }),
        reconfirm: after => queues.measure(() => reconfirmState(s.edit.state, after)),
        apply: () => applyEdit(s.edit),
      });
      const driver: MatrixDriver = {
        prepare: steps => preparePage(page, steps, o.timeout_ms, record, step => setupScrolls.push(step)),
        async remember(state) {
          if (anchor) await releaseAnchor();
          const confirmation = binding.states.find(b => b.state_id === state)?.confirmation;
          const subject = binding.subjects.find(s => s.semantic_id === confirmation?.subject);
          const nodes = subject ? await page.locator(subject.locator).elementHandles() : [];
          anchor = subject && nodes.length === 1 ? { locator: subject.locator, node: nodes[0]! } : undefined;
          if (!anchor) await Promise.all(nodes.map(n => n.dispose()));
        },
        async canResume(state) {
          const previous = anchor;
          anchor = undefined;
          if (!previous) return false;
          try {
            const confirmation = binding.states.find(b => b.state_id === state)!.confirmation;
            return (await observeConfirmation(page, binding, confirmation, o.timeout_ms)).holds
              && await page.locator(previous.locator).evaluateAll((matches, old) =>
                matches.length === 1 && matches[0] === old && old.isConnected, previous.node);
          } catch {
            return false;
          } finally {
            await previous.node.dispose();
          }
        },
        async newContext() {
          /* the context was created above so the witness could attach before any navigation */
        },
        async goto(target) {
          setupScrolls.length = 0;
          if (anchor) await releaseAnchor();
          // A previous state's triggers never leak into this load; the state's own are installed BEFORE
          // the document is reached (SIS-1341 KTD2) and a refused pattern leaves nothing installed.
          if (session === undefined) for (const installed of faults.installed) trigger_records.push(triggerRecordOf(currentTargetState ?? "", installed, observer));
          await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => undefined);
          faults.installed.length = 0;
          faults.refused.length = 0;
          const url = urlFor(target);
          currentUrl = url;
          currentTarget = target;
          for (const id of target.fault_trigger_ids ?? []) {
            const trigger = (binding.fault_triggers ?? []).find((t) => t.trigger_id === id);
            if (trigger === undefined) continue; // validateBinding already rejected this; unreachable after prepareRun
            const installed = await installFaultTrigger(page, trigger, url);
            if (installed.ok) faults.installed.push(installed.value);
            else faults.refused.push({ trigger, message: installed.error.message });
          }
          if (target.harness_id !== null) {
            if (harness === undefined) throw new Error(`state needs harness "${target.harness_id}" but no --harness module was supplied`);
            if (harness.harness_id !== target.harness_id) throw new Error(`state needs harness "${target.harness_id}"; the supplied module is "${harness.harness_id}"`);
            const applied = await applyHarness(harness, page, url, o.timeout_ms);
            if (!applied.ok) throw new Error(applied.error);
          } else {
            try {
              const start = Date.now();
              await page.goto(url, { waitUntil: "load", timeout: o.timeout_ms });
              record("navigation", Date.now() - start);
            } catch (e) {
              throw new Error(`page ${url} could not be reached: ${String(e).split("\n")[0]}`);
            }
          }
        },
        async acknowledgeLoad(target, state) {
          const required = requiresApplicationReadiness(binding, state);
          const load = await applicationReadiness(page, "load", o.timeout_ms, required);
          if (!load.ok) throw new Error(`fixture ${target.fixture_id} (${state}): ${load.detail}`);
          acknowledgedOrigin = load.origin;
          pageLoads.push({ fixture_id: target.fixture_id, state_id: state, viewport: currentViewport,
            wall_ms: Math.ceil(load.load_ms), explicit: load.explicit, phases_ms: load.phases_ms, ...(session ? { edit_id: session.edit.edit_id } : {}) });
          queues.observeLoad(load.load_ms);
          record("page_load", load.load_ms);
          await recordFixture(target);
        },
        ...(harness?.afterLoad && { afterLoad: async (target: Target) => {
          if (acknowledgedOrigin !== await driver.loadIdentity()) throw new Error("document changed before post-load setup");
          const started = performance.now();
          const result = await harness.afterLoad!(page, urlFor(target), o.timeout_ms);
          record("setup.harness", performance.now() - started);
          if (!result.ok) throw new Error(result.error);
          if (acknowledgedOrigin !== await driver.loadIdentity()) throw new Error("post-load harness replaced the acknowledged document");
        } }),
        async setViewportSize(viewport) {
          if (currentViewport.w === viewport.w && currentViewport.h === viewport.h) return;
          currentViewport = viewport;
          resizedSinceConfirmation = true;
          await page.setViewportSize({ width: viewport.w, height: viewport.h });
        },
        // NOTE SIS-1816 KTD10 / ADR-0094:PA-8 — the browser's own default font size, set through DevTools with no
        // reload: `rem`, `em` and the `em` media queries all follow it, as they follow a reader's setting. An inline
        // root font size would move none of the media queries. A size the browser refuses is not an error of the
        // run: the collector's em probe then refuses the captures at that size (capability-unsupported), and only
        // those.
        async setTextSize(text_size_px) {
          if (text_size_px === currentTextSize) return;
          currentTextSize = text_size_px;
          resizedSinceConfirmation = true;
          try {
            fontSession ??= await context.newCDPSession(page);
            await fontSession.send("Page.setFontSizes", { fontSizes: { standard: text_size_px } });
          } catch (e) {
            diagnostics.push({ code: `text-size:${text_size_px}`, message: `the browser did not apply text size ${text_size_px}px: ${String(e).split("\n")[0]}` });
          }
        },
        async detectStates() {
          return detectStates(page, binding, o.timeout_ms);
        },
        async driveAction(action_id) {
          const action = binding.actions.find((a) => a.action_id === action_id);
          if (action === undefined) return;
          const from = (await detectStates(page, binding, o.timeout_ms))[0];
          if (from === undefined) {
            diagnostics.push({ code: `arrival:${action_id}:${UnverifiedReason.StateUnreachable}`, message: `action "${action_id}" has no confirmed starting state` });
            return;
          }
          // Reaching a requested state is not transition evidence. The matrix captures the arrived
          // state immediately afterward, while contract-declared transitions are captured separately
          // below. Using the lightweight real-input action here avoids collecting two redundant stable
          // snapshots for every action-reachable state and keeps the single-session run in budget.
          const measured = action.response !== undefined;
          const ready = measured ? await awaitScenarioReadiness(page, binding, o.timeout_ms) : undefined;
          const performed = ready !== undefined && !ready.ok ? ready
            : ready?.ok ? await performMeasuredAction(page, binding, action, { scenario_generation: ready.value.generation, require_timing: true, dispatch_timeout_ms: o.timeout_ms })
            : await performAction(page, binding, action, o.timeout_ms);
          if (!performed.ok) throwIfPageDeadline(performed.error, o.timeout_ms);
          if (!performed.ok) {
            diagnostics.push(...performed.error.diagnostics);
            const detail = performed.error.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ");
            diagnostics.push({ code: `arrival:${action_id}:${performed.error.reason}`, message: detail });
            if (measured || plan.actionWitnesses?.includes(action.expected_after_state)) arrivalFailures.set(action.expected_after_state, { state_id: action.expected_after_state, reason: performed.error.reason, detail });
          } else if (performed.value !== undefined && "kind" in performed.value) interactionReceipts.push(performed.value);
        },
        async awaitRequestedState(state_id) {
          currentTargetState = state_id;
          arrivedAt = { viewport: currentViewport, text_size_px: currentTextSize };
          resizedSinceConfirmation = false;
          const arrivalFailure = arrivalFailures.get(state_id);
          if (arrivalFailure !== undefined) { awaited = { confirmed: false, observed: arrivalFailure.detail, outcome_face: undefined }; return; }
          awaited = faults.refused.length > 0 ? { confirmed: false, observed: "fault trigger refused", outcome_face: undefined } : await awaitRequestedState(page, binding, obligations, state_id, o.timeout_ms);
          if (!awaited.confirmed && awaited.outcome_face !== undefined) {
            diagnostics.push({ code: "outcome-face", message: `requested state "${state_id}" was not confirmed (${awaited.observed}); the entry's declared error face "${awaited.outcome_face}" was observed instead — snapshot taken under "${state_id}" for outcome classification` });
          }
        },
        async capture(cell) {
          const tCapture = Date.now();
          const manifest = manifestFor(cell.state_id, cell.viewport);
          const shot = screenshotName(cell.state_id, cell.viewport, stateViewports.get(cell.state_id) ?? o.viewports, cell.text_size_px);
          // ONE path writes the capture record, for the confirmed and the unreachable cell alike: whichever way
          // the screenshot was taken, the geometry its pixels were produced at is recorded with it (round 3).
          let captureViewport: { w: number; h: number } | undefined;
          // SIS-1407: the framing (fullpage/subject) and the scroll-reset observation ride on the record.
          let captureKind: "fullpage" | "subject" | undefined;
          let scrollReset: ScrollResetObservation | undefined;
          const shoot = async (): Promise<void> => {
            if (session !== undefined || o.preview) return; // KTD6 — the edit run writes no screenshot
            mkdirSync(o.out, { recursive: true });
            try {
              const start = Date.now();
              const meta = await screenshotState(cell.state_id, join(o.out, shot), cell.scroll_holds, (produced) => { captureViewport = produced; });
              record("screenshot", Date.now() - start);
              captureKind = meta.capture_kind;
              scrollReset = meta.scroll_reset;
            } catch (error) {
              if (error instanceof BrowserDeadlineError || /scroll reset did not settle/.test(String(error))) throw error;
              diagnostics.push({ code: "screenshot", message: `screenshot ${shot} could not be written` });
            }
          };
          const finish = (failure?: CollectionFailure, confirmed = false) => {
            const wall_ms = Date.now() - tCapture;
            const path = join(o.out, shot);
            if (session === undefined && !o.preview) {
              const capture: CaptureRecord = {
                confirmed, state_id: cell.state_id, viewport: cell.viewport, text_size_px: cell.text_size_px, wall_ms,
                screenshot: shot, screenshot_sha256: captureKind !== undefined && existsSync(path) ? sha256File(path) : ZERO_SHA256,
                ...(captureViewport === undefined ? {} : { capture_viewport: captureViewport }),
                ...(captureKind === undefined ? {} : { capture_kind: captureKind }),
                ...(scrollReset === undefined ? {} : { scroll_reset: scrollReset }),
              };
              captures.push({ capture, manifest: confirmed ? manifest : undefined });
            }
            return failure === undefined ? { wall_ms } : { wall_ms, failure };
          };
          const arrivalFailure = arrivalFailures.get(cell.state_id);
          if (arrivalFailure !== undefined) return finish(arrivalFailure);
          for (const r of faults.refused) {
            const detail = `fault trigger "${r.trigger.trigger_id}" refused: ${r.message}`;
            diagnostics.push({ code: `fault:${r.trigger.trigger_id}:${UnverifiedReason.ContractInvalid}`, message: detail });
            return finish({ state_id: cell.state_id, reason: UnverifiedReason.ContractInvalid, detail });
          }
          return capturePresentation(async () => {
          // A snapshot labeled with a state whose confirmation does not hold would let rules pass
          // against an arbitrary render under that label; the one exception is the declared error
          // face of a healthy entry, which the classifier must see to fail the row `ambient`.
          const holds = awaited.confirmed || (await observeConfirmation(page, binding, binding.states.find((s) => s.state_id === cell.state_id)?.confirmation ?? { subject: "", count: 0 })).holds;
          if (!holds && awaited.outcome_face === undefined) {
            const detail = `requested state "${cell.state_id}" was not confirmed on the page (${awaited.observed})`;
            diagnostics.push({ code: `collect:${UnverifiedReason.StateUnreachable}`, message: detail });
            await shoot();
            return finish({ state_id: cell.state_id, reason: UnverifiedReason.StateUnreachable, detail });
          }
          // NOTE SIS-1818 KTD4 / ADR-0094:D69 — a capture belongs to the load its state was established on. A page
          // that reloaded since (its own change persisted and reloaded, a resize that reloads) is refused before and
          // after collection, with no snapshot, record or screenshot kept under the state's label: the pixels would
          // be of a page the steps never acted on. Checked before collection too, so a page mid-reload is reported
          // as a reload instead of a collector failure that discards the lane. Every collection below, the D101
          // second one included, goes through the same check.
          const reloaded = (now: number | undefined) => {
            const detail = reloadDetail(cell.state_id, cell.load_identity, now);
            diagnostics.push({ code: `collect:${UnverifiedReason.StateUnreachable}`, message: detail });
            return { wall_ms: Date.now() - tCapture, failure: { state_id: cell.state_id, reason: UnverifiedReason.StateUnreachable, detail } };
          };
          const scrolled_subjects = cell.scroll_holds.map((h) => h.subject);
          const collect = async () => {
            await observer.settled(o.timeout_ms);
            if (await reloadedSince(cell.load_identity)) return { kind: "reloaded", result: reloaded(undefined) } as const;
            const collected = await collectSnapshot(page, { binding, state_id: cell.state_id, manifest_ref: manifest, readiness: { timeout_ms: o.timeout_ms }, text_size_px: cell.text_size_px, fields: fieldsFor(activeProgram, cell.state_id,cell.viewport,cell.text_size_px), ...(cell.on_ready ? { on_ready: cell.on_ready } : {}), ...(binding.observed_assets !== undefined ? { served_assets: servedAssets() } : {}), ...(scrolled_subjects.length > 0 ? { scrolled_subjects } : {}) });
            if (collected.ok && collected.value.environment.load_identity !== cell.load_identity) return { kind: "reloaded", result: reloaded(collected.value.environment.load_identity) } as const;
            if (!collected.ok && (await reloadedSince(cell.load_identity))) return { kind: "reloaded", result: reloaded(undefined) } as const;
            if (!collected.ok) throwIfPageDeadline(collected.error, o.timeout_ms);
            return { kind: "collected", snap: collected } as const;
          };
          const first = await collect();
          if (first.kind === "reloaded") return first.result;
          let snap = first.snap;
          // NOTE ADR-0094:D101 (PA-33) — a capture at a viewport or text size other than the one the state was
          // confirmed at is judged only on a page that still holds the state. A resize or a size change can remount
          // the element the confirmation names (DSB-9200's `broken` editor at 375: its diagnostics return ~750 ms
          // after the resize, the snapshot is taken at ~500 ms), so the arrival's confirmation says nothing about
          // this snapshot. The check reads the COLLECTED snapshot, never the live page: right after the resize the
          // old element lingers for a moment and a live read passes at once (race-evidence-0652.md, attempt 1).
          // When it does not hold, wait for the confirmation within the run's timeout and collect once more; the
          // screenshot is taken only after the snapshot that is judged, so the stored pixels match it. A held
          // confirmation costs one comparison and no wait. Read the arrival snapshot too: the readiness wait can
          // outlive a transient confirmation even without a resize. An edit must preserve that identity too.
          // The classifier must still see a healthy entry's declared error face even when unconfirmed.
          // When the confirmation still does not hold, the cell is state-unreachable and, per D101 as amended
          // 2026-11-27, "writes no screenshot: rows may still be judged on another capture of the state at that size
          // that was confirmed live (a transition's before snapshot), and a reviewer row that needs pixels for that
          // key reads `unverified`, never a screenshot of the page that failed its confirmation." So no shot is taken
          // and no capture record is pushed: a record would pair the failed page's pixels with rows judged on the
          // transition's confirmed snapshot (design-review F-1, run-mwyi6f1d-upexlz raw@375).
          const confirmation = binding.states.find((s) => s.state_id === cell.state_id)?.confirmation;
          // ADR-0094:D123 — re-checked after any resize since the confirmation, the arrival size included.
          const confirmedAt = arrivedAt;
          const resized = sizeChangedSinceConfirmation(cell.viewport, cell.text_size_px);
          // Scroll anchoring can shift a hover target even at the arrival
          // size. Re-aim once after settling and take a fresh snapshot.
          // Never replay a timed interaction or change an edited page.
          const hover = binding.actions.find(a => a.expected_after_state === cell.state_id && a.action.kind === ActionKind.Hover);
          if (snap.ok && confirmedAt !== undefined && holds && confirmation !== undefined) {
            const inSnapshot = confirmationInSnapshot(snap.value, confirmation);
            if (!inSnapshot.holds) {
              if (!resized && !hover) {
                const detail = `requested state "${cell.state_id}" at ${sizeText(cell.viewport, cell.text_size_px)} lost its confirmation ${confirmationText(confirmation)} in the settled snapshot (${inSnapshot.observed})`;
                diagnostics.push({ code: `collect:${UnverifiedReason.StateUnreachable}`, message: detail });
                return { wall_ms: Date.now() - tCapture, failure: { state_id: cell.state_id, reason: UnverifiedReason.StateUnreachable, detail } };
              }
              if (hover && !hover.response && !session) {
                const performed = await performAction(page, binding, hover, o.timeout_ms);
                if (!performed.ok) {
                  throwIfPageDeadline(performed.error, o.timeout_ms);
                  return finish({ state_id: cell.state_id, reason: performed.error.reason, detail: performed.error.diagnostics.map(d => d.message).join("; ") });
                }
              }
              const again = await awaitConfirmation(page, binding, confirmation, o.timeout_ms);
              // A second collection that itself fails falls through to the ordinary failure handling below.
              if (again.holds) {
                // NOTE ADR-0094:D72 × D101 (SIS-1829, review i-n4po) — the remount that lost the confirmation can
                // also reset the state's scroll, and the loop held it only before the first collection. So the
                // second collection re-holds the step's offsets first, as every collection of a scrolled state
                // does; an offset the remounted page cannot hold fails this capture only (D72), never a snapshot
                // judged at another offset under a screenshot that re-holds it.
                if (cell.scroll_holds.length > 0 || setupScrolls.length) {
                  const reheld = await holdInPage(cell.scroll_holds);
                  if (!reheld.ok) {
                    const detail = `requested state "${cell.state_id}" was confirmed again at ${sizeText(cell.viewport, cell.text_size_px)}, but its scroll step's offset could not be held for the second collection: ${reheld.error}`;
                    diagnostics.push({ code: `collect:${UnverifiedReason.StateUnreachable}`, message: detail });
                    return { wall_ms: Date.now() - tCapture, failure: { state_id: cell.state_id, reason: UnverifiedReason.StateUnreachable, detail } };
                  }
                }
                const next = await collect();
                if (next.kind === "reloaded") return next.result;
                snap = next.snap;
              }
              const second = again.holds && snap.ok ? confirmationInSnapshot(snap.value, confirmation) : undefined;
              if (!again.holds || (second !== undefined && !second.holds)) {
                // NOTE ADR-0094:D123 — the size the state was confirmed at may be this cell's own (a page resized away
                // and back), so the detail says the page was resized since that confirmation, never "off arrival".
                const after = second === undefined ? `${again.observed} on the page` : `${second.observed} in the second snapshot`;
                const detail = `requested state "${cell.state_id}" was confirmed at ${sizeText(confirmedAt.viewport, confirmedAt.text_size_px)}, but ${resized ? "the page was resized since" : "the pointer lost its target"}, and at ${sizeText(cell.viewport, cell.text_size_px)}: its confirmation ${confirmationText(confirmation)} read ${inSnapshot.observed} in the collected snapshot, and ${after} after waiting up to ${o.timeout_ms} ms`;
                diagnostics.push({ code: `collect:${UnverifiedReason.StateUnreachable}`, message: detail });
                return { wall_ms: Date.now() - tCapture, failure: { state_id: cell.state_id, reason: UnverifiedReason.StateUnreachable, detail } };
              }
            }
          }
          // SIS-1816 ADR-0094:D54 — a text size the page does not confirm is a failure of the captures at that size,
          // and no capture is recorded in its place: pixels taken now would sit under a size they were not taken at.
          if (!snap.ok && snap.error.diagnostics.some((d) => d.code === TEXT_SIZE_UNCONFIRMED)) {
            const detail = snap.error.diagnostics.map((d) => d.message).join("; ");
            diagnostics.push({ code: `collect:${snap.error.reason}`, message: detail });
            return { wall_ms: Date.now() - tCapture, failure: { state_id: cell.state_id, reason: snap.error.reason, detail } };
          }
          // NOTE ADR-0092 D3 (the screenshot sha256 is a reuse key): the pixels must be a function of
          // the build + fixture + state alone. `animations: "disabled"` finishes CSS animations and
          // transitions before the shot and `caret: "hide"` removes the blinking caret — the SIS-1384
          // trial found every capture but one differing run-to-run (a spinning "Reconnecting…" icon,
          // a pulsing menu button, the caret), which staled 16 of 22 judgments on an identical build.
          await shoot();
          if (snap.ok) {
            snapshots.push(snap.value);
            environment ??= snap.value.environment;
            const result = finish(undefined, holds);
            if (!session && holds && sessionConfig.inspect)
              await sessionConfig.inspect(page, cell.state_id, cell.viewport);
            return result;
          }
          const detail = snap.error.diagnostics.map((d) => d.message).join("; ");
          diagnostics.push({ code: `collect:${snap.error.reason}`, message: detail });
          return finish({ state_id: cell.state_id, reason: snap.error.reason, detail });
          });
        },
        async captureTransition(transition, source) {
          await observer.settled(o.timeout_ms);
          const before_source = { load_identity: source.load_identity, scrolled_subjects: source.scroll_holds.map((h) => h.subject) };
          const cap = await captureTransition(page, { binding,
            ...(plan.actionWitnesses?.includes(transition.to) && { require_new_confirmation: true }),
            from_state: transition.from, action_id: transition.action_id, manifest_ref: manifestFor(transition.from, currentViewport), snapshot_presentation: o.base_url === undefined ? "authored" : "deterministic", readiness: { timeout_ms: o.timeout_ms }, text_size_px: currentTextSize, fieldsFor: (state,side) => fieldsFor(activeProgram,state,currentViewport,currentTextSize,{transition,side}), before_source, ...(binding.observed_assets !== undefined ? { served_assets: servedAssets, settle_served_assets: () => observer.settled(o.timeout_ms) } : {}), ...(session !== undefined && transition.to === session.edit.state ? { after_confirmed: applyIntoState } : {}) });
          if (!cap.ok) throwIfPageDeadline(cap.error, o.timeout_ms);
          if (cap.ok) {
            transitions.push(cap.value);
            if (cap.value.interaction !== undefined) interactionReceipts.push(cap.value.interaction);
            environment ??= cap.value.before.environment;
            return;
          }
          const detail = cap.error.diagnostics.map((d) => d.message).join("; ");
          diagnostics.push(...cap.error.diagnostics);
          diagnostics.push({ code: `transition:${transition.action_id}:${cap.error.reason}`, message: detail });
          transitionFailures.push({ state_id: `${transition.from}|${transition.action_id}`, text_size_px: currentTextSize, reason: cap.error.reason, detail });
        },
        // NOTE SIS-1818 KTD3 / ADR-0094:D67, D68, D71 — the driver performs a step and reports the page's answer; the
        // loop decides what a failure means. A data-change asks the page's own protocol and reads only its answer,
        // so the engine names no product table. A rejected evaluation (the page navigated mid-step) is the step's
        // failure, not a crash of the run; only the driver's deadline stays fatal.
        async runStep(step) {
          switch (step.kind) {
            case SetupStepKind.DataChange: {
              type Answer = { ok: true } | { ok: false; error: string };
              const evaluate = page.evaluate.bind(page) as (fn: (id: string) => Promise<Answer>, arg: string) => Promise<Answer>;
              try {
                const answer = await evaluate(async (id) => {
                  const protocol = (window as unknown as { __designFixture?: { applyChange?: (id: string) => Promise<unknown> } }).__designFixture;
                  if (protocol === undefined || typeof protocol.applyChange !== "function") return { ok: false, error: "the page has no fixture protocol (window.__designFixture.applyChange is missing)" };
                  try {
                    const reply = (await protocol.applyChange(id)) as { ok?: unknown; error?: unknown } | null | undefined;
                    if (reply !== null && reply !== undefined && reply.ok === true) return { ok: true };
                    // NOTE SIS-1818 review i-j57v / ADR-0094:D67 — a page may answer its error as an object rather
                    // than a string; its `message` is the reason the step's failure detail must carry.
                    const raw = reply?.error;
                    const message = typeof raw === "object" && raw !== null && "message" in raw && typeof raw.message === "string" ? raw.message : undefined;
                    const error = typeof raw === "string" ? raw : message ?? "the page did not answer { ok: true }";
                    return { ok: false, error };
                  } catch (e) {
                    return { ok: false, error: `applyChange threw: ${String(e)}` };
                  }
                }, step.change_id);
                return answer.ok ? ok({ kind: SetupStepKind.DataChange }) : err(answer.error);
              } catch (e) {
                return err(`the page could not apply the change: ${String(e).split("\n")[0]}`);
              }
            }
            case SetupStepKind.Scroll: {
              const subject = binding.subjects.find((s) => s.semantic_id === step.subject);
              if (subject === undefined) return err(`scroll subject "${step.subject}" is not declared`);
              const { dx, dy } = scrollAmountOf(step);
              const evaluate = page.evaluate.bind(page) as (fn: typeof scrollSubjectBy, arg: InPageArg<ScrollSubjectArg>) => Promise<ScrollSubjectResult>;
              let element: ElementHandle | undefined;
              try {
                const one = await oneElementOf(subject.locator, "a scroll subject");
                if (!one.ok) return one;
                element = one.value;
                const moved = await evaluate(scrollSubjectBy, { locator: subject.locator, dx, dy, element });
                return moved.ok ? ok({ kind: SetupStepKind.Scroll, subject: step.subject, offset: moved.value }) : err(moved.error);
              } catch (e) {
                return err(`the page could not scroll: ${String(e).split("\n")[0]}`);
              } finally {
                await element?.dispose().catch(() => undefined);
              }
            }
          }
        },
        async loadIdentity() {
          return readLoadIdentity();
        },
        async holdScroll(holds) {
          return holdInPage(holds);
        },
      };
      const completionMs = Math.max(0, ...binding.actions.map((action) => action.response?.kind === "async" ? action.response.completion_timeout_ms : 0));
      const matrix = await runMatrix(plan, withDriverDeadlines(driver, o.timeout_ms, completionMs, queues), session === undefined ? undefined : editHooksOf(session), isolated);
      if (!matrix.ok) throw new Error(matrix.error.message);
      const collectionFailures = [...matrix.value.collection_failures, ...transitionFailures];
      if (session === undefined) {
        for (const installed of faults.installed) trigger_records.push(triggerRecordOf(currentTargetState ?? "", installed, observer));
        await observer.settled(o.timeout_ms);
        environment ??= await withinDeadline("environment confirmation", o.timeout_ms + 1000, () => confirmEnvironment(page, { timeout_ms: o.timeout_ms })).catch(() => placeholderEnvironment(currentViewport, o.timeout_ms));
      } else {
        // An edit run's page may hold a script edit's pending work (a timed-out script); it is discarded with its
        // context, and nothing more is asked of it.
        environment ??= placeholderEnvironment(currentViewport, o.timeout_ms);
      }

      if (timing) {
        for (const snap of new Set([...snapshots, ...transitions.flatMap(t => [t.before, t.after])]))
          for (const [key, ms] of Object.entries(snap.environment.timings)) record((session ? "edit." : "base.") + key, ms);
      }
      const receipts = binding.state_entry === "per-layout"
        ? trigger_records.map(r => ({ ...r, layout: layoutOfWidth(first.w) })) : trigger_records;
      return { snapshots, transitions, interactionReceipts, diagnostics, captures, fixtures, trigger_records: receipts, environment, collectionFailures, matrix: matrix.value, primaryManifest: snapshots[0]?.manifest_ref ?? manifestFor(o.states[0]!, first) };
    } finally {
      await closeVerifierContext(context, browser);
    }
  };
}
