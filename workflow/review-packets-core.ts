// NOTE SIS-1342 / CRPS-0416 plan U3 (KTD2, KTD3, KTD5) — the independent design reviewer path's PURE core. The
// engine builds a blinded packet per perceptual obligation and exposes `transportVerdict`
// as the ONLY way a perceptual/rendered verdict becomes a ledger row; nothing called it before this ticket, so every
// such row was `unverified: reviewer-unavailable`. This module is the glue that (a) builds packets for `rendered`
// obligations the engine never packetized, through the engine's own `buildPacket` (consumption of its contract, not
// a second producer); (b) seals the reviewer prompt (packet + the four perceptual questions + the named substitute,
// nothing from the five excluded classes); (c) parses and binds the reviewer's answer; (d) admits it through
// `transportVerdict` only when it binds a dispatched packet and names a reviewer that is neither the engine nor the
// implementer; (e) derives independence of the two-pass sequence from timestamps and exposure classes; and (f)
// computes global conformance over rows alone. Rows written here decode under the engine's `decodeLedgerRow`; the
// finer glue reasons live in the dispatch/review records and the row's Limitations (`glue-reason: …`). The only
// direct row constructor (`evidenceMissingRow`) is typed to `unverified` — a `pass` has exactly one door.
// No filesystem, clock, or randomness here (ADR-0094:D1); the shell (`review-packets.ts`) owns those.
import {
  decodeLedgerRow,
  EvidenceState,
  packetRegistry,
  perceptualUnverifiedRow,
  RowStatus,
  rowClassesOf,
  transportVerdict,
  UnverifiedReason,
  VerifierKind,
  ViewportClass,
  type LedgerRow,
  type Obligation,
  type Packet,
  type PacketInput,
  type PerceptualVerdict,
  type TransportContext,
} from "caliper";
import * as ParseResult from "effect/ParseResult";
import * as Schema from "effect/Schema";
import { NonEmptyString as NonEmpty, PositiveInteger, Sha256Hex as Sha256 } from "../src/core/schema/decode";
import { CaptureRecordSchema } from "../src/core/schema/run-summary-schema";
import { canonicalJson, err, ok, sha256Hex, type Result } from "./record-core";

// ---------------------------------------------------------------------------------------------
// Closed vocabularies (spec-0416 §5.1–§5.2, plan KTD2)
// ---------------------------------------------------------------------------------------------

export enum GlueReason {
  VerdictUnbound = "verdict-unbound",
  VerdictInvalid = "verdict-invalid",
  EvidenceUnbound = "evidence-unbound",
  EvidenceMissing = "evidence-missing",
  SequenceViolated = "sequence-violated",
}

export enum SequencePosition {
  Pass1 = "pass-1",
  Pass2 = "pass-2",
}

export enum DispatchOutcome {
  Answered = "answered",
  VerdictUnbound = "verdict-unbound",
  VerdictInvalid = "verdict-invalid",
}

export enum ComplaintDisposition {
  ClosedByCurrentEvidence = "closed-by-current-evidence",
  Open = "open",
  NotAContractItem = "not-a-contract-item",
}

export enum Independence {
  Established = "established",
  NotEstablished = "not-established",
}

export enum ExposureClass {
  Packet = "packet",
  ApprovedReference = "approved-reference",
  RenderedEvidence = "rendered-evidence",
  CorpusDoc = "corpus-doc",
  Complaints = "complaints",
  PriorFindings = "prior-findings",
  RepairSummaries = "repair-summaries",
}

export enum ReviewerKind {
  Model = "model",
  Human = "human",
}

export enum DispatchMode {
  FreshContextAgent = "fresh-context-agent",
  HumanSession = "human-session",
}

// NOTE ADR-0092 D3 — the only freshness source is the live run the rows were judged against; the
// SIS-1344 provenance verdict join is gone. Kept as a named source so a conformance record says what
// it was computed over.
export enum FreshnessSource {
  LiveRun = "live-run",
}

export enum ConformanceVerdict {
  Pass = "pass",
  Fail = "fail",
}

export type ReviewerKindValue = VerifierKind.Rendered | VerifierKind.Perceptual;

/** The reviewer path's own version, written into rows it constructs directly (never into a transported row). */
export const GLUE_VERSION = "review-packets/2";

/** Identities that can never sign a perceptual verdict (IT8): the engine and the implementing agent. */
export const ENGINE_IDENTITIES: readonly string[] = ["caliper", "caliper-dev", "grove-polecat", "grove-qa", "grove-provenance"];

/** The four perceptual questions, in the R3 order (spec-0416 R3; `visual-reasoning-verification.md` → "Rendered and perceptual verification"). */
export const FOUR_QUESTIONS: readonly string[] = [
  "What relationship is visible before reading every mark one by one?",
  "Which visual structures make it visible?",
  "Whether that answer matches the source record.",
  "Whether the named inadequate substitute fails for the expected reason.",
];

const REVIEWER_KINDS: ReadonlySet<VerifierKind> = new Set([VerifierKind.Rendered, VerifierKind.Perceptual]);
const COMPLAINT_CLASSES: ReadonlySet<ExposureClass> = new Set([ExposureClass.Complaints, ExposureClass.PriorFindings, ExposureClass.RepairSummaries]);

// ---------------------------------------------------------------------------------------------
// Record shapes (spec-0416 §5.1–§5.2)
// ---------------------------------------------------------------------------------------------

export type ExposedMaterial = { readonly class: ExposureClass; readonly ref: string; readonly sha256: string };
export type ReviewerIdentity = {
  readonly kind: ReviewerKind;
  readonly id: string;
  readonly harness_version: string;
  readonly skill_version: string;
  readonly dispatch_mode: DispatchMode;
  readonly isolation_mechanism: string;
};
export type DispatchRecord = {
  readonly packet_id: string;
  readonly packet_version: string;
  readonly reviewer_identity: ReviewerIdentity;
  readonly dispatched_at: string;
  readonly exposed_material: readonly ExposedMaterial[];
  readonly blinding_limitations: readonly string[];
  readonly sequence_position: SequencePosition;
  readonly outcome: DispatchOutcome | null;
};
export type PassOneRecord = { readonly opened_at: string; readonly exposed_material: readonly ExposedMaterial[]; readonly ledger_ref: string; readonly ledger_sha256: string | null; readonly recorded_at: string | null };
export type PassTwoExposure = { readonly opened_at: string; readonly exposed_material: readonly ExposedMaterial[] };
export type ContractGapEntry = { readonly surface: string; readonly state: string; readonly viewport: string; readonly missing_promise: string; readonly rationale?: string; readonly disposition: string | null };
export type ComplaintDispositionEntry = { readonly complaint_ref: string; readonly disposition: ComplaintDisposition; readonly justifying_rows: readonly string[] };

