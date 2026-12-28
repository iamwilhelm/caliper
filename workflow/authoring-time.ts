#!/usr/bin/env bun
// One opt-in journal per task. Record wall-clock intervals across processes,
// never arguments, source, browser observations, prompts or tool output.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";

const phases = ["design", "bindings", "defects"] as const;
const commands = ["lint", "scaffold", "compile", "draft", "check", "explain", "clean", "focus", "verify"] as const;
type Phase = (typeof phases)[number];
type Command = (typeof commands)[number];
type Event = { at: number } & (
  | { kind: Phase | "pause" | "finish" }
  | { kind: "begin"; command: Command }
  | { kind: "end"; exit: number }
);
const empty = () => ({ total_ms: 0, feedback_ms: 0, other_ms: 0 });

function summarize(events: Event[]) {
  const start = events[0];
  if (start?.kind !== "design") throw Error("Start a new authoring clock first.");
  const totals = { design: empty(), bindings: empty(), defects: empty() };
  const attempts = [];
  let phase: Phase | "pause" | "finish" = "design";
  let previous = start.at;
  let paused = 0;
  let running: { command: Command; at: number } | undefined;
  for (const event of events) {
    if (!Number.isSafeInteger(event.at) || event.at < previous || phase === "finish")
      throw Error("Invalid clock order or already finished.");
    const elapsed = event.at - previous;
    previous = event.at;
    if (phase === "pause") paused += elapsed;
    else {
      const total = totals[phase];
      total.total_ms += elapsed;
      if (running) total.feedback_ms += elapsed;
      else total.other_ms += elapsed;
    }
    if (running) {
      if (phase === "pause" || event.kind !== "end" || !Number.isInteger(event.exit))
        throw Error("Overlapping or incomplete verifier invocation.");
      attempts.push({
        phase,
        command: running.command,
        exit: event.exit,
        start_ms: running.at - start.at,
        duration_ms: event.at - running.at,
      });
      running = undefined;
    } else if (event.kind === "begin") {
      if (phase === "pause" || !commands.includes(event.command))
        throw Error("Select an active phase and a supported command.");
      running = event;
    } else if (event.kind === "end") throw Error("Missing invocation start.");
    else if (event.kind === "finish" || event.kind === "pause" || phases.includes(event.kind)) phase = event.kind;
    else throw Error("Unknown clock event.");
  }
  return {
    phase,
    running,
    elapsed_ms: previous - start.at,
    active_ms: previous - start.at - paused,
    paused_ms: paused,
    phases: totals,
    attempts,
  };
}

async function clock([path, action, ...rest]: string[]) {
  if (!path || !isAbsolute(path) || !action || (action !== "exec" && rest.length))
    throw Error("Use an absolute journal path and start|design|bindings|defects|pause|finish|report|exec.");
  if (action === "start") {
    writeFileSync(path, JSON.stringify({ kind: "design", at: Date.now() }) + "\n", { flag: "wx", mode: 0o600 });
    return 0;
  }
  const read = () =>
    readFileSync(path, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as Event);
  const append = (event: Event) => {
    summarize([...read(), event]);
    appendFileSync(path, JSON.stringify(event) + "\n");
  };
  if (action === "report") {
    const result = summarize(read());
    if (result.phase !== "finish") throw Error("Incomplete clock. Finish before reporting.");
    console.log(JSON.stringify(result));
    return 0;
  }
  if (action === "exec") {
    const [label, ...cmd] = rest;
    const command = commands.find((c) => c === label);
    if (!command || !cmd.length) throw Error("Expected a feedback label and a command.");
    append({ kind: "begin", command, at: Date.now() });
    let exit = 1;
    try {
      const child = Bun.spawn(cmd, { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
      // A terminal interrupt reaches the wrapper too. Stay alive until the
      // child exits so the next attempt can use this journal.
      const interrupt = () => child.kill("SIGINT");
      const terminate = () => child.kill("SIGTERM");
      process.on("SIGINT", interrupt);
      process.on("SIGTERM", terminate);
      try {
        exit = await child.exited;
      } finally {
        process.off("SIGINT", interrupt);
        process.off("SIGTERM", terminate);
      }
      return exit;
    } finally {
      try {
        append({ kind: "end", exit, at: Date.now() });
      } catch (error) {
        console.error("Timing incomplete. Discard this journal.", String(error));
      }
    }
  }
  const kind = ([...phases, "pause", "finish"] as const).find((p) => p === action);
  if (!kind) throw Error("Unknown phase.");
  append({ kind, at: Date.now() });
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await clock(process.argv.slice(2));
  } catch (error) {
    console.error(String(error));
    process.exitCode = 1;
  }
}
