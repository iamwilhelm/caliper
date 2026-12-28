import { compileFixture, withBinding } from "../test-binding";
// Each citation consumes one decision. Identity, order, revisions and evidence belong to the
// citation even when the compiler shares the measured value and decision.
import { describe, expect, test } from "bun:test";
import { InstanceState, UnverifiedReason } from "../enums";
import { evaluate } from "../evaluate/evaluate";
import { prepareRun } from "../evaluate/prepare-run";
import { controlsBinding, SAMPLE_REV, obligation, obligationsFor, profileV1, snapshot } from "../test-support";

const citations = [
  { id: "DSB-9200:C51", revision: SAMPLE_REV },
  { id: "DSB-9203:C10", revision: "r1 (DSB-9203 PROPOSED r1 2026-11-21)" },
];
const inputs = {
  binding: controlsBinding(), profile: profileV1(),
  obligations: { ...obligationsFor([]), obligations: [...citations.map(c => ({ ...obligation(c.id), source_revision: c.revision })), obligation("DSB-9200:C18")] },
};
function header(pin?: string) {
  return `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 ${SAMPLE_REV};
  profile: test-profile 1;
  ${pin ? "pin: " + pin + ";" : ""}
}
`;
}
const sibling = `@state default {
  @rule answer C18 { answer { text: "The browser holds the token."; } }
}
`;
const law = (cites = citations) => `@rule palette-law {
${cites.map(c => '  cite: "' + c.id + '" "' + c.revision + '";').join("\n")}
  in: "default";
  fixture: "faithful";
  where: "mobile";
  verify: measure;
  capability: layout-box;
  @range control { height: >= 44px; }
}`;

function compiled(source: string) {
  const result = compileFixture(header() + source, inputs);
  if (!result.ok) throw Error(result.error);
  expect(result.value.refusals).toEqual([]);
  expect(result.value.problems).toEqual([]);
  return result.value;
}

function run(source: string, obligations = inputs.obligations, pin?: string) {
  const prepared = prepareRun({ dvl: withBinding(header(pin) + sibling + source, inputs.binding), obligations, profile: inputs.profile });
  if (!prepared.ok) throw Error(prepared.error.message);
  const result = evaluate({ ...prepared.value, run_id: "citations", engine_version: "1", snapshots: [snapshot()], transitions: [] });
  if (!result.ok) throw Error(result.error.message);
  expect(result.value.instances.find(row => row.rule?.rule_id === "answer")?.state).toBe(InstanceState.Pass);
  return result.value;
}

const short = (refs: string) => `@state default {
  @rule palette-law ${refs} [mobile] { control { height: >= 44px; } }
}`;

for (const form of ["short", "structured"]) {
  test(`${form} citations carry the authored revision through prepareRun without blocking the sibling`, () => {
    const pin = form === "short" ? "DSB-9200:C51 earlier" : undefined;
    const source = form === "short" ? short("C51") : law([{ ...citations[0]!, revision: "earlier" }]);
    const result = run(source, inputs.obligations, pin);
    expect(result.instances[0]).toMatchObject({
      state: InstanceState.Pass, source_revision: SAMPLE_REV, rule: { source_revision: "earlier" },
      counts: [expect.objectContaining({ rule_id: "palette-law", source_revision: "earlier" })],
    });
    expect(result.diagnostics).toContainEqual({ code: "stale-citation", message: expect.stringContaining("earlier") });
    expect(compileFixture(header(pin) + source, inputs)).toMatchObject({ ok: false, error: expect.stringContaining("stale revision") });
  });

  test(`${form} citations refuse one repeated rule once per named clause`, () => {
    const pin = form === "short" ? `DSB-9203:C10 ${citations[1]!.revision}` : undefined;
    const repeated = form === "short" ? short("C51,C51,DSB-9203:C10") : law([...citations, citations[0]!]);
    const result = run(repeated, inputs.obligations, pin);
    expect(result.instances).toHaveLength(3);
    for (const row of result.instances.slice(0, 2)) {
      expect(row).toMatchObject({ state: InstanceState.Unverified, reason: UnverifiedReason.ContractInvalid });
      expect(JSON.stringify(row)).toContain("citation:repeated");
    }
  });

  test(`${form} citations shared across an obligation subset keep the listed measurement only`, () => {
    const subset = { ...inputs.obligations, obligations: inputs.obligations.obligations.filter(o => o.source_obligation_id !== citations[1]!.id) };
    const shared = form === "short" ? short("C51,DSB-9203:C10") : law();
    const unlisted = short("DSB-9203:C10").replace("palette-law", "unlisted").replace("44px", "60px");
    const result = run(shared + "\n" + unlisted, subset);
    expect(result.instances.map(i => i.source_obligation_id)).toEqual(["DSB-9200:C51", "DSB-9200:C18"]);
    expect(result.instances[0]).toMatchObject({ state: InstanceState.Pass, evidence: { observed: { "rect.height": 44 } } });
    expect(result.diagnostics.filter(d => d.code === "contract-invalid:unlisted-obligation")).toHaveLength(2);
    expect(compileFixture(header() + shared, { ...inputs, obligations: subset })).toMatchObject({ ok: false, error: expect.stringContaining("DSB-9203:C10") });
  });
}

