#!/usr/bin/env bun
// NOTE ADR-0092 D3 / spec-0423 R14 / R16 / §5.3 / KTD5 — the reviewer path's shell. The two-pass,
// blind-packet, independence PROCEDURE of SIS-1342 stands unchanged as commands (`prepare` →
// `ingest`×N → `close-pass-1` → `pass2` → `pass2-record` → `record`); what changed is STORAGE: a
// session writes ONE file, `<crps>/review/<session_id>.json`, and at `record` copies the screenshots
// it judged beside it. That file and those screenshots are the only design evidence the repository
// keeps (they are the one class a future reader cannot regenerate). Packets, sealed prompts, dispatch
// bookkeeping and pass stubs are derived: they live under `--packets-out` (a gitignored scratch) and
// in the session file's `work` block, which `record` strips when it seals.
//
// Every row of the sealed file carries the reuse keys (judged captures, fixture sha256, rule hash or
// contract+binding versions, question hash) read from the LIVE run summary and the packet it judged, with the
// served asset identity as provenance; a later decision reuses the judgment exactly when a new run's keys
// equal them (R15). The seal is the sha256 of the rows' canonical bytes: a row edited after sealing no
// longer matches, so a stale record can never be made current by hand (IT1). Out-of-order steps refuse
// with exit 2 and never seal.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { buildPacket, decodeObligationList, decodeRunSummary, DEFAULT_TEXT_SIZE_PX, VerifierKind, ViewportClass, viewportClassOf, type CaptureRecord, type Obligation, type ObligationList, type RunSummary } from "caliper";
import { evidenceIndex } from "./evidence";
import { NO_SCREENSHOT, verifiedScreenshot } from "./screenshot";
import { compactJson, err, ok, type Result } from "./record-core";
import {
  alsoRestsOn,
  bindingStateOf,
  ComplaintDisposition,
  decodeDispositions,
  decodeJudgmentSession,
  decodeStateMapping,
  DEFAULT_BLINDING_LIMITATIONS,
  deriveIndependence,
  ExposureClass,
  fixtureSha256Of,
  GlueReason,
  Independence,
  packetInputFor,
  packetQuestionOf,
  parseVerdict,
  questionSha256Of,
  RegisterFormat,
  registerFormatOf,
  reviewerKeys,
  unreachableStatesOf,
  sealedPrompt,
  isCurrent,
  sealRows,
  statesOf,
  type CoverageKey,
  type ExposedMaterial,
  type JudgmentRow,
  type JudgmentSession,
  type ReuseKeys,
} from "./review-packets-core";

export const REVIEW_PATH_VERSION = "review-packets/3";

// ---------------------------------------------------------------------------------------------
// Errors, exit codes, argv
// ---------------------------------------------------------------------------------------------

export enum ReviewErrorKind {
  Usage = "usage",
  Refused = "refused",
  UndecodableInput = "undecodable-input",
}
export type ReviewError = { readonly kind: ReviewErrorKind; readonly detail: string };
const reviewError = (kind: ReviewErrorKind, detail: string): ReviewError => ({ kind, detail });

export enum ExitCode {
  Ok = 0,
  Incomplete = 1,
  Refused = 2,
  Usage = 5,
}

export enum Command {
  Prepare = "prepare",
  Evidence = "evidence",
  Ingest = "ingest",
  ClosePass1 = "close-pass-1",
  Pass2 = "pass2",
  Pass2Record = "pass2-record",
  Record = "record",
  /** SIS-1406: read the session's state and print the next-legal-command trailer; mutates nothing. */
  Status = "status",
}

const COMMAND_FLAGS: Record<Command, { readonly required: readonly string[]; readonly optional: readonly string[] }> = {
  [Command.Evidence]: { required: ["run", "obligations"], optional: ["session", "approved-reference", "prior-run"] },
  [Command.Prepare]: { required: ["crps", "run", "obligations", "approved-reference", "review-id", "packets-out"], optional: ["rubrics", "reference-renders", "judged-by", "changed-only", "prior-session"] },
  [Command.Ingest]: { required: ["crps", "review-id", "packet", "response", "reviewer-identity", "dispatched-at", "received-at"], optional: ["tool-uses", "limitation"] },
  [Command.ClosePass1]: { required: ["crps", "review-id"], optional: [] },
  [Command.Pass2]: { required: ["crps", "review-id", "complaints"], optional: ["opened-at", "prior-findings", "repairs"] },
  [Command.Pass2Record]: { required: ["crps", "review-id", "dispositions"], optional: [] },
  [Command.Record]: { required: ["crps", "review-id"], optional: ["shared-visual-audit"] },
  [Command.Status]: { required: ["crps", "review-id"], optional: [] },
};

export type ParsedReviewArgv = { readonly command: Command; readonly flags: Readonly<Record<string, string>> };

export function parseReviewArgv(argv: readonly string[]): Result<ParsedReviewArgv, ReviewError> {
  const [first, ...rest] = argv;
  if (first === undefined) return err(reviewError(ReviewErrorKind.Usage, "missing command"));
  if (!(Object.values(Command) as string[]).includes(first)) return err(reviewError(ReviewErrorKind.Usage, `unknown command "${first}"`));
  const command = first as Command;
  const spec = COMMAND_FLAGS[command];
  // `changed-only` is the one boolean switch; every other flag carries a value.
  const options = Object.fromEntries([...spec.required, ...spec.optional].map((n) => [n, { type: n === "changed-only" ? ("boolean" as const) : ("string" as const) }]));
  let values: Record<string, string | boolean | undefined>;
  try {
    const parsed = parseArgs({ args: [...rest], options, strict: true, allowPositionals: true });
    if (parsed.positionals.length > 0) return err(reviewError(ReviewErrorKind.Usage, `unexpected argument "${parsed.positionals[0]}"`));
    values = parsed.values as Record<string, string | boolean | undefined>;
  } catch (e) {
    return err(reviewError(ReviewErrorKind.Usage, String(e instanceof Error ? e.message : e)));
  }
  const flags: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) {
    if (typeof v === "string") flags[k] = v;
    else if (v === true) flags[k] = "true";
  }
  for (const r of spec.required) if (flags[r] === undefined) return err(reviewError(ReviewErrorKind.Usage, `${command} needs --${r}`));
  return ok({ command, flags });
}

// ---------------------------------------------------------------------------------------------
// Layout (KTD5): one file per session under <crps>/review/
// ---------------------------------------------------------------------------------------------

export function reviewPaths(crpsDir: string, reviewId: string): { readonly reviewDir: string; readonly session: string } {
  const reviewDir = path.join(crpsDir, "review");
  return { reviewDir, session: path.join(reviewDir, `${reviewId}.json`) };
}

// ---------------------------------------------------------------------------------------------
// The working session (unsealed): the 5.3 record plus a `work` block `record` strips
// ---------------------------------------------------------------------------------------------

