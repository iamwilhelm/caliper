// SIS-1406 — the next-legal-command projection. The trailer is a PROJECTION of the
// already-existing preconditions: these tests pin the state → legal-move mapping at every state of
// the review session machine (prepare → ingest× → close-pass-1 → pass2 → pass2-record → record →
// sealed) and the fixed `next: ` line format, so the trailer can never invent an edge the machine
// does not have and can never silently drop one.
import { afterAll, afterEach, beforeEach, describe, expect, it, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createPending, decodeRunSummary, VerifierKind, type CaptureRecord } from "caliper";

import { bounded } from "../src/browser/test-deadlines";
import { cli, closeCliBrowser } from "../src/cli/test-cli";
import { appendNextTrailer, main, nextActions, reviewPaths, stateLabel } from "./review-packets";
import { Independence, sealRows } from "./review-packets-core";

type Session = Parameters<typeof nextActions>[0];
const CTX = { crps: "/c/CRPS-0423-x", reviewId: "session-a" };

const baseSession = () => ({
  session_id: "session-a",
  opened_at: "2026-09-22T10:00:00.000Z",
  seal: null,
  judged_by: "test",
  independence: "established",
  pass_1: { opened_at: "2026-09-22T10:00:00.000Z", exposed_material: [], ledger_ref: "x", ledger_sha256: null, recorded_at: null },
  pass_2: null,
  rows: [],
});

const packet = (id: string, answered: boolean) => ({
  packet_id: id,
  packet_version: "pk/1",
  key: { obligation_id: "DSB-9200:C21", kind: "perceptual" as const, state: "default", viewport: "desktop" as const },
  prompt_path: `/p/${id}.md`,
  prompt_sha256: "0".repeat(64),
  keys: {},
  dispatch: answered ? { reviewer_identity: {}, dispatched_at: "t", received_at: "t", tool_uses: 0, response_sha256: "0".repeat(64), verdict: "pass" as const, rationale: "r", answered_at: "t", blinding_limitations: [] } : null,
});

const asSession = (s: unknown): Session => s as Session;

describe("nextActions — no session (the prepare door)", () => {
  it("projects the fully-formed prepare command", () => {
    const actions = nextActions(null, CTX);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toContain("review-packets prepare --crps /c/CRPS-0423-x");
    expect(actions[0]).toContain("--review-id session-a");
    expect(actions[0]).toContain("--run <design-verify.json>");
  });
});

describe("nextActions — pass 1 open", () => {
  it("one ingest per UNANSWERED packet, with the prompt path resolved from state", () => {
    const s = asSession({ ...baseSession(), work: { packets: [packet("pk-1", true), packet("pk-2", false), packet("pk-3", false)], uncaptured: [], run_ref: "", run_sha256: "", packets_out: "", rows_sha256_at_pass1: null, dispositions: null } });
    const actions = nextActions(s, CTX);
    expect(actions).toHaveLength(2);
    expect(actions.every((a) => a.startsWith("review-packets ingest --crps /c/CRPS-0423-x --review-id session-a --packet"))).toBe(true);
    expect(actions.find((a) => a.includes("--packet pk-2"))).toBeDefined();
    expect(actions.find((a) => a.includes("--packet pk-3"))).toBeDefined();
    expect(actions.every((a) => !a.includes("pk-1"))).toBe(true);
    expect(actions[1]).toContain("# prompt: /p/pk-3.md");
  });

  it("every packet answered → close-pass-1 (no ingest offered)", () => {
    const s = asSession({ ...baseSession(), work: { packets: [packet("pk-1", true)], uncaptured: [], run_ref: "", run_sha256: "", packets_out: "", rows_sha256_at_pass1: null, dispositions: null } });
    const actions = nextActions(s, CTX);
    expect(actions).toEqual(["review-packets close-pass-1 --crps /c/CRPS-0423-x --review-id session-a"]);
  });
});

describe("nextActions — after pass 1 recorded", () => {
  it("pass2 with the I4 gate condition on the line", () => {
    const s = asSession({ ...baseSession(), pass_1: { opened_at: "t", exposed_material: [], ledger_ref: "x", ledger_sha256: "h", recorded_at: "2026-09-22T11:00:00.000Z" }, work: { packets: [packet("pk-1", true)], uncaptured: [], run_ref: "", run_sha256: "", packets_out: "", rows_sha256_at_pass1: "h", dispositions: null } });
    const actions = nextActions(s, CTX);
    expect(actions[0]).toContain("review-packets pass2 --crps /c/CRPS-0423-x --review-id session-a");
    expect(actions[0]).toContain("(I4)");
  });

  it("pass 2 open → pass2-record", () => {
    const s = asSession({ ...baseSession(), pass_1: { opened_at: "t", exposed_material: [], ledger_ref: "x", ledger_sha256: "h", recorded_at: "t2" }, pass_2: { opened_at: "t3", exposed_material: [] }, work: { packets: [packet("pk-1", true)], uncaptured: [], run_ref: "", run_sha256: "", packets_out: "", rows_sha256_at_pass1: "h", dispositions: null } });
    expect(nextActions(s, CTX)[0]).toContain("review-packets pass2-record --crps /c/CRPS-0423-x");
  });

  it("dispositions recorded → record", () => {
    const s = asSession({ ...baseSession(), pass_1: { opened_at: "t", exposed_material: [], ledger_ref: "x", ledger_sha256: "h", recorded_at: "t2" }, pass_2: { opened_at: "t3", exposed_material: [] }, work: { packets: [packet("pk-1", true)], uncaptured: [], run_ref: "", run_sha256: "", packets_out: "", rows_sha256_at_pass1: "h", dispositions: { contract_gaps: [], complaint_dispositions: [] } } });
    expect(nextActions(s, CTX)[0]).toContain("review-packets record --crps /c/CRPS-0423-x --review-id session-a");
  });

  it("sealed → terminal (none), never a further mutating command", () => {
    const s = asSession({ ...baseSession(), pass_1: { opened_at: "t", exposed_material: [], ledger_ref: "x", ledger_sha256: "h", recorded_at: "t2" }, pass_2: { opened_at: "t3", exposed_material: [] }, seal: { sealed_at: "t4", rows_sha256: "h" } });
    const actions = nextActions(s, CTX);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toContain("(none");
    expect(actions[0]).toContain("sealed and immutable");
  });
});

describe("stateLabel — the human one-liner per state", () => {
  it("tracks the machine", () => {
    expect(stateLabel(null)).toContain("no session");
    const open = asSession({ ...baseSession(), work: { packets: [packet("pk-1", true), packet("pk-2", false)], uncaptured: [], run_ref: "", run_sha256: "", packets_out: "", rows_sha256_at_pass1: null, dispositions: null } });
    expect(stateLabel(open)).toContain("pass 1 open — 1/2 packet(s) answered");
    const sealed = asSession({ ...baseSession(), seal: { sealed_at: "t4", rows_sha256: "h" } });
    expect(stateLabel(sealed)).toContain("sealed");
  });
});

describe("appendNextTrailer — the fixed parseable format", () => {
  it("one `next: ` line per action, appended to the output", () => {
    expect(appendNextTrailer("pass 1 closed with 3 row(s)", ["review-packets pass2 --crps /c"])).toBe("pass 1 closed with 3 row(s)\nnext: review-packets pass2 --crps /c");
    expect(appendNextTrailer("done", ["a", "b"]).split("\n")).toEqual(["done", "next: a", "next: b"]);
  });

  it("no actions → no trailer", () => {
    expect(appendNextTrailer("done", [])).toBe("done");
  });
});

// ---------------------------------------------------------------------------------------------
// SIS-1828 (spec-0656 R22, R23, R25–R28, AC15–AC19; ADR-0092:PA-7 D27, D28; plan-0656 U5, U6) — the review shell
// driven through `main`, in the session fixture the consumer rerun tests use (prepare → ingest → close-pass-1).
// NOTE test_writer (CRPS-0656): derived from the spec without reading the implementation. Pass 1's close is set to a
// fixed instant after close-pass-1, so pass 2's comparison never races a same-millisecond clock (CRH-0021).
// Plausible violators: a whole-seconds stamp accepted; a `+00:00` offset accepted; `>=` in the comparison; a refusal
// that still writes the session file; a pass2 that still requires --opened-at; a `.md` register read as JSON.
// ---------------------------------------------------------------------------------------------

const REV = "sample-v1";
const REVIEW_ID = "session-a";
const COMMIT = "e".repeat(40);
const IDENTITY = { js: "main-1a2b3c4d.js", css: "main-5e6f7a8b.css", source_commit: COMMIT, source_diff_sha256: "0".repeat(64) };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const BLACK_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const FORM = "YYYY-MM-DDTHH:MM:SS.sssZ";

