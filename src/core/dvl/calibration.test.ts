import { readDvlFile } from "../../../workflow/dvl-source";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { prepareRun } from "../evaluate/prepare-run";
import { canonicalJson, sha256Hex } from "../identity";
import { scopeOf } from "../scope/scope";

const dir = join(import.meta.dir, "../../../calibration");
const read = (file: string) => readFileSync(join(dir, file), "utf8");
const profile: unknown = JSON.parse(read("profile/frozen-profile-v1.json"));

function compile(name: string, obligations = name) {
  const result = prepareRun({
    profile,
    ...readDvlFile(join(dir, "inputs", name + ".dvl")),
    obligations: JSON.parse(read(name === "controls" ? "inputs/obligations.json" : `inputs/${obligations}-obligations.json`)),
  });
  if (!result.ok) throw new Error(result.error.message);
  if (name === "worker-outcomes") expect(result.value.program.evidence_class).toBeUndefined();
  else expect(result.value.program.evidence_class).toBe("fixture-based");
  expect(result.value.program.refusals).toEqual([]);
  expect(result.value.program.problems).toEqual([]);
  return result.value.program.claims;
}

// Frozen from 02e7304155 BEFORE conversion. The oracle decoded the seven originals,
// expanded all model assertions and citations, then resolved profile roles. Compare
// the effective scopes so equivalent single-state and one-element lists agree.
// The sample migration remapped source identities and example copy in the frozen data.
// Rule ids include the fixture prefix. No observed pixels enter these expectations.
const baseline = [
  ["controls", 6, "9f6f9af760d65dc73a0936ba729afe599a43ee334ff53e58d50f31a76637e165"],
  ["foundation", 116, "dcee51aab72d4b310b81e2b7ddb7f46675b08a0362d260c36de1f65669e424b0"],
  ["map-3x6", 103, "3f5643db8c460a5fbda3ca7c43344f1544c466862571cf6f2ae3d9392d5e6a1f"],
  ["map", 90, "67a973c91b42d6952a9dfbcbc0270d0a2c83b3ced079fa87cd50b215586438a8"],
  ["map-reorder", 87, "de64453e24a58c0a8413344d9312f73d16fb017d70a1f6c76eb3300461ad4d70"],
  ["sequence", 15, "8cd4224d6bd0f2633fc07256c0e4fb8de7e1d9c97539f1c1d785c24afc2641f5"],
  ["worker-outcomes", 34, "a00c8b95b53b1c3d90b3062b5f0417ce243f8f134194a6dfd5dca34def960312"],
] as const;

for (const [name, count, hash] of baseline) {
  test(`calibration ${name} preserves all ${count} resolved assertions`, () => {
    // The foundation source spanned three documents. Each has its own binding,
    // so each partition now compiles with all subjects and citations in scope.
    const claims = name === "foundation" ? [compile(name), compile("foundation-map"), compile("foundation-sequence")].flat()
      : name === "map" ? compile(name)
      : name.startsWith("map-") ? compile(name, "map") : compile(name);
    expect(claims).toHaveLength(count);
    const coverage = claims.map((r) => {
      const app = r.applicability;
      return [r.rule_id, r.source_obligation_id, r.source_revision, r.operator, r.verifier_kind,
        r.capability_required, r.subjects, r.expected, r.profile_version, r.resolved_roles,
        app.consumer, app.fixture_id, app.transition ?? app.states ?? [app.state], scopeOf(app)] as const;
    }).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    expect(sha256Hex(canonicalJson(coverage))).toBe(hash);
  });
}

test("the alternate table markup keeps the same semantic grid checks", () => {
  expect(compile("alt-markup-4x4", "map")).toEqual(compile("map"));
});

for (const [name, ledger] of [["map-3x6", "map"], ["sequence", "sequence"]] as const) {
  test(`${name} repeated citations refuse the fixture rules without aborting preparation`, () => {
    const file = readDvlFile(join(dir, "inputs", name + ".dvl"));
    const dvl = file.dvl.replace(/^(@(?:grid|sequence) \S+) (\S+) \{/m, "$1 $2,$2 {");
    const result = prepareRun({ profile, ...file, dvl, obligations: JSON.parse(read(`inputs/${ledger}-obligations.json`)) });
    if (!result.ok) throw Error(result.error.message);
    expect(result.value.program.refusals).toContainEqual(expect.objectContaining({ code: "citation:repeated" }));
  });
}
