import { sha256Hex } from "../core/identity";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { obligationsFromBrief } from "../../workflow/brief-obligations";
import { captureRevision, CAPTURE_PREFIX, decodeObligationList, type ObligationList } from "../core/schema/obligations-schema";
import type { Profile } from "../core/schema/profile-schema";
import { parseArgs } from "./args";

export const literals: Profile = {
  schema_version: "1",
  profile_id: "literals",
  profile_version: "1",
  source: { document_id: "caliper-literals", document_revision: "1" },
  roles: {},
  transcriptions: [],
};

const modes = ["request", "brief", "preserve"] as const;
const scope = ["state", "viewport", "verify", "surface"];
function checklist(source: string, brief: boolean) {
  const lines = source
    .split(/\r?\n/)
    .map((s) => (brief ? s.trimEnd() : s.trim()))
    .filter(Boolean);
  if (brief && lines[0]?.startsWith("# ")) lines.shift();
  if (brief && lines.some((line) => !line.startsWith("- ")))
    throw Error("Use a Markdown checklist with one top-level - item per promise, or a structured brief.");
  const promises = lines.map((line) => (brief ? line.slice(2).trim() : line));
  if (!promises.length || promises.some((s) => !s) || new Set(promises).size !== promises.length)
    throw Error("Provide distinct, nonempty commitments, one per line.");
  return promises;
}

export function capture(argv: readonly string[], cwd: string): string {
  const parsed = parseArgs(argv, [...modes, ...scope, "ref", "confirmed-by", "consumer", "sha256", "out"]);
  if (!parsed.ok) throw Error(parsed.error);
  const flags = parsed.value.flags;
  const selected = modes.filter((mode) => flags.has(mode));
  const mode = selected[0];
  if (!mode || selected.length !== 1) throw Error("Choose exactly one of --brief, --request or --preserve.");
  const out = flags.get("out");
  if (!out?.trim()) throw Error("--out needs a fresh requirements file path");
  const confirmation = flags.get("confirmed-by")?.trim();
  if (mode === "preserve" ? !confirmation : flags.has("confirmed-by"))
    throw Error("Only --preserve requires --confirmed-by with a record of explicit approval.");
  const consumer = flags.get("consumer") ?? "local";
  if (!/^[\w.-]+$/.test(consumer)) throw Error("Expected a simple consumer name.");
  const value = flags.get(mode)!;
  const body = mode === "brief" ? readFileSync(resolve(cwd, value), "utf8") : value;
  const sha256 = sha256Hex(body);
  if (flags.has("sha256") && flags.get("sha256") !== sha256) throw Error("Source hash mismatch");
  let list: ObligationList;
  if (mode === "brief" && /^---\r?\n/.test(body)) {
    if (flags.has("ref") || scope.some((name) => flags.has(name)))
      throw Error("The structured brief already specifies scope and evidence.");
    const result = obligationsFromBrief(body, { consumer, sha256 });
    if (!result.ok) throw Error(result.error);
    list = result.value;
  } else {
    const kinds = (flags.get("verify") ?? "measure").split(",");
    if (new Set(kinds).size !== kinds.length) throw Error("Repeated evidence kind");
    const state = flags.get("state") ?? "default";
    const names = state.split(",");
    if (new Set(names).size !== names.length || names.some((name) => !/^[\w.-]+$/.test(name) || name === "all"))
      throw Error("Specify distinct state names separated by commas. Use a structured brief for per-item routing.");
    const ref = flags.get("ref");
    if (ref !== undefined && !ref.trim()) throw Error("Provide a source reference");
    const origin = mode + (ref ? " " + ref : "") + (confirmation ? " confirmed by " + confirmation : "") + " sha256:" + sha256;
    const rows = checklist(body, mode === "brief").map((text, index) => ({
      source_obligation_id: "intent:C" + (index + 1),
      complete_meaning: text,
      reading: text,
      metadata_origin: origin,
      applicability: { surface: flags.get("surface") ?? consumer, state, consumer, viewport: flags.get("viewport") ?? "both" },
      verifier_kinds: kinds,
    }));
    const revision = captureRevision(rows);
    const result = decodeObligationList({
      schema_version: "1",
      ledger_ref: CAPTURE_PREFIX + revision,
      obligations: rows.map((row) => ({ ...row, source_revision: revision })),
    });
    if (!result.ok) throw Error(result.error.message);
    list = result.value;
  }
  const first = list.obligations[0]!;
  const name = first.source_obligation_id.split(":")[0]!;
  const path = resolve(cwd, out);
  const contents = JSON.stringify(list, null, 2) + "\n";
  // This file is the durable source of required coverage, never a compiler intermediate.
  try {
    writeFileSync(path, contents, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (readFileSync(path, "utf8") !== contents)
      throw Error("Requirements already exist. Use a new --out and review the change.");
  }
  return `@dvl 2;\n\n@contract ${consumer} 1 {\n  source: ${name} ${first.source_revision};\n  profile: literals 1;\n  consumer: ${consumer};\n}\n`;
}
