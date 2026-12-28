// NOTE old browser ChildProcess wrappers must become collectible while the next browser owns
// live transports. Only primitive results escape each closed-launch scope; no old process is
// retained by this test. Global process retention belongs to the Bun launcher repair.
import childProcess from "node:child_process";
import { expect, test } from "bun:test";
import type { Browser } from "playwright";
import { withinDeadline } from "../browser/deadline";
import { closeVerifierBrowser, closeVerifierContext, createVerifierContext, createVerifierPage, launchVerifierBrowser, verifierBrowserProcessStatus, confirmOwnedBrowserProcessExit } from "./browser-launch";

function assertProcessGone(pid: number | undefined) {
  if (pid === undefined) throw new Error("owned browser process must expose its real PID");
  expect(pid).toBeGreaterThan(0);
  let gone: unknown;
  try { process.kill(pid, 0); } catch (error) { gone = error; }
  expect(gone).toMatchObject({ code: "ESRCH" });
}

/**
 * NOTE when the protocol close fails, `closeVerifierBrowser` returns on the owned child's native `exit`, which it
 * treats as authoritative. Playwright's client learns of the same death on a separate path: the debugging pipe
 * closes, Playwright's server marks the browser closed, and the in-process connection hands that to the client one
 * `setImmediate` later. The two arrive within a millisecond of each other, in either order. So `isConnected()` read
 * straight after the close can still say true (it did, under full-suite load). Await the client's own `disconnected`
 * event instead of sleeping; the deadline only bounds a transport that never closes. A healthy close needs no wait:
 * Playwright's `browser.close()` resolves only after that event.
 */
async function transportDisconnected(browser: Browser, phase: string): Promise<void> {
  let onDisconnected: (() => void) | undefined;
  try {
    await withinDeadline(phase, 2000, () => new Promise<void>((resolve) => {
      onDisconnected = () => resolve();
      browser.once("disconnected", onDisconnected);
      if (!browser.isConnected()) resolve();
    }));
  } finally {
    if (onDisconnected !== undefined) browser.off("disconnected", onDisconnected);
  }
}

async function closedLaunch() {
  const browser = await launchVerifierBrowser();
  let pid: number | undefined;
  try {
    const before = verifierBrowserProcessStatus(browser);
    pid = before.pid;
    expect(before.terminated).toBe(false);
    const context = await createVerifierContext(browser);
    try {
      const page = await createVerifierPage(context, browser);
      expect(await withinDeadline("old browser healthy protocol", 2000, () => page.evaluate(() => 42))).toBe(42);
    } finally { await closeVerifierContext(context, browser); }
  } finally { await withinDeadline("old browser shutdown backstop", 7000, () => closeVerifierBrowser(browser)); }
  expect(browser.isConnected()).toBe(false);
  expect(verifierBrowserProcessStatus(browser)).toEqual({ pid, terminated: true });
  assertProcessGone(pid);
}

test("new browser transports survive forced Bun GC after earlier owned launches close", async () => {
  await closedLaunch();
  await closedLaunch();
  const browser = await launchVerifierBrowser();
  let pid: number | undefined;
  try {
    const before = verifierBrowserProcessStatus(browser);
    pid = before.pid;
    expect(before.terminated).toBe(false);
    const context = await createVerifierContext(browser);
    try {
      const page = await createVerifierPage(context, browser);
      expect(await withinDeadline("fresh browser healthy protocol", 2000, () => page.evaluate(() => 41))).toBe(41);
      Bun.gc(true);
      expect(browser.isConnected()).toBe(true);
      expect(await withinDeadline("fresh browser after old child GC", 2000, () => page.evaluate(() => 42))).toBe(42);
      Bun.gc(true);
      expect(await withinDeadline("fresh browser after repeated GC", 2000, () => page.evaluate(() => 43))).toBe(43);
      expect(browser.isConnected()).toBe(true);
    } finally { await closeVerifierContext(context, browser); }
  } finally { await withinDeadline("fresh browser shutdown backstop", 7000, () => closeVerifierBrowser(browser)); }
  expect(browser.isConnected()).toBe(false);
  expect(verifierBrowserProcessStatus(browser)).toEqual({ pid, terminated: true });
  assertProcessGone(pid);
}, 30000);

test("owned exit confirmation waits for delayed native exit and kills only a nonexiting owned child", async () => {
  const delayed = childProcess.spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 300)"], { stdio: "ignore" });
  const unrelated = childProcess.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const stuck = childProcess.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  try {
    expect(delayed.exitCode).toBeNull();
    await withinDeadline("delayed native exit confirmation", 5000, () => confirmOwnedBrowserProcessExit(delayed));
    expect(delayed.exitCode).toBe(0);
    expect(delayed.signalCode).toBeNull();
    assertProcessGone(delayed.pid);
    await withinDeadline("owned native kill fallback confirmation", 5000, () => confirmOwnedBrowserProcessExit(stuck));
    expect(stuck.signalCode).toBe("SIGKILL");
    assertProcessGone(stuck.pid);
    expect(unrelated.exitCode).toBeNull();
    expect(unrelated.signalCode).toBeNull();
    expect(() => process.kill(unrelated.pid!, 0)).not.toThrow();
  } finally {
    for (const child of [delayed, stuck, unrelated]) {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await withinDeadline("native fixture owner release", 5000, () => confirmOwnedBrowserProcessExit(child));
    }
  }
}, 15000);

test("protocol close and CDP errors still release the exact owned browser process", async () => {
  const browser = await launchVerifierBrowser();
  const { pid } = verifierBrowserProcessStatus(browser);
  const unrelated = childProcess.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const originalClose = browser.close.bind(browser);
  const originalCDP = browser.newBrowserCDPSession.bind(browser);
  let closeAttempts = 0;
  let cdpAttempts = 0;
  browser.close = async () => { closeAttempts++; throw new Error("independent protocol close failure"); };
  browser.newBrowserCDPSession = async () => { cdpAttempts++; throw new Error("independent CDP failure"); };
  try {
    // Protocol errors may be reported, but cleanup must finish native ownership first.
    try { await withinDeadline("faulted protocol owner cleanup", 7000, () => closeVerifierBrowser(browser)); }
    catch (error) { expect(error).toBeInstanceOf(Error); }
    expect(closeAttempts).toBeGreaterThan(0);
    expect(cdpAttempts).toBeGreaterThan(0);
    assertProcessGone(pid);
    expect(verifierBrowserProcessStatus(browser).terminated).toBe(true);
    await transportDisconnected(browser, "faulted browser transport disconnection");
    expect(browser.isConnected()).toBe(false);
    expect(() => process.kill(unrelated.pid!, 0)).not.toThrow();
  } finally {
    browser.close = originalClose;
    browser.newBrowserCDPSession = originalCDP;
    await withinDeadline("fault fixture browser owner backstop", 7000, () => closeVerifierBrowser(browser));
    unrelated.kill("SIGKILL");
    await withinDeadline("unrelated fixture owner release", 5000, () => confirmOwnedBrowserProcessExit(unrelated));
  }
}, 20000);