// ---------------------------------------------------------------------------------------------
// Packet construction for rendered kinds (KTD3) — never fabricates a reference (R5)
// ---------------------------------------------------------------------------------------------

export type ApprovedReference = { readonly path_or_doc: string; readonly content_hash: string };
export type RenderedEvidenceRef = { readonly artifact_path: string; readonly manifest_ref: string };
export type PacketInputArgs = {
  readonly obligation: Obligation;
  readonly kind: ReviewerKindValue;
  readonly reference: ApprovedReference | null;
  readonly evidence: readonly RenderedEvidenceRef[];
  readonly fixture: { readonly id: string; readonly hash: string };
  readonly state: string;
  readonly viewport: { readonly w: number; readonly h: number; readonly class: ViewportClass };
};

export function packetInputFor(args: PacketInputArgs): Result<PacketInput, GlueReason> {
  if (args.reference === null) return err(GlueReason.EvidenceMissing);
  if (args.evidence.length === 0) return err(GlueReason.EvidenceMissing);
  if (args.evidence.some((e) => e.manifest_ref.trim() === "")) return err(GlueReason.EvidenceUnbound);
  return ok({
    ...packetQuestionOf(args.obligation, args.state, args.viewport.class),
    approved_reference: { path_or_doc: args.reference.path_or_doc, content_hash: args.reference.content_hash },
    rendered_evidence: args.evidence.map((e) => ({ artifact_path: e.artifact_path, manifest_ref: e.manifest_ref })),
    fixture: { id: args.fixture.id, hash: args.fixture.hash },
    state: args.state,
    viewport: { w: args.viewport.w, h: args.viewport.h, class: args.viewport.class },
  });
}

export type PacketQuestion = Pick<PacketInput, "source_claim" | "reader_question" | "intended_relationship">;

/** The part of a packet that says what the reviewer is asked: the source claim, the reader question, the intended relationship. */
export function packetQuestionOf(o: Obligation, state: string, cls: ViewportClass): PacketQuestion {
  const meaning = o.complete_meaning.split(" — annotation:")[0]!.trim();
  const where = `On the ${o.applicability.surface} surface in the ${state} state at ${cls}`;
  // NOTE SIS-1395 — both questions name the claim as the authority and the reference as illustration. The narrowed
  // question (ADR-0092:D29) is judged over the same approved reference, so it keeps the same order.
  const authority = "The claim governs; the approved reference illustrates it.";
  const question = judgedPartOf(o);
  return {
    source_claim: { obligation_id: o.source_obligation_id, revision: o.source_revision, complete_meaning: o.complete_meaning },
    reader_question:
      question.kind === JudgedPart.WholeClaim
        ? `${where}, is the following promise perceptible in the rendered artifact? ${authority} Claim: ${meaning}`
        : `${where}, is the following perceptible in the rendered artifact? ${authority} Judge only this part of the claim: ${question.reviewer_only}${question.measured === null ? "" : ` The rest of the claim is measured by the engine's rules, not by you, and a difference in it is not a failure of this row: ${question.measured}`}`,
    intended_relationship: { carrying_structure: question.kind === JudgedPart.WholeClaim ? meaning : question.reviewer_only, binding_invariants: [] },
  };
}

/**
 * NOTE ADR-0092:D31 — the reuse key for what a reviewer was asked. `--changed-only` reused a `pass` or `fail` by pixels,
 * fixture and rule alone, so a row whose question D29 narrowed (or whose `complete_meaning` changed) kept a verdict
 * given to another question. Hashing the packet's question parts moves this key exactly when the asked text moves.
 */
export function questionSha256Of(question: PacketQuestion): string {
  return sha256Hex(canonicalJson(question));
}

export enum JudgedPart {
  WholeClaim = "whole-claim",
  ReviewerOnly = "reviewer-only",
}

/**
 * NOTE ADR-0092:D29 (PA-8, carrying out D22 / D23) — what a reviewer row asks. A clause whose brief marks a `Reviewer-only:` part is judged on
 * that part, and its `reading` (the claims its rules measure) is named so the reviewer neither judges nor withholds a
 * verdict on it. On PR #1096 the packet asked the whole clause: C20 and C33 came back `unverified` over values the
 * rules already measured, and one reviewer misread a capture while measuring by eye. A row without the field (every
 * list written before it) asks the whole claim, as before.
 */
export type JudgedQuestion = { readonly kind: JudgedPart.WholeClaim } | { readonly kind: JudgedPart.ReviewerOnly; readonly reviewer_only: string; readonly measured: string | null };

export function judgedPartOf(o: Obligation): JudgedQuestion {
  const reviewerOnly = o.reviewer_only?.trim() ?? "";
  if (reviewerOnly === "") return { kind: JudgedPart.WholeClaim };
  const reading = o.reading?.trim() ?? "";
  return { kind: JudgedPart.ReviewerOnly, reviewer_only: reviewerOnly, measured: reading === "" ? null : reading };
}

// ---------------------------------------------------------------------------------------------
// The sealed prompt (R3 / R9 / R13) — packet + four questions + substitute; none of the excluded classes
// ---------------------------------------------------------------------------------------------

