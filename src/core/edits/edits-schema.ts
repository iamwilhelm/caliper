// NOTE SIS-1820 U1 / ADR-0094:D103, D104 — the edits file is decoded in two layers, by hand rather than through
// `decodeWith`. A whole-file Effect decode would stop at the first bad edit, and D104 rules that every problem below
// the file level belongs to ONE edit: that edit loads as broken, naming its problem, while its siblings still run.
// So the file layer only asks "can the list be enumerated?" and each element is then checked on its own.
//
// The DVL loader resolves example references against the ledger before shape validation. The evaluator never
// judges the prose (ADR-0092:D13). Literal edits still carry their revision without comparing it (PA-35).
import { createHash } from "node:crypto";
import { err, ok, type Result } from "../result";
import { SCHEMA_VERSION } from "../schema/decode";
import type { Binding } from "../schema/binding-schema";
import { defectBlocks, defectOf } from "../dvl/source";
import { boundaryProbes } from "../dvl/boundaries";
import type { Change } from "../dvl/change";
import type { Citation } from "../dvl/operands";
import type { ObligationList } from "../schema/obligations-schema";

export enum EditBodyKind {
  Css = "css",
  Script = "script",
  Change = "change",
  Mechanical = "mechanical",
}
export type EditBody = { readonly kind: EditBodyKind.Mechanical; readonly operation: import("./mechanical").Operation } | { readonly kind: EditBodyKind.Change; readonly change: Change } | { readonly kind: EditBodyKind.Css; readonly css: string } | { readonly kind: EditBodyKind.Script; readonly script: string };

/** One edit that can run: every member of ADR-0094:D103, with exactly one body. `builds` contains the resolved sentence. */
export type RunnableEdit = { readonly boundary_rules?: readonly string[]; readonly edit_id: string; readonly cites: Citation; readonly builds: string; readonly state: string; readonly body: EditBody };

export enum LoadedEditKind {
  Runnable = "runnable",
  Broken = "broken",
}
/**
 * One element of the file's `edits` list, in file order. A broken edit keeps its `edit_id` when it had a string one,
 * and its citation and state when they read (SIS-1820 U6: the summary's entry names them, ADR-0094:D112).
 */
export type LoadedEdit =
  | { readonly kind: LoadedEditKind.Runnable; readonly edit: RunnableEdit }
  | { readonly kind: LoadedEditKind.Broken; readonly edit_id: string | null; readonly cites: Citation | null; readonly state: string | null; readonly error: string };

export type EditsFile = { readonly path: string; readonly sha256: string; readonly edits: readonly LoadedEdit[] };
export type EditsContext = { readonly program: import("../dvl/program").Program; readonly binding: Binding; readonly obligations: ObligationList };

type Raw = Record<string, unknown>;

// ADR-0094:D103's exact member set. A body member is checked apart: exactly one of the two must be present.
const REQUIRED_MEMBERS = ["edit_id", "cites", "builds", "state"] as const;
const BODY_MEMBERS = ["css", "script"] as const;
const KNOWN_MEMBERS: ReadonlySet<string> = new Set<string>([...REQUIRED_MEMBERS, ...BODY_MEMBERS]);

const isObject = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
// ADR-0094:D103 says "non-empty string"; an empty or blank one is no value (an empty `css` is no body).
const isNonEmptyString = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** The citation form of ADR-0094:D60: exactly `{ id, revision }`, both non-empty strings. */
function citationOf(v: unknown): Result<Citation, string> {
  if (!isObject(v)) return err("cites must be one { id, revision } object");
  const extra = Object.keys(v).filter((k) => k !== "id" && k !== "revision");
  if (extra.length > 0) return err(`cites holds an unknown member: ${extra.join(", ")}`);
  if (!isNonEmptyString(v["id"])) return err("cites.id must be a non-empty string");
  if (!isNonEmptyString(v["revision"])) return err("cites.revision must be a non-empty string");
  return ok({ id: v["id"], revision: v["revision"] });
}