let dir = "";
let crps = "";
let runDir = "";
let packetsOut = "";

function measureRow(id: string, viewport: "mobile" | "desktop") {
  return {
    contract: { source_obligation_id: id, source_revision: REV, complete_meaning: `meaning of ${id}` },
    applicability: { surface: "toggle", state: "default", viewport, consumer: "doc-components" },
    status: "pass",
    artifact: { build_sha: COMMIT, artifact_revision: "", manifest_ref: IDENTITY.js },
    fixture: { fixture_id: "foundation-chips", content_hash: "2".repeat(64) },
    verifier: { kind: "measure", rule_id: `${id}-rule`, operator: { id: "numeric-range", version: "1" } },
    evidence: { run_id: "run-1", command_or_session: "caliper run …", snapshot_refs: [`snapshot:${id}:${viewport}`], expected: { min: 44 }, observed: { value: 44 }, unit: "px", tolerance: 0, artifact_paths: [`screenshot-default-${viewport}.png`] },
    rationale: `pass on ${id} at ${viewport}`,
    limitations: "geometry is not proof of perception",
    engine: { instance_id: `inst:${id}:measure:${viewport}`, engine_version: "0.1.0", collector_version: "1", profile_version: "1", evidence_state: "current" },
  };
}
function writeSummary(): string {
  writeFileSync(join(runDir, "screenshot-default-mobile.png"), PNG);
  writeFileSync(join(runDir, "screenshot-default-desktop.png"), PNG);
  const summary = {
    head: { commit: COMMIT, dirty: false },
    served: { asset_identity: IDENTITY },
    fixtures: [{ id: "foundation-chips", files: [{ path: "rows.json", sha256: "2".repeat(64) }] }],
    captures: [
      { state_id: "default", viewport: { w: 375, h: 812 }, wall_ms: 700, screenshot: "screenshot-default-mobile.png", screenshot_sha256: sha(PNG) },
      { state_id: "default", viewport: { w: 1280, h: 720 }, wall_ms: 500, screenshot: "screenshot-default-desktop.png", screenshot_sha256: sha(PNG) },
    ],
    rows: [measureRow("DSB-9200:C5", "mobile")],
    matrix: { entries: [], healthy_not_passing: [], build_identities: [], fixture_hashes_by_class: { healthy: [], "induced-fault": [], unverified: [] }, inconsistent: [] },
    run_diagnostics: [],
    reconciliation: { obligations_in: 2, rows_out: 1, missing: [], unlisted: [] },
    costs: { captures: 2, wall_ms: 1200, files: 3, bytes: PNG.length * 2 + 10, page_loads: { state_matrix: 1, transition_resets: 0 } },
    budget: { capture_ms: 3000, run_ms: 15000, ok: true },
    inputs: { contract_version: "3", binding_version: "2", profile_version: "1", obligation_list_ref: "obligations-0423.json" },
  };
  const p = join(runDir, "design-verify.json");
  writeFileSync(p, JSON.stringify(summary, null, 2) + "\n");
  return p;
}
function writeObligations(ledgerRef = "source-register-0423.md", c22: Record<string, unknown> = {}, route?: string[], compare_across_layouts?: string[]): string {
  const p = join(crps, "obligations-0423.json");
  writeFileSync(p, JSON.stringify({
    schema_version: "1",
    ledger_ref: ledgerRef,
    review_evidence_routes: route && [{ obligation_id: "DSB-9200:C22", fixture_id: "foundation-chips", binding_states: route, compare_across_layouts }],
    obligations: [
      { source_obligation_id: "DSB-9200:C5", source_revision: REV, complete_meaning: "control height ≥ 44", applicability: { surface: "toggle", state: "default", viewport: "mobile", consumer: "doc-components" }, verifier_kinds: ["measure"] },
      { source_obligation_id: "DSB-9200:C22", source_revision: REV, complete_meaning: "the toggle renders as one joined tab pair", applicability: { surface: "toggle", state: "default", viewport: "desktop", consumer: "doc-components" }, verifier_kinds: ["rendered"], ...c22 },
    ],
  }, null, 2) + "\n");
  return p;
}
function writeFile(name: string, text: string): string {
  const p = join(crps, name);
  writeFileSync(p, text);
  return p;
}
const writeIdentity = () => writeFile("reviewer-identity.json", JSON.stringify({ kind: "model", id: "claude-opus-fresh-context", harness_version: "test harness 1", skill_version: "test review 1", dispatch_mode: "fresh-context-agent", isolation_mechanism: "Agent tool, fresh context, sealed prompt bytes" }) + "\n");
function writeResponse(packetId: string, verdict = "pass"): string {
  const body = { packet_id: packetId, packet_version: "1", verdict, rationale: "Q1: one joined pair. Q2: the shared border. Q3: matches the reference (screenshot-default-desktop.png, default, 1280x720). Q4: not-applicable: no named substitute.", reviewer_identity: "claude-opus-fresh-context", answered_at: "2026-09-15T10:40:00.000Z" };
  return writeFile("response-pass.md", `## Reviewer response (verbatim)\n\n\`\`\`json\n${JSON.stringify(body, null, 2)}\n\`\`\`\n`);
}