const PROMPT_PREAMBLE = `# Design review — one packet, one judgment

You are a fresh-context design reviewer. You receive exactly one packet: a source claim (the promise
the approved design makes), an approved reference, and current rendered evidence bound to a manifest.
Judge whether the rendered evidence fulfils the claim. Answer the four questions below in order, then
give one verdict.

Authority — the claim governs, the reference illustrates:
- The source claim's text is the contract. The approved reference (a prototype page, a mockup, a
  corpus doc) shows the RELATIONSHIP the claim describes; it is not a pixel spec. Its stylesheet,
  inline CSS, and any value it happens to use (a border width, a color, an opacity, a font size) are
  NOT the contract. Do not open or quote the reference's CSS as the standard.
- Where the part of the claim the reader question asks you to judge names a value (a token, a width, a
  count, a ratio), judge that value; that part is the whole claim unless the question names one part.
  Where the reference's CSS and the claim disagree, the claim governs and the reference is stale — say so.
- Never fail a row on a value the claim does not name. A value the claim leaves silent is a contract
  gap: answer \`unverified\` and state what the claim would have to say for you to judge it.

Rules:
- Open ONLY the evidence paths and the approved reference named in this packet — nothing else. Do not
  open other files, search the repository, or read prior reviews. If a path cannot be opened, say so
  and answer \`unverified\`.
- Do not launch a browser application or a system Chrome executable to inspect a packet. Use only the
  provided captured evidence and supported verifier output; an unavailable reference remains
  \`unverified\`.
- Judge what you can SEE in the rendered evidence. A data inventory ("there are two buttons labeled…")
  is not a judgment; say what relationship is visible before reading every mark.
- When the reader question names one part of the claim to judge, judge that part only. The claim's other parts
  are measured by the engine's rules; a difference in them is neither a \`fail\` nor a reason for \`unverified\`.
- The source claim is the complete contract for this packet. Use the approved reference to understand
  that named visual promise, but do not invent requirements from illustrative copy, example data, or
  structures the source claim does not name. A difference outside the source claim is not a failure.
- Your verdict is yours alone: \`pass\` (the claim is perceptibly fulfilled), \`fail\` (it is perceptibly
  not), or \`unverified\` (the evidence cannot show it — say why).
- Cite the evidence you looked at by its artifact path and manifest reference, with the state and viewport.
`;

function packetForPrompt(packet: Packet): Omit<Packet, "blinding_attestation" | "rejected_substitute_rubric"> {
  const { blinding_attestation: _attestation, rejected_substitute_rubric: _rubric, ...rest } = packet;
  return rest;
}

export function sealedPrompt(packet: Packet, rubric: string | null): string {
  const body = JSON.stringify(packetForPrompt(packet), null, 2);
  const substitute =
    rubric === null
      ? `## Named inadequate substitute\n\nThere is no named substitute for this claim. Answer question 4 with \`not-applicable: no named substitute\`.\n`
      : `## Named inadequate substitute\n\n${rubric}\n\nFor question 4, state whether this substitute would fail the claim, and for what reason.\n`;
  const questions = FOUR_QUESTIONS.map((q, i) => `${i + 1}. ${q}`).join("\n");
  return [
    PROMPT_PREAMBLE,
    `## Packet ${packet.packet_id}@${packet.packet_version}\n\n\`\`\`json\n${body}\n\`\`\`\n`,
    substitute,
    `## The four questions (answer in this order)\n\n${questions}\n`,
    `## Your answer\n\nWrite your answers as prose under \`Q1:\` … \`Q4:\`, then END with exactly one fenced \`\`\`json block:\n\n\`\`\`json\n{\n  "packet_id": "${packet.packet_id}",\n  "packet_version": "${packet.packet_version}",\n  "verdict": "pass | fail | unverified",\n  "rationale": "<your four answers, with the artifact path, manifest reference, state and viewport you judged>",\n  "reviewer_identity": "<your model/identity name>",\n  "answered_at": "<ISO-8601 UTC timestamp>"\n}\n\`\`\`\n`,
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------
// Parsing the reviewer's answer — bound or nothing (R6)
// ---------------------------------------------------------------------------------------------

const VERDICTS: ReadonlySet<string> = new Set(["pass", "fail", "unverified"]);
// NOTE the verdict is the LAST fenced json block of the response. Anchoring on the last opener (rather than pairing
// fences from the top) keeps a stray fence in the runner-written header — a quoted shell command, a pasted snippet —
// from swallowing the reviewer's block: the answer is what the reviewer wrote last, whatever precedes it.
const LAST_JSON_OPENER = /```json[ \t]*\r?\n/g;

export function parseVerdict(responseMarkdown: string, bound: { readonly packet_id: string; readonly packet_version: string }): Result<PerceptualVerdict, GlueReason> {
  const openers = [...responseMarkdown.matchAll(LAST_JSON_OPENER)];
  const opener = openers.length > 0 ? openers[openers.length - 1] : undefined;
  if (opener === undefined || opener.index === undefined) return err(GlueReason.VerdictUnbound);
  const start = opener.index + opener[0].length;
  const close = responseMarkdown.indexOf("\n```", start);
  const body = close === -1 ? responseMarkdown.slice(start) : responseMarkdown.slice(start, close);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return err(GlueReason.VerdictUnbound);
  }
  if (typeof parsed !== "object" || parsed === null) return err(GlueReason.VerdictUnbound);
  const v = parsed as Record<string, unknown>;
  if (v.packet_id !== bound.packet_id || v.packet_version !== bound.packet_version) return err(GlueReason.VerdictUnbound);
  const verdict = v.verdict;
  const rationale = v.rationale;
  const reviewer_identity = v.reviewer_identity;
  const answered_at = v.answered_at;
  if (typeof verdict !== "string" || !VERDICTS.has(verdict)) return err(GlueReason.VerdictInvalid);
  if (typeof rationale !== "string" || rationale.trim() === "") return err(GlueReason.VerdictInvalid);
  if (typeof reviewer_identity !== "string" || reviewer_identity.trim() === "") return err(GlueReason.VerdictInvalid);
  if (typeof answered_at !== "string" || answered_at.trim() === "") return err(GlueReason.VerdictInvalid);
  return ok({ packet_id: bound.packet_id, packet_version: bound.packet_version, verdict: verdict as PerceptualVerdict["verdict"], rationale, reviewer_identity, answered_at });
}

// ---------------------------------------------------------------------------------------------
// Row projection (KTD3): only verifier.kind and Limitations change; everything else is the engine's
// ---------------------------------------------------------------------------------------------

export type RowProjectionError = { readonly kind: "row-invalid"; readonly detail: string };

export function reviewerRow(row: LedgerRow, options: { readonly kind: ReviewerKindValue; readonly limitationClauses: readonly string[] }): Result<LedgerRow, RowProjectionError> {
  const limitations = [row.limitations, ...options.limitationClauses].filter((s) => s.trim() !== "").join(" · ");
  const projected: LedgerRow = { ...row, verifier: { ...row.verifier, kind: options.kind }, limitations };
  const decoded = decodeLedgerRow(projected);
  if (!decoded.ok) return err({ kind: "row-invalid", detail: `${decoded.error.path}: ${decoded.error.message}` });
  return ok(decoded.value);
}

