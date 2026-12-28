import { caseBindings } from "../../../workflow/test-dvl-corpus";
import { canonicalJson, sha256Hex } from "../identity";
// proves ADR-0094:D9 (decode half: `boundary` is "worker" | "module-script"; absent = worker; every existing
//        binding decodes unchanged) / ADR-0094:D2 (a binding locates, it never judges: no field for custom-property
//        names, ADR-0094:D17) / ADR-0094:PA-1 / plan-0624 U2 / KTD1
// Plausible violators: a schema default that injects `boundary: "worker"` into every decoded binding (the
// deep-equality checks fail — "decodes unchanged" is an equality, not `ok`); a free-string boundary (the
// out-of-set value `module` would silently be a Worker asset); a resolver that reads an absent boundary as
// module-script (the Worker rule would stop applying to every shipped binding).
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { AssetBoundary } from "../enums";
import { validateBinding } from "../validate/binding-validate";
import { ASSET_BOUNDARY, controlsBinding, moduleObservedAsset, moduleScriptBinding, workerOutcomesBinding } from "../test-support";
import { assetBoundary, decodeBinding } from "./binding-schema";

const plain = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
const CALIBRATION = join(import.meta.dir, "..", "..", "..", "calibration", "inputs");
// Pinned before conversion from the ten independent calibration inputs.
const frozen: Record<string, string> = {
  "calibration-controls-binding": "6806d1ca713166903d4f56777591d1b204f6f09e1fa925a069bed66d2f2e27b2",
  "calibration-map-4x4-binding": "01fd2cd1c6b41b4cf8d4b579663832d4a181a7f71be67327dcbcc623634cad60",
  "calibration-map-3x6-binding": "45cf951a0f3a5310a81e8a0c3f0f9d362c29d12f08111ecb93abe5a7b5a21c13",
  "calibration-map-4x4-reorderable-binding": "1eef3c2839bfc0e7f8608395b33ca2779744a27342fcc6c50e17361cac9ec957",
  "calibration-alt-markup-4x4-binding": "93b2232de57da8efcbb90557235868a8d535f70b80b558f9c500e539c0e42d44",
  "calibration-sequence-binding": "85ab5f1f1d6eeb7372f1a5debf6cbaacbe28ebc246a07fe1df8e5dbcdf5e6ee8",
  // Recomputed from the original binding with just the two fault states confirming the host's error face.
  "worker-outcomes-binding": "253eb96feaf640b8e20261d35d7a9e0139828eff44659e3ac8902148295ba9d6",
  "sample-example-foundation": "a059f593723d83471d71c64b1661a000ae5cb94dcb0a410c1b1126709e7eca81",
  "sample-example-map": "09508dd9a5567cbcc6cc05a114a2996857528b7a443dfd7ef0ab4eb6eb117c10",
  "sample-example-sequence": "aba6b43887f19d788014e45e0b9a8205be70051537c18756c1847a6cec5f792e",
};

describe("binding-boundary — the closed set (ADR-0094:D9 / KTD1)", () => {
  test("AssetBoundary is exactly { worker, module-script }", () => {
    expect((Object.values(AssetBoundary) as string[]).sort()).toEqual(["module-script", "worker"]);
    expect(AssetBoundary.Worker as string).toBe("worker");
    expect(AssetBoundary.ModuleScript as string).toBe("module-script");
  });

  test("assetBoundary reads an absent boundary as worker and a declared one as itself", () => {
    expect(assetBoundary({ asset_id: "layout-worker", url_pattern: "**/layout-worker.js" })).toBe(AssetBoundary.Worker);
    expect(assetBoundary(moduleObservedAsset(ASSET_BOUNDARY.worker))).toBe(AssetBoundary.Worker);
    expect(assetBoundary(moduleObservedAsset(ASSET_BOUNDARY.moduleScript))).toBe(AssetBoundary.ModuleScript);
  });
});