type Dispatch = {
  readonly reviewer_identity: unknown;
  readonly dispatched_at: string;
  readonly received_at: string;
  readonly tool_uses: number | null;
  readonly response_sha256: string;
  readonly verdict: JudgmentRow["verdict"];
  readonly rationale: string;
  readonly answered_at: string;
  readonly blinding_limitations: readonly string[];
};

type PacketWork = {
  readonly packet_id: string;
  readonly packet_version: string;
  readonly key: CoverageKey;
  readonly prompt_path: string;
  readonly prompt_sha256: string;
  readonly keys: ReuseKeys;
  dispatch: Dispatch | null;
};

type Work = {
  readonly run_ref: string;
  readonly run_sha256: string;
  readonly packets_out: string;
  readonly packets: PacketWork[];
  /** Reviewer keys with no capture in the live run — judged `unverified` at close, never silently dropped (R14). */
  readonly uncaptured: { readonly key: CoverageKey; readonly keys: ReuseKeys; readonly reason: string }[];
  rows_sha256_at_pass1: string | null;
  dispositions: unknown | null;
};

type WorkingSession = JudgmentSession & { work?: Work };

const nowIso = (): string => new Date().toISOString();
const sha256Bytes = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");

// -----------------------------------------------------------------------------------------
// SIS-1406 — the next-legal-command projection (HATEOAS). One pure function over
// the ALREADY-EXISTING preconditions: the trailer never invents an edge the state machine does
// not have — it is a projection of `requireWork`/the per-command guards, computed fresh from the
// post-mutation state so it cannot go stale. Operator-supplied file arguments (a response, a
// complaints md) stay placeholders; everything the state knows (session id, packet ids, the
// prior-session chain) is resolved and copy-pasteable. The legal set is a SET printed in order;
// where a gate exists the condition rides on the line (e.g. pass-2 opens only after pass-1
// recorded_at — I4).
// -----------------------------------------------------------------------------------------

export type NextActionContext = { readonly crps: string; readonly reviewId: string };

const RV = "review-packets";

export function stateLabel(session: WorkingSession | null): string {
  if (session === null) return "no session (prepare mints one)";
  if (session.seal !== null) return `sealed at ${session.seal.sealed_at} (immutable, I5)`;
  if (session.pass_1.recorded_at === null) {
    const packets = session.work?.packets ?? [];
    const answered = packets.filter((p) => p.dispatch !== null).length;
    return `pass 1 open — ${answered}/${packets.length} packet(s) answered`;
  }
  if (session.pass_2 === null) return "pass 1 recorded — pass 2 not open";
  if ((session.work?.dispositions ?? null) === null) return "pass 2 open — dispositions not recorded";
  return "pass 2 recorded — not sealed";
}

export function nextActions(session: WorkingSession | null, ctx: NextActionContext): readonly string[] {
  const c = ctx.crps;
  const r = ctx.reviewId;
  if (session === null) {
    return [`${RV} prepare --crps ${c} --run <design-verify.json> --obligations <obligations.json> --approved-reference <approved-reference> --review-id ${r} --packets-out <packets-out-dir>`];
  }
  if (session.seal !== null) {
    return [`(none — session ${session.session_id} is sealed and immutable (I5))`];
  }
  if (session.pass_1.recorded_at === null) {
    const unanswered = (session.work?.packets ?? []).filter((p) => p.dispatch === null);
    if (unanswered.length > 0) {
      return unanswered.map((p) => `${RV} ingest --crps ${c} --review-id ${r} --packet ${p.packet_id} --response <response.md> --reviewer-identity <identity.json> --dispatched-at <iso> --received-at <iso>  # prompt: ${p.prompt_path}`);
    }
    return [`${RV} close-pass-1 --crps ${c} --review-id ${r}`];
  }
  if (session.pass_2 === null) {
    return [`${RV} pass2 --crps ${c} --review-id ${r} --complaints <complaints.md>  # legal now — after pass-1 recorded_at (I4)`];
  }
  if ((session.work?.dispositions ?? null) === null) {
    return [`${RV} pass2-record --crps ${c} --review-id ${r} --dispositions <dispositions.json>`];
  }
  return [`${RV} record --crps ${c} --review-id ${r} [--shared-visual-audit <shared-visual-audit.json>]`];
}

/** The parseable trailer: one `next: ` line per legal move, appended to every success and every state-machine refusal. */
export function appendNextTrailer(output: string, actions: readonly string[]): string {
  if (actions.length === 0) return output;
  return `${output}\n${actions.map((a) => `next: ${a}`).join("\n")}`;
}

/** The session file, one row per line (`compactJson`), written whole or not at all. */
function writeJsonAtomic(file: string, value: Readonly<Record<string, unknown>>): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, compactJson(value));
  renameSync(tmp, file);
}

function readJson(file: string): Result<unknown, ReviewError> {
  try {
    return ok(JSON.parse(readFileSync(file, "utf8")));
  } catch (e) {
    return err(reviewError(ReviewErrorKind.UndecodableInput, `${file}: ${String(e).split("\n")[0]}`));
  }
}

function relOrAbs(base: string, target: string): string {
  const rel = path.relative(base, target);
  return rel.startsWith("..") || path.isAbsolute(rel) ? target : rel;
}

function loadSession(crps: string, reviewId: string): Result<WorkingSession, ReviewError> {
  const p = reviewPaths(crps, reviewId);
  if (!existsSync(p.session)) return err(reviewError(ReviewErrorKind.Refused, `no review session ${reviewId} under ${p.reviewDir}; run prepare first`));
  const raw = readJson(p.session);
  if (!raw.ok) return raw;
  return ok(raw.value as WorkingSession);
}

function requireWork(session: WorkingSession): Result<Work, ReviewError> {
  if (session.seal !== null) return err(reviewError(ReviewErrorKind.Refused, `session ${session.session_id} is sealed; a sealed session is immutable (I5)`));
  if (session.work === undefined) return err(reviewError(ReviewErrorKind.Refused, `session ${session.session_id} carries no working state`));
  return ok(session.work);
}