// ---------------------------------------------------------------------------------------------
// Ingest — the one door to a rendered/perceptual row (R1 / R6 / I1 / IT8)
// ---------------------------------------------------------------------------------------------

export type IngestArgs = {
  readonly verdict: PerceptualVerdict;
  readonly registry: ReturnType<typeof packetRegistry>;
  readonly ctx: TransportContext;
  readonly kind: ReviewerKindValue;
  readonly dispatch: DispatchRecord | null;
};
export type IngestResult = { readonly row: LedgerRow; readonly outcome: DispatchOutcome };

const glueClause = (reason: GlueReason): string => `glue-reason: ${reason}`;

function refusedRow(packet: Packet, ctx: TransportContext, kind: ReviewerKindValue, reason: GlueReason, clauses: readonly string[]): Result<LedgerRow, RowProjectionError> {
  const base = perceptualUnverifiedRow(packet, { reason: UnverifiedReason.ReviewerUnavailable, packet_id: packet.packet_id, packet_version: packet.packet_version }, ctx);
  return reviewerRow(base, { kind, limitationClauses: [...clauses, glueClause(reason)] });
}

function unknownPacketRow(verdict: PerceptualVerdict, ctx: TransportContext, kind: ReviewerKindValue, clauses: readonly string[]): LedgerRow {
  return {
    contract: { source_obligation_id: `unknown-packet:${verdict.packet_id}`, source_revision: "unknown", complete_meaning: `A verdict arrived for packet ${verdict.packet_id}@${verdict.packet_version}, which this review session never dispatched.` },
    applicability: { ...ctx.applicability },
    status: RowStatus.Unverified,
    unverified_reason: UnverifiedReason.ReviewerUnavailable,
    artifact: { build_sha: ctx.artifact.build_sha, artifact_revision: ctx.artifact.artifact_revision, manifest_ref: "" },
    fixture: { fixture_id: "unknown", content_hash: "0".repeat(64) },
    verifier: { kind, rule_id: "", operator: { id: "", version: "" } },
    evidence: { run_id: ctx.run_id, command_or_session: ctx.command_or_session, snapshot_refs: [], expected: null, observed: null, unit: "", tolerance: 0, artifact_paths: [] },
    rationale: `No judgment: the verdict names packet ${verdict.packet_id}@${verdict.packet_version}, which this session never dispatched; the answer binds to nothing.`,
    limitations: [...clauses, glueClause(GlueReason.VerdictUnbound)].join(" · "),
    engine: { instance_id: ctx.instance_id, engine_version: ctx.engine_version, collector_version: ctx.collector_version, profile_version: ctx.profile_version, evidence_state: EvidenceState.Current },
  };
}

export function ingestVerdict(args: IngestArgs): Result<IngestResult, RowProjectionError> {
  const { verdict, registry, ctx, kind, dispatch } = args;
  const packet = registry.lookup(verdict.packet_id, verdict.packet_version);
  const clauses = dispatch?.blinding_limitations ?? [];
  if (packet === undefined) {
    // NOTE nothing was dispatched for this id, so there is no packet to project a row from. The honest record is
    // still an unverified row: it names the unknown packet so the stray answer is visible in the ledger and can
    // never be mistaken for a judgment of any obligation (its contract names the packet, not a DSB item).
    return ok({ row: unknownPacketRow(verdict, ctx, kind, clauses), outcome: DispatchOutcome.VerdictUnbound });
  }
  if (dispatch === null || dispatch.packet_id !== verdict.packet_id || dispatch.packet_version !== verdict.packet_version) {
    const row = refusedRow(packet, ctx, kind, GlueReason.VerdictUnbound, clauses);
    return row.ok ? ok({ row: row.value, outcome: DispatchOutcome.VerdictUnbound }) : row;
  }
  const identity = verdict.reviewer_identity.trim();
  // The signer the answer names must be the reviewer the dispatch record names — the LLM's self-description is not
  // free to claim an identity nobody dispatched, and the dispatched identity is itself never an engine/implementer.
  const dispatched = dispatch.reviewer_identity.id.trim();
  const invalidIdentity = identity === "" || dispatched === "" || ENGINE_IDENTITIES.includes(identity) || ENGINE_IDENTITIES.includes(dispatched) || identity === ctx.instance_id || identity !== dispatched;
  const invalidVerdict = !VERDICTS.has(verdict.verdict) || verdict.rationale.trim() === "" || verdict.answered_at.trim() === "";
  if (invalidIdentity || invalidVerdict) {
    const row = refusedRow(packet, ctx, kind, GlueReason.VerdictInvalid, clauses);
    return row.ok ? ok({ row: row.value, outcome: DispatchOutcome.VerdictInvalid }) : row;
  }
  const transported = transportVerdict(verdict, registry, ctx);
  if (!transported.ok) {
    const row = refusedRow(packet, ctx, kind, transported.error.kind === "unknown-packet" ? GlueReason.VerdictUnbound : GlueReason.VerdictInvalid, clauses);
    return row.ok ? ok({ row: row.value, outcome: transported.error.kind === "unknown-packet" ? DispatchOutcome.VerdictUnbound : DispatchOutcome.VerdictInvalid }) : row;
  }
  const row = reviewerRow(transported.value, { kind, limitationClauses: clauses });
  return row.ok ? ok({ row: row.value, outcome: DispatchOutcome.Answered }) : row;
}

// ---------------------------------------------------------------------------------------------
// evidenceMissingRow — the only direct constructor; unverified by construction (R1 / R22)
// ---------------------------------------------------------------------------------------------

export type EvidenceMissingArgs = {
  readonly obligation: Obligation;
  readonly kind: ReviewerKindValue;
  readonly state: string;
  readonly viewport: ViewportClass;
  readonly reason: GlueReason.EvidenceUnbound | GlueReason.EvidenceMissing;
  readonly identity: { readonly build_sha: string; readonly artifact_revision: string; readonly manifest_ref: string };
  readonly fixture: { readonly fixture_id: string; readonly content_hash: string };
  readonly run_id: string;
  readonly instance_id: string;
};
export type UnverifiedRow = LedgerRow & { readonly status: typeof RowStatus.Unverified };

