#!/usr/bin/env bun
// NOTE ADR-0094 D1 / ADR-0092 D2 — the CLI is one *caller* of the collector: it launches an
// ephemeral headless Chromium for the duration of a run and closes it. One `run` drives the whole
// state × viewport matrix in that one context (a singleton `--state`/`--viewport` is a one-cell
// matrix, so the calibration pack's argv is unchanged — KTD10). Exit codes are the routing contract
// callers read: 0 all rows pass · 1 rows exist but not all pass · 2 blocked (unreadable
// input, no rows) · 3 producer unavailable (one unverified row per obligation × kind) · 5 usage ·
// 6 budget-exceeded. The archive-model flags (`--manifest`, `--freshness`, `--recapture`,
// `--prior-run`) no longer exist; naming one is a usage error, never a silent no-op.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { init, setup } from "./onboarding";
import { capture } from "./capture";
import { evidenceAdvice } from "./authoring";
import { authoringContext, scaffold, vocabulary } from "./scaffold";
import { lintDesign } from "../core/dvl/design";
import { decodeProfile } from "../core/schema/profile-schema";
import type { Browser } from "playwright";
import { CAPTURE_BUDGET_MS, PAGE_LOAD_BUDGET_MS } from "../../workflow/budgets";
import { preflight } from "./preflight";
import { parseArgs, parseViewport, requireFlag } from "./args";
import { repeatCommand } from "./repeat-command";
import { SUMMARY_FILE, budgetHeadroomLine, defaultOutDir, exitReasonSentence, ExitCode } from "./run-report";
import { defaultEditWorkers } from "./browser-scheduler";
import { runCommand, type RunOptions } from "./run-command";
import type { AssetIdentity } from "../core/schema/run-summary-schema";
import { editCheckLine } from "../core/edits/edit-check";

const INPUTS = ["contract", "profile", "obligations"];
const RUN_FLAGS = [...INPUTS, "mechanical", "rule", "url", "fixture", "base-url", "document", "viewport", "state", "out", "harness", "approved-reference", "timeout-ms", "workers", "edit-workers", "times", "page-load-budget-ms", "capture-budget-ms", "run-budget-ms", "served-identity", "edits"];

const USAGE = `caliper <command> [flags]

  setup    Install and launch the matching headless Chromium
  init     Add .agents/skills/caliper/SKILL.md and caliper/example in this project

  capture  (--request <one commitment per line> | --brief <markdown> | --preserve <text> --confirmed-by <approval>)
           --out <requirements.json> [--consumer ID] [--ref SOURCE] [--sha256 HEX] [--surface ID] [--state ID]
           [--viewport mobile|desktop|both] [--verify measure,browser,...]  (prints the DVL header)
           --profile may be omitted only for the built-in literals 1 profile.
  author   same inputs as run, with --edits <file> -- <trusted author command> [args...]
           Runs the complete matrix after successful author exit, with automatic and independent defects.
  lint     --contract <design.dvl> [--profile <json>]   (designer module only, no bindings or browser)
  vocabulary --contract <fixture.dvl> [--subjects name,name] [--obligations file] [--brief scope.md]
  scaffold --contract <design.dvl> [--profile <json>] [--entry <contract.dvl>] (missing DVL bindings to stdout)
  compile  --contract <dvl> [--profile <json>] --obligations <json>   (JSON to stdout)
  draft    same inputs as compile (reviewable DVL defect suggestions on stdout, no browser)
  check    same inputs as compile [--state IDs] [--viewport WxH,...] [--edits <file>|@inline]     (no browser)
  explain  same inputs as check, prints shared instructions and capture batches
  focus    same inputs as run plus --rule ID (clean preview, or relevant probes with --edits, no artifacts)
  inspect  same inputs as run, one state and viewport [--rule ID]                        (preview only, no edits or artifacts)
  run      --contract <dvl> [--profile <json>] --obligations <json>
           (--url <http…> | --fixture <id> | --fixture @binding | --base-url <origin>) [--viewport WxH[,WxH…]] [--state <id>[,<id>…]]
           Supply both flags unless the DVL declares a matrix. Flags override its dimensions.
           --fixture @binding serves the generated fixture named by each state's navigate step.
           [--document <fixture-id> (with --base-url: every state loads THIS fixture-mount document; navigate steps become labels)]
           [--out <dir> (default .design-verify/<obligations basename>/)]
           [--harness <module.ts exporting { harness_id, apply }>] [--approved-reference <path-or-doc>] [--timeout-ms 8000] [--workers 1|2] [--edit-workers 1..8]
           [--page-load-budget-ms N] [--capture-budget-ms N] [--run-budget-ms N] [--served-identity <json|file>]
           [--mechanical auto] (run only, typed browser counterexamples, separate from independent edits)
           [--edits <file>|@inline] (omit to skip independent edits. @inline can execute scripts in the page)
  repeat   --times N  (same flags as run; writes <out>/run-<i>/ and <out>/repeat.json)

Designer module (lint first, then import from a bound contract)
  @state ready {
    @mobile {
      @cite C1 {
        control { visible: true; height: >= 44px; }
      }
    }
  }

See documentation/dvl.md for selectors, @within row checks and contents: sequence(...).
Use explain to find generated rule IDs before running inspect --rule ID.

exit codes: 0 all pass · 1 not all pass · 2 blocked · 3 producer unavailable · 5 usage · 6 budget-exceeded`;