/** The rows the session judged, in key order; rows without a dispatch (no capture) are `unverified` with the reason as rationale. */
function rowsFromWork(work: Work): JudgmentRow[] {
  const rows: JudgmentRow[] = [];
  for (const p of work.packets) {
    const d = p.dispatch;
    if (d === null) continue;
    rows.push({ ...p.key, ...p.keys, verdict: d.verdict, rationale: d.rationale, judged_at: d.answered_at });
  }
  for (const u of work.uncaptured) rows.push({ ...u.key, ...u.keys, verdict: "unverified", rationale: u.reason, judged_at: nowIso() });
  return rows.sort((a, b) => `${a.obligation_id}|${a.kind}|${a.state}|${a.viewport}`.localeCompare(`${b.obligation_id}|${b.kind}|${b.state}|${b.viewport}`));
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

// A layout-independent compound question still compares the states at one
// size. A wider capture can exist for only one state due to other claims.
function commonCaptures(groups: readonly CaptureRecord[][], usable: (capture: CaptureRecord) => boolean): CaptureRecord[] | undefined {
  let rejected: CaptureRecord[] | undefined;
  for (const first of groups[0] ?? []) {
    const matches = groups.map(group => group.filter(c =>
      c.viewport.w === first.viewport.w && c.viewport.h === first.viewport.h &&
      (c.text_size_px ?? DEFAULT_TEXT_SIZE_PX) === (first.text_size_px ?? DEFAULT_TEXT_SIZE_PX)));
    if (matches.some(group => group.length === 0)) continue;
    const captures = matches.map(group => group.find(usable) ?? group[0]!);
    if (captures.every(usable)) return captures;
    // Preserve the specific confirmation or screenshot error if no other size works.
    rejected ??= captures;
  }
  return rejected;
}

// Both answers depend on distinct witnesses. Include the other layout's primary
// in this check even when only its comparison states travel with this packet.
function comparisonConflict(runDir: string, captures: readonly CaptureRecord[], states: ReadonlySet<string>): string | undefined {
  const files = new Set<string>();
  const witnesses = new Set<string>();
  for (const { state_id, viewport, capture_viewport, text_size_px = DEFAULT_TEXT_SIZE_PX, screenshot } of captures) {
    if (!states.has(state_id)) continue;
    if (capture_viewport && capture_viewport.w !== viewport.w) {
      return `${screenshot} captured width ${capture_viewport.w} differs from declared width ${viewport.w}`;
    }
    const file = path.join(runDir, screenshot);
    if (files.has(file)) return `comparison reuses screenshot ${screenshot}`;
    files.add(file);
    const witness = JSON.stringify([state_id, viewport.w, viewport.h, text_size_px]);
    if (witnesses.has(witness)) return `duplicate comparison capture for ${state_id} @ ${viewport.w}×${viewport.h}, ${text_size_px}px`;
    witnesses.add(witness);
  }
  return undefined;
}

type ReviewInput = {
  readonly key: CoverageKey;
  readonly keys: ReuseKeys & { judged_captures: NonNullable<ReuseKeys["judged_captures"]> };
  readonly capture: CaptureRecord;
  readonly obligation: Obligation;
  readonly fixture: { id: string; hash: string };
};

/** Prepare and audit must agree on every image that answers a question.
 * Selecting the inputs reads the files but never creates a packet or session. */
function selectReviewEvidence(list: ObligationList, live: RunSummary, runDir: string, crps: string):
  Result<{ ready: ReviewInput[]; uncaptured: Work["uncaptured"]; evidenceProblem: (c: CaptureRecord) => string | undefined }, ReviewError> {
  const { obligations, review_evidence_routes: evidenceRoutes = [] } = list;
  const ready: ReviewInput[] = [];
  const uncaptured: Work["uncaptured"] = [];
  // `ledger_ref` is package-root-relative in every obligation list this repository writes.
  const registerPath = path.resolve(process.cwd(), list.ledger_ref);
  const register = registerFormatOf(list.ledger_ref) === RegisterFormat.Markdown || !existsSync(registerPath) ? ok({}) : readJson(registerPath);
  if (!register.ok) return register;
  const stateMapping = decodeStateMapping(register.value);
  const unreachable = unreachableStatesOf(live);
  // Older summaries identify a failed state and sometimes its text size, but
  // cannot distinguish its widths. Require explicit confirmation in that case.
  // Check a capture once even when several reviewer keys share the same pixels.
  const problems = new Map<CaptureRecord, string | undefined>();
  const evidenceProblem = (capture: CaptureRecord): string | undefined => {
    if (problems.has(capture)) return problems.get(capture);
    const confirmed = capture.confirmed ?? !live.collection_failures?.some(f => f.state_id === capture.state_id &&
      (f.text_size_px === undefined || f.text_size_px === (capture.text_size_px ?? DEFAULT_TEXT_SIZE_PX)));
    if (!confirmed) return `${capture.screenshot} lacks confirmation of ${capture.state_id}`;
    const checked = verifiedScreenshot(path.join(runDir, capture.screenshot), capture.screenshot_sha256);
    const problem = checked.ok ? undefined : checked.error;
    problems.set(capture, problem);
    return problem;
  };
  const fixture_sha256 = fixtureSha256Of(live);
  // SIS-1324 (0.66.4): the rule-granular reuse key is read from the run's ledger row for the cell —
  // the engine stamped what each verdict read (contract block + resolved rules). A cell the engine
  // produced carries it; a summary from an earlier engine does not, and the row keys fall back to
  // the coarse contract/binding versions (legacy sessions compare the same way).
  const ruleSha256For = (key: CoverageKey): string | undefined =>
    live.rows.find((r) => r.contract.source_obligation_id === key.obligation_id && r.verifier.kind === key.kind && r.applicability.state === key.state && r.applicability.viewport === key.viewport)?.verifier.rule_sha256;
  // ADR-0092:D31 — the question key is the packet's own question parts, for the class the packet is judged at.
  const keysFor = (key: CoverageKey, screenshot_sha256: string, question_sha256: string): ReuseKeys => {
    const rule_sha256 = ruleSha256For(key);
    return { screenshot_sha256, asset_identity: live.served.asset_identity, fixture_sha256, contract_version: live.inputs.contract_version, binding_version: live.inputs.binding_version, ...(rule_sha256 !== undefined ? { rule_sha256 } : {}), question_sha256 };
  };
  for (const key of reviewerKeys(obligations)) {
    const obligation = obligations.find((o) => o.source_obligation_id === key.obligation_id)!;
    const route = evidenceRoutes.find((item) => item.obligation_id === key.obligation_id);
    if (route !== undefined && !live.fixtures.some((fixture) => fixture.id === route.fixture_id)) {
      return err(reviewError(ReviewErrorKind.UndecodableInput, `${key.obligation_id}: review evidence route names fixture ${route.fixture_id}, which is absent from the live run`));
    }
    const atClass = (c: (typeof live.captures)[number]): boolean => key.viewport === ViewportClass.Any || viewportClassOf(c.viewport.w) === key.viewport;
    // The source word wins when the run captured it directly — a leaf whose binding names the source
    // word on its own fixture (`stepped`, `frame-0`, `rendered` on the temporal shape variant) is judged
    // on that capture; the register's mapping serves only a word the run did not capture (`rendered`
    // → `default` for a binding with no `rendered` state). A declared review evidence route names its
    // binding states outright and is not re-derived.
    // ADR-0094:D101 — a word the run recorded state-unreachable is the binding's own state: it stays direct, so a key
    // with no confirmed capture of it reads `unverified` instead of borrowing the mapped state's pixels.
    const directOrMapped = (state: string): string => (unreachable.has(state) || live.captures.some((c) => c.state_id === state && atClass(c)) ? state : bindingStateOf(stateMapping, state));
    const evidenceStates = route?.binding_states ?? statesOf(obligation.applicability.state).map(directOrMapped);
    const groups = evidenceStates.map(state => live.captures.filter(c => c.state_id === state && atClass(c)));
    const usable = (c: CaptureRecord) => evidenceProblem(c) === undefined;
    const captures = key.viewport === ViewportClass.Any && groups.length > 1
      ? commonCaptures(groups, usable)
      // Keep a rejected candidate for diagnostics if none qualifies.
      : groups.map(group => group.find(usable) ?? group[0]);
    if (captures === undefined) {
      const question = questionSha256Of(packetQuestionOf(obligation, obligation.applicability.state, key.viewport));
      uncaptured.push({ key, keys: keysFor(key, NO_SCREENSHOT, question), reason: `glue-reason: ${GlueReason.EvidenceMissing} — ${evidenceStates.join(",")} lack verified captures at a common viewport and text size` });
      continue;
    }
    const capture = route === undefined ? captures[statesOf(obligation.applicability.state).indexOf(key.state)] : captures[0];
    // ADR-0092:D31 — the question this key's packet asks, at the class it is judged at (an `any` row at its capture's).
    const question_sha256 = questionSha256Of(packetQuestionOf(obligation, obligation.applicability.state, key.viewport === ViewportClass.Any && capture !== undefined ? viewportClassOf(capture.viewport.w) : key.viewport));
    if (capture === undefined) {
      const bindingState = directOrMapped(key.state);
      uncaptured.push({ key, keys: keysFor(key, NO_SCREENSHOT, question_sha256), reason: `glue-reason: ${GlueReason.EvidenceMissing} — the live run captured no ${bindingState} @ ${key.viewport}${bindingState === key.state ? "" : ` (source state ${key.state})`}` });
      continue;
    }
    if (captures.some((item) => item === undefined)) {
      const missing = evidenceStates.filter((_, index) => captures[index] === undefined).join(",");
      uncaptured.push({ key, keys: keysFor(key, capture.screenshot_sha256, question_sha256), reason: `glue-reason: ${GlueReason.EvidenceMissing} — compound-state review lacks ${missing} @ ${key.viewport}` });
      continue;
    }
    const primaries = captures as typeof live.captures;
    // SIS-1816 — every other capture of an evidence state the row also rests on (another listed width or text size of
    // its class) rides in the packet beside its primary and is exposed, so the reviewer sees it. A run with one width per class at 16 has none: the packet is the one it always was.
    const sized = (c: (typeof live.captures)[number]) => ({ cls: viewportClassOf(c.viewport.w), text_size_px: c.text_size_px ?? DEFAULT_TEXT_SIZE_PX });
    const siblings = evidenceStates.flatMap((bindingState, index) => live.captures.filter((c) => c !== primaries[index] && c.state_id === bindingState && alsoRestsOn(key.viewport, sized(primaries[index]!), sized(c))));
    // Compare the actual binding states, never a mapped substitute. Every rendered
    // answer needs both layouts. Keep the local primary first, including when a
    // comparison repeats it or one of its other widths or text sizes.
    const comparisons = key.kind === VerifierKind.Rendered ? route?.compare_across_layouts : undefined;
    const localCaptures = [...primaries, ...siblings];
    const completeCaptures = comparisons ? [...new Set(localCaptures)] : localCaptures;
    const missing: string[] = [];
    for (const state of new Set(comparisons)) {
      for (const layout of [ViewportClass.Mobile, ViewportClass.Desktop]) {
        const matches = live.captures.filter(c => c.state_id === state && viewportClassOf(c.viewport.w) === layout);
        if (!matches.length) missing.push(`${state} @ ${layout}`);
        for (const item of matches) {
          if (item.confirmed !== true) missing.push(`${item.screenshot} lacks confirmation of ${state}`);
          if (!completeCaptures.includes(item)) completeCaptures.push(item);
        }
      }
    }
    if (missing.length) {
      uncaptured.push({ key, keys: keysFor(key, NO_SCREENSHOT, question_sha256), reason: `glue-reason: ${GlueReason.EvidenceMissing} — missing confirmed comparisons: ${missing.join(", ")}` });
      continue;
    }
    const conflict = comparisons ? comparisonConflict(runDir, live.captures, new Set([...evidenceStates, ...comparisons])) : undefined;
    const problem = conflict ?? completeCaptures.map(evidenceProblem).find(issue => issue !== undefined);
    if (problem !== undefined) {
      uncaptured.push({ key, keys: keysFor(key, NO_SCREENSHOT, question_sha256), reason: `glue-reason: ${GlueReason.EvidenceUnbound} — ${problem}` });
      continue;
    }
    // Derive the prompt, the exposure record and the row from the same verified images.
    // For a compound question every answer rests on both sides, even on a per-state row.
    const judged_captures = completeCaptures.map(({ state_id, viewport, capture_viewport, text_size_px, screenshot, screenshot_sha256 }) => ({
      state_id, viewport, ...(capture_viewport && { capture_viewport }),
      text_size_px: text_size_px ?? DEFAULT_TEXT_SIZE_PX, screenshot_sha256,
      ref: relOrAbs(crps, path.join(runDir, screenshot)),
    }));
    const keys = { ...keysFor(key, capture.screenshot_sha256, question_sha256), judged_captures };
    ready.push({ key, keys, capture, obligation, fixture: { id: route?.fixture_id ?? live.fixtures[0]?.id ?? "none", hash: fixture_sha256 } });
  }
  return ok({ ready, uncaptured, evidenceProblem });
}

function prepare(flags: Readonly<Record<string, string>>): Result<string, ReviewError> {
  const crps = path.resolve(flags["crps"]!);
  const runPath = path.resolve(flags["run"]!);
  const obligationsPath = path.resolve(flags["obligations"]!);
  const referencePath = path.resolve(flags["approved-reference"]!);
  const packetsOut = path.resolve(flags["packets-out"]!);
  const reviewId = flags["review-id"]!;
  const p = reviewPaths(crps, reviewId);
  if (existsSync(p.session)) return err(reviewError(ReviewErrorKind.Refused, `review session ${reviewId} already exists at ${p.session}; a session is never rewritten — choose a new --review-id`));

  const runRaw = readJson(runPath);
  if (!runRaw.ok) return runRaw;
  const summary = decodeRunSummary(runRaw.value);
  if (!summary.ok) return err(reviewError(ReviewErrorKind.UndecodableInput, `${runPath}: ${summary.error.path} ${summary.error.message}`));
  const oblRaw = readJson(obligationsPath);
  if (!oblRaw.ok) return oblRaw;
  const list = decodeObligationList(oblRaw.value);
  if (!list.ok) return err(reviewError(ReviewErrorKind.UndecodableInput, `${obligationsPath}: ${list.error.path} ${list.error.message}`));
  if (!existsSync(referencePath)) return err(reviewError(ReviewErrorKind.UndecodableInput, `approved reference ${referencePath} does not exist (never fabricated)`));
  const reference = { path_or_doc: relOrAbs(crps, referencePath), content_hash: sha256Bytes(readFileSync(referencePath)) };
  let rubrics: Record<string, string> = {};
  if (flags["rubrics"] !== undefined) {
    const r = readJson(path.resolve(flags["rubrics"]));
    if (!r.ok) return r;
    rubrics = r.value as Record<string, string>;
  }
  const live = summary.value;
  const runDir = path.dirname(runPath);
  const selected = selectReviewEvidence(list.value, live, runDir, crps);
  if (!selected.ok) return selected;
  const exposure: ExposedMaterial[] = [{ class: ExposureClass.ApprovedReference, ref: reference.path_or_doc, sha256: reference.content_hash }];
  for (const r of (flags["reference-renders"] ?? "").split(",").map((x) => x.trim()).filter((x) => x.length > 0)) {
    const abs = path.resolve(r);
    if (!existsSync(abs)) return err(reviewError(ReviewErrorKind.UndecodableInput, `reference render ${abs} does not exist`));
    exposure.push({ class: ExposureClass.ApprovedReference, ref: relOrAbs(crps, abs), sha256: sha256Bytes(readFileSync(abs)) });
  }
  // NOTE `--changed-only --prior-session <id>` is the ONE repair re-judge of ADR-0092 D9 (SIS-1389): after
  // the final session's fixes, only the rows whose capture the fixes changed are packetized again. A row
  // whose live capture and question still match the prior sealed row by its reuse keys is skipped here and
  // its judgment stands in that session — a `fail` included: identical pixels re-judged is the loop
  // this flag exists to end, and the unchanged fail stays open in the prior session. Only
  // `unverified` rows are re-tried (their capture may exist now). A row the prior session never judged is
  // packetized (it is new to this leaf, not unchanged). The prior session must be SEALED.
  // NOTE `--prior-session` takes a comma-separated CHAIN of sealed sessions (SIS-1397): a repair re-judge
  // session stores only the rows it re-judged, not the rows it reused from the final session, so a later
  // `--changed-only` against the re-judge alone sees every reused key as "never judged" and packetizes it
  // (SIS-1323: 27 packets enumerated for a zero-change bookkeeping session). Pooling the chain's rows lets
  // a key reuse from whichever sealed session last judged it.
  const changedOnly = flags["changed-only"] !== undefined;
  const priorRows: JudgmentRow[] = [];
  if (changedOnly) {
    const priorIds = (flags["prior-session"] ?? "").split(",").map((x) => x.trim()).filter((x) => x.length > 0);
    if (priorIds.length === 0) return err(reviewError(ReviewErrorKind.Usage, "--changed-only needs --prior-session <sealed session id>[,<older sealed session id>…]"));
    for (const priorId of priorIds) {
      const prior = loadSession(crps, priorId);
      if (!prior.ok) return prior;
      if (prior.value.seal === null) return err(reviewError(ReviewErrorKind.Refused, `--prior-session ${priorId} is not sealed; only a sealed judgment can be reused`));
      const decoded = decodeJudgmentSession(prior.value);
      if (!decoded.ok) return err(reviewError(ReviewErrorKind.Refused, `--prior-session ${priorId}: ${decoded.error.path} ${decoded.error.message}`));
      if (prior.value.seal.rows_sha256 !== sealRows(prior.value.rows)) return err(reviewError(ReviewErrorKind.Refused, `--prior-session ${priorId}: rows do not match their seal`));
      priorRows.push(...decoded.value.rows);
    }
  }
  const priorCurrent = (key: CoverageKey, keys: ReuseKeys): boolean =>
    priorRows.some((r) => r.obligation_id === key.obligation_id && r.kind === key.kind && r.state === key.state && r.viewport === key.viewport && r.verdict !== "unverified" && isCurrent(r, keys));
  mkdirSync(packetsOut, { recursive: true });
  const packets: PacketWork[] = [];
  const { uncaptured } = selected.value;
  let reusedFromPrior = 0;
  for (const { key, keys, capture, obligation, fixture } of selected.value.ready) {
    const { judged_captures } = keys;
    if (changedOnly && priorCurrent(key, keys)) {
      reusedFromPrior += 1;
      continue;
    }
    const cls = key.viewport === ViewportClass.Any ? viewportClassOf(capture.viewport.w) : key.viewport;
    const evidence = judged_captures.map(({ ref }) => ({ artifact_path: ref, manifest_ref: live.served.asset_identity.js || live.head.commit }));
    const input = packetInputFor({ obligation, kind: key.kind, reference, evidence, fixture, state: obligation.applicability.state, viewport: { w: capture.viewport.w, h: capture.viewport.h, class: cls } });
    if (!input.ok) {
      const { judged_captures: _captures, ...withoutImages } = keys;
      uncaptured.push({ key, keys: withoutImages, reason: `glue-reason: ${input.error}` });
      continue;
    }
    const packet = buildPacket(input.value);
    if (!packet.ok) return err(reviewError(ReviewErrorKind.UndecodableInput, `${key.obligation_id}: ${packet.error.message}`));
    const prompt = sealedPrompt(packet.value, rubrics[key.obligation_id] ?? null);
    const promptPath = path.join(packetsOut, `${packet.value.packet_id}.prompt.md`);
    writeFileSync(promptPath, prompt);
    const promptSha = sha256Bytes(prompt);
    exposure.push({ class: ExposureClass.Packet, ref: relOrAbs(crps, promptPath), sha256: promptSha });
    for (const { ref, screenshot_sha256 } of judged_captures) exposure.push({ class: ExposureClass.RenderedEvidence, ref, sha256: screenshot_sha256 });
    packets.push({ packet_id: packet.value.packet_id, packet_version: packet.value.packet_version, key, prompt_path: promptPath, prompt_sha256: promptSha, keys, dispatch: null });
  }
  const session: WorkingSession = {
    session_id: reviewId,
    opened_at: nowIso(),
    seal: null,
    judged_by: flags["judged-by"] ?? "pending",
    independence: Independence.NotEstablished,
    pass_1: { opened_at: nowIso(), exposed_material: exposure, ledger_ref: relOrAbs(crps, runPath), ledger_sha256: sha256Bytes(readFileSync(runPath)), recorded_at: null },
    pass_2: null,
    rows: [],
    work: { run_ref: runPath, run_sha256: sha256Bytes(readFileSync(runPath)), packets_out: packetsOut, packets, uncaptured, rows_sha256_at_pass1: null, dispositions: null },
  };
  writeJsonAtomic(p.session, session);
  return ok(`prepared ${packets.length} packet(s) under ${packetsOut}; ${uncaptured.length} reviewer key(s) without a capture${changedOnly ? `; ${reusedFromPrior} row(s) reused from ${flags["prior-session"]} (unchanged capture)` : ""}; session ${p.session}`);
}

function ingest(flags: Readonly<Record<string, string>>): Result<string, ReviewError> {
  const crps = path.resolve(flags["crps"]!);
  const loaded = loadSession(crps, flags["review-id"]!);
  if (!loaded.ok) return loaded;
  const session = loaded.value;
  const work = requireWork(session);
  if (!work.ok) return work;
  if (session.pass_1.recorded_at !== null) return err(reviewError(ReviewErrorKind.Refused, `pass 1 of ${session.session_id} is closed; no further dispatch can be ingested`));
  // One packet can serve several reviewer keys (C8's `rendered` and `perceptual` rows are built from
  // the same obligation, state and capture, so `buildPacket` gives them one id): the single dispatch
  // is the answer for every key that packet carries, never a per-key re-dispatch (SIS-1384 trial).
  const entries = work.value.packets.filter((x) => x.packet_id === flags["packet"]);
  const packet = entries[0];
  if (packet === undefined) return err(reviewError(ReviewErrorKind.Refused, `packet ${flags["packet"]} is not part of session ${session.session_id}`));
  if (entries.some((x) => x.dispatch !== null)) return err(reviewError(ReviewErrorKind.Refused, `packet ${packet.packet_id} already has an answer; a dispatch is recorded once`));
  const responsePath = path.resolve(flags["response"]!);
  if (!existsSync(responsePath)) return err(reviewError(ReviewErrorKind.UndecodableInput, `response ${responsePath} does not exist`));
  const responseBytes = readFileSync(responsePath);
  const identity = readJson(path.resolve(flags["reviewer-identity"]!));
  if (!identity.ok) return identity;
  const verdict = parseVerdict(responseBytes.toString("utf8"), { packet_id: packet.packet_id, packet_version: packet.packet_version });
  if (!verdict.ok) return err(reviewError(ReviewErrorKind.Refused, `response for ${packet.packet_id}: ${verdict.error} — the answer is not bound to the packet or its verdict is invalid`));
  const limitations = [...DEFAULT_BLINDING_LIMITATIONS, ...(flags["limitation"] !== undefined ? [flags["limitation"]] : [])];
  const dispatch = {
    reviewer_identity: identity.value,
    dispatched_at: flags["dispatched-at"]!,
    received_at: flags["received-at"]!,
    tool_uses: flags["tool-uses"] !== undefined ? Number(flags["tool-uses"]) : null,
    response_sha256: sha256Bytes(responseBytes),
    verdict: verdict.value.verdict,
    rationale: verdict.value.rationale,
    answered_at: verdict.value.answered_at,
    blinding_limitations: limitations,
  };
  for (const entry of entries) entry.dispatch = dispatch;
  const judgedBy = (identity.value as { id?: unknown }).id;
  const withJudge: WorkingSession = { ...session, judged_by: typeof judgedBy === "string" && judgedBy.length > 0 ? judgedBy : session.judged_by, work: work.value };
  writeJsonAtomic(reviewPaths(crps, session.session_id).session, withJudge);
  return ok(`ingested ${packet.packet_id}: ${verdict.value.verdict}`);
}

function closePass1(flags: Readonly<Record<string, string>>): Result<string, ReviewError> {
  const crps = path.resolve(flags["crps"]!);
  const loaded = loadSession(crps, flags["review-id"]!);
  if (!loaded.ok) return loaded;
  const session = loaded.value;
  const work = requireWork(session);
  if (!work.ok) return work;
  if (session.pass_1.recorded_at !== null) return err(reviewError(ReviewErrorKind.Refused, `pass 1 of ${session.session_id} is already closed`));
  const unanswered = work.value.packets.filter((p) => p.dispatch === null);
  if (unanswered.length > 0) return err(reviewError(ReviewErrorKind.Refused, `pass 1 cannot close: ${unanswered.length} packet(s) have no answer (${unanswered.map((p) => p.packet_id).join(", ")})`));
  const rows = rowsFromWork(work.value);
  const rowsSha = sealRows(rows);
  const closed: WorkingSession = { ...session, rows, pass_1: { ...session.pass_1, recorded_at: nowIso() }, work: { ...work.value, rows_sha256_at_pass1: rowsSha } };
  writeJsonAtomic(reviewPaths(crps, session.session_id).session, closed);
  return ok(`pass 1 closed with ${rows.length} row(s)`);
}

function rowsIntact(session: WorkingSession, work: Work): Result<void, ReviewError> {
  if (work.rows_sha256_at_pass1 === null) return err(reviewError(ReviewErrorKind.Refused, `pass 1 of ${session.session_id} is not closed`));
  if (sealRows(session.rows) !== work.rows_sha256_at_pass1) return err(reviewError(ReviewErrorKind.Refused, `the rows of ${session.session_id} changed after pass 1 closed; a judged row is never edited (I5)`));
  return ok(undefined);
}

// NOTE ADR-0092:PA-7 D28 (SIS-1828): independence compares pass 2's open instant with pass 1's millisecond close. A
// caller's whole-seconds stamp drops the part of the second in which pass 1 closed, so a pass 2 opened just after it read
// `not-established`. The tool stamps the instant itself when no time is given, and a given time must carry milliseconds
// in UTC, so the comparison never runs on a lossy value. The check runs before the session is read or written.
const OPENED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,}Z$/;