export function evidenceMissingRow(args: EvidenceMissingArgs): UnverifiedRow {
  const o = args.obligation;
  const why = args.reason === GlueReason.EvidenceUnbound ? "a capture exists but no manifest binds it to a build and document revision" : "no capture exists for this obligation, state and viewport class";
  return {
    contract: { source_obligation_id: o.source_obligation_id, source_revision: o.source_revision, complete_meaning: o.complete_meaning },
    applicability: { surface: o.applicability.surface, state: args.state, viewport: args.viewport, consumer: o.applicability.consumer },
    status: RowStatus.Unverified,
    unverified_reason: UnverifiedReason.ProducerUnavailable,
    artifact: { build_sha: args.identity.build_sha, artifact_revision: args.identity.artifact_revision, manifest_ref: args.identity.manifest_ref },
    fixture: { fixture_id: args.fixture.fixture_id, content_hash: args.fixture.content_hash },
    verifier: { kind: args.kind, rule_id: "", operator: { id: "", version: "" } },
    evidence: { run_id: args.run_id, command_or_session: "review-packets.ts prepare", snapshot_refs: [], expected: { obligation: o.source_obligation_id, kind: args.kind, state: args.state, viewport: args.viewport }, observed: null, unit: "", tolerance: 0, artifact_paths: [] },
    rationale: `No ${args.kind} judgment: ${why}; the row stays open until manifest-bound rendered evidence for ${o.source_obligation_id} at ${args.state}/${args.viewport} exists.`,
    limitations: `Nothing was judged. ${glueClause(args.reason)}`,
    engine: { instance_id: args.instance_id, engine_version: GLUE_VERSION, collector_version: "none", profile_version: "none", evidence_state: EvidenceState.Current },
  };
}

// ---------------------------------------------------------------------------------------------
// Evidence requests (R22) — every uncovered obligation × kind × state × class, never narrowed
// ---------------------------------------------------------------------------------------------

export type CoverageKey = { readonly obligation_id: string; readonly kind: ReviewerKindValue; readonly state: string; readonly viewport: ViewportClass };
/** What a caller reports as covered — any kind is accepted; only reviewer kinds ever match a requirement. */
export type CoverageInput = { readonly obligation_id: string; readonly kind: VerifierKind; readonly state: string; readonly viewport: ViewportClass };

export function statesOf(state: string): readonly string[] {
  return state
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function reviewerKeys(obligations: readonly Obligation[]): readonly CoverageKey[] {
  const keys: CoverageKey[] = [];
  for (const o of obligations) {
    if (o.not_applicable !== undefined) continue;
    for (const kind of o.verifier_kinds) {
      if (kind !== VerifierKind.Rendered && kind !== VerifierKind.Perceptual) continue;
      const reviewerKind: ReviewerKindValue = kind;
      // NOTE SIS-1816 KTD3 — row labels from the one projection: a retrofitted `all` + `independent` row keys the
      // `any` judgment its legacy twin keyed, so no stored review row is orphaned by the retrofit (ADR-0094:D65).
      for (const state of statesOf(o.applicability.state)) for (const viewport of rowClassesOf(o.applicability)) keys.push({ obligation_id: o.source_obligation_id, kind: reviewerKind, state, viewport });
    }
  }
  return keys;
}

/**
 * The source register's `state_mapping` (source state word → binding state, e.g. `rendered → default`).
 * The reviewer key KEEPS the source word — it is what the obligation promises — while the capture it
 * is judged on is the binding state the run actually drove. Applied
 * here since ADR-0092 retired the SIS-1344 provenance layer that used to apply it; an unmapped word is
 * its own binding state (C7's `default`/`pressed` are direct).
 */
export type StateMapping = Readonly<Record<string, string>>;
export function decodeStateMapping(register: unknown): StateMapping {
  if (typeof register !== "object" || register === null) return {};
  const raw = (register as { state_mapping?: unknown }).state_mapping;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length > 0));
}
export const bindingStateOf = (mapping: StateMapping, sourceState: string): string => mapping[sourceState] ?? sourceState;

/**
 * NOTE ADR-0094:D101 (amended 2026-11-27) — the states the run recorded as `state-unreachable`. A state-unreachable
 * cell writes no screenshot and no capture record, so "the run did not capture this word" no longer tells a word the
 * binding never named apart from one the binding named and could not confirm. The second must not fall through the
 * register's mapping to another state's capture (`rendered` → `default`): "a reviewer row that needs pixels for that
 * key reads `unverified`, never a screenshot of the page that failed its confirmation", nor one of another state.
 * A collection failure carries no viewport, so the word is held direct at every class; a class the run did capture
 * it at still finds that capture.
 */
export const unreachableStatesOf = (summary: { readonly collection_failures?: readonly { readonly state_id: string; readonly reason: string }[] | undefined }): ReadonlySet<string> =>
  new Set((summary.collection_failures ?? []).filter((f) => f.reason === UnverifiedReason.StateUnreachable).map((f) => f.state_id));

/** A capture as the sibling rule reads it: its viewport class and the text size it was taken at (16 when unrecorded). */
export type CaptureClassAndSize = { readonly cls: ViewportClass; readonly text_size_px: number };

/**
 * NOTE SIS-1816 (hindsight 2026-11-24: when a list's element shares the key the code groups by, the second one is
 * judged, never shadowed by the first) — whether a reviewer row's judgment also rests on `candidate`, another capture
 * of the row's state beside the primary capture. A class row (mobile, desktop) rests on every
 * capture of its state at that class: each listed width and each text size. An `any` row, which width cannot affect,
 * rests on the primary's class at the other text sizes. `prepare` puts these in the packet and exposes them. A run
 * with one width per class at 16 (every run before the width and size lists) has no such capture, so no stored
 * judgment moves.
 */
export function alsoRestsOn(row: ViewportClass, primary: CaptureClassAndSize, candidate: CaptureClassAndSize): boolean {
  switch (row) {
    case ViewportClass.Mobile:
    case ViewportClass.Desktop:
      return candidate.cls === row;
    case ViewportClass.Both:
    case ViewportClass.Any:
      return candidate.cls === primary.cls && candidate.text_size_px !== primary.text_size_px;
  }
}

/**
 * NOTE ADR-0092:PA-7 D27 (SIS-1828): a register's `state_mapping` is the one field prepare reads from it, and only a
 * JSON register can carry it. Some source registers are Markdown (the DSB-9201 list's `ledger_ref`), and reading one as
 * JSON refused the whole obligation list. The extension decides, never the content: a corrupt JSON register must still
 * be refused, not silently lose its mapping.
 */
