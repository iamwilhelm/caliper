// NOTE SIS-1341 KTD2 / R7 / R8 / R9 / R22 — apply a binding-declared fault trigger through the
// session's request layer. `route-fulfill-stub` answers the declared URL pattern with a Worker
// script the ENGINE generates from the declared message (no code ever enters a binding);
// `route-abort` aborts the request so the page's own deadline turns silence into its timeout
// face. Application is CONFIRMED, never labeled: the returned `invocations()` counts real route
// hits and the served-asset observer sees either the stub's hash (fulfil) or a request failure
// (abort) — the CLI computes `applied` from those, so a route that was installed but never
// invoked records `applied: false` (IT14). A pattern that would intercept the document itself is
// refused before anything is installed (IT8): a fault acts on a served dependency, never on the
// authored source.
import type { Page, Route } from "playwright";
import { FaultMechanism } from "../core/enums";
import { sha256Hex } from "../core/identity";
import { err, ok, type Result } from "../core/result";
import type { FaultTrigger } from "../core/schema/binding-schema";
import { matchesPattern } from "./assets";

export type InstalledFaultTrigger = {
  readonly trigger: FaultTrigger;
  /** How many times the route handler ran — a real count, never a flag. */
  readonly invocations: () => number;
  /** sha256 of the generated stub script (fulfil only): the observer's response record must carry it for the trigger to count as applied. */
  readonly stubSha256?: string;
};

/**
 * The generated Worker script: one project-agnostic protocol (`worker-message-error`) — a
 * `register` command is acknowledged with `{ id, data: null }`, every other message is answered
 * with `{ id, error: new Error(message) }`. An `Error` INSTANCE, because structured clone
 * preserves `.message` and a plain object renders as `[object Object]` (investigation F8 probe E),
 * which would be a "present" diagnostic that says nothing.
 */
export function faultStubScript(message: string): string {
  return `// caliper fault stub (worker-message-error): every layout request is rejected with the declared message.
var MESSAGE = ${JSON.stringify(message)};
self.onmessage = function (e) {
  var m = e.data || {};
  if (m.cmd === "register") { self.postMessage({ id: m.id, data: null }); return; }
  self.postMessage({ id: m.id, error: new Error(MESSAGE) });
};
`;
}

export async function installFaultTrigger(page: Page, trigger: FaultTrigger, documentUrl: string): Promise<Result<InstalledFaultTrigger, { code: string; message: string }>> {
  if (matchesPattern(documentUrl, trigger.url_pattern)) {
    return err({ code: "fault-pattern-document", message: `trigger "${trigger.trigger_id}" url_pattern "${trigger.url_pattern}" matches the document ${documentUrl}; a fault acts on a served dependency, never on the authored source (R22)` });
  }
  let invocations = 0;
  switch (trigger.mechanism) {
    case FaultMechanism.RouteFulfillStub: {
      const body = faultStubScript(trigger.message ?? "");
      const stubSha256 = sha256Hex(body);
      try {
        await page.route(trigger.url_pattern, (route: Route) => {
          invocations += 1;
          return route.fulfill({ status: 200, contentType: "application/javascript; charset=utf-8", body });
        });
      } catch (e) {
        return err({ code: "fault-install", message: `trigger "${trigger.trigger_id}" could not be installed: ${String(e).split("\n")[0]}` });
      }
      return ok({ trigger, invocations: () => invocations, stubSha256 });
    }
    case FaultMechanism.RouteAbort: {
      try {
        await page.route(trigger.url_pattern, (route: Route) => {
          invocations += 1;
          return route.abort("failed");
        });
      } catch (e) {
        return err({ code: "fault-install", message: `trigger "${trigger.trigger_id}" could not be installed: ${String(e).split("\n")[0]}` });
      }
      return ok({ trigger, invocations: () => invocations });
    }
  }
}
