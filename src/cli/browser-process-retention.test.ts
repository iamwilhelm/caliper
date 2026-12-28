// NOTE the negative child runs from the caller's async context while another retention scope
// is active. A process-wide "current launch" flag would incorrectly attribute it to that scope.
// No GC is forced while these unrelated short child processes have open stdio.
import { expect, test } from "bun:test";
import childProcess, { type ChildProcess } from "node:child_process";
import { withinDeadline } from "../browser/deadline";
import { launchWithProcessRetention } from "./browser-process-retention";

function shortChild(): ChildProcess {
  return childProcess.spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
}
async function closed(child: ChildProcess) {
  try {
    const code = await withinDeadline("short retention fixture child", 2000, () => new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    }));
    expect(code).toBe(0);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

test("active launch retention captures its own spawn and excludes unrelated concurrent-context spawn", async () => {
  let signalEntered!: () => void;
  const entered = new Promise<void>((resolve) => { signalEntered = resolve; });
  let releaseScope!: () => void;
  const scopeGate = new Promise<void>((resolve) => { releaseScope = resolve; });
  const emptyScope = launchWithProcessRetention(async () => {
    signalEntered();
    await scopeGate;
    return "empty scope";
  });
  await entered;
  try { await closed(shortChild()); }
  finally { releaseScope(); }
  const empty = await emptyScope;
  expect(empty.value).toBe("empty scope");
  expect(empty.process).toBeUndefined();

  let owned!: ChildProcess;
  const positive = await launchWithProcessRetention(async () => {
    owned = shortChild();
    await closed(owned);
    return "owned scope";
  });
  expect(positive.value).toBe("owned scope");
  expect(positive.process).toBe(owned);
  expect(positive.process?.exitCode).toBe(0);
});