function openedAtOf(given: string | undefined): Result<string, ReviewError> {
  if (given === undefined) return ok(nowIso());
  if (!OPENED_AT.test(given) || Number.isNaN(Date.parse(given))) return err(reviewError(ReviewErrorKind.UndecodableInput, `--opened-at must be a UTC instant in the form YYYY-MM-DDTHH:MM:SS.sssZ, got "${given}"`));
  return ok(given);
}

function pass2(flags: Readonly<Record<string, string>>): Result<string, ReviewError> {
  const openedAt = openedAtOf(flags["opened-at"]);
  if (!openedAt.ok) return openedAt;
  const crps = path.resolve(flags["crps"]!);
  const loaded = loadSession(crps, flags["review-id"]!);
  if (!loaded.ok) return loaded;
  const session = loaded.value;
  const work = requireWork(session);
  if (!work.ok) return work;
  const intact = rowsIntact(session, work.value);
  if (!intact.ok) return intact;
  if (session.pass_2 !== null) return err(reviewError(ReviewErrorKind.Refused, `pass 2 of ${session.session_id} is already open`));
  const material: ExposedMaterial[] = [];
  for (const [cls, flag] of [[ExposureClass.Complaints, "complaints"], [ExposureClass.PriorFindings, "prior-findings"], [ExposureClass.RepairSummaries, "repairs"]] as const) {
    const f = flags[flag];
    if (f === undefined) continue;
    const abs = path.resolve(f);
    if (!existsSync(abs)) return err(reviewError(ReviewErrorKind.UndecodableInput, `${flag} ${abs} does not exist`));
    material.push({ class: cls, ref: relOrAbs(crps, abs), sha256: sha256Bytes(readFileSync(abs)) });
  }
  const pass_2 = { opened_at: openedAt.value, exposed_material: material };
  // Independence is DERIVED from the recorded instants, never asserted: an early --opened-at is
  // recorded as not-established, not refused (R12 kept as procedure).
  const independence = deriveIndependence(session.pass_1, pass_2);
  const opened: WorkingSession = { ...session, pass_2, independence, work: work.value };
  writeJsonAtomic(reviewPaths(crps, session.session_id).session, opened);
  return ok(`pass 2 opened (${independence})`);
}