/** An edit's shape alone (ADR-0094:D103): its members and its one body. Duplicates and references are checked after. */
function shapeOf(v: unknown, change?: Change): Result<RunnableEdit, string> {
  if (!isObject(v)) return err("an edit must be an object");
  const extra = Object.keys(v).filter((k) => !KNOWN_MEMBERS.has(k));
  if (extra.length > 0) return err(`the edit holds an unknown member: ${extra.join(", ")}`);
  for (const m of REQUIRED_MEMBERS) if (!(m in v)) return err(`the edit is missing ${m}`);
  for (const m of ["edit_id", "builds", "state"] as const) if (!isNonEmptyString(v[m])) return err(`${m} must be a non-empty string`);
  const cites = citationOf(v["cites"]);
  if (!cites.ok) return cites;
  const hasCss = "css" in v;
  const hasScript = "script" in v;
  if (hasCss && hasScript) return err("the edit holds both css and script; it must hold exactly one body");
  if (!change && !hasCss && !hasScript) return err("the edit holds neither css nor script; it must hold exactly one body");
  const body = change ? ok({ kind: EditBodyKind.Change, change } as const) : hasCss ? bodyOf(EditBodyKind.Css, v["css"]) : bodyOf(EditBodyKind.Script, v["script"]);
  if (!body.ok) return body;
  return ok({ edit_id: v["edit_id"] as string, cites: cites.value, builds: v["builds"] as string, state: v["state"] as string, body: body.value });
}

function bodyOf(kind: EditBodyKind.Css | EditBodyKind.Script, v: unknown): Result<EditBody, string> {
  if (!isNonEmptyString(v)) return err(`${kind} must be a non-empty string`);
  switch (kind) {
    case EditBodyKind.Css:
      return ok({ kind, css: v });
    case EditBodyKind.Script:
      return ok({ kind, script: v });
  }
}

/** What an edit may name (ADR-0094:D104): a declared state, and a clause the obligation list holds and a rule cites. */
function referenceProblem(edit: RunnableEdit, context: EditsContext, cited: ReadonlySet<string>): string | null {
  if (!context.binding.states.some((s) => s.state_id === edit.state)) return `the state ${edit.state} is not one the binding declares`;
  if (!context.obligations.obligations.some((o) => o.source_obligation_id === edit.cites.id)) return `the clause ${edit.cites.id} is not in the obligation list`;
  // NOTE plan-0654 U1 pitfall — a listed clause that no rule cites must break here: the edit run would otherwise
  // judge no rule on the edited page, and the edit would read as missed for a reason that is the file's, not the contract's.
  if (!cited.has(edit.cites.id)) return `no rule of the contract cites the clause ${edit.cites.id}`;
  return null;
}

/**
 * Decode an explicit defect file. The DVL header must identify this contract.
 * Both formats distinguish an unreadable file from a single broken edit.
 */