async function quiet(argv: readonly string[]): Promise<{ code: number; out: string }> {
  const chunks: string[] = [];
  const push = (...args: unknown[]) => {
    chunks.push(args.map(String).join(" ") + "\n");
  };
  const original = { log: console.log, error: console.error, warn: console.warn, info: console.info, out: process.stdout.write, err: process.stderr.write };
  const write = ((chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as unknown as typeof process.stdout.write;
  console.log = push;
  console.error = push;
  console.warn = push;
  console.info = push;
  process.stdout.write = write;
  process.stderr.write = write;
  try {
    return { code: await main(argv), out: chunks.join("") };
  } finally {
    console.log = original.log;
    console.error = original.error;
    console.warn = original.warn;
    console.info = original.info;
    process.stdout.write = original.out;
    process.stderr.write = original.err;
  }
}

const sessionPath = () => reviewPaths(crps, REVIEW_ID).session;
const prepare = (obligations = writeObligations(), run = writeSummary()) => quiet(["prepare", "--crps", crps, "--run", run, "--obligations", obligations, "--approved-reference", writeFile("DSB-9200-prototype.html", "<!doctype html><section>approved reference</section>\n"), "--review-id", REVIEW_ID, "--packets-out", packetsOut]);
const packetIds = (directory = packetsOut) => readdirSync(directory).filter((f) => f.endsWith(".prompt.md")).map((f) => f.replace(/\.prompt\.md$/, ""));
const pass2Argv = (openedAt: string | null) => ["pass2", "--crps", crps, "--review-id", REVIEW_ID, ...(openedAt === null ? [] : ["--opened-at", openedAt]), "--complaints", writeFile("complaints.md", "1. the toggle gap\n"), "--prior-findings", writeFile("prior-findings.md", "prior rows\n"), "--repairs", writeFile("repairs.md", "one repair landed\n")];

// Prepare, answer every packet and close pass 1; then pin pass 1's close to `closedAt`.
async function throughPass1(closedAt: string, run?: string, obligations?: string, verdict = "pass") {
  expect((await prepare(obligations, run)).code).toBe(0);
  await closePass1(REVIEW_ID, packetIds(), closedAt, verdict);
}

async function closePass1(reviewId: string, packets: string[], closedAt: string, verdict = "pass") {
  const args = ["--crps", crps, "--review-id", reviewId];
  for (const id of packets) expect((await quiet(["ingest", ...args, "--packet", id, "--response", writeResponse(id, verdict), "--reviewer-identity", writeIdentity(), "--dispatched-at", "2026-09-15T10:30:00.000Z", "--received-at", "2026-09-15T10:41:00.000Z", "--tool-uses", "2"])).code).toBe(0);
  expect((await quiet(["close-pass-1", ...args])).code).toBe(0);
  const file = reviewPaths(crps, reviewId).session;
  const s = JSON.parse(readFileSync(file, "utf8")) as { pass_1: { recorded_at: string | null } };
  expect(s.pass_1.recorded_at).not.toBeNull();
  s.pass_1.recorded_at = closedAt;
  writeFileSync(file, JSON.stringify(s, null, 2) + "\n");
}
type Recorded = { independence: string; pass_2: { opened_at: string } | null };
const recorded = () => JSON.parse(readFileSync(sessionPath(), "utf8")) as Recorded;

describe("review-packets screenshot provenance", () => {
  afterAll(bounded(closeCliBrowser));
  beforeEach(() => {
    dir = mkdtempSync("/tmp/review-evidence-");
    crps = join(dir, "crps");
    runDir = join(dir, "run");
    packetsOut = join(dir, "packets");
    for (const d of [crps, runDir, packetsOut]) mkdirSync(d, { recursive: true });
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  const read = () => JSON.parse(readFileSync(sessionPath(), "utf8")) as NonNullable<Session>;
  const failure = { state_id: "default", reason: "state-unreachable", detail: "confirmation failed" };

  async function compareLayouts(defect?: string, comparisons = ["default", "other", "other"]) {
    const run = writeSummary();
    const summary = JSON.parse(readFileSync(run, "utf8")) as { captures: CaptureRecord[]; fixtures: { id: string; files: { path: string; sha256: string }[] }[] };
    summary.fixtures.push({ id: "other-fixture", files: [{ path: "rows.json", sha256: "3".repeat(64) }] });
    summary.captures = summary.captures.map(c => ({ ...c, confirmed: true }));
    for (const c of [...summary.captures]) {
      const mobile = c.viewport.w === 375;
      if (mobile && defect === "missing") continue;
      const screenshot = defect === "reused primary" ? c.screenshot
        : mobile && defect === "normalized alias" ? "folder/../" + c.screenshot : "comparison-" + c.viewport.w + ".png";
      const confirmed = mobile && defect === "legacy" ? undefined : !(mobile && defect === "unconfirmed");
      const capture: CaptureRecord = { ...c, state_id: "other", confirmed, screenshot };
      if (mobile && defect === "wrong width") summary.captures.push({ ...capture, capture_viewport: { w: 1280, h: 1400 } });
      else if (mobile && defect === "tall") summary.captures.push({ ...capture, capture_viewport: { w: c.viewport.w, h: 1400 } });
      else summary.captures.push(capture);
      writeFileSync(join(runDir, screenshot), mobile && defect === "tampered" ? "wrong bytes" : PNG);
      if (mobile && (defect === "duplicate witness" || defect === "duplicate primary")) {
        const duplicate = defect === "duplicate primary" ? c : capture;
        summary.captures.push({ ...duplicate, text_size_px: 16, screenshot: "duplicate.png" });
        writeFileSync(join(runDir, "duplicate.png"), PNG);
      }
    }
    writeFileSync(run, JSON.stringify(summary));
    const obligations = writeObligations(undefined, {
      applicability: { surface: "toggle", state: "default", viewport: "both", consumer: "doc-components" },
      verifier_kinds: ["rendered", "perceptual"],
    }, ["default"], comparisons);
    expect((await prepare(obligations, run)).code).toBe(0);
    return read().work!;
  }

  test("rendered packets keep the local primary and compare both layouts once, perceptual packets stay local", async () => {
    const work = await compareLayouts();
    expect(work.uncaptured).toEqual([]);
    expect(work.packets).toHaveLength(4);
    for (const packet of work.packets) {
      const judged = packet.keys.judged_captures!;
      const mobile = packet.key.viewport === "mobile";
      expect(judged[0]?.state_id).toBe("default");
      expect(judged[0]?.viewport.w).toBe(mobile ? 375 : 1280);
      const expected = packet.key.kind === "rendered"
        ? ["default:1280", "default:375", "other:1280", "other:375"] : ["default:" + (mobile ? 375 : 1280)];
      expect(judged.map(c => c.state_id + ":" + c.viewport.w).sort()).toEqual(expected);
      const prompt = readFileSync(packet.prompt_path, "utf8");
      for (const c of judged) expect(prompt).toContain(c.ref);
    }
  });

  test.each(["missing", "legacy", "unconfirmed", "tampered"])("%s comparison evidence blocks both rendered packets", async defect => {
    const work = await compareLayouts(defect);
    expect(work.packets.map(p => p.key.kind)).toEqual([VerifierKind.Perceptual, VerifierKind.Perceptual]);
    expect(work.uncaptured.map(p => p.key.kind)).toEqual([VerifierKind.Rendered, VerifierKind.Rendered]);
    expect(read().pass_1.exposed_material.some(m => m.ref.includes("comparison-"))).toBe(false);
  });

  test.each(["reused primary", "normalized alias", "duplicate witness", "duplicate primary", "wrong width"])(
    "%s invalidates the comparison for both layouts even when the primary is not repeated", async defect => {
      const work = await compareLayouts(defect, ["other"]);
      expect(work.packets.map(p => p.key.kind)).toEqual([VerifierKind.Perceptual, VerifierKind.Perceptual]);
      expect(work.uncaptured.map(p => p.key.kind)).toEqual([VerifierKind.Rendered, VerifierKind.Rendered]);
      expect(read().pass_1.exposed_material.some(m => m.ref.includes("comparison-"))).toBe(false);
    });

  test("a taller capture at the declared width keeps its framing in both comparisons", async () => {
    const work = await compareLayouts("tall");
    const rendered = work.packets.filter(p => p.key.kind === VerifierKind.Rendered);
    expect(rendered).toHaveLength(2);
    for (const packet of rendered) {
      const other = packet.keys.judged_captures!.find(c => c.state_id === "other" && c.viewport.w === 375);
      expect(other?.capture_viewport).toEqual({ w: 375, h: 1400 });
    }
  });

  test.each(["zero hash", "unconfirmed", "ambiguous legacy failure", "changed bytes", "stale sibling", "unconfirmed sibling"])(
    "%s cannot be exposed as evidence or judged", async defect => {
      const run = writeSummary();
      const summary = JSON.parse(readFileSync(run, "utf8")) as { captures: CaptureRecord[]; collection_failures?: unknown[] };
      const primary = summary.captures[1]!;
      if (defect === "zero hash") summary.captures[1] = { ...primary, screenshot_sha256: "0".repeat(64) };
      if (defect === "unconfirmed") summary.captures[1] = { ...primary, confirmed: false };
      if (defect === "ambiguous legacy failure") summary.collection_failures = [failure];
      if (defect === "changed bytes") writeFileSync(join(runDir, primary.screenshot), "an older run");
      if (defect.endsWith("sibling")) {
        const sibling = { ...primary, text_size_px: 20, screenshot: "other-size.png", confirmed: defect !== "unconfirmed sibling" };
        summary.captures.push(sibling);
        writeFileSync(join(runDir, sibling.screenshot), defect === "stale sibling" ? "stale" : PNG);
      }
      writeFileSync(run, JSON.stringify(summary));
      expect((await prepare(undefined, run)).code).toBe(0);
      expect(packetIds()).toEqual([]);
      expect(read().pass_1.exposed_material.filter(m => m.class === "rendered-evidence")).toEqual([]);
      expect((await quiet(["close-pass-1", "--crps", crps, "--review-id", REVIEW_ID])).code).toBe(0);
      expect(read().rows.map(row => row.verdict)).toEqual(["unverified"]);
    });

  test("an explicit confirmation survives a collection failure at another width", async () => {
    const run = writeSummary();
    const summary = JSON.parse(readFileSync(run, "utf8")) as { captures: CaptureRecord[] };
    summary.captures[0] = { ...summary.captures[0]!, confirmed: false };
    summary.captures[1] = { ...summary.captures[1]!, confirmed: true };
    writeFileSync(run, JSON.stringify({ ...summary, collection_failures: [failure] }));
    expect((await prepare(undefined, run)).code).toBe(0);
    expect(packetIds()).toHaveLength(1);
    expect(read().work?.uncaptured).toEqual([]);
  });

  function evidenceRun(kind: VerifierKind) {
    const run = writeSummary();
    const list = writeObligations("source-register-0423.md", { verifier_kinds: [kind] });
    const summary = JSON.parse(readFileSync(run, "utf8"));
    const checklist = JSON.parse(readFileSync(list, "utf8"));
    summary.run_id = "run-1";
    summary.engine_version = "0.1.0";
    summary.collector_version = "1";
    summary.budget.page_load_ms = 500;
    summary.page_load_timings = [{ state_id: "default", fixture_id: "foundation-chips", viewport: { w: 1280, h: 720 }, wall_ms: 500, explicit: true }];
    summary.inputs.obligation_list_ref = checklist.ledger_ref;
    summary.rows = checklist.obligations.map((o: { source_obligation_id: string; verifier_kinds: VerifierKind[] }) => {
      const visual = o.verifier_kinds[0] === kind;
      const row = measureRow(o.source_obligation_id, visual ? "desktop" : "mobile");
      return { ...row, contract: { ...row.contract, complete_meaning: visual ? "the toggle renders as one joined tab pair" : "control height ≥ 44" },
        ...(visual && { status: "unverified", unverified_reason: kind === VerifierKind.Perceptual ? "reviewer-unavailable" : "capability-unsupported",
          evidence: { ...row.evidence, snapshot_refs: [], observed: null,
            ...(kind === VerifierKind.Perceptual && { packet_ref: { packet_id: "routed", packet_version: "1" } }) },
          verifier: { ...row.verifier, kind, rule_id: "" } }),
        engine: { ...row.engine, instance_id: createPending({ ...row.contract, run_id: summary.run_id, verifier_kind: o.verifier_kinds[0]!, applicability: row.applicability as Parameters<typeof createPending>[0]["applicability"] }).instance_id } };
    });
    summary.captures = summary.captures.map((c: CaptureRecord) => ({ ...c, confirmed: true }));
    summary.reconciliation.rows_out = 2;
    writeFileSync(run, JSON.stringify(summary));
    return { run, list, summary };
  }

  async function sealedEvidence(kind: VerifierKind) {
    const { run, list, summary } = evidenceRun(kind);
    await throughPass1("2026-11-27T14:03:12.481Z", run, list);
    expect((await quiet(pass2Argv("2026-11-27T14:03:12.482Z"))).code).toBe(0);
    expect((await quiet(["pass2-record", "--crps", crps, "--review-id", REVIEW_ID, "--dispositions", writeFile("dispositions.json", JSON.stringify({ contract_gaps: [], complaint_dispositions: [] }))])).code).toBe(0);
    expect((await quiet(["record", "--crps", crps, "--review-id", REVIEW_ID])).code).toBe(0);
    const args = ["evidence", "--run", run, "--obligations", list];
    const review = [...args, "--session", sessionPath(), "--approved-reference", join(crps, "DSB-9200-prototype.html")];
    return { run, summary, args, review };
  }

  test("evidence indexes the screenshot for a desktop width derived only from a transition", async () => {
    const calibration = join(import.meta.dir, "..", "calibration");
    const controls = readFileSync(join(calibration, "inputs/controls.dvl"), "utf8");
    const contract = writeFile("controls.dvl", controls
      .replace("consumer: calibration;", "consumer: calibration; widths: 375 767 768 1280;")
      .replace("[mobile measure]", "[all measure]") +
      "\n@matrix { transition-only: advanced; viewports: 375x812; }\n");
    const checklist = JSON.parse(readFileSync(join(calibration, "inputs/obligations.json"), "utf8"));
    const id = "DSB-9200:C19";
    const advance = checklist.obligations.find((o: { source_obligation_id: string }) => o.source_obligation_id === id);
    advance.applicability.viewport = "both";
    const list = writeFile("obligations.json", JSON.stringify(checklist));
    const result = await cli(["run", "--contract", contract, "--obligations", list,
      "--profile", join(calibration, "profile/frozen-profile-v1.json"), "--fixture", "faithful", "--out", runDir]);
    expect(result.code, result.stderr).toBe(0);
    const run = join(runDir, "design-verify.json");
    const summary = decodeRunSummary(JSON.parse(readFileSync(run, "utf8")));
    if (!summary.ok) throw Error(summary.error.message);
    const row = summary.value.rows.find(r => r.contract.source_obligation_id === id && r.applicability.viewport === "desktop");
    expect(row).toMatchObject({ status: "pass", applicability: { state: "default" } });
    const index = await quiet(["evidence", "--run", run, "--obligations", list]);
    expect(index.code, index.out).toBe(0);
    expect(JSON.parse(index.out).passed).toContainEqual(expect.objectContaining({
      source_obligation_id: id, viewport: "desktop", instance_id: row!.engine.instance_id,
    }));
    const capture = summary.value.captures.find(c => c.state_id === "default" && c.viewport.w === 1280);
    expect(capture?.confirmed).toBe(true);
    expect(row!.evidence.artifact_paths.map(file => basename(file))).toContain(capture!.screenshot);
    const png = readFileSync(join(runDir, capture!.screenshot));
    expect(sha(png)).toBe(capture!.screenshot_sha256);
    expect(png.readUInt32BE(16)).toBe(1280);
  }, 30000);

  test("a mechanical pass needs its cited screenshot and layout even when the remaining capture count agrees", async () => {
    const { run, summary, review } = await sealedEvidence(VerifierKind.Rendered);
    expect((await quiet(review)).code).toBe(0);
    const mobile = summary.captures.shift();
    summary.costs.captures = summary.captures.length;
    rmSync(join(runDir, mobile.screenshot));
    writeFileSync(run, JSON.stringify(summary));
    expect((await quiet(review)).code).toBe(2);
    summary.rows[0].evidence.artifact_paths = [summary.captures[0].screenshot];
    writeFileSync(run, JSON.stringify(summary));
    expect((await quiet(review)).code).toBe(2);
  });

  test.each([
    ["open", "not-a-gap", "buttons align", 0],
    ["open", "filed-as-contract-change", "buttons align", 0],
    ["not-a-gap", "open", "buttons align", 1],
    ["open", "not-a-gap", "different promise", 1],
    ["not-a-gap", "unresolved", "buttons align", 1],
  ] as const)("repair gap history %s then %s for %s", async (first, last, promise, expected) => {
    const { run, list } = evidenceRun(VerifierKind.Perceptual);
    const reference = join(crps, "DSB-9200-prototype.html");
    const second = "repair";
    async function seal(id: string, disposition: string, missing_promise: string) {
      const args = ["--crps", crps, "--review-id", id];
      const gap = { surface: "modal", state: "connected", viewport: "mobile", missing_promise, disposition, rationale: id };
      const file = writeFile("dispositions.json", JSON.stringify({ contract_gaps: [gap], complaint_dispositions: [] }));
      expect((await quiet(["pass2", ...args, "--opened-at", "2026-11-27T14:03:12.482Z", "--complaints", writeFile("complaints.md", "toggle")])).code).toBe(0);
      expect((await quiet(["pass2-record", ...args, "--dispositions", file])).code).toBe(0);
      expect((await quiet(["record", ...args])).code).toBe(0);
    }
    await throughPass1("2026-11-27T14:03:12.481Z", run, list, "pass");
    await seal(REVIEW_ID, first, "buttons align");
    const out = join(dir, "repair-packets");
    expect((await quiet(["prepare", "--crps", crps, "--review-id", second, "--run", run, "--obligations", list,
      "--approved-reference", reference, "--packets-out", out, "--changed-only", "--prior-session", REVIEW_ID, "--judged-by", "independent"])).code).toBe(0);
    await closePass1(second, packetIds(out), "2026-11-27T14:03:12.481Z");
    await seal(second, last, promise);
    const repair = reviewPaths(crps, second).session;
    const current = JSON.parse(readFileSync(repair, "utf8"));
    const previous = JSON.parse(readFileSync(sessionPath(), "utf8"));
    // Set distinct instants even on a clock with coarse resolution.
    current.seal.sealed_at = new Date(Date.parse(previous.seal.sealed_at) + 1000).toISOString();
    writeFileSync(repair, JSON.stringify(current));
    const audit = () => quiet(["evidence", "--run", run, "--obligations", list, "--session", [repair, sessionPath()].join(","), "--approved-reference", reference]);
    const result = await audit();
    expect(result.code).toBe(expected);
    expect(JSON.parse(result.out).gaps).toHaveLength(expected);
    if (promise === "buttons align") {
      current.seal.sealed_at = previous.seal.sealed_at;
      writeFileSync(repair, JSON.stringify(current));
      expect((await audit()).code).toBe(2);
    }
  });

  test.each(["pass", "unverified"])("a changed-only repair after %s may close a complaint without losing earlier answers", async verdict => {
    const { run, list, summary } = evidenceRun(VerifierKind.Perceptual);
    const reference = join(crps, "DSB-9200-prototype.html");
    const secondId = "repair";
    const second = reviewPaths(crps, secondId).session;
    const audit = (...sessions: string[]) => quiet(["evidence", "--run", run, "--obligations", list, "--session", sessions.join(","), "--approved-reference", reference]);
    async function seal(reviewId: string, disposition: string, justifying_rows: string[]) {
      const args = ["--crps", crps, "--review-id", reviewId];
      const record = { contract_gaps: [], complaint_dispositions: [{ complaint_ref: "toggle", disposition, justifying_rows }] };
      expect((await quiet(["pass2", ...args, "--opened-at", "2026-11-27T14:03:12.482Z", "--complaints", writeFile("complaints.md", "toggle")])).code).toBe(0);
      expect((await quiet(["pass2-record", ...args, "--dispositions", writeFile("dispositions.json", JSON.stringify(record))])).code).toBe(0);
      expect((await quiet(["record", ...args])).code).toBe(0);
      // Use distinct instants without waiting for the system clock to tick.
      const file = reviewPaths(crps, reviewId).session;
      const session = JSON.parse(readFileSync(file, "utf8"));
      session.seal.sealed_at = reviewId === REVIEW_ID ? "2026-11-27T14:03:13.000Z" : "2026-11-27T14:03:14.000Z";
      writeFileSync(file, JSON.stringify(session));
    }
    await throughPass1("2026-11-27T14:03:12.481Z", run, list, verdict);
    await seal(REVIEW_ID, "open", []);
    expect((await audit(sessionPath())).code).toBe(1);
    const args = ["--crps", crps, "--review-id", secondId];
    const out = join(dir, "second-packets");
    const prepared = await quiet(["prepare", ...args, "--run", run, "--obligations", list, "--approved-reference", reference,
      "--packets-out", out, "--changed-only", "--prior-session", REVIEW_ID, "--judged-by", "independent"]);
    expect(prepared.code).toBe(0);
    const packets = packetIds(out);
    expect(packets).toHaveLength(verdict === "unverified" ? 1 : 0);
    await closePass1(secondId, packets, "2026-11-27T14:03:12.481Z");
    await seal(secondId, "closed-by-current-evidence", [summary.rows[0].engine.instance_id]);
    const chain = await audit(second, sessionPath());
    expect(chain.code).toBe(0);
    expect(JSON.parse(chain.out).visual).toMatchObject([{ status: "pass", session_id: verdict === "pass" ? REVIEW_ID : secondId }]);
    if (!packets.length) {
      expect((await audit(second)).code).toBe(1);
      const unnamed = JSON.parse(readFileSync(second, "utf8"));
      unnamed.judged_by = "pending";
      writeFileSync(second, JSON.stringify(unnamed));
      expect((await audit(second, sessionPath())).code).toBe(2);
    }
  });

  test.each([VerifierKind.Rendered, VerifierKind.Perceptual])("evidence indexes a sealed independent %s review without changing a verdict or trusting stale images", async kind => {
    const { run, summary, args, review } = await sealedEvidence(kind);
    const before = readFileSync(run, "utf8");
    const result = await quiet(review);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out).visual).toMatchObject([{ status: "pass", session_id: REVIEW_ID, judged_by: "claude-opus-fresh-context" }]);
    expect((await quiet(args)).code).toBe(1);
    const sealed = readFileSync(sessionPath(), "utf8");
    for (const change of ["over-budget", "raised-limit", "dropped-load", "missing-row", "unconfirmed", "empty", "failed", "mismatched-run", "unconfirmed-other", "dropped-other", "mismatched-engine", "missing-result", "wrong-count", "missing-packet", "visual-rule"]) {
      const raw = JSON.parse(before);
      if (change === "missing-packet") {
        raw.rows[1].unverified_reason = "reviewer-unavailable";
        delete raw.rows[1].evidence.packet_ref;
      }
      if (change === "visual-rule") raw.rows[1].verifier.rule_id = "unrelated";
      if (change === "over-budget") raw.page_load_timings[0].wall_ms = 501;
      if (change === "raised-limit") raw.budget.page_load_ms = 600;
      if (change === "dropped-load") raw.page_load_timings = [];
      if (change === "missing-row") raw.rows.shift();
      if (change === "unconfirmed") raw.captures[1].confirmed = false;
      if (change === "empty") raw.captures = [];
      if (change === "failed") raw.rows[0].status = "fail";
      if (change === "unconfirmed-other") raw.captures[0].confirmed = false;
      if (change === "dropped-other") raw.captures.shift();
      if (change === "mismatched-engine") raw.engine_version = "0.0.1";
      if (change === "missing-result") raw.rows[0].evidence.observed = null;
      if (change === "wrong-count") raw.reconciliation.obligations_in = 1;
      if (change === "mismatched-run") raw.rows[0].evidence.run_id = "another";
      writeFileSync(run, JSON.stringify(raw));
      expect({ change, accepted: (await quiet(review)).code === 0 }).toEqual({ change, accepted: false });
    }
    writeFileSync(run, before);
    for (const change of ["seal", "leak", "reviewer", "exposure", "verdict", "question", "old", "packet", "complaints", "header", "open", "open-gap", "unknown", "omitted", "pending", "independence"]) {
      const s = JSON.parse(sealed);
      if (change === "seal") s.seal = null;
      if (change === "leak") s.pass_2.opened_at = s.pass_1.recorded_at;
      if (change === "reviewer") s.judged_by = "grove-polecat";
      if (change === "exposure") s.pass_1.exposed_material = [];
      if (change === "packet") s.pass_1.exposed_material = s.pass_1.exposed_material.filter((m: { class: string }) => m.class !== "packet");
      if (change === "complaints") s.pass_2.exposed_material = [];
      if (change === "header") s.pass_1.ledger_sha256 = null;
      if (change === "open-gap") s.contract_gaps = [{ surface: "s", state: "default", viewport: "desktop",
        missing_promise: "scrolling", disposition: "open" }];
      if (change === "open") s.complaint_dispositions = [{ complaint_ref: "toggle", disposition: "open", justifying_rows: [] }];
      if (change === "unknown") s.complaint_dispositions = [{ complaint_ref: "toggle", disposition: "closed-by-current-evidence", justifying_rows: ["unknown"] }];
      if (change === "omitted") delete s.complaint_dispositions;
      if (change === "pending") s.judged_by = " pending ";
      if (change === "independence") s.independence = "not-established";
      if (change === "verdict") s.rows[0].verdict = "fail";
      if (change === "question") s.rows[0].question_sha256 = "1".repeat(64);
      if (change === "old") delete s.rows[0].question_sha256;
      if (change === "question" || change === "old") s.seal.rows_sha256 = sealRows(s.rows);
      writeFileSync(sessionPath(), JSON.stringify(s));
      expect({ change, accepted: (await quiet(review)).code === 0 }).toEqual({ change, accepted: false });
    }
    expect((await quiet([...review.slice(0, -1), writeFile("wrong-reference.html", "changed")])).code).toBe(2);
    const prior = JSON.parse(sealed);
    prior.session_id = "previous";
    prior.rows[0].verdict = "fail";
    prior.seal.rows_sha256 = sealRows(prior.rows);
    const earlier = writeFile("earlier.json", JSON.stringify(prior));
    const chain = review.map(arg => arg === sessionPath() ? `${arg},${earlier}` : arg);
    writeFileSync(sessionPath(), sealed);
    expect((await quiet(chain)).code).toBe(2); // conflicting answers to the same question
    prior.rows[0].question_sha256 = "3".repeat(64);
    prior.seal.rows_sha256 = sealRows(prior.rows);
    writeFileSync(earlier, JSON.stringify(prior));
    expect((await quiet(chain)).code).toBe(0); // only the new answer is current
    const closed = JSON.parse(sealed);
    closed.complaint_dispositions = [{ complaint_ref: "toggle", disposition: "closed-by-current-evidence", justifying_rows: [summary.rows[0].engine.instance_id] }];
    writeFileSync(sessionPath(), JSON.stringify(closed));
    expect((await quiet(review)).code).toBe(0);
    // The latest sealed disposition wins regardless of argument order. Its
    // citations still refer to the ledger the reviewer saw in that session.
    const original = JSON.parse(before);
    original.run_id = "run-0";
    for (const row of original.rows) {
      row.evidence.run_id = original.run_id;
      row.engine.instance_id = createPending({ ...row.contract, run_id: original.run_id, verifier_kind: row.verifier.kind, applicability: row.applicability }).instance_id;
    }
    const originalPath = writeFile("prior-run.json", JSON.stringify(original));
    prior.pass_1.ledger_sha256 = sha(JSON.stringify(original));
    prior.seal.sealed_at = "2027-01-01T00:01:00.000Z";
    prior.complaint_dispositions = [{ complaint_ref: "toggle", disposition: "open", justifying_rows: [] }];
    closed.seal.sealed_at = "2027-01-02T00:01:00.000Z";
    writeFileSync(earlier, JSON.stringify(prior));
    writeFileSync(sessionPath(), JSON.stringify(closed));
    expect((await quiet(chain)).code).toBe(0);
    expect((await quiet(chain.map(arg => arg === `${sessionPath()},${earlier}` ? `${earlier},${sessionPath()}` : arg))).code).toBe(0);
    prior.seal.sealed_at = closed.seal.sealed_at;
    writeFileSync(earlier, JSON.stringify(prior));
    expect((await quiet(chain)).code).toBe(2);
    prior.seal.sealed_at = "2027-01-03T00:01:00.000Z";
    writeFileSync(earlier, JSON.stringify(prior));
    expect((await quiet(chain)).code).toBe(1);
    prior.seal.sealed_at = "2027-01-01T00:01:00.000Z";
    prior.complaint_dispositions = [{ complaint_ref: "toggle", disposition: "closed-by-current-evidence", justifying_rows: [original.rows[0].engine.instance_id] }];
    writeFileSync(earlier, JSON.stringify(prior));
    writeFileSync(sessionPath(), sealed);
    expect((await quiet(chain)).code).toBe(2);
    const withPrior = [...chain, "--prior-run", originalPath];
    expect((await quiet(withPrior)).code).toBe(0);
    prior.complaint_dispositions[0].justifying_rows = [summary.rows[0].engine.instance_id];
    writeFileSync(earlier, JSON.stringify(prior));
    expect((await quiet(withPrior)).code).toBe(2);
    const failed = JSON.parse(sealed);
    failed.rows[0].verdict = "fail";
    failed.seal.rows_sha256 = sealRows(failed.rows);
    writeFileSync(sessionPath(), JSON.stringify(failed));
    const resultFail = await quiet(review);
    expect(resultFail.code).toBe(1);
    expect(JSON.parse(resultFail.out).visual[0].status).toBe("fail");
    writeFileSync(sessionPath(), sealed);
    writeFileSync(join(runDir, "screenshot-default-desktop.png"), BLACK_PNG);
    const stale = await quiet(review);
    expect(stale.code).toBe(1);
    expect(JSON.parse(stale.out).visual[0].status).toBe("unverified");
    expect(readFileSync(run, "utf8")).toBe(before);
    expect(readFileSync(sessionPath(), "utf8")).toBe(sealed);
  });

  test("record refuses a screenshot overwritten after review", async () => {
    await throughPass1("2026-11-27T14:03:12.481Z");
    expect((await quiet(pass2Argv(null))).code).toBe(0);
    expect((await quiet(["pass2-record", "--crps", crps, "--review-id", REVIEW_ID, "--dispositions", writeFile("dispositions.json", JSON.stringify({ contract_gaps: [], complaint_dispositions: [] }))])).code).toBe(0);
    writeFileSync(join(runDir, "screenshot-default-desktop.png"), "another run");
    const result = await quiet(["record", "--crps", crps, "--review-id", REVIEW_ID]);
    expect(result.code).toBe(2);
    expect(result.out).toContain("screenshot-default-desktop.png");
    expect(read().seal).toBeNull();
  });
});

describe("review-packets pass2 — the open time (spec-0656 R25–R28; ADR-0092:PA-7 D28)", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "review-pass2-"));
    crps = join(dir, "CRPS-0656-test");
    runDir = join(dir, ".design-verify", "obligations-foundation");
    packetsOut = join(dir, ".design-verify", "packets");
    for (const d of [crps, runDir, packetsOut]) mkdirSync(d, { recursive: true });
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("spec-0656 AC17 with no --opened-at, pass2 records the current instant in UTC with milliseconds, and a Pass 1 closed earlier reads independent", async () => {
    await throughPass1("2026-01-01T00:00:00.000Z");
    const before = Date.now();
    const res = await quiet(pass2Argv(null));
    const after = Date.now();
    expect(res.code).toBe(0);
    const s = recorded();
    const opened = s.pass_2?.opened_at ?? "";
    expect(opened).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Date.parse(opened)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(opened)).toBeLessThanOrEqual(after);
    expect(s.independence).toBe(Independence.Established);
  });

  test("spec-0656 AC18 a lossy or malformed --opened-at is refused naming the form, and the session file is left byte-identical", async () => {
    await throughPass1("2026-11-27T14:03:12.481Z");
    for (const bad of ["2026-11-27T14:03:12Z", "2026-11-27T14:03:12.4Z", "2026-11-27T14:03:12.48Z", "2026-11-27T14:03:12.481+00:00", "2026-11-27 14:03:12.481Z", "not-a-time", ""]) {
      const bytes = readFileSync(sessionPath());
      const res = await quiet(pass2Argv(bad));
      expect({ bad, refused: res.code !== 0 }).toEqual({ bad, refused: true });
      expect({ bad, names: res.out.includes(FORM) }).toEqual({ bad, names: true });
      expect({ bad, same: readFileSync(sessionPath()).equals(bytes) }).toEqual({ bad, same: true });
    }
    // Control: the same session accepts the form it names.
    expect((await quiet(pass2Argv("2026-11-27T14:03:12.482Z"))).code).toBe(0);
  });

  test("spec-0656 AC19 Pass 2 opened one millisecond after Pass 1 closed reads independent", async () => {
    await throughPass1("2026-11-27T14:03:12.481Z");
    expect((await quiet(pass2Argv("2026-11-27T14:03:12.482Z"))).code).toBe(0);
    expect(recorded().pass_2?.opened_at).toBe("2026-11-27T14:03:12.482Z");
    expect(recorded().independence).toBe(Independence.Established);
  });

  test("spec-0656 AC19 Pass 2 opened at the same millisecond Pass 1 closed does not read independent (strict comparison)", async () => {
    await throughPass1("2026-11-27T14:03:12.481Z");
    expect((await quiet(pass2Argv("2026-11-27T14:03:12.481Z"))).code).toBe(0);
    expect(recorded().independence).toBe(Independence.NotEstablished);
  });

  test("spec-0656 Q4 more than three fractional digits is accepted", async () => {
    await throughPass1("2026-11-27T14:03:12.481Z");
    expect((await quiet(pass2Argv("2026-11-27T14:03:12.4825Z"))).code).toBe(0);
    expect(recorded().pass_2?.opened_at).toBe("2026-11-27T14:03:12.4825Z");
  });
});

