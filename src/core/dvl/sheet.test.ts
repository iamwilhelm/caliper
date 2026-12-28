import { expect, test } from "bun:test";
import { compileDvl } from "./compile";
import { lintDesign } from "./design";
import { withBinding } from "../test-binding";
import { controlsBinding, controlsObligations, SAMPLE_REV, profileV1 } from "../test-support";
import { readSource } from "./source";

test("a complete selector-free design with reusable styles imports without a case header", () => {
  const text = `@style small { font-size: 12px; }
@states ready: default;
@state @ready { @cite C5 { control { matches: small; } } }`;
  expect(lintDesign(text).diagnostics).toEqual([]);
  const source = withBinding(`@dvl 2;
@contract calibration-controls 1 { source: DSB-9200 ${SAMPLE_REV}; profile: test-profile 1; }
@import "./design.dvl";`, controlsBinding());
  const compiled = compileDvl(source, {
    profile: profileV1(), obligations: controlsObligations(),
    resolveImport: id => ({ id, text }),
  });
  if (!compiled.ok) throw Error(compiled.error);
  expect(compiled.value.claims[0]?.expected.value).toEqual({ font_size_px: 12 });
});

test("a malformed contract reports each independent header and recommends valid properties", () => {
  const source = readSource(`@dvl 2;
@contract demo 1 {
  proifle: test-profile 1;
  sizez: 320;
  pin: bad;
}`);
  if (source.ok) throw Error("bad headers must fail");
  for (const [line, hint] of [[3, "profile"], [4, "widths"], [5, "pin"]] as const) {
    expect(source.error.split("\n").find(m => m.includes("line " + line + ","))).toContain(hint);
  }
});
