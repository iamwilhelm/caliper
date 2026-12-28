import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

test("time failed attempts without leaking command arguments or changing the result", () => {
  const dir = mkdtempSync("/tmp/dvl-time-");
  try {
    const log = join(dir, "clock.jsonl");
    const run = (...args: string[]) =>
      Bun.spawnSync(["bun", "workflow/authoring-time.ts", log, ...args], { timeout: 5000 });
    expect(run("start").exitCode).toBe(0);
    expect(run("start").exitCode).not.toBe(0);
    const failed = run("exec", "check", "bun", "-e", "console.log('private-data');process.exit(2)");
    expect(failed.exitCode).toBe(2);
    expect(failed.stdout.toString()).toBe("private-data\n");
    expect(run("pause").exitCode).toBe(0);
    expect(run("exec", "check", "bun", "-e", "process.exit(0)").exitCode).not.toBe(0);
    expect(run("bindings").exitCode).toBe(0);
    expect(run("finish").exitCode).toBe(0);
    expect(run("defects").exitCode).not.toBe(0);
    expect(readFileSync(log, "utf8")).not.toContain("private-data");
    const report = JSON.parse(run("report").stdout.toString());
    expect(report.attempts).toHaveLength(1);
    expect(report.attempts[0]).toMatchObject({ phase: "design", command: "check", exit: 2 });
    expect(report.active_ms + report.paused_ms).toBe(report.elapsed_ms);
    expect(report.phases.design.other_ms + report.phases.design.feedback_ms).toBe(report.phases.design.total_ms);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reports exclude pauses and include repairs and failed feedback once", () => {
  const dir = mkdtempSync("/tmp/dvl-time-");
  const log = join(dir, "clock.jsonl");
  const report = (events: object[]) => {
    writeFileSync(log, events.map((e) => JSON.stringify(e)).join("\n"));
    return Bun.spawnSync(["bun", "workflow/authoring-time.ts", log, "report"], { timeout: 5000 });
  };
  try {
    const events = [
      { kind: "design", at: 100 },
      { kind: "begin", command: "lint", at: 110 },
      { kind: "end", exit: 2, at: 115 },
      { kind: "pause", at: 120 },
      { kind: "bindings", at: 180 },
      { kind: "design", at: 195 },
      { kind: "defects", at: 205 },
      { kind: "begin", command: "verify", at: 210 },
      { kind: "end", exit: 0, at: 220 },
      { kind: "finish", at: 225 },
    ];
    expect(JSON.parse(report(events).stdout.toString())).toMatchObject({
      elapsed_ms: 125,
      active_ms: 65,
      paused_ms: 60,
      phases: {
        design: { total_ms: 30, feedback_ms: 5, other_ms: 25 },
        bindings: { total_ms: 15, feedback_ms: 0, other_ms: 15 },
        defects: { total_ms: 20, feedback_ms: 10, other_ms: 10 },
      },
    });
    for (const bad of [
      events.slice(0, -1),
      events.slice(1),
      [events[0]!, events[1]!, events[9]!],
      [events[0]!, events[4]!, events[2]!, events[9]!],
    ]) {
      expect(report(bad).exitCode).not.toBe(0);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("interrupts are recorded before retry and a journal loss cannot mask a child failure", () => {
  const dir = mkdtempSync("/tmp/dvl-time-");
  try {
    const log = join(dir, "events");
    const run = (...args: string[]) =>
      Bun.spawnSync(["bun", "workflow/authoring-time.ts", log, ...args], { timeout: 5000 });
    expect(run("start").exitCode).toBe(0);
    const interrupted = run(
      "exec",
      "verify",
      "bun",
      "-e",
      "process.kill(process.ppid,'SIGINT'); await Bun.sleep(2500)",
    );
    expect(interrupted.exitCode).toBe(130);
    expect(run("exec", "lint", "bun", "-e", "process.exit(0)").exitCode).toBe(0);
    expect(run("finish").exitCode).toBe(0);
    expect(JSON.parse(run("report").stdout.toString()).attempts).toMatchObject([
      { command: "verify", exit: 130 },
      { command: "lint", exit: 0 },
    ]);
    const lost = Bun.spawnSync(["bun", "workflow/authoring-time.ts", log + "-new", "start"], { timeout: 5000 });
    expect(lost.exitCode).toBe(0);
    const failure = Bun.spawnSync(
      [
        "bun",
        "workflow/authoring-time.ts",
        log + "-new",
        "exec",
        "check",
        "bun",
        "-e",
        "require('node:fs').unlinkSync(process.argv.at(-1)); process.exit(2)",
        log + "-new",
      ],
      { timeout: 5000 },
    );
    expect(failure.exitCode).toBe(2);
    expect(failure.stderr.toString()).toContain("Timing incomplete");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