function pass2Record(flags: Readonly<Record<string, string>>): Result<string, ReviewError> {
  const crps = path.resolve(flags["crps"]!);
  const loaded = loadSession(crps, flags["review-id"]!);
  if (!loaded.ok) return loaded;
  const session = loaded.value;
  const work = requireWork(session);
  if (!work.ok) return work;
  const intact = rowsIntact(session, work.value);
  if (!intact.ok) return intact;
  if (session.pass_2 === null) return err(reviewError(ReviewErrorKind.Refused, `pass 2 of ${session.session_id} is not open`));
  if (work.value.dispositions !== null) return err(reviewError(ReviewErrorKind.Refused, `pass 2 of ${session.session_id} is already recorded`));
  const raw = readJson(path.resolve(flags["dispositions"]!));
  if (!raw.ok) return raw;
  // The file is decoded in exactly the shape `record` seals, so whatever is stored here seals and decodes: a field
  // the sealed session does not carry (a disposition's `note`, a gap's `cited_rows`) is refused here, by its path,
  // instead of at the seal (SIS-1384 trial: `{ id, text, cited_rows }` sealed cleanly; PR #1096: a `note`
  // was stored and the seal then refused with no field named). The checks after it are the ones a shape cannot state.
  const decoded = decodeDispositions(raw.value);
  if (!decoded.ok) return err(reviewError(ReviewErrorKind.UndecodableInput, `dispositions${decoded.error.path === "" ? "" : `.${decoded.error.path}`}: ${decoded.error.message} (shape: { contract_gaps: [{ surface, state, viewport, missing_promise, rationale?, disposition|null }], complaint_dispositions: [{ complaint_ref, disposition, justifying_rows }] })`));
  const d = decoded.value;
  for (const c of d.complaint_dispositions) {
    if (c.complaint_ref.trim() === "") return err(reviewError(ReviewErrorKind.UndecodableInput, "a disposition needs a complaint_ref"));
    if (c.disposition === ComplaintDisposition.ClosedByCurrentEvidence && c.justifying_rows.length === 0) return err(reviewError(ReviewErrorKind.UndecodableInput, `${c.complaint_ref}: closed-by-current-evidence must cite at least one row`));
  }
  for (const [i, gap] of d.contract_gaps.entries()) {
    for (const field of ["surface", "state", "viewport", "missing_promise"] as const) {
      if (gap[field].trim() === "") return err(reviewError(ReviewErrorKind.UndecodableInput, `contract_gaps[${i}]: needs a non-empty "${field}" (shape: surface, state, viewport, missing_promise, rationale?, disposition|null)`));
    }
  }
  const recorded: WorkingSession = { ...session, work: { ...work.value, dispositions: d } };
  writeJsonAtomic(reviewPaths(crps, session.session_id).session, recorded);
  return ok(`pass 2 recorded: ${d.complaint_dispositions.length} disposition(s), ${d.contract_gaps.length} gap(s)`);
}

