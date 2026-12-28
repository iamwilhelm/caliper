import type { Browser, BrowserContext, Page } from "playwright";
import type { ChildProcess } from "node:child_process";
import { launchWithProcessRetention } from "./browser-process-retention";
import { withinDeadline } from "../browser/deadline";

const owned = new WeakSet<Browser>();
const processes = new WeakMap<Browser, ChildProcess>();
const closed = new WeakSet<Browser>();
const CLOSE_TIMEOUT_MS = 2000;

/** Use the headless shell to avoid macOS GUI crash dialogs. */
export async function launchVerifierBrowser(): Promise<Browser> {
  const { chromium } = await import("playwright");
  // A first Error.stack during startup otherwise makes V8 recompile the
  // enclosing bundle for source locations, blocking pending worker callbacks.
  const launched = await launchWithProcessRetention(() => chromium.launch({
    headless: true, args: ["--hide-scrollbars", "--js-flags=--no-enable-lazy-source-positions"], timeout: 15000,
  }));
  const browser = launched.value;
  if (launched.process !== undefined) processes.set(browser, launched.process);
  if (typeof Bun !== "undefined" && launched.process === undefined) {
    await withinDeadline("untracked browser shutdown", CLOSE_TIMEOUT_MS, () => browser.close());
    throw new Error("Bun browser launch did not capture its owned child process");
  }
  owned.add(browser);
  return browser;
}

/** Read-only receipt for owned native-process lifecycle checks. */
export function verifierBrowserProcessStatus(browser: Browser): { pid: number | undefined; terminated: boolean } {
  if (!owned.has(browser)) throw new Error("browser is not owned by the verifier");
  const process = processes.get(browser);
  return { pid: process?.pid, terminated: process !== undefined && (process.exitCode !== null || process.signalCode !== null) };
}

/** Wait for the native exit event, which can follow protocol disconnection.
 * Always release listeners, including when the host deadline wins.
 */
async function awaitProcessExit(process: ChildProcess): Promise<void> {
  const exited = () => process.exitCode !== null || process.signalCode !== null;
  if (exited()) return;
  let onExit: (() => void) | undefined;
  try {
    await withinDeadline("owned browser process exit", CLOSE_TIMEOUT_MS, () => new Promise<void>((resolve) => {
      onExit = () => resolve();
      process.once("exit", onExit);
      if (exited()) resolve();
    }));
  } finally {
    if (onExit !== undefined) process.off("exit", onExit);
  }
}

/** Confirm exit of a child owned by the caller, with bounded forced cleanup. */
export async function confirmOwnedBrowserProcessExit(process: ChildProcess): Promise<void> {
  try {
    await awaitProcessExit(process);
  } catch {
    process.kill("SIGKILL");
    await awaitProcessExit(process);
  }
}

/** Protocol failure must not prevent cleanup of the exact owned native child.
 * Every stage is bounded; never search process tables or kill unrelated children.
 */
export async function closeVerifierBrowser(browser: Browser): Promise<void> {
  if (closed.has(browser)) return;
  if (!owned.has(browser)) throw new Error("refusing to close a browser not owned by the verifier");
  let protocolError: unknown;
  try {
    await withinDeadline("browser shutdown", CLOSE_TIMEOUT_MS, () => browser.close());
  } catch (error) {
    protocolError = error;
    if (browser.isConnected()) {
      try {
        await withinDeadline("browser protocol shutdown", CLOSE_TIMEOUT_MS, async () => {
          const session = await browser.newBrowserCDPSession();
          let disconnected: (() => void) | undefined;
          const stopped = new Promise<void>((resolve) => {
            disconnected = () => resolve();
            browser.once("disconnected", disconnected);
          });
          try {
            if (!browser.isConnected()) return;
            const closing = session.send("Browser.close").then(() => stopped, () => stopped);
            await Promise.race([closing, stopped]);
          } finally {
            if (disconnected !== undefined) browser.off("disconnected", disconnected);
          }
        });
      } catch (fallbackError) {
        protocolError = fallbackError;
      }
    }
  }
  const process = processes.get(browser);
  if (process !== undefined) {
    // The handle is from this browser's launch scope, never a discovered PID.
    await confirmOwnedBrowserProcessExit(process);
  } else if (browser.isConnected()) {
    throw protocolError ?? new Error("browser shutdown did not confirm disconnection");
  }
  // Native exit is authoritative even if a broken transport still claims connected.
  closed.add(browser);
}

export async function closeVerifierContext(context: BrowserContext, browser: Browser): Promise<void> {
  try {
    await withinDeadline("context shutdown", CLOSE_TIMEOUT_MS, () => context.close());
  } catch (error) {
    await closeVerifierBrowser(browser);
    throw error;
  }
}

export async function createVerifierContext(browser: Browser, options?: Parameters<Browser["newContext"]>[0]): Promise<BrowserContext> {
  try {
    return await withinDeadline("context creation", 5000, () => browser.newContext(options));
  } catch (error) {
    await closeVerifierBrowser(browser);
    throw error;
  }
}

export async function createVerifierPage(context: BrowserContext, browser: Browser): Promise<Page> {
  try {
    return await withinDeadline("page creation", 5000, () => context.newPage());
  } catch (error) {
    await closeVerifierBrowser(browser);
    throw error;
  }
}
