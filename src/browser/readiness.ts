// NOTE ADR-0094 D4 step 3 / R17 / R23 / KTD13 — readiness policy `fonts-raf2-stable:v1`:
// wait for document.fonts to settle, then two animation frames, then require the
// MEASURED SUBJECTS' rects AND painted style (background, color, border color, opacity,
// transform) to be identical across N consecutive frames and a debounce-sized
// quiet window (replaced by a fresh app acknowledgement when available) — all under one explicit
// deadline. Stability is assessed for the subjects being measured, never inferred
// from network idleness. Style is sampled beside geometry because a `transition-colors`
// (100 ms on the design system's button) flips `aria-pressed` on the first frame and
// paints the pressed fill six frames later: a confirmation and a geometry-only stability
// check both pass mid-transition and the capture measures the wrong fill (SIS-1384 trial).
// Stability ALSO requires that no CSS transition or animation is running anywhere in the
// document: a subject-only check is blind to an element the pointer just LEFT (SIS-1318: the
// rule row un-hovering over 100 ms after the `selected` click) — its fill is mid-transition in
// one run out of five, the capture's bytes differ by a sub-quantization shade, and the readiness
// identity gate stales a judgment of pixels a human cannot tell apart. A deadline is an `unavailable`
// observation: there is no retry loop that keeps sampling until a convenient
// passing frame appears (the unstable-geometry fixture would otherwise pass by
// luck the moment two samples happened to coincide).
import type { ElementHandle, JSHandle, Page } from "playwright";
import { READINESS_POLICY_ID } from "../core/schema/binding-schema";
import { APPLICATION_POLICY_ID, applicationReadiness, type CaptureGuard } from "./application-readiness";
import { phaseBudget, withinDeadline } from "./deadline";

export { READINESS_POLICY_ID };
/** How much longer than the page-side deadline the collector waits before declaring the frame loop itself unresponsive. */
const OUTER_GRACE_MS = 1000;
const STABLE_FRAMES = 3;
const STABLE_WINDOW_MS = 350;

export type ReadinessOutcome =
  | { readonly ready: true; readonly policy_id: string; readonly fonts_ready: true; readonly frames_sampled: number; readonly elapsed_ms: number }
  | { readonly ready: false; readonly page_disposition: "reuse" | "discard"; readonly stage: "application" | "fonts" | "stability"; readonly detail: string; readonly elapsed_ms: number };

type InPageResult = { ready: true; frames: number } | { ready: false; page_disposition?: "discard"; stage: "application" | "fonts" | "stability"; detail: string; frames: number };

/**
 * `selectors` are the CSS selectors the binding declares; the in-page sampler snapshots
 * `getBoundingClientRect` of every match each animation frame. Locators that are not plain
 * CSS (Playwright text selectors) need a fresh group of handles per subject
 * before and after the sampling window, including groups with no matches.
 */
type Elements = readonly ElementHandle[] | JSHandle<{ elements: Element[] }[]>;
type Groups = readonly { locator?: string; elements: readonly ElementHandle[] }[];
type BoundSubjects = { selectors: readonly string[]; locators: readonly string[]; resolve(locators: readonly string[]): Promise<Groups> };
type NativeMatches = Map<string, NodeListOf<Element>>;

function sameMatches(page: Page, before: Groups, after: Groups, native?: JSHandle<NativeMatches>): Promise<boolean> {
  return page.evaluate(({ before, after, native }) => {
    const same = (a: ArrayLike<Node>, b: ArrayLike<Node>) => {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (!a[i]!.isConnected || a[i] !== b[i]) return false;
      return true;
    };
    // A CSS match can change while the locator engines are resolving. Compare
    // the final frame's static node lists by identity, without exporting nodes.
    if (native) {
      if (Array.from(document.querySelectorAll("*")).some(el => el.shadowRoot !== null)) return false;
      for (const [selector, nodes] of native) if (!same(nodes, document.querySelectorAll(selector))) return false;
    }
    return before.length === after.length && before.every(({ elements }, i) => same(elements, after[i]!.elements));
  }, { before, after, native });
}

export async function releaseGroups(groups: Groups): Promise<void> {
  await Promise.all(groups.flatMap(group => group.elements.map(handle => handle.dispose())));
}

