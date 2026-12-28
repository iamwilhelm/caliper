import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeProfile } from "../schema/profile-schema";
import { lintDesign } from "./design";
import { blocks } from "./sheet";

const root = join(import.meta.dir, "../../..");
const profile = decodeProfile(JSON.parse(readFileSync(join(root, "calibration/profile/frozen-profile-v1.json"), "utf8")));

for (const file of ["authoring.md", "dvl.md", "contract.md", "binding.md", "running.md", "LLM.txt"]) {
  test(`DVL examples in ${file} use the current grammar`, () => {
    if (!profile.ok) throw Error(String(profile.error));
    const text = readFileSync(join(root, "documentation", file), "utf8");
    const examples = [...text.matchAll(/^```(?:css|dvl)\n([\s\S]*?)^```/gm)];
    expect(examples.length).toBeGreaterThan(0);
    for (const example of examples) {
      const source = example[1]!;
      const location = file + ":" + text.slice(0, example.index).split("\n").length;
      const errors: string[] = [];
      // A snippet can be just a setup, scene or defect. Parse it as a fragment
      // and surface defect diagnostics that would normally spare the clean run.
      const parsed = blocks(source, location, errors);
      for (const { head } of parsed) if (head.defectError) errors.push(head.defectError);
      expect(errors, location).toEqual([]);
      expect(parsed.length, location).toBeGreaterThan(0);
      // Standalone constraints can also be checked without page bindings.
      if (/^@(subjects|state|from|checks|cite|desktop|mobile|style)\b/.test(source))
        expect(lintDesign(source, profile.value).diagnostics, location).toEqual([]);
    }
  });
}