export enum RegisterFormat {
  Markdown = "markdown",
  Json = "json",
}
export const registerFormatOf = (ledgerRef: string): RegisterFormat => (ledgerRef.toLowerCase().endsWith(".md") ? RegisterFormat.Markdown : RegisterFormat.Json);

/** The one label format review evidence-requests and conformance reasons name a row by. */
export const coverageKey = (k: { readonly obligation_id: string; readonly kind: string; readonly state: string; readonly viewport: string }): string => `${k.obligation_id}|${k.kind}|${k.state}|${k.viewport}`;

/** A coverage entry at a concrete class covers the `any` requirement of the same obligation/kind/state. */
function covers(required: CoverageKey, covered: readonly CoverageInput[]): boolean {
  return covered.some((c) => c.obligation_id === required.obligation_id && c.kind === required.kind && c.state === required.state && (required.viewport === ViewportClass.Any || c.viewport === required.viewport));
}

export function evidenceRequests(obligations: readonly Obligation[], coverage: readonly CoverageInput[]): readonly CoverageKey[] {
  return reviewerKeys(obligations)
    .filter((k) => !covers(k, coverage))
    .sort((a, b) => coverageKey(a).localeCompare(coverageKey(b)));
}

// ---------------------------------------------------------------------------------------------
// Independence (R12 / IT9) — from the records, never from a flag
// ---------------------------------------------------------------------------------------------

export function deriveIndependence(pass1: PassOneRecord, pass2: PassTwoExposure): Independence {
  if (pass1.recorded_at === null) return Independence.NotEstablished;
  // Instants, not strings: "…:28Z" vs "…:28.005Z" would compare backwards as text, and an unparseable stamp is no proof.
  const recorded = Date.parse(pass1.recorded_at);
  const opened = Date.parse(pass2.opened_at);
  if (Number.isNaN(recorded) || Number.isNaN(opened) || !(opened > recorded)) return Independence.NotEstablished;
  if (pass1.exposed_material.some((m) => COMPLAINT_CLASSES.has(m.class))) return Independence.NotEstablished;
  return Independence.Established;
}

// ---------------------------------------------------------------------------------------------
// Global conformance (R11 / R18) — over rows alone; one required row not pass-and-current fails it
// ---------------------------------------------------------------------------------------------

export type Freshness = { readonly source: FreshnessSource.LiveRun };
export type GlobalConformance = { readonly verdict: ConformanceVerdict; readonly freshness_source: FreshnessSource; readonly missing: readonly string[]; readonly not_pass: readonly string[] };

export function isEvidencePlaceholder(row: LedgerRow): boolean {
  return row.status === RowStatus.Unverified && row.unverified_reason === UnverifiedReason.ProducerUnavailable && /glue-reason: evidence-(unbound|missing)/.test(row.limitations);
}

function rowClass(row: LedgerRow, manifestClassOf: (manifest_ref: string) => ViewportClass | null): ViewportClass | null {
  switch (row.applicability.viewport) {
    case ViewportClass.Mobile:
    case ViewportClass.Desktop:
      return row.applicability.viewport;
    case ViewportClass.Both:
    case ViewportClass.Any:
      return manifestClassOf(row.artifact.manifest_ref);
  }
}

export function globalConformance(input: { readonly rows: readonly LedgerRow[]; readonly obligations: readonly Obligation[]; readonly freshness: Freshness; readonly manifestClassOf?: (manifest_ref: string) => ViewportClass | null }): GlobalConformance {
  const manifestClassOf = input.manifestClassOf ?? (() => null);
  const missing: string[] = [];
  const not_pass: string[] = [];
  for (const key of reviewerKeys(input.obligations)) {
    const label = coverageKey(key);
    // NOTE rows are matched within the reviewer family (rendered/perceptual), not by exact kind: the engine's
    // `transportVerdict` stamps every transported row `perceptual`, and a session that has not re-projected the kind
    // (a raw engine row) still answers the same reviewer question. This record answers "did the reviewer judge it",
    // never "which kind closed it".
    const rows = input.rows.filter((r) => {
      if (r.contract.source_obligation_id !== key.obligation_id || !REVIEWER_KINDS.has(r.verifier.kind) || r.applicability.state !== key.state) return false;
      if (key.viewport === ViewportClass.Any) return true;
      const cls = rowClass(r, manifestClassOf);
      return cls === key.viewport || (cls === null && r.applicability.viewport === key.viewport);
    });
    // NOTE an `evidence-*` placeholder row records that nothing was judged; for conformance it is a MISSING row
    // (R14/R22), not a judged non-pass — the distinction is what an evidence request is raised from.
    const judged = rows.filter((r) => !isEvidencePlaceholder(r));
    if (judged.length === 0) {
      missing.push(label);
      continue;
    }
    const pass = judged.find((r) => r.status === RowStatus.Pass);
    if (judged.some((r) => r.status === RowStatus.Fail) || pass === undefined) {
      not_pass.push(`${label}: ${judged.map((r) => `${r.status}${r.unverified_reason ? `(${r.unverified_reason})` : ""}`).join(",")}`);
      continue;
    }
  }
  return { verdict: missing.length === 0 && not_pass.length === 0 ? ConformanceVerdict.Pass : ConformanceVerdict.Fail, freshness_source: input.freshness.source, missing: missing.sort(), not_pass: not_pass.sort() };
}


// ---------------------------------------------------------------------------------------------
// Judgment sessions (ADR-0092 D3 / spec-0423 §5.3 / §7) — the ONLY stored design evidence
// ---------------------------------------------------------------------------------------------

export type AssetIdentityKey = { readonly js: string; readonly css: string; readonly source_commit: string; readonly source_diff_sha256: string };

// The row binds each image to its state and dimensions in packet order. The file reference
// ties it to pass 1 for recording, but moving a run directory cannot change a judgment.
const JudgedCaptureSchema = Schema.Struct({
  ...CaptureRecordSchema.pick("state_id", "viewport", "capture_viewport", "screenshot_sha256").fields,
  text_size_px: PositiveInteger,
  ref: NonEmpty,
});
type JudgedCapture = typeof JudgedCaptureSchema.Type;

