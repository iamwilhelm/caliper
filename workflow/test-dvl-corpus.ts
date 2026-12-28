import { readFileSync, readdirSync } from "node:fs";
import { defectBlocks } from "../src/core/dvl/source";
import { basename, dirname, join } from "node:path";
import type { Binding } from "../src/core/schema/binding-schema";
import { readBindingFile } from "./dvl-source";

// A module may be incomplete by itself. Only a successful entry file that
// imports it can account for it. A bad entry or an orphan must fail the walk.
export function caseBindings(dir: string) {
  const bindings = new Map<string, Binding>();
  const imported = new Set<string>();
  const failures = new Map<string, unknown>();
  for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    if (!name.endsWith(".dvl")) continue;
    if (name.startsWith("generated/")) continue;
    const path = join(dir, name);
    // Standalone defect modules are explicitly selected, never imported.
    // Verify their owner here. Its registered case also checks every edit.
    if (basename(path) === "defects.dvl") {
      const binding = readBindingFile(join(dirname(path), "contract.dvl"));
      const edits = defectBlocks(readFileSync(path, "utf8"), binding.contract_id);
      if (!edits.ok) throw Error(path + ": " + edits.error);
      continue;
    }
    const dependencies: string[] = [];
    try {
      bindings.set(path, readBindingFile(path, file => dependencies.push(file)));
      for (const file of dependencies) imported.add(file);
    } catch (error) {
      failures.set(path, error);
    }
  }
  for (const [file, error] of failures) if (!imported.has(file)) throw error;
  return bindings;
}