test("a subset that omits the requested kind ignores that check without poisoning the listed one", () => {
  const other = short("C51").replace("palette-law", "other-kind").replace("[mobile]", "[mobile browser]").replace("44px", "60px");
  const result = run(short("C51") + "\n" + other);
  expect(result.instances[0]).toMatchObject({ state: InstanceState.Pass });
  expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: "contract-invalid:unrequested-verifier" }));
  expect(compileFixture(header() + other, inputs)).toMatchObject({ ok: false, error: expect.stringContaining("does not request browser") });
});

describe("DVL citation identity", () => {
  test("a single citation keeps its rule and source identity", () => {
    expect(compiled(sibling).claims).toMatchObject([{ rule_id: "answer", source_obligation_id: "DSB-9200:C18", source_revision: SAMPLE_REV }]);
  });

  test("each cited clause receives its own revision and shares the decision", () => {
    const { claims } = compiled(law());
    expect(claims.map(c => ({ id: c.source_obligation_id, revision: c.source_revision }))).toEqual(citations);
    expect(claims[0]!.instruction).toEqual(expect.any(Number));
    expect(claims[0]!.instruction).toBe(claims[1]!.instruction);
  });

  test("multiple citations keep the authored id without a synthetic suffix", () => {
    expect(compiled(law()).claims.map(c => c.rule_id)).toEqual(["palette-law", "palette-law"]);
  });

  test("the wrong revision for one clause is rejected at its source", () => {
    const dvl = header() + law().replace(citations[1]!.revision, citations[0]!.revision);
    expect(compileFixture(dvl, inputs)).toMatchObject({ ok: false, error: expect.stringContaining(citations[1]!.id) });
  });

  test("a structured declaration with one citation matches the short form", () => {
    const [structured] = compiled(law([citations[0]!])).claims;
    const [compact] = compiled(short("C51")).claims;
    expect(structured).toMatchObject({
      rule_id: compact!.rule_id, source_obligation_id: compact!.source_obligation_id, source_revision: compact!.source_revision,
      operator: compact!.operator, subjects: compact!.subjects, expected: compact!.expected,
    });
  });

  test("the sibling and all citations retain source order", () => {
    const p = compiled(sibling + law());
    expect(p.claims.map(r => r.source_obligation_id)).toEqual(["DSB-9200:C18", "DSB-9200:C51", "DSB-9203:C10"]);
    for (const c of p.claims) expect(c).not.toHaveProperty("cites");
  });

  test("a shared decision yields one measured row per clause, including both citations", () => {
    const program = compiled(sibling + law());
    const result = evaluate({ run_id: "citation-test", engine_version: "1", program, binding: inputs.binding, obligations: inputs.obligations, snapshots: [snapshot()], transitions: [] });
    if (!result.ok) throw Error(result.error.message);
    expect(result.value.instances).toHaveLength(3);
    for (const citation of citations) {
      const row = result.value.instances.find(r => r.source_obligation_id === citation.id);
      expect(row).toMatchObject({
        state: InstanceState.Pass, rule: { rule_id: "palette-law", source_revision: citation.revision },
        evidence: { observed: { "rect.height": 44 } },
      });
    }
  });

  test("adding a citation retains the other clause's measurement and revision", () => {
    const [first] = compiled(law([citations[0]!])).claims;
    const [shared] = compiled(law()).claims;
    expect(shared).toMatchObject({ source_revision: first!.source_revision, expected: first!.expected, subjects: first!.subjects });
  });
});