/** The reuse keys (R15 as amended 0.66.4): everything that can change what a reviewer would have seen, and nothing else. */
export type ReuseKeys = {
  /** The key's primary image remains addressable by its own hash, including in older sealed sessions. */
  readonly screenshot_sha256: string;
  /** Absent on uncaptured rows and older sessions, which cannot attest to the full packet. */
  readonly judged_captures?: readonly JudgedCapture[];
  readonly asset_identity: AssetIdentityKey;
  readonly fixture_sha256: string;
  readonly contract_version: string;
  readonly binding_version: string;
  /**
   * SIS-1324 (0.66.4): the rule-granular key — what the verdict read (contract block + resolved
   * rules), stamped by the engine on every run row. Optional on BOTH sides: sealed session rows
   * from before 0.66.4 lack it, and the comparison falls back to the coarse contract/binding
   * versions for those (legacy semantics). When both sides carry it, contract/binding versions
   * are NOT compared — a one-rule contract edit stales only that rule's judgments.
   */
  readonly rule_sha256?: string;
  /** ADR-0092:D31 — `questionSha256Of` the packet's question. Optional on both sides: a row sealed before D31 has none, and is compared without it. */
  readonly question_sha256?: string;
};

export type JudgmentVerdict = "pass" | "fail" | "unverified";

export type JudgmentRow = CoverageKey & ReuseKeys & { readonly verdict: JudgmentVerdict; readonly rationale: string; readonly judged_at: string };

export type JudgmentSeal = { readonly sealed_at: string; readonly rows_sha256: string };

export type SharedVisualAudit = { readonly authority_fit: string; readonly consumer_completeness: string; readonly repair_impact_closure: string };

/**
 * One file per review session (`review/<session_id>.json`), committed beside the screenshots it judged. The
 * Pass 2 outcomes (contract gaps, complaint dispositions, the shared-visual audit, blinding limitations) ride on
 * the same record — procedure fields, never a second file. Reviewers read its open contract gaps.
 */
export type JudgmentSession = {
  readonly session_id: string;
  readonly opened_at: string;
  readonly seal: JudgmentSeal | null;
  readonly judged_by: string;
  readonly independence: Independence;
  readonly pass_1: PassOneRecord;
  readonly pass_2: PassTwoExposure | null;
  readonly rows: readonly JudgmentRow[];
  readonly contract_gaps?: readonly ContractGapEntry[];
  readonly complaint_dispositions?: readonly ComplaintDispositionEntry[];
  readonly blinding_limitations?: readonly string[];
  readonly shared_visual_audit?: SharedVisualAudit;
};

/** One hash over every fixture file a run observed — the conservative reuse key: any fixture change stales every judgment. */
export function fixtureSha256Of(summary: { readonly fixtures: readonly { readonly id: string; readonly files: readonly { readonly path: string; readonly sha256: string }[] }[] }): string {
  return sha256Hex(canonicalJson(summary.fixtures.map((f) => ({ id: f.id, files: f.files.map((x) => ({ path: x.path, sha256: x.sha256 })) }))));
}

/** The seal covers the rows' canonical bytes: a row edited after sealing no longer matches, so a key rewrite cannot make a stale record current (IT1). */
export function sealRows(rows: readonly JudgmentRow[]): string {
  return sha256Hex(canonicalJson(rows));
}

const captureKey = (keys: ReuseKeys) => canonicalJson(keys.judged_captures?.map(({ ref: _ref, ...identity }) => identity) ?? null);

/**
 * The whole row-level freshness policy (C5 as amended by ADR-0092 D9, SIS-1389; rule-granular key
 * added 0.66.4). The pixels and capture identities of every image in the packet, the data they were populated from
 * (`fixture_sha256`), and what the verdict read (`rule_sha256` — the contract block plus the
 * resolved rules). The row also records `asset_identity` — which bundle rendered the pixels — as
 * provenance: it binds the SESSION to a build, but it is NOT a row key. Under the original four-key policy
 * every product commit renamed the bundle and staled every judged row, including rows whose
 * capture was byte-identical; SIS-1319 re-judged ~130 unchanged captures across six sessions for
 * that reason alone. A primary hash alone cannot establish that a sibling width or state was judged.
 * The question key (ADR-0092:D31) adds what the reviewer was
 * asked: a row whose question changed is asked again, and a row sealed before D31 is compared without it.
 *
 * The rule key (0.66.4) closes the gap the coarse `contract_version` left on BOTH sides: a
 * tightened threshold with an unchanged screenshot is a different assertion and must stale (the
 * coarse key reused that stale pass when the author did not bump the version), while a sibling
 * rule's edit must NOT stale this row (the coarse key staled every row on any version bump).
 * Session rows sealed before 0.66.4 carry no rule hash; those fall back to the coarse
 * contract/binding comparison — legacy semantics for legacy records, never applied to new rows.
 */
export function isCurrent(record: ReuseKeys, live: ReuseKeys): boolean {
  const ruleKeyCurrent =
    record.rule_sha256 === undefined || live.rule_sha256 === undefined
      ? record.contract_version === live.contract_version && record.binding_version === live.binding_version
      : record.rule_sha256 === live.rule_sha256;
  const questionCurrent = record.question_sha256 === undefined || live.question_sha256 === undefined || record.question_sha256 === live.question_sha256;
  return (
    record.screenshot_sha256 === live.screenshot_sha256 &&
    captureKey(record) === captureKey(live) &&
    record.fixture_sha256 === live.fixture_sha256 &&
    ruleKeyCurrent &&
    questionCurrent
  );
}

