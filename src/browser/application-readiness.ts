import type { JSHandle, Page } from "playwright";
import { APPLICATION_POLICY_ID, type Binding } from "../core/schema/binding-schema";
import { withinDeadline } from "./deadline";

export { APPLICATION_POLICY_ID };

export function requiresApplicationReadiness(binding: Binding, stateId: string | undefined) {
  return binding.states.some(state => state.state_id === stateId && state.readiness.policy_id === APPLICATION_POLICY_ID);
}

export type ReadinessRequest = {
  generation: string;
  phase: "load" | "capture";
  width: number;
  height: number;
};

declare global {
  interface Window {
    /** Optional scheduling hint. Never sufficient to acknowledge a request. */
    __caliperRequestsReadiness?: true;
    __caliperReady?: ((request: ReadinessRequest) => string | Promise<string>) & {
      isCurrent?(generation: string): boolean;
    };
  }
}

/** One renderer-owned object per collection. Its references never cross a capture boundary. */
export type CaptureGuard = {
  current(): boolean;
  matches: Map<string, ArrayLike<Element>>;
  same(query: string, elements: Node[]): boolean;
};

export function createCaptureGuard(): CaptureGuard {
  return {
    current: () => true,
    matches: new Map(),
    same(query, elements) {
      const sampled = this.matches.get(query);
      return sampled !== undefined && sampled.length === elements.length &&
        elements.every((el, i) => el.isConnected && el === sampled[i]);
    },
  };
}

type ApplicationReceipt =
  | { ok: true; explicit: boolean; origin: number; load_ms: number; phases_ms?: Record<string, number> }
  | { ok: false; detail: string; page_disposition?: "discard" };

// An acknowledgement belongs to one request on one document. After opt-in, losing
// the handler must not silently put this document back on the timer.
const acknowledged = new WeakMap<Page, number>();

export async function applicationReadiness(page: Page, phase: ReadinessRequest["phase"], timeoutMs: number, required = false, guard?: JSHandle<CaptureGuard>): Promise<ApplicationReceipt> {
  const receipt = await withinDeadline("application readiness", timeoutMs + 1000, () =>
    page.evaluate(async ({ generation, phase, timeoutMs, required, prior, guard }) => {
      const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      const load = nav?.loadEventEnd;
      // Navigation-relative milestones are diagnostic only. Never let the page
      // choose the elapsed time used for the budget or publish arbitrary entries.
      function milestones() {
        const values: Record<string, number> = {};
        if (phase === "load") {
          if (nav) {
            values["document"] = Math.ceil(nav.responseEnd);
            values["interactive"] = Math.ceil(nav.domInteractive);
            values["load_event"] = Math.ceil(nav.loadEventEnd);
          }
          values["requested"] = Math.ceil(requested);
          let remaining = 16;
          for (const mark of performance.getEntriesByType("mark")) {
            if (/^dvl:[a-z_]{1,32}$/.test(mark.name) && Number.isFinite(mark.startTime) && mark.startTime >= 0) {
              values[mark.name] = Math.ceil(mark.startTime);
              if (--remaining === 0) break;
            }
          }
        }
        return values;
      }
      const requested = performance.now();
      const origin = performance.timeOrigin;
      let handler = window.__caliperReady;
      if (handler === undefined && !required && prior !== origin)
        return { ok: true, explicit: false, origin, load_ms: load || performance.now(), phases_ms: milestones() } as const;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let expired = false;
      try {
        const request = { generation, phase, width: innerWidth, height: innerHeight };
        const ready = async () => {
          // Flush resize listeners first. A remount can replace the handler on this frame.
          if (phase === "capture") {
            await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
            handler = window.__caliperReady;
          }
          // After opt-in even an optional handler may be between unmount and mount.
          // Wait for its replacement under the original deadline, without falling back.
          while (handler === undefined && !expired) {
            await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
            handler = window.__caliperReady;
          }
          if (expired) return null;
          if (typeof handler !== "function") throw Error("invalid readiness handler");
          return handler(request);
        };
        const token = await Promise.race([
          ready(),
          new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); }),
        ]);
        if (token === null) return { ok: false, page_disposition: "discard", detail: "application readiness timed out after " + timeoutMs + " ms" } as const;
        const mounted = handler;
        const current = () => mounted === window.__caliperReady &&
          innerWidth === request.width && innerHeight === request.height &&
          (mounted?.isCurrent?.(generation) ?? true);
        if (token !== generation || !current())
          return { ok: false, detail: "stale application readiness generation or changed viewport" } as const;
        if (guard) guard.current = current;
        return { ok: true, explicit: true, origin, load_ms: performance.now(), phases_ms: milestones() } as const;
      } catch {
        return { ok: false, detail: "application readiness handler rejected the request" } as const;
      } finally {
        expired = true;
        clearTimeout(timer);
      }
    }, { generation: crypto.randomUUID(), phase, timeoutMs, required, guard, prior: acknowledged.get(page) }));
  if (receipt.ok && receipt.explicit) acknowledged.set(page, receipt.origin);
  return receipt;
}