/**
 * Copy a judged screenshot beside the session, quantized when ImageMagick is available (the repository's
 * 100 KB screenshot hook), byte-copied otherwise. The copy is named by the capture's sha256 — the key
 * every sealed row cites — so a reader resolves a row to its image by hash, and one image judged under
 * several state names is kept ONCE. A state register routinely resolves several states to byte-identical
 * frames (SIS-1318: 20 judged captures, 13 distinct images); copying each under its state's basename
 * inflated the committed evidence past the ADR-0092 D6 file budget with bytes that were already there.
 */
function placeScreenshot(source: Buffer, sha256: string, reviewDir: string): void {
  const target = path.join(reviewDir, `${sha256}.png`);
  if (existsSync(target)) return;
  // ImageMagick is an optional system tool. Node callers rely on spawn's PATH lookup.
  const magick = typeof globalThis.Bun?.which === "function" ? Bun.which("magick") : "magick";
  if (magick) {
    const quantized = spawnSync(magick, ["png:-", "-colors", "32", "-strip", "-define", "png:compression-level=9", target], { input: source, stdio: ["pipe", "ignore", "ignore"] });
    if (quantized.status === 0 && existsSync(target)) return;
  }
  writeFileSync(target, source);
}

/** SIS-1406: the return-after-a-while entry point — prints the state and the next-legal-command trailer, mutating nothing. */
function status(flags: Readonly<Record<string, string>>): Result<string, ReviewError> {
  const crps = path.resolve(flags["crps"]!);
  const loaded = loadSession(crps, flags["review-id"]!);
  if (!loaded.ok) return loaded;
  return ok(`session ${loaded.value.session_id}: ${stateLabel(loaded.value)}`);
}