export async function awaitReadiness(page: Page, subjects: Elements | BoundSubjects, timeoutMs: number, required = false, guard?: JSHandle<CaptureGuard>): Promise<ReadinessOutcome> {
  const started = Date.now();
  const budget = phaseBudget(timeoutMs);
  const signal = await applicationReadiness(page, "capture", timeoutMs, required, guard);
  if (!signal.ok) return { ready: false, stage: "application", page_disposition: signal.page_disposition ?? "reuse", detail: signal.detail, elapsed_ms: Date.now() - started };
  type Arg = { guard?: CaptureGuard; els: Element[] | { locator?: string; elements: Element[] }[]; selectors?: readonly string[]; native?: NativeMatches; deadlineMs: number; stableFrames: number; stableWindowMs: number };
  const sampler = async ({ els: groups, selectors, native, guard, deadlineMs, stableFrames, stableWindowMs }: Arg): Promise<InPageResult | null> => {
      // Only Playwright can resolve shadow-piercing or nonstandard selectors.
      const hasShadow = () => Array.from(document.querySelectorAll("*")).some(el => el.shadowRoot !== null);
      if (selectors && hasShadow()) return null;
      const fixed = groups.flatMap(group => group instanceof Element ? [group] : group.elements);
      const t0 = performance.now();
      const remaining = () => deadlineMs - (performance.now() - t0);
      const nextFrame = () => new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          cancelAnimationFrame(frame);
          resolve(false);
        }, Math.max(0, remaining()));
        const frame = requestAnimationFrame(() => {
          clearTimeout(timer);
          resolve(true);
        });
      });

      // Stage 1 — fonts. document.fonts.ready resolves when no loads are pending; a FontFace
      // whose source never answers keeps status "loading" forever, so race it against the deadline.
      // Every declared face is loaded FIRST: `fonts.ready` only covers faces some text has already
      // requested, and a face requested by text that appears after readiness (a badge, a late
      // block) repaints later — the SIS-1384 trial saw a `ch`-sized column shift 1 px between two
      // captures of one build because the serif face arrived after the shot.
      let fontTimer: ReturnType<typeof setTimeout> | undefined;
      const fontsSettled = await Promise.race([
        Promise.all(Array.from(document.fonts).map((f) => (f.status === "unloaded" ? f.load().then(() => undefined, () => undefined) : Promise.resolve())))
          .then(() => document.fonts.ready)
          .then(() => true),
        new Promise<boolean>((r) => { fontTimer = setTimeout(() => r(false), Math.max(0, remaining())); }),
      ]).finally(() => clearTimeout(fontTimer));
      if (!fontsSettled || document.fonts.status === "loading") {
        const pending = Array.from(document.fonts).filter((f) => f.status === "loading").map((f) => f.family);
        return { ready: false, stage: "fonts", detail: `fonts still loading after ${deadlineMs}ms: ${pending.join(", ") || "(document.fonts.ready unsettled)"}`, frames: 0 };
      }
      const frameFailure = (): InPageResult => ({ ready: false, stage: "stability", detail: `animation frame did not arrive within ${deadlineMs}ms`, frames: 0 });
      if (!await nextFrame() || !await nextFrame()) return frameFailure();

      // Stage 2 — subject geometry + painted-style stability across consecutive frames, with no
      // transition or animation in flight anywhere in the document (a running one is part of the
      // sample, so the streak cannot start until it has finished).
      const running = () => (typeof document.getAnimations === "function" ? document.getAnimations().filter((a) => a.playState === "running").length : 0);
      // A rerender may detach an old node or create the first match. Track the
      // identity and order of each match, sharing its layout read across selectors.
      const ids = new WeakMap<Element, number>();
      let sequence = 0;
      const sampled = native ?? (guard && new Map<string, NodeListOf<Element>>());
      const sample = () => {
        const nodes = new Set<Element>(fixed);
        const membership = [];
        if (selectors) {
          for (const selector of selectors) {
            let matches;
            try { matches = document.querySelectorAll(selector); } catch { return null; }
            sampled?.set(selector, matches);
            membership.push(Array.from(matches, el => {
              nodes.add(el);
              if (!ids.has(el)) ids.set(el, ++sequence);
              return ids.get(el);
            }));
          }
        }
        return JSON.stringify([running(), membership, ...Array.from(nodes, el => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return [r.x, r.y, r.width, r.height, cs.backgroundColor, cs.color, cs.borderColor, cs.opacity, cs.transform];
        })]);
      };
      let previous = sample();
      if (previous === null) return null;
      let streak = 1;
      let frames = 1;
      let stableSince = performance.now();
      while (remaining() > 0) {
        if (!await nextFrame()) return frameFailure();
        frames += 1;
        const current = sample();
        if (current === null) return null;
        if (current === previous && running() === 0) {
          streak += 1;
        } else {
          streak = 1;
          stableSince = performance.now();
        }
        previous = current;
        if (streak >= stableFrames && performance.now() - stableSince >= stableWindowMs) {
          if (selectors && hasShadow()) return null;
          if (fixed.some(el => !el.isConnected)) return null;
          if (guard) {
            if (!guard.current()) return { ready: false, stage: "application", detail: "application readiness changed during sampling", frames };
            guard.matches.clear();
            sampled?.forEach((nodes, selector) => guard.matches.set(selector, nodes));
            for (const group of groups) {
              if (!(group instanceof Element) && group.locator !== undefined) guard.matches.set(group.locator, group.elements);
            }
          }
          return { ready: true, frames };
        }
      }
      return { ready: false, stage: "stability", detail: `subject geometry and painted style never held still for ${stableFrames} consecutive frames and ${stableWindowMs}ms within ${deadlineMs}ms (${frames} frames sampled)`, frames };
  };
  // Element handles nested in the argument are dereferenced in-page by Playwright.
  // Typed through `unknown` on purpose: Playwright's Unboxed<> recursion over DOM Element types
  // is "excessively deep" for tsc; the runtime contract is the one the sampler declares.
  const evaluate = page.evaluate.bind(page) as (fn: (a: unknown) => Promise<InPageResult | null>, arg: unknown) => Promise<InPageResult | null>;
  const sampleSubjects = async (): Promise<InPageResult> => {
    const sample = (els: Elements | Groups, selectors?: readonly string[], native?: JSHandle<NativeMatches>) => evaluate(sampler as unknown as (a: unknown) => Promise<InPageResult | null>,
      { els, selectors, native, guard, deadlineMs: budget.remaining(), stableFrames: STABLE_FRAMES, stableWindowMs: signal.explicit ? 0 : STABLE_WINDOW_MS });
    if (!("resolve" in subjects)) {
      return await sample(subjects) ?? { ready: false, stage: "stability", detail: "a bound element detached during sampling", frames: 0 };
    }
    const { selectors, locators } = subjects;
    if (!locators.length) {
      const result = await sample([], selectors);
      if (result) return result;
    }
    // A late mount or changed locator can leave every old handle still and
    // connected. Only a matching group can inherit the observed stable streak.
    let mixed = selectors.length > 0 && locators.length > 0;
    const native = mixed ? await page.evaluateHandle(() => new Map<string, NodeListOf<Element>>()) : undefined;
    const all = [...selectors, ...locators];
    let groups: Groups = [];
    let frames = 0;
    try {
      groups = await subjects.resolve(mixed ? locators : all);
      while (!budget.expired()) {
        const result = mixed ? await sample(groups, selectors, native) : await sample(groups);
        frames += result?.frames ?? 0;
        if (result && !result.ready) return result;
        if (budget.expired()) break;
        // Unsupported CSS, a shadow root or a detached handle invalidates the
        // native batch. Restart with the complete Playwright group.
        if (!result) mixed = false;
        const previous = groups;
        groups = await subjects.resolve(mixed ? locators : all);
        let stable: boolean;
        try {
          stable = result !== null && !budget.expired() && await sameMatches(page, previous, groups, mixed ? native : undefined);
        } finally {
          await releaseGroups(previous);
        }
        if (stable && !budget.expired()) return { ready: true, frames };
      }
      return { ready: false, stage: "stability", detail: "locator matches did not stabilize within the readiness deadline", frames };
    } finally {
      await Promise.all([releaseGroups(groups), native?.dispose()]);
    }
  };
  // The sampler reports semantic instability itself. A hung locator or renderer
  // is a transport deadline, so the owner must discard the page without cleanup.
  const result = await withinDeadline("readiness sampling", budget.remaining() + OUTER_GRACE_MS, sampleSubjects);
  const elapsed_ms = Date.now() - started;
  if (result.ready) return { ready: true, policy_id: signal.explicit ? APPLICATION_POLICY_ID : READINESS_POLICY_ID, fonts_ready: true, frames_sampled: result.frames, elapsed_ms };
  return { ready: false, page_disposition: result.page_disposition ?? "reuse", stage: result.stage, detail: result.detail, elapsed_ms };
}
