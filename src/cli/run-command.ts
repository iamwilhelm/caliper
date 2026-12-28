import { literals } from "./capture";
import { inspectTree, observedInventory } from "./fixture-inventory";
import { movementProblem } from "../core/dvl/boundaries";
import { authorAdvice, mechanicalAdvice } from "./authoring";
import { focusScope } from "./focus";
import { readDvlFile } from "../../workflow/dvl-source";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { type Browser } from "playwright";
import { withinDeadline } from "../browser/deadline";
import { capabilityEnvelope } from "../browser/capability-envelope";
import { APPLICATION_POLICY_ID } from "../browser/application-readiness";
import { needsLocatorBudget, COLLECTOR_VERSION } from "../browser/snapshot";
import { DiagnosticSeverity, InstanceState, OutcomeClass, VerifierKind } from "../core/enums";
import { evaluate, RuleDisposition, routedApplicability, type CollectionFailure } from "../core/evaluate/evaluate";
import { canonicalJson, sha256Hex, ZERO_SHA256 } from "../core/identity";
import { prepareRun } from "../core/evaluate/prepare-run";
import { buildRunResult } from "../core/evaluate/run-result";
import { citationDiagnostics, specialize, type Program } from "../core/dvl/program";
import { outcomeMatrixView, type MatrixRun, type OutcomeMatrixView } from "../core/ledger/outcome-matrix";
import { buildPacket } from "../core/packet/packet-build";
import { dispatchPacket, perceptualUnverifiedRow, stubTransport } from "../core/packet/packet-transport";
import { err } from "../core/result";
import { type Binding, SetupStepKind } from "../core/schema/binding-schema";
import { type LedgerRow } from "../core/schema/ledger-row-schema";
import { decodeObligationList, type ObligationList } from "../core/schema/obligations-schema";
import { type RunInputs, type RunResult, type TriggerRecord } from "../core/schema/run-result-schema";
import { decodeRunSummary, type AssetIdentity, type CaptureRecord, type FailuresByRule, type RunSummary, type PageLoadTiming } from "../core/schema/run-summary-schema";
import { planCaptures, plannedClassesOf } from "../core/plan/capture-plan";
import { DEFAULT_TEXT_SIZE_PX, viewportName } from "../core/scope/scope";
import { type Environment, type InteractionReceipt, type Snapshot } from "../core/schema/snapshot-schema";
import { ENGINE_VERSION } from "../index";
import { closeVerifierBrowser, launchVerifierBrowser } from "./browser-launch";
import { fixtureIds, serveFixtures, type FixtureServer } from "../../fixtures/index";
import { gitHead, repoRoot } from "./dev-manifest";
import { loadHarness, type Harness } from "./harness";
import { CAPTURE_BUDGET_MS, PAGE_LOAD_BUDGET_MS } from "../../workflow/budgets";
import { availableParallelism } from "node:os";
import { missingTargets } from "../core/edits/mechanical";
import { mechanicalPlan } from "../core/edits/defect-plan";
import { EditCheckStatus, type EditCheck } from "../core/schema/edit-check-schema";
import { EditCheckVerdict, deferredMechanicalCheck, editCheckOf, editCheckVerdict, EditRunKind, invalidEditCheck, judgedOrBroken, notRunEditCheck, type EditRun } from "../core/edits/edit-check";
import { EditBodyKind, editSource, loadEdits, LoadedEditKind, type EditsFile, type LoadedEdit } from "./edits-load";
import { type Viewport, type Target, type MatrixPlan, matrixPlanOf, editPlanOf, type PageLoads, EditReachKind, type EditReach, targetOf, captureOrder, stateSnapshots } from "./matrix";
import { layoutJobs, fixtureJobs, drain, collectMatrixGroups, defaultEditWorkers, browserQueues } from "./browser-scheduler";
import { sha256File, ExitCode, slowPageLoad, type Budget, checkBudget, budgetMessage, writeSummary, producerUnavailableInstances, perceptualEvidence, summaryCosts, failuresByRule } from "./run-report";
import { type EditSession, placeholderEnvironment, type FixtureRecord, fetchFixtureManifest, pageCollector } from "./collect-page";

// NOTE ADR-0092 D1/D2 / spec-0423 R1–R6 / KTD4 — the producer command the CLI invokes. One `run` is a
// TEST RUN, not an archive entry: decode + validate everything → (blocked? write the blocking summary,
// exit 2) → launch one Chromium and schedule independent fixture pages or ordered viewport lanes.
// In an ordered lane there is one load per distinct document, viewport changes without reload and action-reachable states
// reached from the state the page holds and only THEN confirmed — the SIS-1381 61 s defect was the
// reverse order) → evaluate every rule against the capture of its own (state, class) → write ONE
// summary (`design-verify.json`) beside the screenshots and nothing else. A browser that cannot
// launch or a page that cannot be reached is a ROW per obligation × kind (`unverified:
// producer-unavailable`) plus exit 3 — never a crash without rows. Exit 0 = every row passed; 1 =
// rows exist but some are fail/unverified; 6 = a capture or the run exceeded its budget (a slow run
// is a failed run, never a slow success — C7/C8).
//
// The matrix loop (`runMatrix`) is pure orchestration over a `MatrixDriver`, so its ORDER — the
// thing the defect was about — is testable with a recording double and no browser.

export type RunOptions = {
  readonly contract: string;
  readonly profile: string | undefined;
  readonly obligations: string;
  /** Exactly one page source: an explicit page, the engine's calibration fixture server, or a fixture-mount host (KTD13). */
  readonly url?: string;
  readonly fixture?: string;
  readonly base_url?: string;
  /** Fixture-mount document override (SIS-1324): with `--base-url`, every state's navigate step becomes a label and the run loads THIS fixture's mount page — full manifest identity, no calibration server. Mutually exclusive with `--url`/`--fixture`. */
  readonly document?: string;
  readonly viewports: readonly Viewport[];
  readonly states: readonly string[];
  readonly out: string;
  readonly harness?: string;
  readonly approved_reference?: string;
  /** The served bundle's content identity, supplied by the `design:verify` wrapper (KTD14); absent → the engine's dev identity. */
  readonly served_identity?: AssetIdentity;
  readonly page_load_budget_ms?: number;
  readonly capture_budget_ms: number | null;
  readonly run_budget_ms: number | null;
  readonly workers?: 1 | 2;
  readonly edit_workers?: number;
  readonly preview?: { readonly focused?: false; readonly rule_id?: string } | { readonly focused: true; readonly rule_id: string };
  /** SIS-1820 / ADR-0094:D103 — the edits file; absent, the run has no edit check and is exactly today's (ADR-0094:D27). */
  readonly edits?: string;
  readonly mechanical?: boolean;
  readonly tree?: string;
  readonly inventory?: boolean;
  readonly timeout_ms: number;
  readonly cwd: string;
  readonly command_line: string;
  /**
   * A browser the caller owns, handed over when the run reaches its browser phase: the run opens its contexts on it and
   * never closes it. Absent (the binary), the run launches its own and closes it. NOTE the CLI tests pass one per test
   * file (src/cli/test-cli.ts), so a case costs contexts, not a Chromium launch; it is a provider, not a Browser, so a
   * run that ends before the browser phase (usage, blocked) launches nothing.
   */
  readonly browser?: () => Promise<Browser>;
};

