// NOTE ADR-0094 D4 — collect ONE consistent snapshot from a caller-owned page:
// validate the binding (no DOM before that), confirm the environment, wait for
// bounded readiness, resolve every subject with CSS or Playwright locators (recording
// `resolved_count` even when it is 0 — a missing subject is a row, not a crash),
// observe all elements in one in-page call, enumerate unbound native controls in
// the governed scope, and stamp the snapshot with the REQUIRED manifest
// reference. `snapshot_id` hashes the observation (not timings), so identical
// renderings yield identical ids (R47).
import type { ElementHandle, JSHandle, Page } from "playwright";
import { BoxRecordKind, BoxRefusal, ContrastRecordKind, ContrastRefusal, ContrastSample, CoordinateFrame, CustomPropertyReadKind, UnverifiedReason } from "../core/enums";
import { canonicalJson, sha256Hex } from "../core/identity";
import { DEFAULT_TEXT_SIZE_PX } from "../core/scope/scope";
import type { Diagnostic } from "../core/evaluate/instance";
import { err, ok, type Result } from "../core/result";
import type { Binding } from "../core/schema/binding-schema";
import type { ManifestRef } from "../core/schema/manifest-schema";
import type { BoxesRecord, ContrastRecord, CustomPropertyRead, Environment, ObservedSubject, ServedAssetRecord, Snapshot } from "../core/schema/snapshot-schema";
import { validateBinding } from "../core/validate/binding-validate";
import { capabilityEnvelope } from "./capability-envelope";
import { confirmEnvironment, TEXT_SIZE_UNCONFIRMED } from "./environment";
import { observeInPage, type PageBoxes, type PageBoxRefusal, type PageContrast, type PageContrastRefusal, type ObservationResult } from "./page-script";
import { APPLICATION_POLICY_ID, createCaptureGuard, requiresApplicationReadiness, type CaptureGuard } from "./application-readiness";
import { awaitReadiness, READINESS_POLICY_ID, releaseGroups } from "./readiness";
import { BrowserDeadlineError, phaseBudget, withinDeadline } from "./deadline";

// "2": SIS-1319 added the box/decoration set (border width/color/radius, box-shadow, text-decoration, font-style, line-height).
// "3": SIS-1769 added the drawn-mark count, the raw SVG paint properties and the custom-property reads (ADR-0094:D11, D15, D17).
// "4": SIS-1815 added the raw style values, the user-select record, the vertical excess, the content and padding
// boxes and the backdrop walk (ADR-0094:D45–D51).
// "5": SIS-1817 added scope membership, recorded per scope subject the contract's `for_each` rules name
// (ADR-0094:D75, plan-0650 KTD4).
// "6": SIS-1819 added the declared mask and its geometry and the horizontal scroll offset on every element, document
// order for the subjects text forms name and the accessibility snapshot for the subjects accessibility outlines name
// (ADR-0094:D84, D88, D97, D100; plan-0652 KTD4, KTD5, KTD7).
// "7": element-state requests visible DOM text and activation facts in the same capture.
// "8": computed border styles, pointer events and background image presence.
export const COLLECTOR_VERSION = "8";

