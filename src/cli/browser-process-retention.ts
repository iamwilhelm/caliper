import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import type { ChildProcess } from "node:child_process";

const launchScope = new AsyncLocalStorage<{ process?: ChildProcess; active: boolean }>();
declare global {
  var __caliperBrowserProcesses: Set<ChildProcess> | undefined;
}

// Bun finalizes exited extra-stdio owners by stale fd number. A later browser
// can reuse those numbers. Keep only this launcher's children reachable until
// process exit; removing an exited entry reinstates the runtime bug.
const childProcess = createRequire(import.meta.url)("node:child_process") as typeof import("node:child_process");
const spawn = childProcess.spawn;
if (typeof Bun !== "undefined") {
  childProcess.spawn = ((...args: Parameters<typeof spawn>) => {
    const process = spawn(...args);
    const owner = launchScope.getStore();
    if (owner?.active === true) {
      (globalThis.__caliperBrowserProcesses ??= new Set()).add(process);
      owner.process = process;
    }
    return process;
  }) as typeof spawn;
}

/** Scope capture to this launch only; unrelated spawn callers pass through. */
export async function launchWithProcessRetention<T>(operation: () => Promise<T>): Promise<{ value: T; process: ChildProcess | undefined }> {
  const owner: { process?: ChildProcess; active: boolean } = { active: true };
  try {
    const value = await launchScope.run(owner, operation);
    return { value, process: owner.process };
  } finally { owner.active = false; }
}
