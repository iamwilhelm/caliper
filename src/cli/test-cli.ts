// NOTE the CLI test files drive `main` in the test process, on one Chromium per test file, instead of spawning
// `bun src/cli/main.ts` per case: each spawn started a bun process and launched (and threw away) its own Chromium,
// one launch per run. The browser is the run's real one (launchVerifierBrowser, same flags); only its lifetime is
// shared, and every run still opens its own contexts on it. A run whose failure path closed the browser
// (createVerifierContext / closeVerifierContext give up on it) gets a fresh one on the next call, so one bad case
// cannot fail the rest of the file; neither can a run that ended producer-unavailable (exit 3), whose browser is
// retired. The process boundary itself (argv in, exit status out, credentials blanked) stays pinned by the spawned
// cases left in cli.test.ts.
//
// knip: imported only by *.test.ts files, so it is listed in knip.json `ignore` like core/test-support.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright";
import { SAMPLE_REV } from "../core/test-support";
import { closeVerifierBrowser, launchVerifierBrowser } from "./browser-launch";
import { main } from "./main";
import { ExitCode } from "./run-report";

const PKG = join(import.meta.dir, "..", "..");

let browser: Browser | undefined;
let launches = 0;

async function sharedBrowser(): Promise<Browser> {
  if (browser !== undefined && browser.isConnected()) return browser;
  // A browser a failed run gave up on is already closed (a no-op here); one that died is confirmed exited first.
  if (browser !== undefined) await closeVerifierBrowser(browser);
  browser = await launchVerifierBrowser();
  launches += 1;
  return browser;
}

/** How many browsers the shared provider has launched in this test process: a run that never reaches the browser adds none. */
export const cliBrowserLaunches = (): number => launches;

export type CliResult = { readonly code: number; readonly stdout: string; readonly stderr: string };

/** One `caliper` invocation, in process: the argv, cwd, stdout, stderr and exit code a spawn would give. */
export async function cli(args: readonly string[], cwd: string = PKG): Promise<CliResult> {
  let stdout = "";
  let stderr = "";
  const code = await main(args, { cwd, stdout: (text) => { stdout += text; }, stderr: (text) => { stderr += text; }, browser: sharedBrowser });
  // NOTE a run that gave up on its producer (exit 3) may have left the borrowed browser wedged, or holding a context
  // whose creation outlived its deadline (run-command's own context creation does not close the browser). A spawned
  // run discarded its browser with its process; retiring it here keeps that isolation, so the next case launches fresh.
  if (code === ExitCode.ProducerUnavailable) await closeCliBrowser();
  return { code, stdout, stderr };
}

/** For each CLI test file's `afterAll(bounded(closeCliBrowser))`. */
export async function closeCliBrowser(): Promise<void> {
  const open = browser;
  browser = undefined;
  if (open !== undefined) await closeVerifierBrowser(open);
}

/** All CLI scenarios use the same test profile unless they load the frozen calibration inputs directly. */
export const dvlHeader = (contract: string, source: string, revision = "r1", options = "") => `@dvl 2;
@contract ${contract} 1 {
  source: ${source} ${revision};
  profile: test-profile 1;${options ? "\n  " + options : ""}
}
`;

export const controlsHeader = dvlHeader("calibration-controls", "DSB-9200", SAMPLE_REV);
export const stableRows = (viewport: "mobile" | "desktop") => `
@from default after advance {
  fixture: stable;
  viewport: ${viewport};
  @rule rows-stable-across-advance${viewport === "desktop" ? "-desktop" : ""} C19 [measure] {
    @geometry sequence-row-0, sequence-row-1, sequence-row-2, sequence-row-3 { unchanged: y, height; }
  }
}
`;

// The four checks for the CLI's test controls have their own ledger and profile.
export const controlsDvl = `${controlsHeader}
@state default {
  @rule control-height-min C5 [mobile] { control { height: >= $touch-target-min-mobile; } }
}
@state default {
  viewport: mobile;
  @rule control-style C2 [layout-box] { control { matches: $control-mono; } }
}
@state default {
  @rule answer-region-text C18 [mobile] { answer { text: "The browser holds the token."; } }
}
${stableRows("mobile")}`;

// These tests vary the worker binding independently of the frozen checks.
export const workerOutcomesDvl = () =>
  readFileSync(join(PKG, "calibration/inputs/worker-outcomes.dvl"), "utf8").split(/^@binding /m)[0]!.replace("profile: sample 1", "profile: test-profile 1");