/** Match the pass 1 exposures to the closed rows before reading files. A repeated path
 * can serve many rows, and distinct paths with identical bytes must each be verified. */
function exposedScreenshots(session: JudgmentSession): Result<Map<string, { sha256: string; uses: number }>, ReviewError> {
  const mismatch = reviewError(ReviewErrorKind.Refused, "the judged screenshots do not match the pass 1 evidence");
  const files = new Map<string, { sha256: string; uses: number }>();
  for (const row of session.rows) {
    if (row.judged_captures === undefined && row.verdict === "unverified") continue;
    if (!row.judged_captures?.some(c => c.screenshot_sha256 === row.screenshot_sha256)) return err(mismatch);
    for (const { ref, screenshot_sha256 } of row.judged_captures) {
      const file = files.get(ref) ?? { sha256: screenshot_sha256, uses: 0 };
      if (file.sha256 !== screenshot_sha256) return err(mismatch);
      file.uses++;
      files.set(ref, file);
    }
  }
  for (const item of session.pass_1.exposed_material) {
    if (item.class !== ExposureClass.RenderedEvidence) continue;
    const file = files.get(item.ref);
    if (!file || file.sha256 !== item.sha256) return err(mismatch);
    file.uses--;
  }
  return [...files.values()].some(file => file.uses !== 0) ? err(mismatch) : ok(files);
}

function judgedScreenshots(session: JudgmentSession, crps: string): Result<Map<string, Buffer>, ReviewError> {
  const files = exposedScreenshots(session);
  if (!files.ok) return files;
  const judged = new Map<string, Buffer>();
  for (const [ref, file] of files.value) {
    const shot = verifiedScreenshot(path.resolve(crps, ref), file.sha256);
    if (!shot.ok) return err(reviewError(ReviewErrorKind.Refused, shot.error));
    judged.set(file.sha256, shot.value);
  }
  return ok(judged);
}