function parseList<T>(raw: string, one: (s: string) => { ok: true; value: T } | { ok: false; error: string }): { ok: true; value: T[] } | { ok: false; error: string } {
  const out: T[] = [];
  for (const part of raw.split(",").map((s) => s.trim()).filter((s) => s.length > 0)) {
    const r = one(part);
    if (!r.ok) return r;
    out.push(r.value);
  }
  return out.length === 0 ? { ok: false, error: "expected at least one value" } : { ok: true, value: out };
}

function parseBudget(raw: string | undefined, name: string): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: null };
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? { ok: true, value: n } : { ok: false, error: `--${name} must be a non-negative number of milliseconds, got "${raw}"` };
}

function parseServedIdentity(raw: string | undefined): { ok: true; value: AssetIdentity | undefined } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined };
  const text = raw.trim().startsWith("{") ? raw : existsSync(raw) ? readFileSync(raw, "utf8") : undefined;
  if (text === undefined) return { ok: false, error: `--served-identity: "${raw}" is neither JSON nor a readable file` };
  try {
    const probe = JSON.parse(text) as Record<string, unknown>;
    const id = (probe["asset_identity"] as AssetIdentity | undefined) ?? (probe as unknown as AssetIdentity);
    if (typeof id.js !== "string" || typeof id.css !== "string" || !/^[0-9a-f]{40}$/.test(String(id.source_commit)) || !/^[0-9a-f]{64}$/.test(String(id.source_diff_sha256))) {
      return { ok: false, error: "--served-identity must carry { js, css, source_commit (40 hex), source_diff_sha256 (64 hex) }" };
    }
    return { ok: true, value: { js: id.js, css: id.css, source_commit: id.source_commit, source_diff_sha256: id.source_diff_sha256 } };
  } catch (e) {
    return { ok: false, error: `--served-identity: ${String(e).split("\n")[0]}` };
  }
}

/** Where one invocation reads its cwd and writes its two streams, and (tests only) the browser its runs borrow. */
export type CliIo = {
  readonly cwd: string;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly browser?: () => Promise<Browser>;
};

const processIo = (): CliIo => ({ cwd: process.cwd(), stdout: (text) => process.stdout.write(text), stderr: (text) => process.stderr.write(text) });