export type CollectOptions = {
  readonly binding: Binding;
  readonly state_id: string;
  readonly manifest_ref: ManifestRef;
  readonly readiness: { readonly timeout_ms: number };
  /** SIS-1341 KTD5 — the session's served-asset records (from `observeServedAssets`), stamped verbatim beside the page-confirmed environment. Absent = not observed; `[]` = observed, nothing matched. */
  readonly served_assets?: readonly ServedAssetRecord[];
  /** SIS-1769 KTD9 — per subject semantic id, the custom-property names the contract's rules name; absent = read none. */
  readonly custom_property_reads?: Readonly<Record<string, readonly string[]>>;
  /** SIS-1816 KTD10 — the text size (css px) the capture claims; the page must confirm it. Absent = 16, the browser default. */
  readonly text_size_px?: number;
  /** SIS-1817 KTD4 — the scope subject ids the contract's `for_each` rules name; absent or empty = record no membership. */
  readonly scope_reads?: readonly string[];
  /** SIS-1819 KTD4 — the subject ids the text-form rules name; their elements gain `document_order`. Absent or empty = none. */
  readonly text_reads?: readonly string[];
  /** SIS-1819 KTD5 — the subject ids the accessibility-outline rules name; their elements gain `aria_snapshot`. Absent or empty = none. */
  readonly aria_reads?: readonly string[];
  /** SIS-1818 KTD14 / ADR-0094:D72 — the semantic ids a step scrolled; their offsets are recorded. Absent or empty = none. */
  readonly scrolled_subjects?: readonly string[];
  /**
   * ADR-0094:D125 — collect only to read a state's confirmation (a D124 re-confirmation): readiness resolves and watches every bound subject,
   * exactly as a full collection's does, and the observation then holds this one subject and no control inventory.
   * Absent = a full collection. A snapshot taken this way is read for the confirmation and discarded, never evaluated.
   */
  readonly confirmation_only?: { readonly subject: string };
  /** Edit runs observe only a clause's subjects. Readiness and native control accounting still see the whole binding. */
  readonly fields?: Readonly<Record<string, readonly string[]>>;
  readonly observe_subjects?: readonly string[];
  /** Read the edit fingerprint inside the exact same presentation and stability window as this observation. */
  readonly on_ready?: (guard: JSHandle<CaptureGuard>) => Promise<void | ((loadIdentity: number | undefined) => void)>;
};

/** ADR-0094:D88 — the longest accessibility snapshot kept, in UTF-16 code units; a longer one is cut and marked. */
export const ARIA_SNAPSHOT_MAX_CODE_UNITS = 65_536;

type AriaRead = { readonly aria_snapshot: string; readonly aria_snapshot_truncated: boolean };

/**
 * NOTE SIS-1819 KTD5 / ADR-0094:D88, PA-25 — one `ariaSnapshot()` per element of each subject an accessibility
 * outline names, through a Locator (Playwright 1.58.2 has no ElementHandle form). `.nth(i)` pairs with the observed
 * element only while the DOM holds still, so the locator's count is compared with the resolved count first and a
 * subject whose count moved records nothing, never a snapshot paired by position (D89 then reads it as
 * subject-missing). Every call carries a finite timeout, the readiness budget's remainder: with none, Playwright waits
 * forever. A call that throws or times out records nothing for that element and leaves a diagnostic naming the subject;
 * the collection still succeeds, since the other rules' facts are sound.
 */
async function collectAriaReads(page: Page, binding: Binding, ariaReads: readonly string[], resolvedCounts: ReadonlyMap<string, number>, timeoutMs: number): Promise<{ reads: Map<string, (AriaRead | undefined)[]>; diagnostics: Diagnostic[] }> {
  const reads = new Map<string, (AriaRead | undefined)[]>();
  const diagnostics: Diagnostic[] = [];
  await Promise.all(
    [...new Set(ariaReads)].map(async (id) => {
      const bound = binding.subjects.find((s) => s.semantic_id === id);
      const resolved = resolvedCounts.get(id);
      if (bound === undefined || resolved === undefined || resolved === 0) return;
      const locator = page.locator(bound.locator);
      const count = await locator.count();
      if (count !== resolved) {
        diagnostics.push({ code: "aria-snapshot-count-moved", message: `subject "${id}": the locator now matches ${count} elements, ${resolved} were observed; no accessibility snapshot is recorded for it` });
        return;
      }
      const snapshots = await Promise.all(
        Array.from({ length: count }, async (_, i): Promise<AriaRead | undefined> => {
          try {
            const full = await locator.nth(i).ariaSnapshot({ timeout: timeoutMs });
            return { aria_snapshot: full.slice(0, ARIA_SNAPSHOT_MAX_CODE_UNITS), aria_snapshot_truncated: full.length > ARIA_SNAPSHOT_MAX_CODE_UNITS };
          } catch (e) {
            diagnostics.push({ code: "aria-snapshot-failed", message: `subject "${id}" element ${i}: ${String(e).split("\n")[0] ?? String(e)}` });
            return undefined;
          }
        }),
      );
      reads.set(id, snapshots);
    }),
  );
  return { reads, diagnostics };
}