export function decodeEdits(text: string, path: string, context: EditsContext): Result<EditsFile, string> {
  if (path.endsWith(".dvl")) {
    const edits = defectBlocks(text, context.program.id);
    if (!edits.ok) return edits;
    // A short reference inherits the linked rule's pin only when it is
    // unambiguous. Never take a newer revision from the independent ledger.
    const pins = new Map<string, string | undefined>();
    for (const { source_obligation_id: id, source_revision: rev } of context.program.claims)
      pins.set(id, pins.has(id) && pins.get(id) !== rev ? undefined : rev);
    const cite = (ref: string) => {
      const match = /^([\w.:-]+)(?:@([\w.-]+))?$/.exec(ref);
      if (!match) return undefined;
      const clause = match[1]!;
      const id = clause.includes(":") ? clause : context.program.document_id + ":" + clause;
      const revision = match[2] ?? pins.get(id);
      return revision ? { id, revision } : undefined;
    };
    return ok(loadEditList(edits.value.map(block => defectOf(block, cite, context.binding, context.obligations)), text, path, context));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return err(`the edits file ${path} is not JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!isObject(parsed)) return err(`the edits file ${path} must be a JSON object holding schema_version and edits`);
  if (parsed["schema_version"] !== SCHEMA_VERSION) return err(`the edits file ${path} must hold schema_version "${SCHEMA_VERSION}"`);
  const list = parsed["edits"];
  if (!Array.isArray(list) || list.length === 0) return err(`the edits file ${path} must hold a non-empty edits list`);

  return ok(loadEditList(list.map((raw: unknown) => ({ raw })), text, path, context));
}

// A DVL syntax problem can leave an incomplete edit. Its recoverable fields
// still count for duplicate detection and identify the broken summary row.
export type EditInput = { readonly raw: unknown; readonly change?: Change; readonly line?: number; readonly error?: string };

/** Both source forms share duplicate detection, per-edit validation and content identity. */
export function loadEditList(list: readonly EditInput[], text: string, path: string, context: EditsContext): EditsFile {
  // The clauses the contract's rules cite, after ADR-0094:D37's expansion (each instance names one clause).
  const cited = new Set(context.program.claims.map((r) => r.source_obligation_id));
  const shapes = list.map(({ raw, error, change }) => error === undefined ? shapeOf(raw, change) : err(error));
  // ADR-0094:D104: an `edit_id` used twice breaks BOTH edits, so count over every element whose edit_id is a string
  // first. NOTE SIS-1820 review finding i-18o0 — counting only well-shaped edits let a valid edit beside a malformed
  // twin run as though its id were its own; the malformed twin is broken already, and now so is the valid one.
  const idCounts = new Map<string, number>();
  for (const { raw } of list) {
    const id = isObject(raw) ? raw["edit_id"] : undefined;
    if (typeof id === "string") idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  }

  const probes = boundaryProbes(context.program);
  const edits = shapes.map((s, i): LoadedEdit => {
    if (!s.ok) {
      const raw = list[i]!.raw;
      const id = isObject(raw) && typeof raw["edit_id"] === "string" ? raw["edit_id"] : null;
      const cites = isObject(raw) ? citationOf(raw["cites"]) : undefined;
      const state = isObject(raw) && isNonEmptyString(raw["state"]) ? raw["state"] : null;
      return { kind: LoadedEditKind.Broken, edit_id: id, cites: cites?.ok === true ? cites.value : null, state, error: s.error };
    }
    const edit = s.value;
    const named = { edit_id: edit.edit_id, cites: edit.cites, state: edit.state };
    if ((idCounts.get(edit.edit_id) ?? 0) > 1) return { kind: LoadedEditKind.Broken, ...named, error: `the edit_id ${edit.edit_id} is used more than once in the file` };
    const problem = referenceProblem(edit, context, cited);
    if (problem !== null) return { kind: LoadedEditKind.Broken, ...named, error: problem };
    const change = edit.body.kind === EditBodyKind.Change ? edit.body.change : undefined;
    if (change?.op === "style" && change.boundary) {
      const { axis, tolerance } = change.boundary;
      const matches = probes.filter(p => p.clause === edit.cites.id && p.revision === edit.cites.revision
        && p.state === edit.state && p.axis === axis && p.subject === change.subject);
      if (!matches.length || !matches.every(p => p.tolerance === tolerance))
        return { kind: LoadedEditKind.Broken, ...named, error: `Expected ${change.subject}.${axis} unchanged ± ${tolerance}px entering ${edit.state}. Restore the approved assertion or obtain a revised design.` };
      return { kind: LoadedEditKind.Runnable, edit: { ...edit, boundary_rules: matches.map(p => p.rule_id) } };
    }
    return { kind: LoadedEditKind.Runnable, edit };
  });
  return { path, sha256: createHash("sha256").update(text).digest("hex"),
    edits: edits.map((entry, i) => entry.kind === LoadedEditKind.Broken && list[i]?.line
      ? { ...entry, error: `line ${list[i]!.line}: ${entry.error}` } : entry) };
}