describe("review-packets — the session file is written one entry per line", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "review-compact-"));
    crps = join(dir, "CRPS-0656-test");
    runDir = join(dir, ".design-verify", "obligations-foundation");
    packetsOut = join(dir, ".design-verify", "packets");
    for (const d of [crps, runDir, packetsOut]) mkdirSync(d, { recursive: true });
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // NOTE a sealed session is committed and read by its decoder; under indented JSON each judged row took about twenty
  // lines, and no line starts with a whole row object.
  test("each judged row is one line, and the session still decodes and seals", async () => {
    await throughPass1("2026-11-27T14:03:12.481Z");
    expect((await quiet(pass2Argv("2026-11-27T14:03:12.482Z"))).code).toBe(0);
    expect((await quiet(["pass2-record", "--crps", crps, "--review-id", REVIEW_ID, "--dispositions", writeFile("dispositions.json", JSON.stringify({ contract_gaps: [], complaint_dispositions: [] }))])).code).toBe(0);
    expect((await quiet(["record", "--crps", crps, "--review-id", REVIEW_ID])).code).toBe(0);
    const text = readFileSync(sessionPath(), "utf8");
    const s = JSON.parse(text) as { rows: unknown[]; seal: unknown };
    expect(s.seal).not.toBeNull();
    expect(s.rows.length).toBeGreaterThan(0);
    const rowLines = text.split("\n").filter((l) => l.trim().startsWith('{"obligation_id"'));
    expect(rowLines.map((l) => JSON.parse(l.trim().replace(/,$/, "")) as unknown)).toEqual(s.rows);
    expect(text.split("\n")[1]).toMatch(/^  "session_id": /);
  });
});