/** The page's literal read kinds, as the snapshot schema's enum (the page cannot import it). */
function toCustomPropertyReads(reads: Readonly<Record<string, { kind: "value"; value: string } | { kind: "missing" }>>): Record<string, CustomPropertyRead> {
  return Object.fromEntries(Object.entries(reads).map(([name, r]) => [name, r.kind === "missing" ? { kind: CustomPropertyReadKind.Missing } : { kind: CustomPropertyReadKind.Value, value: r.value }]));
}

// NOTE SIS-1815 — the page's literal kinds and reasons to the snapshot's enums. Each table is total over the
// page's literal union, so a reason added on one side without the other is a type error, not a silent drop.
const BOX_REFUSAL: Readonly<Record<PageBoxRefusal, BoxRefusal>> = {
  "not-one-fragment": BoxRefusal.NotOneFragment,
  "scrollbar-reserved": BoxRefusal.ScrollbarReserved,
  "non-identity-transform": BoxRefusal.NonIdentityTransform,
};
const CONTRAST_REFUSAL: Readonly<Record<PageContrastRefusal, ContrastRefusal>> = {
  "background-image": ContrastRefusal.BackgroundImage,
  "painting-pseudo-element": ContrastRefusal.PaintingPseudoElement,
  "no-opaque-layer": ContrastRefusal.NoOpaqueLayer,
  compositing: ContrastRefusal.Compositing,
  "text-clip-or-fill": ContrastRefusal.TextClipOrFill,
  "svg-element": ContrastRefusal.SvgElement,
  "not-painted": ContrastRefusal.NotPainted,
  "foreign-painter": ContrastRefusal.ForeignPainter,
  "positioned-unsampled": ContrastRefusal.PositionedUnsampled,
};
function toBoxesRecord(b: PageBoxes): BoxesRecord {
  return b.kind === "measured" ? { kind: BoxRecordKind.Measured, content_box: b.content_box, padding_box: b.padding_box } : { kind: BoxRecordKind.Refused, reason: BOX_REFUSAL[b.reason], detail: b.detail };
}
function toContrastRecord(c: PageContrast): ContrastRecord {
  if (c.kind === "refused") return { kind: ContrastRecordKind.Refused, reason: CONTRAST_REFUSAL[c.reason], detail: c.detail };
  const [first, ...rest] = c.layers;
  // A walked record always holds the layer it stopped at; an empty list would be a page-script defect.
  if (first === undefined) return { kind: ContrastRecordKind.Refused, reason: ContrastRefusal.NoOpaqueLayer, detail: "the walk recorded no layer" };
  return { kind: ContrastRecordKind.Walked, foreground: c.foreground, layers: [first, ...rest], sample: c.sample === "ran" ? ContrastSample.Ran : ContrastSample.NotRun };
}

export type CollectFailure = { readonly reason: UnverifiedReason; readonly page_disposition: "reuse" | "discard"; readonly diagnostics: readonly Diagnostic[] };

/** A host deadline leaves protocol work pending; the owner must discard the page. */
export function deadlineCollectFailure(error: BrowserDeadlineError, code: string): CollectFailure {
  return { reason: UnverifiedReason.ProducerUnavailable, page_disposition: "discard", diagnostics: [{ code, message: error.message }] };
}