function record(flags: Readonly<Record<string, string>>): Result<string, ReviewError> {
  const crps = path.resolve(flags["crps"]!);
  const loaded = loadSession(crps, flags["review-id"]!);
  if (!loaded.ok) return loaded;
  const session = loaded.value;
  const work = requireWork(session);
  if (!work.ok) return work;
  const intact = rowsIntact(session, work.value);
  if (!intact.ok) return intact;
  if (session.pass_2 === null || work.value.dispositions === null) return err(reviewError(ReviewErrorKind.Refused, `session ${session.session_id} cannot seal before pass 2 is opened and recorded`));
  const p = reviewPaths(crps, session.session_id);
  const { work: _work, ...record } = session;
  const d = work.value.dispositions as { contract_gaps?: JudgmentSession["contract_gaps"]; complaint_dispositions?: JudgmentSession["complaint_dispositions"] };
  const limitations = [...new Set(work.value.packets.flatMap((x) => x.dispatch?.blinding_limitations ?? []))];
  let shared: JudgmentSession["shared_visual_audit"];
  if (flags["shared-visual-audit"] !== undefined) {
    const raw = readJson(path.resolve(flags["shared-visual-audit"]));
    if (!raw.ok) return raw;
    shared = raw.value as JudgmentSession["shared_visual_audit"];
  }
  const sealed: JudgmentSession = {
    ...record,
    seal: { sealed_at: nowIso(), rows_sha256: sealRows(session.rows) },
    contract_gaps: d.contract_gaps ?? [],
    complaint_dispositions: d.complaint_dispositions ?? [],
    blinding_limitations: limitations,
    ...(shared !== undefined ? { shared_visual_audit: shared } : {}),
  };
  // Self-check before anything is written: the sealed file must decode under decodeJudgmentSession,
  // or the session is not a record (the run summary applies the same rule to itself).
  const decodable = decodeJudgmentSession(JSON.parse(JSON.stringify(sealed)));
  if (!decodable.ok) return err(reviewError(ReviewErrorKind.Refused, `session ${session.session_id} would not decode after sealing: ${decodable.error.path} ${decodable.error.message}`));
  mkdirSync(p.reviewDir, { recursive: true });
  // One file per distinct judged capture: a rest state that a later state holds unchanged (custody
  // `empty` at frame 0 IS `default`) is the same evidence under two names, and the evidence budget
  // bounds evidence, not names. Each hash in `judged_captures` names one placed file.
  // The run directory may have been reused between preparation and sealing.
  // Recheck every exposed file, including secondary widths, before writing any.
  const judged = judgedScreenshots(decodable.value, crps);
  if (!judged.ok) return judged;
  for (const [sha256, shot] of judged.value) placeScreenshot(shot, sha256, p.reviewDir);
  writeJsonAtomic(p.session, sealed);
  return ok(`sealed ${session.session_id}: ${sealed.rows.length} row(s), ${judged.value.size} distinct screenshot(s) beside it`);
}

/** Inspect existing files only. Sealed rows never replace the run's mechanical evidence. */
function evidence(flags: Readonly<Record<string, string>>): number {
  try {
    const run = path.resolve(flags["run"]!);
    // Only explicitly supplied reports can resolve a prior session's
    // complaint references. A recorded ledger path may since have been reused.
    const ledgers = new Map<string, RunSummary>();
    const load = (file: string) => {
      const bytes = readFileSync(file);
      const decoded = decodeRunSummary(JSON.parse(bytes.toString("utf8")));
      if (!decoded.ok) throw Error(decoded.error.message);
      ledgers.set(sha256Bytes(bytes), decoded.value);
      return decoded.value;
    };
    const summary = load(run);
    for (const file of flags["prior-run"]?.split(",") ?? []) load(file);
    const obligations = decodeObligationList(JSON.parse(readFileSync(flags["obligations"]!, "utf8")));
    if (!obligations.ok) throw Error(obligations.error.message);
    const selection = selectReviewEvidence(obligations.value, summary, path.dirname(run), process.cwd());
    if (!selection.ok) throw Error(selection.error.detail);
    const sessions: JudgmentSession[] = [];
    const reference = flags["approved-reference"];
    if ((flags["session"] === undefined) !== (reference === undefined)) throw Error("--session and --approved-reference go together");
    for (const file of flags["session"]?.split(",") ?? []) {
      const decoded = decodeJudgmentSession(JSON.parse(readFileSync(file, "utf8")));
      if (!decoded.ok) throw Error(decoded.error.message);
      const files = exposedScreenshots(decoded.value);
      if (!files.ok) throw Error(files.error.detail);
      sessions.push(decoded.value);
    }
    const approved = reference === undefined ? undefined : sha256Bytes(readFileSync(reference));
    const problems = summary.captures.flatMap(c => {
      const issue = c.confirmed ? selection.value.evidenceProblem(c) : `${c.screenshot} lacks explicit confirmation`;
      return issue ? [issue] : [];
    });
    const result = evidenceIndex(summary, obligations.value, { ...selection.value, problems, ledgers }, sessions, approved);
    process.stdout.write(JSON.stringify(result.index, null, 2) + "\n");
    return result.complete ? ExitCode.Ok : ExitCode.Incomplete;
  } catch (error) {
    process.stderr.write(String(error) + "\n");
    return ExitCode.Refused;
  }
}

export async function main(argv: readonly string[]): Promise<number> {
  const parsed = parseReviewArgv(argv);
  if (!parsed.ok) {
    process.stderr.write(`${parsed.error.kind}: ${parsed.error.detail}\n`);
    return ExitCode.Usage;
  }
  const { command, flags } = parsed.value;
  let result: Result<string, ReviewError>;
  switch (command) {
    case Command.Evidence:
      return evidence(flags);
    case Command.Prepare:
      result = prepare(flags);
      break;
    case Command.Ingest:
      result = ingest(flags);
      break;
    case Command.ClosePass1:
      result = closePass1(flags);
      break;
    case Command.Pass2:
      result = pass2(flags);
      break;
    case Command.Pass2Record:
      result = pass2Record(flags);
      break;
    case Command.Record:
      result = record(flags);
      break;
    case Command.Status:
      result = status(flags);
      break;
  }
  // SIS-1406 — every exit (success and state-machine refusal) carries the next-legal-command
  // trailer, computed fresh from the CURRENT session state so it can never go stale. Usage and
  // undecodable-input errors print no trailer: there is no state to project from, and the usage
  // message already names the missing flags.
  const trailer = (): string => {
    if (flags["crps"] === undefined || flags["review-id"] === undefined) return "";
    const loaded = loadSession(path.resolve(flags["crps"]), flags["review-id"]);
    return appendNextTrailer("", nextActions(loaded.ok ? loaded.value : null, { crps: path.resolve(flags["crps"]), reviewId: flags["review-id"] }));
  };
  if (!result.ok) {
    process.stderr.write(`${result.error.kind}: ${result.error.detail}\n`);
    if (result.error.kind === ReviewErrorKind.Refused) {
      const t = trailer();
      if (t !== "") process.stderr.write(`${t}\n`);
    }
    return result.error.kind === ReviewErrorKind.Usage ? ExitCode.Usage : ExitCode.Refused;
  }
  process.stdout.write(`${result.value}\n`);
  const t = trailer();
  if (t !== "") process.stdout.write(`${t}\n`);
  return ExitCode.Ok;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`review-packets crashed: ${String(e)}\n`);
      process.exit(ExitCode.Refused);
    },
  );
}
