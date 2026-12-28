// NOTE KTD16 / spec Q4 — a harness is the project-specific routine that gets a page to the
// document under test (log in as a seeded account, pick a workspace, dismiss a first-run
// dialog). It lives OUTSIDE this package: the engine is project-agnostic, and the collector
// must never see credentials. The CLI loads a harness module from a path the caller passes,
// checks its shape, and calls it exactly once before a state's own setup steps. A binding's
// `{ kind: "harness", harness_id }` step names the harness it expects; the loaded module's
// `harness_id` must match, or the run is producer-unavailable — a mismatch is a wrong-harness
// error, not something to paper over by running whatever was supplied.
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { err, ok, type Result } from "../core/result";

/** What a harness module must export (as named exports or as a default object). */
export type Harness = {
  readonly harness_id: string;
  /** Authenticate / prepare, then land on `baseUrl`. Every failure is a Result, never a throw. */
  readonly apply: (page: Page, baseUrl: string, timeoutMs: number) => Promise<Result<{ path: string }, string>>;
  /** User interactions are bounded separately after the acknowledged page load. Never navigate here. */
  readonly afterLoad?: (page: Page, baseUrl: string, timeoutMs: number) => Promise<Result<void, string>>;
};

function isHarness(v: unknown): v is Harness {
  return typeof v === "object" && v !== null && typeof (v as { harness_id?: unknown }).harness_id === "string" && typeof (v as { apply?: unknown }).apply === "function"
    && (!("afterLoad" in v) || typeof v.afterLoad === "function");
}

/** Load a harness module by path (relative to cwd). Shape is validated; the module is not trusted beyond that. */
export async function loadHarness(modulePath: string, cwd: string): Promise<Result<Harness, string>> {
  const abs = resolve(cwd, modulePath);
  let mod: unknown;
  try {
    mod = await import(pathToFileURL(abs).href);
  } catch (e) {
    return err(`harness module ${modulePath} could not be loaded: ${String(e).split("\n")[0]}`);
  }
  const candidate = (mod as { default?: unknown }).default ?? mod;
  if (!isHarness(candidate)) return err(`harness module ${modulePath} must export { harness_id: string, apply(page, baseUrl, timeoutMs) } and any afterLoad must be a function`);
  return ok(candidate);
}

/** Run a harness, converting anything it still throws into a Result (R36: a harness failure is rows, never a crash). */
export async function applyHarness(harness: Harness, page: Page, baseUrl: string, timeoutMs: number): Promise<Result<{ path: string }, string>> {
  try {
    return await harness.apply(page, baseUrl, timeoutMs);
  } catch (e) {
    return err(`harness ${harness.harness_id} threw: ${String(e).split("\n")[0]}`);
  }
}
