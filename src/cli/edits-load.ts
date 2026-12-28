// NOTE SIS-1820 U1 / ADR-0094:D103, D104 — the edits file's reader. The decoding is the pure core's
// (`core/edits/edits-schema.ts`); only the file read lives here, because src/core/** imports no node:fs (ADR-0094:D1).
// An unreadable DVL or JSON file is a file-level error. The loader never throws into the run.
import { readFileSync } from "node:fs";
import { decodeEdits, type EditsContext, type EditsFile } from "../core/edits/edits-schema";
import { err, ok, type Result } from "../core/result";

export { EditBodyKind, LoadedEditKind, type EditsContext, type EditsFile, type LoadedEdit, type RunnableEdit } from "../core/edits/edits-schema";

// Authorizing a separate file never authorizes scripts embedded in a contract.
// Planning reads every declared example. Inspect only visits the clean page.
export function editSource(requested: string | undefined, inline: EditsFile | undefined, mode: "plan" | "run" | "inspect"): Result<EditsFile | string | undefined, string> {
  if (mode === "inspect" || (mode === "run" && requested === undefined)) return ok(undefined);
  if (!inline) return requested === "@inline" ? err("--edits @inline requested but the DVL has no inline defects") : ok(requested);
  if (requested === "@inline" || requested === undefined) return ok(inline);
  return err("this DVL declares defects. Use --edits @inline with trusted source or omit --edits for a clean run");
}

/** Read and decode the edits file at `path`. Never throws: an unreadable or unenumerable file is `Err` with the problem. */
export function loadEdits(path: string | EditsFile, context: EditsContext): Result<EditsFile, string> {
  if (typeof path !== "string") return ok(path);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    return err(`the edits file ${path} cannot be read: ${e instanceof Error ? e.message : String(e)}`);
  }
  return decodeEdits(text, path, context);
}