describe("binding-boundary — decode (ADR-0094:D9)", () => {
  test("a binding declaring boundary: module-script decodes to a value deep-equal to its input, and validates", () => {
    const input = moduleScriptBinding();
    const res = decodeBinding(plain(input));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toEqual(input);
    expect(res.value.observed_assets?.[0] as Record<string, unknown> | undefined).toEqual({ asset_id: "figure-module", url_pattern: "**/figure-module.js", boundary: "module-script" });
    expect(validateBinding(res.value).ok).toBe(true);
  });

  test("an explicit boundary: worker decodes and stays explicit (no key is dropped or rewritten)", () => {
    const input = workerOutcomesBinding({ observed_assets: [{ ...workerOutcomesBinding().observed_assets![0]!, boundary: ASSET_BOUNDARY.worker } as never] });
    const res = decodeBinding(plain(input));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toEqual(input);
  });

  test("an observed asset WITHOUT boundary decodes with no boundary key — absence is not defaulted into the decoded value", () => {
    const res = decodeBinding(plain(workerOutcomesBinding()));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.observed_assets?.[0]).toEqual({ asset_id: "layout-worker", url_pattern: "**/layout-worker.js" });
    expect("boundary" in (res.value.observed_assets?.[0] ?? {})).toBe(false);
  });

  test("a boundary outside the closed set is a decode error at its path, never a Worker asset", () => {
    for (const bad of ["module", "Worker", "script", "", 1, null]) {
      const b = moduleScriptBinding({ observed_assets: [{ asset_id: "figure-module", url_pattern: "**/figure-module.js", boundary: bad } as never] });
      const res = decodeBinding(plain(b));
      expect({ bad, ok: res.ok }).toEqual({ bad, ok: false });
      if (!res.ok) expect(res.error.path).toBe("observed_assets.0.boundary");
    }
  });

  test("the binding gains no field for custom-property names: names come from the contract's rules (ADR-0094:D17)", () => {
    const top = { ...moduleScriptBinding(), custom_property_reads: { "block-host": ["--dv-accent"] } };
    expect(decodeBinding(plain(top)).ok).toBe(false);
    const onAsset = moduleScriptBinding({ observed_assets: [{ ...moduleObservedAsset(), custom_properties: ["--dv-accent"] } as never] });
    expect(decodeBinding(plain(onAsset)).ok).toBe(false);
    const onSubject = moduleScriptBinding({ subjects: moduleScriptBinding().subjects.map((s) => (s.semantic_id === "block-host" ? ({ ...s, custom_properties: ["--dv-accent"] } as never) : s)) });
    expect(decodeBinding(plain(onSubject)).ok).toBe(false);
  });
});

describe("binding-boundary — every existing binding decodes unchanged (ADR-0094:D9 'decodes and evaluates unchanged')", () => {
  test("every binding under calibration/inputs decodes to a value deep-equal to its input", () => {
    const bindings = caseBindings(CALIBRATION);
    expect([...bindings.values()].map(b => b.binding_id)).toEqual(expect.arrayContaining(Object.keys(frozen)));
    for (const [f, raw] of bindings) {
      if (Object.hasOwn(frozen, raw.binding_id)) expect(sha256Hex(canonicalJson(raw))).toBe(frozen[raw.binding_id]!);
      const res = decodeBinding(raw);
      expect({ f, ok: res.ok }).toEqual({ f, ok: true });
      if (res.ok) expect({ f, value: res.value }).toEqual({ f, value: raw as never });
    }
  });

  test("every binding the test-support builders produce decodes to a value deep-equal to its input", () => {
    for (const [name, b] of [["controls", controlsBinding()], ["worker-outcomes", workerOutcomesBinding()], ["module-script", moduleScriptBinding()]] as const) {
      const res = decodeBinding(plain(b));
      expect({ name, ok: res.ok }).toEqual({ name, ok: true });
      if (res.ok) expect({ name, value: res.value }).toEqual({ name, value: b });
    }
  });
});