export type RunOutcome = { readonly suggestions?: readonly string[]; readonly preview?: unknown; readonly exit: ExitCode; readonly summary?: RunSummary; readonly message?: string };

// ---------------------------------------------------------------------------------------------
// The CLI run
// ---------------------------------------------------------------------------------------------

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return { __unreadable: String(e) };
  }
}

export function prepareFiles(o: Pick<RunOptions, "profile" | "contract" | "obligations">) {
  const inputs = { profile: o.profile === undefined ? literals : readJson(o.profile), obligations: readJson(o.obligations) };
  if (extname(o.contract) === ".json") return err({ code: "contract-unreadable", message: "expected a DVL source file" });
  try {
    return prepareRun({ ...inputs, ...readDvlFile(o.contract) });
  } catch (error) {
    return err({ code: "contract-unreadable", message: String(error) });
  }
}

/** The approved reference's identity: its content hash when it is a readable file (relative to cwd or the repo root); a doc reference we cannot read keeps the loud zero placeholder. */
function approvedReference(pathOrDoc: string, cwd: string): { path_or_doc: string; content_hash: string } {
  const root = repoRoot(cwd);
  const candidates = [resolve(cwd, pathOrDoc), ...(root.ok ? [resolve(root.value, pathOrDoc)] : [])];
  const found = candidates.find((p) => existsSync(p));
  return { path_or_doc: pathOrDoc, content_hash: found === undefined ? ZERO_SHA256 : sha256Hex(readFileSync(found, "utf8")) };
}

function nowIso(): string {
  return new Date().toISOString();
}