describe("review-packets prepare — the register's extension picks its reader (spec-0656 R22, R23; ADR-0092:PA-7 D27, plan-0656 KTD6)", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "review-register-"));
    crps = join(dir, "CRPS-0656-test");
    runDir = join(dir, ".design-verify", "obligations-foundation");
    packetsOut = join(dir, ".design-verify", "packets");
    for (const d of [crps, runDir, packetsOut]) mkdirSync(d, { recursive: true });
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("spec-0656 R22 a Markdown register does not refuse prepare", async () => {
    const register = writeFile("source-register-0423.md", "# Source register\n\n| row | meaning |\n|---|---|\n| C22 | one joined pair |\n");
    const res = await prepare(writeObligations(register));
    expect(res.code).toBe(0);
    expect(packetIds().length).toBeGreaterThanOrEqual(1);
  });

  test("spec-0656 R23 a .json register that does not decode still refuses prepare, and writes no session", async () => {
    const register = writeFile("source-register-0423.json", "{ not json");
    const res = await prepare(writeObligations(register));
    expect(res.code).not.toBe(0);
    expect(existsSync(sessionPath())).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// ADR-0092:D31 — a changed question re-opens a judgment. `--changed-only` reused a sealed `pass` by pixels, fixture and
// rule alone, so a row whose question D29 narrowed kept the verdict given to the whole claim. Plausible violators: no
// question key at all; a key that moves on every run (a timestamp or path in it); a legacy row with no key that is
// re-asked anyway (a re-judge storm on every old session).
// ---------------------------------------------------------------------------------------------

describe("review-packets prepare --changed-only — a changed question or capture is judged again", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "review-question-key-"));
    crps = join(dir, "CRPS-0656-test");
    runDir = join(dir, ".design-verify", "obligations-foundation");
    packetsOut = join(dir, ".design-verify", "packets");
    for (const d of [crps, runDir, packetsOut]) mkdirSync(d, { recursive: true });
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function throughPass2(run?: string, obligations?: string) {
    await throughPass1("2026-11-27T14:03:12.481Z", run, obligations);
    expect((await quiet(pass2Argv("2026-11-27T14:03:12.482Z"))).code).toBe(0);
    expect((await quiet(["pass2-record", "--crps", crps, "--review-id", REVIEW_ID, "--dispositions", writeFile("dispositions.json", JSON.stringify({ contract_gaps: [], complaint_dispositions: [] }))])).code).toBe(0);
  }
  const record = () => quiet(["record", "--crps", crps, "--review-id", REVIEW_ID]);
  async function sealed(run?: string, obligations?: string) {
    await throughPass2(run, obligations);
    expect((await record()).code).toBe(0);
  }
  const again = (c22: Record<string, unknown>, reviewId: string, route?: string[]) =>
    quiet(["prepare", "--crps", crps, "--run", join(runDir, "design-verify.json"), "--obligations", writeObligations(undefined, c22, route), "--approved-reference", join(crps, "DSB-9200-prototype.html"), "--review-id", reviewId, "--packets-out", join(dir, `packets-${reviewId}`), "--changed-only", "--prior-session", REVIEW_ID]);

  function withSibling(state = "default") {
    const run = writeSummary();
    const summary = JSON.parse(readFileSync(run, "utf8")) as { captures: CaptureRecord[] };
    const sibling = { ...summary.captures[1]!, state_id: state, viewport: { w: 768, h: 720 }, screenshot: "other.png", screenshot_sha256: sha(BLACK_PNG) };
    summary.captures.push(sibling);
    writeFileSync(join(runDir, sibling.screenshot), BLACK_PNG);
    writeFileSync(run, JSON.stringify(summary));
    return { run, summary, sibling };
  }

  const independent = { applicability: { surface: "toggle", state: "default", viewport: "any", consumer: "doc-components" } };
  const routeStates = ["default", "advanced"];
  // A per-layout run can add desktop captures for only one of the two states.
  // The summary lists the widest first, but only the mobile viewport is shared.
  function crossingLayouts(change: Partial<CaptureRecord> = {}) {
    const { run, summary, sibling } = withSibling("advanced");
    const mobile = summary.captures[0]!;
    const desktop = { ...summary.captures[1]!, state_id: "advanced" };
    const shared = { ...sibling, viewport: mobile.viewport, text_size_px: 16, ...change };
    summary.captures = [desktop, mobile, shared];
    writeFileSync(run, JSON.stringify(summary));
    return { run, summary, shared };
  }

  test("an any route judges both states at the common viewport and reopens when that pair changes", async () => {
    const { run, summary, shared } = crossingLayouts();
    await sealed(run, writeObligations(undefined, independent, routeStates));
    const session = JSON.parse(readFileSync(sessionPath(), "utf8")) as NonNullable<Session>;
    expect(session.rows[0]?.judged_captures?.map(c => [c.state_id, c.viewport, c.text_size_px])).toEqual([
      ["default", { w: 375, h: 812 }, 16],
      ["advanced", { w: 375, h: 812 }, 16],
    ]);
    expect((await again(independent, "same", routeStates)).out).toContain("1 row(s) reused");
    writeFileSync(join(runDir, shared.screenshot), PNG);
    shared.screenshot_sha256 = sha(PNG);
    writeFileSync(run, JSON.stringify(summary));
    expect((await again(independent, "repainted", routeStates)).out).toContain("prepared 1 packet(s)");
  });

  test.each(["width", "height", "text", "confirmation"] as const)("an any route without a verified common viewport (%s) stays unverified", async defect => {
    const changes = {
      width: { viewport: { w: 390, h: 812 } },
      height: { viewport: { w: 375, h: 800 } },
      text: { text_size_px: 20 },
      confirmation: { confirmed: false },
    };
    const { run } = crossingLayouts(changes[defect]);
    await throughPass1("2026-11-27T14:03:12.481Z", run, writeObligations(undefined, independent, routeStates));
    expect(packetIds()).toEqual([]);
    const session = JSON.parse(readFileSync(sessionPath(), "utf8")) as NonNullable<Session>;
    expect(session.rows.map(row => row.verdict)).toEqual(["unverified"]);
    expect(session.rows[0]?.rationale).toContain(defect === "confirmation" ? "lacks confirmation of advanced" : "common viewport and text size");
    expect(session.pass_1.exposed_material.filter(m => m.class === "rendered-evidence")).toEqual([]);
  });

  test("the empty stage alone cannot issue a populated inventory packet at either width", async () => {
    const both = { applicability: { ...independent.applicability, viewport: "both" } };
    const route = ["default", "populated-feed", "open-transcript"];
    await throughPass1("2026-11-27T14:03:12.481Z", writeSummary(), writeObligations(undefined, both, route));
    expect(packetIds()).toEqual([]);
    const session = JSON.parse(readFileSync(sessionPath(), "utf8")) as NonNullable<Session>;
    expect(session.rows.map(row => row.verdict)).toEqual(["unverified", "unverified"]);
    for (const row of session.rows) expect(row.rationale).toContain("populated-feed,open-transcript");
  });

  test("a valid new 768px image reopens a pass even when the primary 1280px image is unchanged", async () => {
    const { run, summary, sibling } = withSibling();
    await sealed(run);
    expect((await again({}, "same")).out).toContain("1 row(s) reused");
    writeFileSync(join(runDir, sibling.screenshot), PNG);
    sibling.screenshot_sha256 = sha(PNG);
    writeFileSync(run, JSON.stringify(summary));
    const result = await again({}, "repainted");
    expect(result.code).toBe(0);
    expect(result.out).toContain("prepared 1 packet(s)");
    expect(result.out).toContain("0 row(s) reused");
  });

  test("record keeps both images and seals the capture identities on the row", async () => {
    const { run, sibling } = withSibling();
    await sealed(run);
    const { reviewDir } = reviewPaths(crps, REVIEW_ID);
    expect(readdirSync(reviewDir).filter(f => f.endsWith(".png")).sort()).toEqual([`${sha(PNG)}.png`, `${sibling.screenshot_sha256}.png`].sort());
    const session = JSON.parse(readFileSync(sessionPath(), "utf8"));
    expect(session.rows[0].judged_captures).toEqual([
      { state_id: "default", viewport: { w: 1280, h: 720 }, text_size_px: 16, screenshot_sha256: sha(PNG), ref: join(runDir, "screenshot-default-desktop.png") },
      { state_id: "default", viewport: sibling.viewport, text_size_px: 16, screenshot_sha256: sibling.screenshot_sha256, ref: join(runDir, sibling.screenshot) },
    ]);
    session.rows[0].judged_captures[1].viewport.w++;
    writeFileSync(sessionPath(), JSON.stringify(session));
    expect((await again({}, "tampered")).out).toContain("rows do not match their seal");
  });

  test.each(["changed bytes", "removed exposure"])("record refuses a sibling with %s before placing any image", async defect => {
    const { run, sibling } = withSibling();
    await throughPass2(run);
    if (defect === "changed bytes") writeFileSync(join(runDir, sibling.screenshot), PNG);
    else {
      const session = JSON.parse(readFileSync(sessionPath(), "utf8"));
      session.pass_1.exposed_material.pop();
      writeFileSync(sessionPath(), JSON.stringify(session));
    }
    expect((await record()).code).toBe(2);
    expect(readdirSync(reviewPaths(crps, REVIEW_ID).reviewDir)).toEqual([`${REVIEW_ID}.json`]);
    expect(JSON.parse(readFileSync(sessionPath(), "utf8")).seal).toBeNull();
  });

  test.each(["routed", "per-state"])("a changed second state reopens every %s compound judgment", async mode => {
    const { run, summary, sibling } = withSibling("pressed");
    const route = mode === "routed" ? ["default", "pressed"] : undefined;
    const c22 = { applicability: { surface: "toggle", state: "default,pressed", viewport: "desktop", consumer: "doc-components" } };
    await sealed(run, writeObligations(undefined, c22, route));
    expect((await again(c22, "same", route)).out).toContain("2 row(s) reused");
    writeFileSync(join(runDir, sibling.screenshot), PNG);
    sibling.screenshot_sha256 = sha(PNG);
    writeFileSync(run, JSON.stringify(summary));
    const changed = await again(c22, "changed", route);
    expect(changed.out).toContain("prepared 2 packet(s)");
    expect(changed.out).toContain("0 row(s) reused");
  });

  test.each(["removed", "added", "width", "height", "text", "framing"] as const)("a capture change (%s) matters even when the image hashes stay fixed", async label => {
    const { run, summary, sibling } = withSibling();
    await sealed(run);
    const primary = summary.captures[1]!;
    const cases = {
      removed: [primary],
      added: [primary, sibling, { ...sibling, text_size_px: 20 }],
      width: [primary, { ...sibling, viewport: { w: 800, h: 720 } }],
      height: [primary, { ...sibling, viewport: { w: 768, h: 800 } }],
      text: [primary, { ...sibling, text_size_px: 20 }],
      framing: [primary, { ...sibling, capture_viewport: { w: 768, h: 900 } }],
    };
    writeFileSync(run, JSON.stringify({ ...summary, captures: cases[label] }));
    expect((await again({}, label)).out).toContain("prepared 1 packet(s)");
  });

  test("a different binding state reopens a single-image route even under identical pixels", async () => {
    const { run, summary, sibling } = withSibling("pressed");
    await sealed(run, writeObligations(undefined, {}, ["pressed"]));
    sibling.state_id = "released";
    writeFileSync(run, JSON.stringify(summary));
    expect((await again({}, "remapped", ["released"])).out).toContain("prepared 1 packet(s)");
  });

  test("an old primary-only row cannot prove that all the current images were judged", async () => {
    const { run } = withSibling();
    await sealed(run);
    const s = JSON.parse(readFileSync(sessionPath(), "utf8"));
    delete s.rows[0].judged_captures;
    s.seal.rows_sha256 = sealRows(s.rows);
    writeFileSync(sessionPath(), JSON.stringify(s));
    expect((await again({}, "incomplete")).out).toContain("prepared 1 packet(s)");
  });

  test("renaming files, changing timings or spelling out the default text size keeps the judgment", async () => {
    const { run, summary, sibling } = withSibling();
    await sealed(run);
    sibling.screenshot = "renamed.png";
    sibling.wall_ms++;
    writeFileSync(join(runDir, sibling.screenshot), BLACK_PNG);
    writeFileSync(run, JSON.stringify({ ...summary, captures: summary.captures.map(c => ({ ...c, text_size_px: 16 })) }));
    expect((await again({}, "renamed")).out).toContain("1 row(s) reused");
  });

  test("each sealed row carries its question's hash", async () => {
    await sealed();
    const rows = (JSON.parse(readFileSync(sessionPath(), "utf8")) as { rows: { question_sha256?: string }[] }).rows;
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.question_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  test("stale screenshot bytes prevent changed-only reuse of a sealed pass", async () => {
    await sealed();
    writeFileSync(join(runDir, "screenshot-default-desktop.png"), "an earlier run");
    const result = await again({}, "stale");
    expect(result.code).toBe(0);
    expect(result.out).toContain("1 reviewer key(s) without a capture");
    expect(result.out).toContain("0 row(s) reused");
  });

  test("an unchanged question is reused; a reviewer-only part added since is asked again", async () => {
    await sealed();
    const same = await again({}, "session-b");
    expect(same.code).toBe(0);
    expect(same.out).toContain("prepared 0 packet(s)");
    const narrowed = await again({ reviewer_only: "The pair reads as one control at a glance." }, "session-c");
    expect(narrowed.code).toBe(0);
    expect(narrowed.out).toMatch(/prepared [1-9]\d* packet\(s\)/);
  });

  test("control: a row sealed before the key (no question_sha256) is still reused on its other keys", async () => {
    await sealed();
    const s = JSON.parse(readFileSync(sessionPath(), "utf8")) as { rows: Record<string, unknown>[]; seal: { rows_sha256: string } };
    for (const r of s.rows) delete r["question_sha256"];
    s.seal.rows_sha256 = sealRows(s.rows as unknown as Parameters<typeof sealRows>[0]);
    writeFileSync(sessionPath(), JSON.stringify(s) + "\n");
    const res = await again({ reviewer_only: "The pair reads as one control at a glance." }, "session-b");
    expect(res.code).toBe(0);
    expect(res.out).toContain("prepared 0 packet(s)");
  });
});

// ---------------------------------------------------------------------------------------------
// pass2-record stores only what `record` seals. Before this, the dispositions file was checked field by field and then
// stored whole: a complaint disposition carrying a `note` (PR #1096) was recorded, and `record` then refused to seal
// with no field named, because the sealed session decodes with excess properties refused. Plausible violators: a check
// that tolerates unknown keys; a refusal that names no path; a refusal that still writes the session file; a check so
// strict that the documented shape (open dispositions with no rows, a gap with a null disposition) is refused.
// ---------------------------------------------------------------------------------------------

describe("review-packets pass2-record — the dispositions file is the shape record seals", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "review-pass2-record-"));
    crps = join(dir, "CRPS-0656-test");
    runDir = join(dir, ".design-verify", "obligations-foundation");
    packetsOut = join(dir, ".design-verify", "packets");
    for (const d of [crps, runDir, packetsOut]) mkdirSync(d, { recursive: true });
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const gap = { surface: "toggle", state: "default", viewport: "desktop", missing_promise: "the pair's gap", disposition: null };
  const complaint = { complaint_ref: "complaints.md#1", disposition: "open", justifying_rows: [] };
  const record = (dispositions: unknown) => quiet(["pass2-record", "--crps", crps, "--review-id", REVIEW_ID, "--dispositions", writeFile("dispositions.json", JSON.stringify(dispositions) + "\n")]);
  async function throughPass2() {
    await throughPass1("2026-11-27T14:03:12.481Z");
    expect((await quiet(pass2Argv("2026-11-27T14:03:12.482Z"))).code).toBe(0);
  }

  test("a field the sealed session does not carry is refused by its path, and the session file is left byte-identical", async () => {
    await throughPass2();
    const cases: { readonly dispositions: unknown; readonly path: string }[] = [
      { dispositions: { contract_gaps: [gap], complaint_dispositions: [{ ...complaint, note: "seen on the 768 capture" }] }, path: "dispositions.complaint_dispositions.0.note" },
      { dispositions: { contract_gaps: [{ ...gap, cited_rows: ["r1"] }], complaint_dispositions: [complaint] }, path: "dispositions.contract_gaps.0.cited_rows" },
      { dispositions: { contract_gaps: [gap], complaint_dispositions: [complaint], notes: "free text" }, path: "dispositions.notes" },
    ];
    for (const { dispositions, path } of cases) {
      const bytes = readFileSync(sessionPath());
      const res = await record(dispositions);
      expect({ path, refused: res.code !== 0 }).toEqual({ path, refused: true });
      expect({ path, named: res.out.includes(path) }).toEqual({ path, named: true });
      expect({ path, same: readFileSync(sessionPath()).equals(bytes) }).toEqual({ path, same: true });
    }
  });

  test("control: the documented shape records, and the session it leaves seals", async () => {
    await throughPass2();
    expect((await record({ contract_gaps: [gap, { ...gap, rationale: "no clause names it", disposition: "filed-as-contract-change" }], complaint_dispositions: [complaint] })).code).toBe(0);
    const sealed = await quiet(["record", "--crps", crps, "--review-id", REVIEW_ID]);
    expect(sealed.out).toContain("sealed");
    expect(sealed.code).toBe(0);
    const s = JSON.parse(readFileSync(sessionPath(), "utf8")) as { seal: unknown; complaint_dispositions: unknown[]; contract_gaps: unknown[] };
    expect(s.seal).not.toBeNull();
    expect(s.complaint_dispositions).toEqual([complaint]);
    expect(s.contract_gaps).toHaveLength(2);
  });
});
