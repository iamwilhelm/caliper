import { sha256Hex } from "../identity";
import type { Obligation } from "../schema/obligations-schema";

// Older ledgers preserved the entire clause in reading. Never extract from
// complete_meaning, which can contain annotations added after approval.
function archivedExamples(reading: string) {
  const items: string[] = [];
  let first = -1;
  for (const [index, line] of reading.replaceAll("\r\n", "\n").split("\n").entries()) {
    if (!line.trim()) continue;
    if (!line.startsWith("    ")) {
      first = /^  - Wrong builds(?: \(.*\))?:?$/.test(line) ? items.length : -1;
      continue;
    }
    if (first < 0) continue;
    if (/^    - \S/.test(line)) items.push(line.slice(6));
    else if (/^      (?!- )\S/.test(line) && items.length > first) items[items.length - 1] += " " + line.trim();
    else return { items: [], problem: "Malformed Wrong builds item at reading line " + (index + 1) };
  }
  return { items };
}

// Order is not identity. Bind the reference to clause, revision and wording.
export function exampleList({ source_obligation_id, source_revision, reading, wrong_builds }: Obligation) {
  const archive = archivedExamples(reading ?? "");
  const conflict = wrong_builds && archive.items.length > 0 &&
    JSON.stringify([...wrong_builds].sort()) !== JSON.stringify([...archive.items].sort());
  const problem = archive.problem ?? (conflict ? "conflicting Wrong builds lists" : undefined);
  const items = problem ? [] : wrong_builds ?? archive.items;
  return {
    problem: problem && source_obligation_id + ": " + problem,
    examples: items.map(builds => ({
      source_obligation_id, source_revision, builds,
      reference: "example(" + sha256Hex(JSON.stringify([source_obligation_id, source_revision, builds])).slice(0, 12) + ")",
    })),
  };
}