function newRunId(): string {
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const safeUrl = (raw: string): URL | undefined => {
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
};

// NOTE SIS-1816 KTD9 — the transition plan's base moved into the capture planner (core), which every run's plan now
// comes from; it is re-exported here, where its callers have always found it.
export { plannedTransitions } from "../core/plan/capture-plan";

/** A served application includes hydration in its recorded navigation time. */
export function schedulesHydration(o: Pick<RunOptions, "harness" | "base_url">, binding: Binding) {
  return !!(o.base_url || o.harness) && binding.states.some(s => s.readiness.policy_id === APPLICATION_POLICY_ID);
}

export async function runCommand(o: RunOptions, sharedFixtureHost?: () => FixtureServer): Promise<RunOutcome> {
  if (o.workers !== undefined && o.workers !== 1 && o.workers !== 2) return { exit: ExitCode.Usage, message: "workers must be 1 or 2" };
  if (o.edit_workers !== undefined && (!Number.isInteger(o.edit_workers) || o.edit_workers < 1 || o.edit_workers > 8)) return { exit: ExitCode.Usage, message: "edit-workers must be an integer from 1 to 8" };
  const loadLimit = o.page_load_budget_ms ?? PAGE_LOAD_BUDGET_MS;
  if (!Number.isSafeInteger(loadLimit) || loadLimit <= 0) return { exit: ExitCode.Usage, message: "page-load-budget-ms must be a positive integer" };
  const pageLoads: PageLoadTiming[] = [];
  const started_at = nowIso();
  const run_id = newRunId();
  const t0 = Date.now();
  const sources = [o.url, o.fixture, o.base_url].filter((s) => s !== undefined).length;
  if (sources !== 1) return { exit: ExitCode.Usage, message: "exactly one of --url, --fixture, or --base-url is required (they are mutually exclusive page sources)" };
  const byBinding = o.fixture === "@binding";
  if (o.fixture !== undefined && !byBinding && !fixtureIds.includes(o.fixture)) return { exit: ExitCode.Usage, message: `unknown fixture "${o.fixture}" (known: ${fixtureIds.join(", ")})` };
  if (o.document !== undefined && (o.url !== undefined || o.fixture !== undefined)) return { exit: ExitCode.Usage, message: "--document rides with --base-url only (it is mutually exclusive with --url and --fixture)" };
  if (o.document !== undefined && o.base_url === undefined) return { exit: ExitCode.Usage, message: "--document requires --base-url (the fixture-mount host serves the document)" };
  const prepared = prepareFiles(o);
  if (prepared.ok && (!o.states.length || !o.viewports.length)) {
    const matrix = prepared.value.program.matrix;
    if (!matrix) return { exit: ExitCode.Usage, message: "supply --state and --viewport or a DVL matrix" };
    o = { ...o, states: o.states.length ? o.states : matrix.states, viewports: o.viewports.length ? o.viewports : matrix.viewports };
  }

  if (o.preview && !o.preview.focused && (o.states.length !== 1 || o.viewports.length !== 1 || o.edits !== undefined)) {
    return { exit: ExitCode.Usage, message: "inspect requires one state, one viewport and no edits" };
  }
  // The head is the checkout the run was invoked from — identity by construction (C-legacy-2). A cwd
  // outside any repository (the pack runner's scratch dirs) records the loud zero head, marked dirty,
  // with a warning: the summary still decodes and still says what it observed.
  const git = gitHead(o.cwd);
  const build = git.ok ? git.value : { sha: "0".repeat(40), dirty: true };
  const head = { commit: build.sha, dirty: build.dirty };
  const runDiagnostics: { code: string; message: string }[] = git.ok ? [] : [{ code: "build-identity", message: `head unknown: ${git.error}` }];
  const served: RunSummary["served"] = { asset_identity: o.served_identity ?? { js: "", css: "", source_commit: head.commit, source_diff_sha256: sha256Hex("") } };
  const budget: Budget = { capture_ms: o.capture_budget_ms, run_ms: o.run_budget_ms };
  // Edit bodies and rules share the source file but do not change the DOM mapping.
  const bindingVersion = prepared.ok ? sha256Hex(canonicalJson(prepared.value.binding)) : "unreadable";
  const emptyMatrix: OutcomeMatrixView = { entries: [], healthy_not_passing: [], build_identities: [], fixture_hashes_by_class: { [OutcomeClass.Healthy]: [], [OutcomeClass.InducedFault]: [], [OutcomeClass.InvalidInput]: [] }, inconsistent: [] };

  /** Assemble + write the one summary; the budget verdict is folded in so a reader sees `budget.ok: false` on an exit-6 run. */
  const finalize = (result: RunResult, extra: { captures: CaptureRecord[]; page_loads: PageLoads; fixtures: RunSummary["fixtures"]; matrix: OutcomeMatrixView; collection_failures: readonly CollectionFailure[]; environment?: Environment; trigger_records?: TriggerRecord[]; interaction_receipts?: InteractionReceipt[]; failures_by_rule?: FailuresByRule; edit_check?: EditCheck; mechanical_check?: NonNullable<RunSummary["mechanical_check"]> }, budgetOk: boolean, contractVersion: string): RunSummary => {
    const wall_ms = Date.now() - t0;
    const slow = slowPageLoad(pageLoads, loadLimit);
    const summary: RunSummary = {
      head,
      inputs: { contract_version: contractVersion, binding_version: bindingVersion, profile_version: result.inputs.profile_version, obligation_list_ref: result.inputs.obligation_list_ref },
      served,
      fixtures: extra.fixtures,
      captures: extra.captures,
      rows: [...result.rows],
      matrix: extra.matrix,
      run_diagnostics: [...result.run_diagnostics, ...(slow ? [{ severity: DiagnosticSeverity.Blocking, code: "slow-page-load", message: slow }] : [])],
      reconciliation: result.reconciliation,
      costs: summaryCosts(o.out, extra.captures, wall_ms, extra.page_loads),
      page_load_timings: pageLoads,
      budget: { page_load_ms: loadLimit, capture_ms: budget.capture_ms, run_ms: budget.run_ms, ok: budgetOk && !slow },
      run_id,
      started_at,
      engine_version: ENGINE_VERSION,
      collector_version: COLLECTOR_VERSION,
      command_or_session: o.command_line,
      ...(extra.environment !== undefined ? { environment: extra.environment } : {}),
      capability_envelope: [...capabilityEnvelope.capabilities],
      ...(extra.trigger_records !== undefined ? { trigger_records: extra.trigger_records } : {}),
      ...(extra.interaction_receipts !== undefined ? { interaction_receipts: extra.interaction_receipts } : {}),
      collection_failures: extra.collection_failures.map((f) => ({ state_id: f.state_id, ...(f.text_size_px !== undefined ? { text_size_px: f.text_size_px } : {}), reason: f.reason, detail: f.detail })),
      ...(extra.failures_by_rule !== undefined && extra.failures_by_rule.length > 0 ? { failures_by_rule: extra.failures_by_rule } : {}),
      ...(extra.mechanical_check && { mechanical_check: extra.mechanical_check }),
      ...(extra.edit_check !== undefined ? { edit_check: extra.edit_check } : {}),
    };
    // Self-check: the summary must decode against its own schema — a run that writes what a reader
    // rejects is a producer defect, surfaced as a diagnostic rather than a silent bad file.
    const decoded = decodeRunSummary(JSON.parse(JSON.stringify(summary)));
    const checked: RunSummary = decoded.ok ? summary : { ...summary, run_diagnostics: [...summary.run_diagnostics, { severity: DiagnosticSeverity.Warning, code: "summary-schema", message: `${decoded.error.path}: ${decoded.error.message}` }] };
    const serialized = JSON.stringify(checked, null, 2).length + 1;
    const withBytes: RunSummary = { ...checked, costs: { ...checked.costs, bytes: checked.costs.bytes + serialized } };
    if (!o.preview) writeSummary(o.out, withBytes);
    return withBytes;
  };

  // NOTE SIS-1820 U6 / ADR-0094:D114 — an edits file beside a correct-page run that ends blocked or unavailable: no edit
  // can be judged against verdicts that do not exist, so the check is `not-run` with that run's reason, and the exit
  // stays the correct-page run's. The file's sha256 is of its bytes, empty when it cannot be read.
  const editsPath = o.edits === "@inline" ? o.contract : o.edits;
  const editsSha256 = (): string => {
    try {
      return editsPath === undefined ? "" : sha256File(editsPath);
    } catch {
      return "";
    }
  };
  const notRun = (reason: string): { edit_check?: EditCheck } => (editsPath === undefined ? {} : { edit_check: notRunEditCheck(editsPath, editsSha256(), reason) });

  const common = { run_id, started_at, engine_version: ENGINE_VERSION, collector_version: COLLECTOR_VERSION, command_or_session: o.command_line, capability_envelope: [...capabilityEnvelope.capabilities], costs: { wall_ms_by_phase: {}, captures: 0, browser_ms: 0, evaluations: 0 } };

  /** A blocked run writes its summary (zero rows, every obligation reported missing) and exits 2. */
  const blocked = (code: string, message: string, inputs: RunInputs, obligations: ObligationList, contractVersion: string): RunOutcome => {
    const result = buildRunResult({ ...common, kind: "blocked", inputs, obligations, diagnostic: { severity: DiagnosticSeverity.Blocking, code, message } });
    const summary = finalize(result, { captures: [], page_loads: { state_matrix: 0, transition_resets: 0, step_resets: 0 }, fixtures: [], matrix: emptyMatrix, collection_failures: [], ...notRun(`${code}: ${message}`) }, true, contractVersion);
    return { exit: ExitCode.Blocked, summary, message: `${code}: ${message}` };
  };

  if (!prepared.ok) {
    const probed = decodeObligationList(readJson(o.obligations));
    const obligations = probed.ok ? probed.value : { schema_version: "1" as const, ledger_ref: "unreadable", obligations: [] };
    return blocked(prepared.error.code, prepared.error.message, { contract_ids: [], profile_version: "", binding_ids: [], obligation_list_ref: obligations.ledger_ref, manifest_refs: [] }, obligations, "unreadable");
  }
  const { program: compiled, profile, binding, obligations } = prepared.value;
  const tree = o.preview && !o.preview.focused ? o.tree : undefined;
  const root = tree && binding.subjects.find(s => s.semantic_id === tree);
  if (tree && !root) return { exit: ExitCode.Usage, message: "DVL_TREE requires a bound semantic subject" };
  const source = editSource(o.edits, prepared.value.inlineEdits, o.preview && !o.preview.focused ? "inspect" : "run");
  if (!source.ok) return { exit: ExitCode.Usage, message: source.error };
  // A clean run can prove the rendered page, but cannot establish defect coverage.
  const skipped = o.preview === undefined && o.edits === undefined ? prepared.value.inlineEdits?.edits.length : undefined;
  const notice = skipped ? `Clean pages only. ${skipped} inline defect${skipped === 1 ? "" : "s"} skipped. Review the source before running with --edits @inline.` : undefined;
  if (notice) runDiagnostics.push({ code: "inline-defects-skipped", message: notice });
  if (byBinding) {
    for (const id of o.states) {
      const state = binding.states.find(s => s.state_id === id);
      const destinations = state?.setup.filter(step => step.kind === SetupStepKind.Navigate);
      if (destinations?.length !== 1) return { exit: ExitCode.Usage, message: `--fixture @binding: state "${id}" requires exactly one navigate step` };
      const fixtureId = destinations[0]!.fixture_id;
      if (!fixtureIds.includes(fixtureId)) return { exit: ExitCode.Usage, message: `--fixture @binding: state "${id}" names unknown fixture "${fixtureId}"` };
    }
  }
  const focus = o.preview?.rule_id;
  const selected = focus === undefined ? compiled : specialize(compiled, r => r.rule_id === focus);
  if (focus !== undefined && !selected.claims.length) {
    const matches = new Set(compiled.claims.map(c => c.rule_id).filter(id => id.startsWith(focus)));
    const hint = matches.size && matches.size <= 5 ? "Use an exact ID from " + [...matches].join(", ")
      : "Copy the exact ID from probe_claims in check output";
    return { exit: ExitCode.Usage, message: "unknown rule " + focus + ". " + hint + "." };
  }
  const scope = o.preview?.focused ? focusScope(selected, binding, compiled) : undefined;
  const program = scope?.program ?? selected;
  if (scope) {
    if ([...scope.entries].some(id => !o.states.includes(id)))
      return { exit: ExitCode.Usage, message: "focus requires all rule states: " + [...scope.entries].join(", ") };
    o = { ...o, states: o.states.filter(id => scope.entries.has(id)) };
  }
  if (o.preview && !binding.states.some((s) => s.state_id === o.states[0])) return { exit: ExitCode.Usage, message: "unknown state " + o.states[0] };
  const hasOutcomes = obligations.obligations.some((ob) => ob.outcome);
  const edits = new Map<string, Program>();
  const forClause = (clause:string) => {
    const previous = edits.get(clause);
    if (previous) return previous;
    const selected = specialize(program, r => r.source_obligation_id === clause);
    edits.set(clause,selected);
    return selected;
  };
  const inputsBase = { contract_ids: [{ contract_id: program.id, contract_version: program.version }], profile_version: profile.profile_version, binding_ids: [binding.binding_id], obligation_list_ref: obligations.ledger_ref };
  // A scoped ledger may omit unrelated clauses, but an explicit route
  // on a listed clause must not disappear behind a passing sibling.
  const inactive = o.mechanical ? citationDiagnostics(program, obligations)
    .filter(d => d.code === "contract-invalid:unrequested-verifier") : [];
  const routeProblem = inactive.map(d => d.message).join("\n");
  if (routeProblem && !source.value)
    return blocked(inactive[0]!.code, routeProblem, { ...inputsBase, manifest_refs: [] }, obligations, program.version);
  // SIS-1820 U5 / ADR-0094:D104 — the edits file is read once, before any browser work. A file-level problem is held
  // for the edit check (`invalid`); the correct-page run below goes ahead exactly as it would without the file.
  const editsLoaded = source.value === undefined ? undefined : loadEdits(source.value, { program: compiled, binding, obligations });

  // A partial preview cannot prove coverage from a malformed file. Full
  // verification still collects the clean page and reports invalid edits.
  if (scope && editsLoaded && !editsLoaded.ok) return { exit: ExitCode.Blocked, message: editsLoaded.error };

  // ---- browser phase --------------------------------------------------------------------
  let browser: Browser | undefined;
  let server: FixtureServer | undefined;
  const first = o.viewports[0]!;
  const cliDocument = byBinding ? undefined : o.fixture ?? o.document ?? (o.url === undefined ? undefined : (safeUrl(o.url)?.searchParams.get("case")?.trim() || "url"));
  const unavailable = (detail: string): RunOutcome => {
    const instances = producerUnavailableInstances(run_id, obligations, detail);
    // A single requested document can still be identified. A multi-document run has no primary manifest yet.
    const targets = new Set(o.states.map(state => targetOf({ binding }, state)?.fixture_id).filter(id => id !== undefined));
    const requested = cliDocument ?? (targets.size === 1 ? [...targets][0] : undefined);
    const result = buildRunResult({
      ...common, kind: "evaluated", inputs: { ...inputsBase, manifest_refs: [] },
      ...(requested ? { requested_fixture_id: requested } : {}),
      environment: placeholderEnvironment(first, o.timeout_ms), obligations, instances,
      diagnostics: [{ code: "producer-unavailable", message: detail }],
    });
    const summary = finalize(result, { captures: [], page_loads: { state_matrix: 0, transition_resets: 0, step_resets: 0 }, fixtures: [], matrix: emptyMatrix, collection_failures: [], ...notRun(`producer-unavailable: ${detail}`) }, true, program.version);
    return { exit: ExitCode.ProducerUnavailable, summary, message: detail };
  };

  try {
    try {
      browser = await (o.browser ?? launchVerifierBrowser)();
    } catch (e) {
      return unavailable(`Chromium could not launch: ${String(e).split("\n")[0]}`);
    }
    if (o.fixture !== undefined) server = (sharedFixtureHost ?? serveFixtures)();
    const urlFor = (target: Target): string => {
      if (o.url !== undefined) return o.url;
      if (o.fixture !== undefined) return server!.url(target.fixture_id);
      return `${o.base_url!.replace(/\/$/, "")}/design/fixture/${encodeURIComponent(target.fixture_id)}?storeId=fixture-${encodeURIComponent(target.fixture_id)}`;
    };
    let harness: Harness | undefined;
    if (o.harness !== undefined) {
      const loaded = await withinDeadline("harness loading", o.timeout_ms + 1000, () => loadHarness(o.harness!, o.cwd));
      if (!loaded.ok) return unavailable(loaded.error);
      harness = loaded.value;
    }
    // NOTE SIS-1816 KTD9 — what each requested state is captured at: the requested viewports at 16, plus what the
    // instances judged there need (every listed width or text size their words ask for); every declared transition
    // the rules need, driven from its `from` state inside the matrix, likewise. A contract with no lists plans
    // exactly the requested states × viewports at 16. States are reached at the widest REQUESTED viewport, as
    // always: a derived width never moves where a state's arrival action is driven.
    const capturePlan = planCaptures({ program, obligations, binding, requested_states: o.states, requested_viewports: o.viewports });
    const actionWitnesses = prepared.value.confirmation_hints?.map(hint => hint.state);
    const plan = matrixPlanOf(binding, capturePlan, { ...(actionWitnesses && { actionWitnesses }), ...(program.setup ? { setup: program.setup } : {}), arrival_viewport: [...o.viewports].sort((a, b) => b.w - a.w || b.h - a.h)[0]!, ...(cliDocument !== undefined ? { document: { fixture_id: cliDocument } } : {}) });
    /** The viewports a state captures, across every lane: a screenshot's name says its width only when the state has several of its class. */
    const stateViewports = new Map(capturePlan.states.map((s) => [s.state_id, [...new Map(s.captures.map((k) => [viewportName(k.viewport), k.viewport])).values()]]));
    const fixtureSources = new Map<string, Promise<FixtureRecord>>();
    const manifests = new Map<string, ReturnType<typeof fetchFixtureManifest>>();
    // NOTE SIS-1820 KTD2, KTD6 — `collect` with an edit session is the edit run's driver: the same driver, so S is
    // reached exactly as the correct-page run reaches it, plus the edit's three operations. Under a session it writes
    // no screenshot, no capture record and no trigger record: its snapshots go only to the edit check's evaluation.
    const scriptBudgetMs = o.capture_budget_ms ?? CAPTURE_BUDGET_MS;
    const canSplit = !!o.base_url && (!o.harness || !!plan.setup?.length) && !hasOutcomes && o.workers === undefined;
    const jobs = canSplit ? fixtureJobs(plan) : undefined;
    const blocks = canSplit && !jobs ? layoutJobs(plan) : undefined;
    // Durations are worker time. Concurrent jobs overlap, so these must not be summed
    // to estimate elapsed run time. Keep diagnostics out of evidence and its hashes.
    const timing = process.env["DVL_TIMINGS"] === "1";
    const samples = new Map<string, number[]>();
    const record = (key: string, ms: number) => {
      if (!timing) return;
      const values = samples.get(key) ?? [];
      values.push(ms);
      samples.set(key, values);
    };
    // Bound expensive phases separately. A page waiting for its fixture can
    // overlap a measurement on another page. Each job still owns its context.
    const cpu = availableParallelism();
    // App-backed fixture mounts include hydration in the load budget. Stagger
    // cold starts while the other slots continue sampling already-mounted pages.
    const mounts = schedulesHydration(o, binding);
    const queues = browserQueues({ cpu, mounts, usesLocators: needsLocatorBudget(binding),
      independent: jobs !== undefined || blocks !== undefined, loadLimit });
    const { schedule, baseline } = queues;

    type Tree = Awaited<ReturnType<typeof inspectTree>> & { state: string; viewport: Viewport; subject: string };
    const trees: Tree[] = [];
    // Only a one-cell, nonauthoritative preview can request a tree. There
    // are no concurrent measurements or later actions to slow down here.
    const single = plan.states.length === 1 && plan.states[0]!.captures.length === 1 && !plan.transitions.length;
    let treeMs = 0;
    const collect = pageCollector({ o, mounts,
      ...(root && single && { inspect: async (page, state, viewport) => {
        const start = Date.now();
        try {
          const result = await withinDeadline("fixture tree", o.timeout_ms, () => inspectTree(page, root.locator));
          trees.push({ state, viewport, subject: root.semantic_id, ...result });
        } catch {
          // An optional locator or transport failure is not missing evidence.
          // Signal unavailability below, without exposing the selector.
        } finally {
          treeMs = Math.max(0, Date.now() - start);
        }
      } }), build, binding, obligations, program, browser, queues, record, timing, scriptBudgetMs, urlFor, harness, stateViewports, fixtureSources, manifests, pageLoads });
    // The lane callback takes the plan only: `collect`'s second parameter is the edit session, never a lane index.
    // Start multi-width captures before shorter jobs. Combine in plan order.
    const runJobs = (tasks: MatrixPlan[], session?: EditSession) => drain(tasks.map(job => {
      const prioritize = (job.states[0]?.captures.length ?? 0) > 1;
      return (session ? schedule : baseline)(() => collect(job, session, true), prioritize);
    }));
    const collected = jobs ? await runJobs(jobs)
      : blocks ? await drain(blocks.map(block => baseline(() => collect(block), block.states.length > 1)))
      : await collectMatrixGroups(plan, o.workers ?? (o.url !== undefined ? 1 : 2), (lane) => collect(lane));
    // The serial order of the two lanes' work: requested state, then the loop's order inside a state (text size 16
    // first, then wide → narrow). Keyed by (state, viewport) alone, two sizes at one width would tie (SIS-1816).
    type Cell = { readonly state_id: string; readonly viewport: Viewport; readonly text_size_px?: number | undefined };
    const cellOrder = (a: Cell, b: Cell): number =>
      o.states.indexOf(a.state_id) - o.states.indexOf(b.state_id) || captureOrder({ viewport: a.viewport, text_size_px: a.text_size_px ?? DEFAULT_TEXT_SIZE_PX }, { viewport: b.viewport, text_size_px: b.text_size_px ?? DEFAULT_TEXT_SIZE_PX });
    const cellOf = (snapshot: Snapshot) => ({ state_id: snapshot.state_id, viewport: snapshot.environment.viewport, text_size_px: snapshot.environment.text_size_px ?? DEFAULT_TEXT_SIZE_PX });
    const snapshots = stateSnapshots(collected).sort((a, b) => cellOrder(cellOf(a), cellOf(b)));
    const recorded = collected.flatMap(part => part.captures).sort((a, b) => cellOrder(a.capture, b.capture));
    const captures = recorded.map(record => record.capture);
    const transitions = collected.flatMap((part) => part.transitions);
    const interactionReceipts = collected.flatMap((part) => part.interactionReceipts);
    const diagnostics = collected.flatMap((part) => part.diagnostics);
    for (const { message } of prepared.value.confirmation_hints ?? []) diagnostics.push({ code: "action-text-confirmation", message });
    const trigger_records = collected.flatMap((part) => part.trigger_records);
    const collectionFailures = collected.flatMap((part) => part.collectionFailures);
    const fixtures = new Map<string, FixtureRecord>();
    for (const part of collected) for (const [id, record] of part.fixtures) {
      const previous = fixtures.get(id);
      if (previous !== undefined && JSON.stringify(previous.files) !== JSON.stringify(record.files)) throw new Error(`workers observed conflicting fixture identity: ${id}`);
      fixtures.set(id, record);
    }
    const environment = snapshots[0]?.environment ?? collected[0]!.environment;
    const primaryManifest = snapshots[0]?.manifest_ref ?? collected[0]!.primaryManifest;
    const matrix = { value: {
      captures: collected.flatMap((part) => part.matrix.captures),
      page_loads: { state_matrix: collected.reduce((sum, part) => sum + part.matrix.page_loads.state_matrix, 0), transition_resets: collected.reduce((sum, part) => sum + part.matrix.page_loads.transition_resets, 0), step_resets: collected.reduce((sum, part) => sum + part.matrix.page_loads.step_resets, 0) },
    } };

    // ---- evaluate: every rule against the capture of its own (state, class) ------------------
    // SIS-1816 KTD9 — the classes the run captured are the classes of every planned capture: a derived width of a
    // class no viewport was requested at still opens that class's rows. With no lists this is the requested classes.
    const plannedClasses = plannedClassesOf(capturePlan);
    // SIS-1817 KTD8 — each fixture's records, keyed by the id its captures' manifests carry (the CLI document in a
    // pinned `--fixture ID` run). Inputs, not evidence: nothing new is written under the run's output (ADR-0092:D1).
    const fixture_tables = Object.fromEntries([...fixtures.values()].flatMap((f) => (f.tables === undefined ? [] : [[f.id, f.tables] as const])));
    const cleanInputs = { run_id, engine_version: ENGINE_VERSION, document_revision: program.revision, program, binding, obligations, snapshots, transitions, requested_states: o.states, ...(cliDocument !== undefined ? { pinned_document: cliDocument } : {}), requested_viewport_classes: plannedClasses, requested_viewports: o.viewports, collection_failures: collectionFailures, trigger_records, fixture_tables };
    const evaluated = evaluate(cleanInputs);
    if (!evaluated.ok) return blocked(evaluated.error.code, evaluated.error.message, { ...inputsBase, manifest_refs: [] }, obligations, program.version);
    // Ledger evidence folds siblings into one instance. Project the focused
    // measurement independently from the same immutable observations so a
    // later rule in the row still has its own expected and observed values.
    const display = scope && selected !== program ? evaluate({ ...cleanInputs, program: selected }) : evaluated;
    if (!display.ok) return blocked(display.error.code, display.error.message, { ...inputsBase, manifest_refs: [] }, obligations, program.version);
    const instances = display.value.instances;
    const staleCitation = display.value.diagnostics.some(d => d.code === "stale-citation");
    const result = buildRunResult({
      ...common,
      kind: "evaluated",
      inputs: { ...inputsBase, manifest_refs: [primaryManifest] },
      environment,
      obligations,
      instances,
      diagnostics: [...runDiagnostics, ...evaluated.value.diagnostics, ...diagnostics],
      artifact_paths: captures.map((c) => join(o.out, c.screenshot)),
      trigger_records,
    });

    // ---- perceptual packets: built in memory for every perceptual obligation, dispatched to the stub ----
    const packetDiagnostics: { code: string; message: string }[] = [];
    const packetRows: LedgerRow[] = [];
    const reference = o.approved_reference === undefined ? undefined : approvedReference(o.approved_reference, o.cwd);
    if (reference?.content_hash === ZERO_SHA256) packetDiagnostics.push({ code: "packet:reference-unreadable", message: `${o.approved_reference}: not a readable file (relative to cwd or the repo root); perceptual packets are not built without a hashable approved reference` });
    const dispatchable = reference !== undefined && reference.content_hash !== ZERO_SHA256 ? reference : undefined;
    for (const ob of obligations.obligations) {
      if (ob.not_applicable || !ob.verifier_kinds.includes(VerifierKind.Perceptual)) continue;
      if (dispatchable === undefined) {
        if (reference === undefined) packetDiagnostics.push({ code: "packet:no-approved-reference", message: `${ob.source_obligation_id}: no --approved-reference supplied; the perceptual packet cannot be built — the routed row stays unverified` });
        continue;
      }
      const route = obligations.review_evidence_routes?.find(r => r.obligation_id === ob.source_obligation_id);
      const evidence = perceptualEvidence(ob, recorded, route, state => targetOf(plan, state)?.fixture_id);
      if (!evidence) {
        packetDiagnostics.push({ code: "packet:missing-capture", message: `${ob.source_obligation_id}: no matching confirmed screenshot for "${ob.applicability.state}"` });
        continue;
      }
      const packet = buildPacket({
        source_claim: { obligation_id: ob.source_obligation_id, revision: ob.source_revision, complete_meaning: ob.complete_meaning },
        approved_reference: dispatchable,
        ...evidence.packet,
        reader_question: "What relationship is visible before reading every mark one by one, and which structures make it visible?",
        intended_relationship: { carrying_structure: ob.complete_meaning, binding_invariants: [] },
      });
      if (!packet.ok) {
        packetDiagnostics.push({ code: "packet:invalid", message: `${ob.source_obligation_id}: ${packet.error.message}` });
        continue;
      }
      const dispatched = dispatchPacket(packet.value, stubTransport);
      if (!dispatched.ok) {
        const instance = instances.find((i) => i.source_obligation_id === ob.source_obligation_id && i.verifier_kind === VerifierKind.Perceptual);
        packetRows.push(
          perceptualUnverifiedRow(packet.value, dispatched.error, {
            run_id,
            instance_id: instance?.instance_id ?? packet.value.packet_id,
            engine_version: ENGINE_VERSION,
            collector_version: COLLECTOR_VERSION,
            profile_version: profile.profile_version,
            command_or_session: o.command_line,
            applicability: routedApplicability(ob),
            artifact: evidence.artifact,
            ...(ob.outcome !== undefined ? { outcome: { outcome_class: ob.outcome.outcome_class, integration: result.integration } } : {}),
          }),
        );
      }
    }
    const finalRows = result.rows.filter((r) => !packetRows.some((p) => p.contract.source_obligation_id === r.contract.source_obligation_id && r.verifier.kind === VerifierKind.Perceptual)).concat(packetRows);
    const finalResult: RunResult = { ...result, rows: finalRows, run_diagnostics: [...result.run_diagnostics, ...packetDiagnostics.map((d) => ({ severity: DiagnosticSeverity.Warning, code: d.code, message: d.message }))] };

    // ---- the outcome matrix, computed in memory from this run's rows (SIS-1341:L-1) ----------
    const matrixRuns: MatrixRun[] = o.states.map((state) => ({ rows: finalRows.filter((r) => r.outcome !== undefined && r.applicability.state === state), run_state: state, manifest: snapshots.find((s) => s.state_id === state)?.manifest_ref ?? primaryManifest }));
    const matrixView = outcomeMatrixView(matrixRuns.filter((r) => r.rows.length > 0));

    // ---- the edit check (SIS-1820 U5 / ADR-0094:D38, D105, D106) ---------------------------------------
    // NOTE KTD5 — the edits run only now, after the correct-page run has been captured AND evaluated: each edit's plan
    // is derived from that run's snapshots (KTD3) and its catches are judged against that run's verdicts (KTD9). Each
    // edit uses fresh contexts, one per independent job or one for an ordered lane. The rows, captures, matrix and
    // `costs.page_loads` are the correct-page run's alone (ADR-0094:D3, ADR-0092:D21).
    const runOneEdit = async (loaded: LoadedEdit, targets: readonly string[] | undefined, loads: { edit_loads: number; transition_resets: number; step_resets: number }): Promise<EditRun> => {
      if (loaded.kind === LoadedEditKind.Broken) return { kind: EditRunKind.Broken, error: loaded.error };
      const edit = loaded.edit;
      const clause = edit.cites.id;
      // Authored examples may exercise any sibling. A generated change has
      // explicit targets, so unrelated transitions cannot add work or fail it.
      const judges = targets ? specialize(forClause(clause), c => targets.includes(c.rule_id)) : forClause(clause);
      const session: EditSession = { edit, judges, apply_errors: [] };
      let evidence: Pick<EditRun, "collection_failures"> = {};
      try {
        const work = editPlanOf(plan, snapshots.map(cellOf), judges.claims, clause, edit.state);
        const tasks = jobs && !o.edit_workers ? fixtureJobs(work) : undefined;
        const parts = tasks ? await runJobs(tasks, session)
          : await collectMatrixGroups(work, 1, lane => schedule(() => collect(lane, session)));
        // Failed dependencies include any clean comparison partner, even when evaluation later breaks.
        const failures = parts.flatMap(p => p.collectionFailures);
        if (failures.length) evidence = { collection_failures: failures };
        for (const part of parts) {
          loads.edit_loads += part.matrix.page_loads.state_matrix;
          loads.transition_resets += part.matrix.page_loads.transition_resets;
          loads.step_resets += part.matrix.page_loads.step_resets;
        }
        const attempts = parts.flatMap(p => p.matrix.edit ? [p.matrix.edit] : []);
        const reach: EditReach = attempts.find(a => a.kind !== EditReachKind.Applied) ?? (attempts.length
          ? { kind: EditReachKind.Applied, fingerprints: attempts.flatMap(a => a.kind === EditReachKind.Applied ? a.fingerprints : []) }
          : { kind: EditReachKind.Unreached, detail: `the edit's state "${edit.state}" was never reached on its own load` });
        switch (reach.kind) {
          case EditReachKind.Unreached:
            return { ...evidence, kind: EditRunKind.Broken, error: reach.detail };
          case EditReachKind.Failed:
            return { ...evidence, kind: EditRunKind.Broken, error: reach.error };
          case EditReachKind.Applied:
            break;
        }
        // ADR-0094:D106 — only the instances citing the edit's clause, judged by the same operators over the edit
        // run's own captures, on the correct run's cells (the same requested states and classes), so each edit-run
        // verdict pairs with the correct-page verdict of its instance and cell.
        const editedTransitions = parts.flatMap(p => p.transitions);
        const change = edit.body.kind === EditBodyKind.Change ? edit.body.change : undefined;
        if (change?.op === "style" && change.boundary) {
          const rules = judges.claims.filter(c => edit.boundary_rules?.includes(c.rule_id));
          for (const rule of rules) {
            const error = movementProblem(rule, editedTransitions, change.subject, change.boundary);
            if (error) return { ...evidence, kind: EditRunKind.Broken, error };
          }
        }
        const judged = evaluate({
          run_id, engine_version: ENGINE_VERSION, binding,
          document_revision: program.revision, program: judges,
          obligations: { ...obligations, obligations: obligations.obligations.filter((ob) => ob.source_obligation_id === clause) },
          snapshots: stateSnapshots(parts).sort((a, b) => cellOrder(cellOf(a), cellOf(b))), transitions: editedTransitions,
          requested_states: o.states, ...(cliDocument !== undefined ? { pinned_document: cliDocument } : {}), requested_viewport_classes: plannedClasses, requested_viewports: o.viewports,
          collection_failures: failures, trigger_records: [], fixture_tables,
        });
        if (!judged.ok) return { ...evidence, kind: EditRunKind.Broken, error: `the edit run could not be evaluated: ${judged.error.code}: ${judged.error.message}` };
        return { ...evidence, ...judgedOrBroken(reach.fingerprints, session.apply_errors, judged.value.rule_verdicts) };
      } catch (e) {
        // A Playwright throw inside one edit's run breaks that edit only, never the run (per-edit fault containment).
        return { ...evidence, kind: EditRunKind.Broken, error: `the edit's run failed: ${String(e).split("\n")[0]}` };
      }
    };
    const runEditCheck = async (file: EditsFile, probes?: ReturnType<typeof mechanicalPlan>["probes"]): Promise<EditCheck> => {
      const tEdits = Date.now();
      const loads = { edit_loads: 0, transition_resets: 0, step_resets: 0 };
      const runs: EditRun[] = file.edits.map(() => ({ kind: EditRunKind.Broken, error: "the edit did not run" }));
      // Transition checks include a fresh drive of the action for each width.
      // Start them first and keep report order independent of completion order.
      const order = file.edits.map((_,i) => i);
      if (probes) {
        const transitions = new Set(selected.claims.filter(c => c.applicability.transition).map(c => c.rule_id));
        const weight = probes.map(p => Number(p.targets.some(t => transitions.has(t.rule_id))));
        order.sort((a,b) => weight[b]! - weight[a]!);
      }
      let next = 0;
      const pool = Math.min(o.edit_workers ?? o.workers ?? (jobs ? file.edits.length : defaultEditWorkers(o.url)), file.edits.length);
      await Promise.all(Array.from({ length: pool }, async () => {
        while (next < file.edits.length) {
          const i = order[next++]!;
          runs[i] = await runOneEdit(file.edits[i]!, probes?.[i]?.targets.map(t => t.rule_id), loads);
        }
      }));
      return editCheckOf({ file, runs, correct: evaluated.value.rule_verdicts, rules: selected.claims, wall_ms: Date.now() - tEdits, page_loads: loads });
    };
    const editCheck = editsLoaded === undefined ? undefined : editsLoaded.ok ? await runEditCheck(scope ? scope.relevant(editsLoaded.value) : editsLoaded.value) : invalidEditCheck(editsPath!, editsSha256(), editsLoaded.error);
    let mechanical: RunSummary["mechanical_check"];
    if (o.mechanical) {
      const planningStart = performance.now();
      const judged = specialize(selected, c => evaluated.value.rule_verdicts.some(
        v => v.rule_id === c.rule_id && v.source_obligation_id === c.source_obligation_id));
      const { file, probes, manual } = mechanicalPlan(judged, binding, snapshots);
      const planning_ms = Math.ceil(performance.now() - planningStart);
      // Generated probes require a clean control. A broken design or binding
      // cannot pass this run. Return all targets as outstanding and keep the
      // independent evidence above, including any failures it already found.
      const dirty = evaluated.value.rule_verdicts.some(v => v.disposition !== RuleDisposition.Pass);
      const check = dirty
        ? deferredMechanicalCheck(file, evaluated.value.rule_verdicts, selected.claims)
        : await runEditCheck(file, probes);
      mechanical = { ...check, planning_ms, probes, manual, incomplete: missingTargets(probes, check.entries) };
    }
    // ADR-0094:D104 — an `invalid` check is a blocking run diagnostic naming the problem.
    const summaryResult: RunResult = editCheck?.status === EditCheckStatus.Invalid ? { ...finalResult, run_diagnostics: [...finalResult.run_diagnostics, { severity: DiagnosticSeverity.Blocking, code: "edit-check-invalid", message: editCheck.diagnostic ?? "the edits file is invalid" }] } : finalResult;

    // NOTE KTD14 — the run's wall time and its budget cover the edit check too; `edit_check.wall_ms` is its part.
    const wall_ms = Date.now() - t0;
    const budgetCheck = checkBudget({ captures: matrix.value.captures, wall_ms: wall_ms - treeMs }, budget);
    if (o.preview) {
      const verdicts = display.value.rule_verdicts;
      const measurements = instances.flatMap((i) => i.state === InstanceState.Unverified ? [] : [{
        rule_id: i.rule.rule_id, applicability: i.applicability, expected: i.evidence.expected, observed: i.evidence.observed, unit: i.evidence.unit,
      }]);
      const editVerdict = editCheck && editCheckVerdict(editCheck);
      const effective = !scope || !editsLoaded || (editVerdict === EditCheckVerdict.Clear && !!editCheck?.entries.length);
      const ok = effective && !staleCitation && verdicts.length > 0 && verdicts.every((v) => v.disposition === RuleDisposition.Pass) && !collectionFailures.length;
      const slow = slowPageLoad(pageLoads, loadLimit);
      if (slow) diagnostics.push({ code: "slow-page-load", message: slow });
      const noEdits = scope && editsLoaded && !editCheck?.entries.length
        ? "No matching edits. Supply reviewed --edits for this rule or use inspect for a clean preview." : undefined;
      const message = slow ?? (!budgetCheck.ok ? budgetMessage(budgetCheck.error) : editCheck?.diagnostic ?? noEdits);
      const suggestions = authorAdvice(selected, verdicts, editCheck);
      const exit = slow || !budgetCheck.ok ? ExitCode.BudgetExceeded
        : editVerdict === EditCheckVerdict.Blocking ? ExitCode.Blocked
        : ok ? ExitCode.Ok : ExitCode.RowsNotAllPassing;
      return {
        exit, ...(message ? { message } : {}),
        preview: {
          mode: scope && editsLoaded ? "focus" : "preview", authoritative: false, wall_ms,
          ...(suggestions.length ? { suggestions } : {}),
          observed_inventory: observedInventory(snapshots, binding, fixture_tables),
          ...(tree && { trees, tree_ms: treeMs, tree_unavailable: !trees.length }),
          verdicts, measurements, diagnostics: [...diagnostics, ...display.value.diagnostics],
          collection_failures: collectionFailures,
          ...(editCheck && {
            edits: editCheck.counts, uncovered: editCheck.uncovered,
            tested: editCheck.entries.map(e => ({
              id: e.edit_id, outcome: e.outcome, error: e.error,
              rules: [...new Set(e.failing?.map(v => v.rule_id))],
            })),
          }),
        },
      };
    }
    if (timing) {
      const profile = Object.fromEntries([...samples].map(([key, values]) => {
        values.sort((a, b) => a - b);
        return [key, { n: values.length, median_ms: values[Math.floor(values.length / 2)], p95_ms: values[Math.floor(values.length * 0.95)] }];
      }));
      process.stderr.write("DVL_TIMINGS " + JSON.stringify(profile) + "\n");
    }
    const summary = finalize(summaryResult, { captures, page_loads: matrix.value.page_loads, fixtures: [...fixtures.values()].map(({ id, files }) => ({ id, files })), matrix: matrixView, collection_failures: collectionFailures, environment, trigger_records, interaction_receipts: interactionReceipts, failures_by_rule: failuresByRule(instances), ...(mechanical && { mechanical_check: mechanical }), ...(editCheck === undefined ? {} : { edit_check: editCheck }) }, budgetCheck.ok, program.version);
    // Exit precedence (KTD14): 6 budget, then 2 for an invalid edit check (as a blocking diagnostic), then 1 for a
    // row not passing or a missed or broken edit or an uncovered claim (ADR-0094:D112), then 0. Exits 3 and 2 of the
    // correct-page run itself returned above, with a `not-run` check (ADR-0094:D114).
    const suggestions = authorAdvice(program, evaluated.value.rule_verdicts, editCheck);
    if (mechanical?.status === EditCheckStatus.Ran) suggestions.push(...mechanicalAdvice(mechanical));
    if (o.inventory)
      suggestions.push("Observed inventory " + JSON.stringify(observedInventory(snapshots, binding, fixture_tables)));
    const slow = slowPageLoad(pageLoads, loadLimit);
    if (slow) return { exit: ExitCode.BudgetExceeded, summary, suggestions, message: slow };
    if (!budgetCheck.ok) return { exit: ExitCode.BudgetExceeded, summary, suggestions, message: budgetMessage(budgetCheck.error) };
    const editVerdict = editCheck === undefined ? EditCheckVerdict.Clear : editCheckVerdict(editCheck);
    if (editVerdict === EditCheckVerdict.Blocking) return { exit: ExitCode.Blocked, summary, suggestions, message: `edit-check-invalid: ${editCheck?.diagnostic ?? ""}` };
    // Keep independent examples and their results even on a bad route.
    if (routeProblem) return { exit: ExitCode.Blocked, summary, suggestions, message: routeProblem };
    if (mechanical && (!mechanical.entries.length || mechanical.counts.missed || mechanical.counts.broken ||
        mechanical.incomplete.length || mechanical.entries.some(entry => entry.collection_failures?.length))) {
      return { exit: ExitCode.RowsNotAllPassing, summary, suggestions, message: mechanical.diagnostic ?? "Mechanical checks did not exercise all generated targets." };
    }
    const allPass = !staleCitation && finalRows.length > 0 && finalRows.every((r) => r.status === InstanceState.Pass);
    return { ...(suggestions.length && { suggestions }), exit: allPass && editVerdict === EditCheckVerdict.Clear ? ExitCode.Ok : ExitCode.RowsNotAllPassing, summary, ...(notice ? { message: notice } : {}) };
  } catch (e) {
    // Anything the browser phase can still throw (context creation, a Playwright internal) is the
    // producer being unavailable — one row per obligation × kind, never a rows-less crash.
    return unavailable(`producer failed: ${String(e).split("\n")[0]}`);
  } finally {
    try {
      if (browser !== undefined && o.browser === undefined) await closeVerifierBrowser(browser);
    } finally {
      if (!sharedFixtureHost) server?.stop();
    }
  }
}