// NOTE `io` exists so the CLI tests can run an invocation in their own process on one shared browser (src/cli/test-cli.ts)
// instead of spawning bun and a Chromium per case; the binary passes the real process's cwd and streams.
export async function main(argv: readonly string[], io: CliIo = processIo()): Promise<number> {
  if (argv.length === 1 && argv[0] === "--help") {
    io.stdout(USAGE + "\n");
    return 0;
  }
  if (argv[0] === "setup" || argv[0] === "init") {
    if (argv.length !== 1) {
      io.stderr(`${argv[0]} takes no arguments.\n`);
      return ExitCode.Usage;
    }
    try {
      io.stdout(argv[0] === "setup" ? await setup() : init(io.cwd));
      return ExitCode.Ok;
    } catch (error) {
      io.stderr(String(error) + "\n");
      return ExitCode.Blocked;
    }
  }
  if (argv[0] === "capture") {
    try {
      io.stdout(capture(argv, io.cwd));
      return ExitCode.Ok;
    } catch (error) {
      io.stderr(String(error) + "\n");
      return ExitCode.Blocked;
    }
  }
  // Keep the trusted host's command (including any private prompt) out of
  // verification receipts. A replay must only verify, never launch another agent.
  let author: readonly string[] | undefined;
  if (argv[0] === "author") {
    const split = argv.indexOf("--");
    const request = parseArgs(argv.slice(0, split), RUN_FLAGS);
    if (split < 0 || !argv[split + 1] || !request.ok) {
      io.stderr("Use author <run flags> -- <trusted command> [args...]\n");
      return ExitCode.Usage;
    }
    const opts = request.value.flags;
    if (!opts.get("edits") || opts.get("edits") === "@inline" ||
        ["rule", "viewport", "state", "times", "mechanical", "page-load-budget-ms"].some(k => opts.has(k)) ||
        ["fixture", "url", "base-url"].filter(k => opts.get(k)).length !== 1) {
      io.stderr("Supply one page source and independent --edits <file>. The host owns the full matrix, automatic probes and load budget.\n");
      return ExitCode.Usage;
    }
    author = argv.slice(split + 1);
    argv = ["run", ...argv.slice(1, split), "--mechanical", "auto", "--page-load-budget-ms", String(PAGE_LOAD_BUDGET_MS)];
  }
  const allowed = argv[0] === "vocabulary" ? ["contract", "subjects", "brief", "obligations"] : argv[0] === "scaffold" ? ["contract", "profile", "entry"] : argv[0] === "lint" ? ["contract", "profile"] : (argv[0] === "compile" || argv[0] === "draft") ? INPUTS : (argv[0] === "check" || argv[0] === "explain") ? [...INPUTS, "viewport", "state", "edits"] : RUN_FLAGS;
  const parsed = parseArgs(argv, allowed);
  if (!parsed.ok) {
    io.stderr(`${parsed.error}\n\n${USAGE}\n`);
    return ExitCode.Usage;
  }
  const { command, flags } = parsed.value;
  if (command === "lint" || command === "scaffold" || command === "vocabulary") {
    const contract = requireFlag(flags, "contract");
    if (!contract.ok) {
      io.stderr(contract.error + "\n");
      return ExitCode.Usage;
    }
    const file = contract.value;
    if (!file.endsWith(".dvl")) {
      io.stderr("Use --contract with a .dvl designer module.\n");
      return ExitCode.Blocked;
    }
    try {
      if (command === "vocabulary") {
        const names = flags.get("subjects")?.split(",").map(n => n.trim());
        if (names?.some(n => !/^[\w.-]+$/.test(n))) {
          io.stderr("Expected comma-separated subject names.\n");
          return ExitCode.Usage;
        }
        const ledger = flags.get("obligations");
        const index = vocabulary(resolve(io.cwd, file), names, ledger === undefined ? undefined : resolve(io.cwd, ledger));
        const brief = flags.get("brief");
        io.stdout(brief === undefined ? JSON.stringify(index, null, 2) + "\n"
          : authoringContext(index, readFileSync(resolve(io.cwd, brief), "utf8")));
        return ExitCode.Ok;
      }
      const profilePath = flags.get("profile");
      const profile = profilePath === undefined ? undefined : decodeProfile(JSON.parse(readFileSync(resolve(io.cwd, profilePath), "utf8")));
      if (profile && !profile.ok) {
        io.stderr(`${profilePath} ${profile.error.path} ${profile.error.message}\n`);
        return ExitCode.Blocked;
      }
      const report = lintDesign(readFileSync(resolve(io.cwd, file), "utf8"), profile?.value);
      if (command === "scaffold") {
        const entry = flags.get("entry");
        if (!report.diagnostics.length) io.stdout(scaffold(report, resolve(io.cwd, file), entry ? resolve(io.cwd, entry) : undefined));
      } else io.stdout(JSON.stringify(report, null, 2) + "\n");
      for (const d of report.diagnostics) io.stderr(`${file}:${d.line}:${d.column} ${d.message} — ${d.suggestion}\n`);
      return report.diagnostics.length ? ExitCode.Blocked : ExitCode.Ok;
    } catch (error) {
      io.stderr(String(error) + "\n");
      return ExitCode.Blocked;
    }
  }
  const offline = command === "draft" || command === "check" || command === "compile" || command === "explain";
  if (!offline && command !== "run" && command !== "repeat" && command !== "inspect" && command !== "focus") {
    io.stderr(`${USAGE}\n`);
    return ExitCode.Usage;
  }
  const required = (command === "inspect" ? [...INPUTS, "viewport", "state"] : INPUTS).filter(f => f !== "profile").map((f) => requireFlag(flags, f));
  const missing = required.find((r) => !r.ok);
  if (missing !== undefined && !missing.ok) {
    io.stderr(`${missing.error}\n\n${USAGE}\n`);
    return ExitCode.Usage;
  }
  const viewports = flags.has("viewport") ? parseList(flags.get("viewport")!, parseViewport) : { ok: true as const, value: [] };
  const states = !flags.has("state") ? { ok: true as const, value: [] } : parseList(flags.get("state") ?? "", (s) => ({ ok: true as const, value: s }));
  const opt = (name: string) => flags.get(name);
  const workerFlag = opt("workers");
  const workers = Number(workerFlag ?? (opt("url") !== undefined ? 1 : 2)) as 1 | 2;
  if (workerFlag !== undefined && workerFlag !== "1" && workerFlag !== "2") {
    io.stderr("workers must be 1 or 2\n");
    return ExitCode.Usage;
  }
  const editWorkers = Number(opt("edit-workers") ?? (workerFlag === undefined ? defaultEditWorkers(opt("url")) : workers));
  if (!Number.isInteger(editWorkers) || editWorkers < 1 || editWorkers > 8) {
    io.stderr("edit-workers must be an integer from 1 to 8\n");
    return ExitCode.Usage;
  }
  const loadLimit = opt("page-load-budget-ms") ?? (offline ? undefined : process.env["DVL_PAGE_LOAD_BUDGET_MS"]);
  if (loadLimit !== undefined && (!Number.isSafeInteger(Number(loadLimit)) || Number(loadLimit) <= 0)) {
    io.stderr("--page-load-budget-ms must be a positive integer in milliseconds\n");
    return ExitCode.Usage;
  }
  const captureBudget = parseBudget(opt("capture-budget-ms"), "capture-budget-ms");
  const runBudget = parseBudget(opt("run-budget-ms"), "run-budget-ms");
  const servedIdentity = parseServedIdentity(opt("served-identity"));
  const bad = [viewports, states, captureBudget, runBudget, servedIdentity].find((r) => !r.ok);
  if (bad !== undefined && !bad.ok) {
    io.stderr(`${bad.error}\n`);
    return ExitCode.Usage;
  }
  if (!viewports.ok || !states.ok || !captureBudget.ok || !runBudget.ok || !servedIdentity.ok) return ExitCode.Usage;
  if (new Set(states.value).size !== states.value.length) {
    io.stderr("--state contains duplicate state IDs\n");
    return ExitCode.Usage;
  }
  const cwd = io.cwd;
  const inputs = {
    contract: flags.get("contract")!,
    profile: flags.get("profile"),
    obligations: flags.get("obligations")!,
    viewports: viewports.value,
    states: states.value,
    ...(opt("edits") !== undefined ? { edits: opt("edits")! } : {}),
  };
  if (offline) {
    const result = preflight(command, inputs);
    if (!result.ok) {
      io.stderr(result.error + "\n");
      return ExitCode.Blocked;
    }
    io.stdout((typeof result.value === "string" ? result.value : JSON.stringify(result.value, null, 2)) + "\n");
    return ExitCode.Ok;
  }
  if (command === "focus" && !flags.get("rule")) {
    io.stderr("focus requires --rule ID\n");
    return ExitCode.Usage;
  }
  if (command !== "inspect" && command !== "focus" && flags.has("rule")) {
    io.stderr("--rule is available only in inspect or focus\n");
    return ExitCode.Usage;
  }
  if (command !== "repeat" && flags.has("times")) {
    io.stderr("--times is available only in repeat\n");
    return ExitCode.Usage;
  }
  const mechanical = opt("mechanical") ?? (command === "run" ? process.env["DVL_MECHANICAL"] : undefined);
  if (mechanical !== undefined && (mechanical !== "auto" || command !== "run")) {
    io.stderr("Use --mechanical auto with run only.\n");
    return ExitCode.Usage;
  }
  const options: RunOptions = {
    ...(mechanical && { mechanical: true }),
    ...inputs,
    ...(command === "focus" ? { preview: { focused: true as const, rule_id: opt("rule")! } } : {}),
    ...(command === "inspect" ? { preview: { ...(flags.has("rule") ? { rule_id: opt("rule")! } : {}) } } : {}),
    ...(opt("url") !== undefined ? { url: opt("url")! } : {}),
    ...(opt("fixture") !== undefined ? { fixture: opt("fixture")! } : {}),
    ...(opt("base-url") !== undefined ? { base_url: opt("base-url")! } : {}),
    ...(opt("document") !== undefined ? { document: opt("document")! } : {}),
    out: opt("out") ?? defaultOutDir(cwd, flags.get("obligations")!),
    ...(opt("harness") !== undefined ? { harness: opt("harness")! } : {}),
    ...(opt("approved-reference") !== undefined ? { approved_reference: opt("approved-reference")! } : {}),
    ...(servedIdentity.value !== undefined ? { served_identity: servedIdentity.value } : {}),
    ...(io.browser !== undefined ? { browser: io.browser } : {}),
    ...(loadLimit === undefined ? {} : { page_load_budget_ms: Number(loadLimit) }),
    capture_budget_ms: captureBudget.value,
    run_budget_ms: runBudget.value,
    ...(workerFlag || !opt("base-url") ? { workers } : {}),
    ...(workerFlag || opt("edit-workers") || !opt("base-url") ? { edit_workers: editWorkers } : {}),
    ...(process.env["DVL_TREE"] && { tree: process.env["DVL_TREE"] }),
    inventory: process.env["DVL_INVENTORY"] === "1",
    timeout_ms: Number(opt("timeout-ms") ?? 8000),
    cwd,
    // A value with whitespace (a binding state id such as `sparse frames`, SIS-1319) is quoted so the recorded
    // line tokenizes back to the same argv — a bare join cut the --state list at the space and every re-run
    // ran 18 of 30 states.
    command_line: `caliper ${argv.map((token) => (/\s/.test(token) ? JSON.stringify(token) : token)).join(" ")}${workerFlag === undefined && !opt("base-url") ? ` --workers ${workers}` : ""}${opt("edits") && !opt("base-url") && !opt("edit-workers") ? ` --edit-workers ${editWorkers}` : ""}`,
  };
  if (command === "repeat") {
    const times = Number(opt("times") ?? 3);
    if (!Number.isSafeInteger(times) || times < 1) {
      io.stderr("--times must be a positive integer\n");
      return ExitCode.Usage;
    }
    const r = await repeatCommand(times, options);
    if (r.message !== undefined) io.stderr(`${r.message}\n`);
    return r.exit;
  }
  if (author) {
    // No author-reported status or old report can substitute for checking the
    // actual final bytes. Resolve the contract and all imports only after exit.
    // Retire the previous receipt before launch, then any draft receipt
    // before verification. Usage errors need not produce a new summary.
    const receipt = join(options.out, SUMMARY_FILE);
    try {
      rmSync(receipt, { force: true });
      try {
        const child = Bun.spawn([...author], { cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
        if (await child.exited !== 0) {
          io.stderr("Author did not complete. No submission accepted.\n");
          return ExitCode.Blocked;
        }
      } finally {
        rmSync(receipt, { force: true });
      }
    } catch {
      io.stderr("Could not launch the author or clear the report. No submission accepted.\n");
      return ExitCode.Blocked;
    }
  }
  const r = await runCommand(options);
  if (r.message !== undefined) io.stderr(`${r.message}\n`);
  if (command === "inspect" || command === "focus") {
    if (r.preview !== undefined) io.stdout(JSON.stringify(r.preview, null, 2) + "\n");
    return r.exit;
  }
  if (r.summary !== undefined) {
    const s = r.summary;
    const perCapture = s.captures.map((c) => `${c.state_id}@${c.viewport.w}x${c.viewport.h} ${c.wall_ms} ms`).join(" · ");
    io.stdout(`${s.reconciliation.rows_out} rows · missing ${s.reconciliation.missing.length} · captures ${s.costs.captures} (${perCapture}) · page loads ${s.costs.page_loads.state_matrix}+${s.costs.page_loads.transition_resets}+${s.costs.page_loads.step_resets ?? 0}=${s.costs.page_loads.state_matrix + s.costs.page_loads.transition_resets + (s.costs.page_loads.step_resets ?? 0)} · ${s.costs.wall_ms} ms · ${s.costs.files} files / ${s.costs.bytes} bytes · exit ${r.exit}\n`);
    // SIS-1407 — the headroom line (latency accretion is visible before it aborts a ship) and the
    // terminal-reason sentence (the last line names why; exit 1 reads as the valid run with failing
    // rows it is, never as a tool failure to "fix").
    const captureBudgetMs = captureBudget.value ?? CAPTURE_BUDGET_MS;
    if (s.captures.length > 0) io.stdout(`${budgetHeadroomLine(s.captures, captureBudgetMs)}\n`);
    // SIS-1816 KTD12 / ADR-0094:D37 — one line per failing rule with the rows it failed, so a law that fails several
    // clauses reads as one defect, not as unrelated rows.
    for (const g of s.failures_by_rule ?? []) io.stdout(`rule ${g.rule_id} failed ${g.rows.length} row${g.rows.length === 1 ? "" : "s"}: ${g.rows.map((row) => `${row.source_obligation_id} ${row.state} ${row.viewport}`).join(", ")}\n`);
    // SIS-1820 U6 / ADR-0094:D112, D113 — the edit check's counts, with its own loads after them; only a run given
    // `--edits` prints it (ADR-0094:D27).
    if (s.mechanical_check) {
      io.stdout("Mechanical sensitivity only. Independent examples still required. " +
        s.mechanical_check.planning_ms + " ms planning. " + editCheckLine(s.mechanical_check) + "\n");
    }
    if (s.edit_check !== undefined) {
      io.stdout(`${editCheckLine(s.edit_check)}\n`);
    }
    for (const hint of r.suggestions ?? []) io.stdout(hint + "\n");
    // A single remedy can apply to many rows in the same state.
    const advice = new Set<string>();
    for (const row of s.rows) {
      if (row.unverified_reason)
        advice.add(`${row.contract.source_obligation_id} ${row.applicability.state} ${row.unverified_reason}: ${evidenceAdvice(row.unverified_reason)}`);
    }
    for (const hint of advice) io.stdout(hint + "\n");
    io.stdout(`${exitReasonSentence(r.exit, s, r.message)}\n`);
  }
  return r.exit;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  main(argv).then((code) => {
    // Offline plans can exceed the pipe buffer. Let Bun drain stdout. Browser
    // commands still exit explicitly in case an app harness leaves a handle open.
    if (["compile", "check", "explain"].includes(argv[0] ?? "")) process.exitCode = code;
    else process.exit(code);
  }, (e) => {
    process.stderr.write(`caliper crashed: ${String(e)}\n`);
    process.exit(ExitCode.ProducerUnavailable);
  });
}