// Keep the DOM nodes in the renderer. Playwright locators also understand alternate selector
// engines, chained selectors and open shadow roots. Defer to them whenever the two might differ.
export function isDomSelector(locator: string): boolean {
  return !/>>|^\s*(?:[\w-]+=|["'/])|::|:(?:scope|text|has-text|visible|light|nth-match|right-of|left-of|above|below|near)\b/i.test(locator);
}

// Size the queue before any page exists. Multiple :has clauses might be
// nested. Let the renderer decide which of them can actually be batched.
export function needsLocatorBudget(binding: Binding): boolean {
  const mayRequireLocator = (query: string) => !isDomSelector(query) || /:has\([\s\S]*:has\(/i.test(query);
  return mayRequireLocator(binding.native_control_inventory.scope_locator) ||
    binding.subjects.some(subject => mayRequireLocator(subject.locator));
}

// Cache only parser capabilities. A query can be valid in Playwright but
// rejected by querySelectorAll (e.g. nested :has). Probe an empty fragment
// once, so one extension doesn't force every other subject onto the wire.
const nativeSyntax = new WeakMap<Page, Map<string, boolean>>();

async function splitSelectors(page: Page, binding: Binding, inventory: string | null = null) {
  const unique = new Set(binding.subjects.map(subject => subject.locator));
  if (inventory !== null) unique.add(inventory);
  const syntax = nativeSyntax.get(page) ?? new Map<string, boolean>();
  const untested = [...unique].filter(q => !syntax.has(q) && isDomSelector(q));
  if (untested.length) {
    const supported = await page.evaluate(queries => {
      const fragment = document.createDocumentFragment();
      return queries.map(query => {
        try { fragment.querySelectorAll(query); return true; }
        catch { return false; }
      });
    }, untested);
    untested.forEach((q, i) => syntax.set(q, supported[i]!));
    nativeSyntax.set(page, syntax);
  }
  const selectors: string[] = [];
  const locators: string[] = [];
  for (const query of unique) (syntax.get(query) ? selectors : locators).push(query);
  return { selectors, locators };
}

function resolveGroups(page: Page, locators: readonly string[]) {
  return Promise.all(locators.map(async locator => ({ locator, elements: await page.locator(locator).elementHandles() })));
}

/** Every bound subject's current element handles, resolved concurrently (one CDP round-trip each) but returned in binding order. */
function resolveSubjects(page: Page, binding: Binding): Promise<{ semantic_id: string; elements: ElementHandle[] }[]> {
  return Promise.all(binding.subjects.map(async (s) => ({ semantic_id: s.semantic_id, elements: await page.locator(s.locator).elementHandles() })));
}

/** A locator the engine cannot parse (`[`, an unknown selector engine) is a binding defect, not a producer outage. */
function locatorFailure(e: unknown): CollectFailure {
  const message = String(e).split("\n")[0] ?? String(e);
  const reason = /selector|locator|syntax|unknown engine/i.test(message) ? UnverifiedReason.ContractInvalid : UnverifiedReason.ProducerUnavailable;
  return { reason, page_disposition: reason === UnverifiedReason.ContractInvalid ? "reuse" : "discard", diagnostics: [{ code: reason === UnverifiedReason.ContractInvalid ? "locator-invalid" : "page-unavailable", message }] };
}

/** The offset of each scrolled subject's one element, read where the step reads it (the window for the document's scrolling element). */
async function stepScrollOffsets(resolved: readonly { semantic_id: string; elements: ElementHandle[] }[], scrolled: readonly string[]): Promise<Record<string, { x: number; y: number }>> {
  const offsets: Record<string, { x: number; y: number }> = {};
  for (const id of scrolled) {
    const elements = resolved.find((r) => r.semantic_id === id)?.elements ?? [];
    // The step and the hold already require exactly one element; a subject that no longer resolves to one has no offset.
    if (elements.length !== 1) continue;
    offsets[id] = await (elements[0]! as ElementHandle<Element>).evaluate((el) => (el === document.scrollingElement ? { x: window.scrollX, y: window.scrollY } : { x: el.scrollLeft, y: el.scrollTop }));
  }
  return offsets;
}

export async function collectSnapshot(page: Page, options: CollectOptions): Promise<Result<Snapshot, CollectFailure>> {
  const timings: Record<string, number> = {};
  const t0 = Date.now();
  const binding = validateBinding(options.binding);
  if (!binding.ok) return err({ reason: UnverifiedReason.ContractInvalid, page_disposition: "reuse", diagnostics: [{ code: "binding-invalid", message: `${binding.error.path}: ${binding.error.message}` }] });
  timings["validate_ms"] = Date.now() - t0;
  // Everything below talks to the page. A locator Playwright cannot parse, a page that closed or
  // crashed mid-observation: each is a typed CollectFailure the run turns into rows, never an
  // exception that escapes past them.
  let guard: JSHandle<CaptureGuard> | undefined;
  try {
    const phaseMs = options.readiness.timeout_ms + 1000;
    const budget = phaseBudget(phaseMs);
    const readiness = await withinDeadline("snapshot collection", phaseMs, async () => {
      guard = await page.evaluateHandle(createCaptureGuard);
      const inventory = options.confirmation_only ? null : binding.value.native_control_inventory.scope_locator;
      return awaitBoundReadiness(page, binding.value, options.readiness.timeout_ms, timings, options.state_id, guard, inventory);
    });
    if (!readiness.ready) {
      return err({ reason: UnverifiedReason.ReadinessTimeout, page_disposition: readiness.page_disposition, diagnostics: [{ code: `readiness-${readiness.stage}`, message: readiness.detail }] });
    }
    // The edit fingerprint has its own deadline. Share the settled page without
    // charging that read against the time left for observation and accessibility.
    const remaining = budget.remaining();
    let publish: void | ((loadIdentity: number | undefined) => void) = undefined;
    if (options.on_ready) {
      const start = Date.now();
      publish = await withinDeadline("page fingerprint", phaseMs, () => options.on_ready!(guard!));
      timings["fingerprint_ms"] = Date.now() - start;
    }
    const diagnostic = { code: "readiness", message: `${readiness.policy_id}, ${readiness.frames_sampled} frames sampled, ready in ${readiness.elapsed_ms}ms` };
    const observed = await withinDeadline("snapshot collection", remaining,
      () => observeSettled(page, options, binding.value, timings, t0, diagnostic, guard!));
    // A later confirmation may fail because of the edit itself. Commit the
    // fingerprint here, once node identity and readiness have been verified.
    if (observed.ok) publish?.(observed.value.environment.load_identity);
    return observed;
  } catch (e) {
    if (e instanceof BrowserDeadlineError) {
      return err(deadlineCollectFailure(e, "collector-deadline"));
    }
    return err(locatorFailure(e));
  } finally {
    // A renderer that exceeded its deadline must not hold up the caller during cleanup.
    void guard?.dispose().catch(() => {});
  }
}

/** Both sides of a fingerprint pair must sample the same geometry before reading the page. */
export async function awaitBoundReadiness(page: Page, binding: Binding, timeoutMs: number, timings: Record<string, number> = {}, stateId?: string, guard?: JSHandle<CaptureGuard>, inventory: string | null = null) {
  const required = requiresApplicationReadiness(binding, stateId);
  const start = Date.now();
  const readiness = await awaitReadiness(page, {
    ...await splitSelectors(page, binding, inventory),
    async resolve(locators) {
      const t1 = Date.now();
      const groups = await resolveGroups(page, locators);
      timings["resolve_ms"] = (timings["resolve_ms"] ?? 0) + (Date.now() - t1);
      return groups;
    },
  }, timeoutMs, required, guard);
  timings["readiness_ms"] = Date.now() - start - (timings["resolve_ms"] ?? 0);
  return readiness;
}

function staleCapture() {
  return err<CollectFailure>({
    reason: UnverifiedReason.StateUnreachable, page_disposition: "reuse",
    diagnostics: [{ code: "detached-match", message: "The application, a subject or the inventory scope changed after readiness." }],
  });
}

async function observeSettled(page: Page, options: CollectOptions, binding: Binding, timings: Record<string, number>, t0: number, readiness: Diagnostic, guard: JSHandle<CaptureGuard>): Promise<Result<Snapshot, CollectFailure>> {
  // Re-resolve after readiness: the DOM may have settled into different nodes while fonts loaded.
  // NOTE ADR-0094:D125 (PA-45) — a D124 re-confirmation reads one subject's count, attribute or text, so only that
  // subject is observed, after the same readiness over every subject a full collection waits for: the page is left
  // as settled as after a capture's collection, while the observation of every other element and the inventory are
  // skipped (on a probe page of 2,000 elements, 0.6 s against 1.2-1.6 s for a full collection).
  const t3 = Date.now();
  if (options.fields) {
    const subjects = (key: string) => Object.keys(options.fields!).filter(id => options.fields![id]!.includes(key));
    options = { ...options, scope_reads: subjects("scope"), text_reads: subjects("document_order"), aria_reads: subjects("aria") };
  }
  const observedBinding = options.confirmation_only === undefined ? binding : { ...binding, subjects: binding.subjects.filter((s) => s.semantic_id === options.confirmation_only!.subject) };
  const reads = options.custom_property_reads ?? {};
  const inventory = options.confirmation_only ? null : binding.native_control_inventory.scope_locator;
  const capture = { guard, queries: observedBinding.subjects.map(s => s.locator), inventory };
  const params = { capture, scope_reads: options.scope_reads, text_reads: options.text_reads, observe_subjects: options.observe_subjects, fields: options.fields };
  const custom = (id: string) => Object.hasOwn(reads, id) ? { custom_property_names: reads[id] } : {};
  // Playwright dereferences nested ElementHandles in the renderer. Its recursive
  // Unboxed type cannot represent DOM elements at this depth.
  const evaluate = page.evaluate.bind(page) as (fn: (a: unknown) => ObservationResult, arg: unknown) => Promise<ObservationResult>;
  const observe = (arg: unknown) => evaluate(observeInPage as unknown as (a: unknown) => ObservationResult, arg);
  let subjectsArg: Awaited<ReturnType<typeof resolveSubjects>> = [];
  let observation: ObservationResult = "use-locators";
  const plan = await splitSelectors(page, observedBinding, inventory);
  if (!options.scrolled_subjects?.length && plan.selectors.length) {
    const groups = await resolveGroups(page, plan.locators);
    try {
      const handles = new Map(groups.map(group => [group.locator, group.elements]));
      const query = (locator: string) => handles.get(locator) ?? locator;
      const selectors = observedBinding.subjects.map(({ semantic_id, locator }) => ({ semantic_id, locator: query(locator), ...custom(semantic_id) }));
      observation = await observe({ ...params, selectors, inventory: inventory === null ? null : query(inventory) });
    } finally {
      await releaseGroups(groups);
    }
  }
  const fallback = observation === "use-locators";
  if (fallback) {
    let scope: ElementHandle[];
    [subjectsArg, scope] = await Promise.all([resolveSubjects(page, observedBinding), inventory === null ? [] : page.locator(inventory).elementHandles()]);
    const subjects = subjectsArg.map(s => ({ ...s, ...custom(s.semantic_id) }));
    observation = scope.length > 1 ? "ambiguous-scope" : await observe({ ...params, subjects, scope: scope[0] ?? null });
    if (typeof observation === "string") await releaseGroups([...subjectsArg, { elements: scope }]);
  }
  if (observation === "detached-match") return staleCapture();
  if (observation === "ambiguous-scope")
    return err({ reason: UnverifiedReason.ContractInvalid, page_disposition: "reuse", diagnostics: [{ code: "inventory-scope-ambiguous", message: `native_control_inventory.scope_locator "${inventory}" resolved to multiple elements; the governed surface must be exactly one region` }] });
  if (observation === "use-locators") throw Error("could not observe resolved elements");
  timings["observe_ms"] = Date.now() - t3;

  // The aria pass runs after the one observation and before the environment is confirmed, inside the same deadline.
  // Its timeout is what remains of the readiness budget, at least 1 ms (Playwright reads 0 as "no timeout").
  const ariaReads = options.aria_reads ?? [];
  const elapsed = Date.now() - t0 - (timings["fingerprint_ms"] ?? 0);
  const aria =
    ariaReads.length === 0
      ? { reads: new Map<string, (AriaRead | undefined)[]>(), diagnostics: [] }
      : await collectAriaReads(page, binding, ariaReads, new Map(observation.subjects.map((s) => [s.semantic_id, s.elements.length] as const)), Math.max(1, Math.min(options.readiness.timeout_ms, options.readiness.timeout_ms - elapsed)));
  timings["aria_ms"] = Date.now() - t3 - (timings["observe_ms"] ?? 0);

  // A Playwright engine can retarget a still-connected node while the other
  // engines resolve. Check its membership again after measurement and aria.
  const verify = new Set(fallback ? [...plan.locators, ...plan.selectors] : plan.locators);
  for (const subject of observedBinding.subjects) if (ariaReads.includes(subject.semantic_id)) verify.add(subject.locator);
  if (verify.size) {
    const groups = await resolveGroups(page, [...verify]);
    try {
      const current = await page.evaluate(({ guard, groups }) => guard.current() &&
        groups.every(group => guard.same(group.locator, group.elements)), { guard, groups });
      if (!current) return staleCapture();
    } finally {
      await releaseGroups(groups);
    }
  }
  // Keep the state's policy in the hashed environment. The diagnostic records
  // which wait actually ran when an optional handler appeared after page load.
  const required = requiresApplicationReadiness(binding, options.state_id);
  const { load_identity, ...confirmed } = await confirmEnvironment(page, options.readiness, required ? APPLICATION_POLICY_ID : READINESS_POLICY_ID);
  // NOTE SIS-1816 ADR-0094:D54 — as the viewport is confirmed, so is the text size: a capture that claims a size the
  // page does not hold is refused (capability-unsupported), never recorded at the size the page happens to have.
  const expectedTextSize = options.text_size_px ?? DEFAULT_TEXT_SIZE_PX;
  if (confirmed.text_size_px !== expectedTextSize) {
    return err({ reason: UnverifiedReason.CapabilityUnsupported, page_disposition: "reuse", diagnostics: [{ code: TEXT_SIZE_UNCONFIRMED, message: `the capture claims text size ${expectedTextSize}px; the page's default font size reads ${confirmed.text_size_px === undefined ? "no whole size" : `${confirmed.text_size_px}px`}` }] });
  }
  // The network witness sits BESIDE what the page says about itself (F5): the collector stamps the
  // records it was handed and never derives delivery from the DOM.
  const assetsEnvironment: Environment = options.served_assets === undefined ? confirmed : { ...confirmed, served_assets: options.served_assets.map((r) => ({ ...r })) };
  const scrolled = options.scrolled_subjects ?? [];
  const environment: Environment = scrolled.length === 0 ? assetsEnvironment : { ...assetsEnvironment, step_scroll_offsets: await stepScrollOffsets(subjectsArg, scrolled) };
  const subjects: ObservedSubject[] = observation.subjects.map((s) => ({
    semantic_id: s.semantic_id,
    resolved_count: s.resolved_count ?? s.elements.length,
    elements: s.elements.map((e, i) => ({
      rect: e.rect,
      frame: CoordinateFrame.Viewport,
      computed_style: e.computed_style,
      text: e.text,
      ...(e.activation && { activation: e.activation }),
      facts: e.facts.projected ? { ...e.facts, projected: true as const } : {
        present: e.facts.present, has_layout_box: e.facts.has_layout_box,
        css_visible: e.facts.css_visible!, clipped_by_ancestor: e.facts.clipped_by_ancestor!,
        occluded_sample: e.facts.occluded_sample!, transformed: e.facts.transformed!,
      },
      attributes: e.attributes,
      overflow_x_excess_px: e.overflow_x_excess_px,
      ...(e.svg_subpaths !== undefined ? { svg_subpaths: e.svg_subpaths } : {}),
      ...(e.custom_properties !== undefined ? { custom_properties: toCustomPropertyReads(e.custom_properties) } : {}),
      drawn_marks: e.drawn_marks,
      user_select: e.user_select,
      overflow_y_excess_px: e.overflow_y_excess_px,
      boxes: e.boxes && toBoxesRecord(e.boxes),
      contrast: e.contrast && toContrastRecord(e.contrast),
      ...(e.scopes !== undefined ? { scopes: e.scopes } : {}),
      mask_geometry: e.mask_geometry,
      scroll_left_px: e.scroll_left_px,
      ...(e.document_order !== undefined ? { document_order: e.document_order } : {}),
      ...(aria.reads.get(s.semantic_id)?.[i] ?? {}),
    })),
  }));
  // The document root is observable as a pseudo-subject only when the binding declares it (e.g. `html`);
  // page-level overflow is still recorded on every element bound to the root.
  // NOTE identity, not time: the id covers the manifest's ID (not its capture_time) so three
  // renderings of the same artifact under equivalent dev manifests share one snapshot_id (R47).
  const body = { manifest_id: options.manifest_ref.manifest_id, state_id: options.state_id, subjects, unbound_native_controls: observation.unbound_native_controls, environment };
  const snapshot_id = sha256Hex(canonicalJson(body));
  timings["total_ms"] = Date.now() - t0;
  return ok({
    snapshot_id,
    manifest_ref: options.manifest_ref,
    collector_version: COLLECTOR_VERSION,
    capability_envelope_ref: capabilityEnvelope.ref,
    capability_envelope: [...capabilityEnvelope.capabilities],
    environment: { ...environment, timings, ...(load_identity === undefined ? {} : { load_identity }) },
    state_id: options.state_id,
    subjects,
    unbound_native_controls: observation.unbound_native_controls,
    diagnostics: [readiness, ...aria.diagnostics],
  });
}