const ExposedMaterialSchema = Schema.Struct({ class: Schema.Enums(ExposureClass), ref: NonEmpty, sha256: Schema.String });
const JudgmentRowSchema = Schema.Struct({
  obligation_id: NonEmpty,
  kind: Schema.Literal(VerifierKind.Rendered, VerifierKind.Perceptual),
  state: NonEmpty,
  viewport: Schema.Enums(ViewportClass),
  screenshot_sha256: Sha256,
  judged_captures: Schema.optional(Schema.Array(JudgedCaptureSchema).pipe(Schema.minItems(1))),
  asset_identity: Schema.Struct({ js: Schema.String, css: Schema.String, source_commit: Schema.String, source_diff_sha256: Schema.String }),
  fixture_sha256: Sha256,
  contract_version: NonEmpty,
  binding_version: NonEmpty,
  rule_sha256: Schema.optional(Sha256),
  question_sha256: Schema.optional(Sha256),
  verdict: Schema.Literal("pass", "fail", "unverified"),
  rationale: Schema.String,
  judged_at: NonEmpty,
});
// NOTE the Pass 2 outcomes have ONE shape, used twice: `pass2-record` decodes the operator's dispositions file with it
// before storing it, and `record` seals the same entries into the session, whose decoder uses it too. Validated
// separately, `pass2-record` stored a disposition carrying a `note` field, and the seal then failed on a field it
// never named (PR #1096). Decoding at entry with the sealed shape refuses the file where the operator can fix it.
const ContractGapSchema = Schema.Struct({ surface: Schema.String, state: Schema.String, viewport: Schema.String, missing_promise: Schema.String, rationale: Schema.optional(Schema.String), disposition: Schema.NullOr(Schema.String) });
const ComplaintDispositionSchema = Schema.Struct({ complaint_ref: Schema.String, disposition: Schema.Enums(ComplaintDisposition), justifying_rows: Schema.Array(Schema.String) });
const DispositionsSchema = Schema.Struct({ contract_gaps: Schema.Array(ContractGapSchema), complaint_dispositions: Schema.Array(ComplaintDispositionSchema) });
const JudgmentSessionSchema = Schema.Struct({
  session_id: NonEmpty,
  opened_at: NonEmpty,
  seal: Schema.NullOr(Schema.Struct({ sealed_at: NonEmpty, rows_sha256: Sha256 })),
  judged_by: NonEmpty,
  independence: Schema.Enums(Independence),
  pass_1: Schema.Struct({ opened_at: NonEmpty, exposed_material: Schema.Array(ExposedMaterialSchema), ledger_ref: Schema.String, ledger_sha256: Schema.NullOr(Schema.String), recorded_at: Schema.NullOr(Schema.String) }),
  pass_2: Schema.NullOr(Schema.Struct({ opened_at: NonEmpty, exposed_material: Schema.Array(ExposedMaterialSchema) })),
  rows: Schema.Array(JudgmentRowSchema),
  contract_gaps: Schema.optional(Schema.Array(ContractGapSchema)),
  complaint_dispositions: Schema.optional(Schema.Array(ComplaintDispositionSchema)),
  blinding_limitations: Schema.optional(Schema.Array(Schema.String)),
  shared_visual_audit: Schema.optional(Schema.Struct({ authority_fit: Schema.String, consumer_completeness: Schema.String, repair_impact_closure: Schema.String })),
});

export type ShapeError = { readonly path: string; readonly message: string };

/**
 * Decode `input` with excess properties rejected, naming the first issue by its path from the root
 * (`complaint_dispositions.0.note`). The ParseError's top-level issue is a composite with no path of its own, so
 * reading the path there named no field at all; the array formatter flattens the issue tree to its leaves.
 */
function decodeExact<A, I>(schema: Schema.Schema<A, I>, input: unknown): Result<A, ShapeError> {
  const decoded = Schema.decodeUnknownEither(schema, { onExcessProperty: "error", errors: "first" })(input);
  if (decoded._tag === "Right") return ok(decoded.right);
  const first = ParseResult.ArrayFormatter.formatErrorSync(decoded.left)[0];
  return err({ path: first === undefined ? "" : first.path.map(String).join("."), message: first?.message ?? (String(decoded.left.message).split("\n")[0] ?? "invalid") });
}

/** Decode a session file: the 5.3 shape exactly — excess properties (packets, verdict stubs, freshness labels, a per-row `judged_by`) are rejected. */
export function decodeJudgmentSession(input: unknown): Result<JudgmentSession, ShapeError> {
  const decoded = decodeExact(JudgmentSessionSchema, input);
  return decoded.ok ? ok(decoded.value as JudgmentSession) : decoded;
}

export type Dispositions = { readonly contract_gaps: readonly ContractGapEntry[]; readonly complaint_dispositions: readonly ComplaintDispositionEntry[] };

/** Decode a `pass2-record` dispositions file in exactly the shape `record` seals: both lists, and no other field at any depth. */
export function decodeDispositions(input: unknown): Result<Dispositions, ShapeError> {
  const decoded = decodeExact(DispositionsSchema, input);
  return decoded.ok ? ok(decoded.value as Dispositions) : decoded;
}

// ---------------------------------------------------------------------------------------------
// Pass 2 dispositions (R10 / IT4)
// ---------------------------------------------------------------------------------------------

export type DispositionError = { readonly kind: "disposition-invalid"; readonly detail: string };
const DISPOSITIONS: ReadonlySet<string> = new Set(Object.values(ComplaintDisposition));

export function validateDispositions(dispositions: readonly ComplaintDispositionEntry[], rows: readonly LedgerRow[]): Result<void, DispositionError> {
  const known = new Set(rows.map((r) => r.engine.instance_id));
  for (const d of dispositions) {
    if (typeof d.complaint_ref !== "string" || d.complaint_ref.trim() === "") return err({ kind: "disposition-invalid", detail: "a disposition needs a complaint_ref" });
    if (!DISPOSITIONS.has(d.disposition)) return err({ kind: "disposition-invalid", detail: `${d.complaint_ref}: disposition "${String(d.disposition)}" is not one of ${[...DISPOSITIONS].join(" | ")}` });
    if (!Array.isArray(d.justifying_rows)) return err({ kind: "disposition-invalid", detail: `${d.complaint_ref}: justifying_rows must be a list` });
    for (const ref of d.justifying_rows) if (!known.has(ref)) return err({ kind: "disposition-invalid", detail: `${d.complaint_ref}: justifying row ${ref} is not in the Pass 1 ledger` });
    if (d.disposition === ComplaintDisposition.ClosedByCurrentEvidence && d.justifying_rows.length === 0) return err({ kind: "disposition-invalid", detail: `${d.complaint_ref}: closed-by-current-evidence must cite at least one Pass 1 row` });
  }
  return ok(undefined);
}

/** The KTD5 leak surfaces the Agent-tool harness cannot close; copied verbatim into every dispatch record (R7). */
export const DEFAULT_BLINDING_LIMITATIONS: readonly string[] = [
  "L1: harness injects repository CLAUDE.md/ETHOS.md into every subagent",
  "L2: evidence paths expose repository/workhistory vocabulary",
  "L3: the reviewer reads the screenshot via the Read tool (tool name and file path visible)",
  "L4: the contract's complete_meaning names the promise (given by design)",
  "L5: per-packet dispatch cannot observe cross-item defects",
];
