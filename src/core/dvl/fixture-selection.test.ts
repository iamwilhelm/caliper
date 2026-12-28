import { compileFixture } from "../test-binding";
import { describe, expect, test } from "bun:test";
import { SetupStepKind, VerifierKind } from "../enums";
import { controlsBinding, controlsObligations, profileV1 } from "../test-support";

const ledger = controlsObligations();
const obligations = {
  ...ledger,
  obligations: ledger.obligations.map((o) => ({
    ...o, source_revision: "r1", verifier_kinds: [VerifierKind.Browser, VerifierKind.Measure],
  })),
};

function navigation(first: string | null, second: string | null) {
  const states = controlsBinding().states.map((state) => {
    const target = state.state_id === "default" ? first : second;
    return { ...state, setup: target === null ? [] : [{ kind: SetupStepKind.Navigate, fixture_id: target } as const] };
  });
  return controlsBinding({ states });
}

const mixed = navigation("faithful", null);
const distinct = navigation("faithful", "other");
const unknown = navigation(null, null);

function compile(binding: ReturnType<typeof controlsBinding>, scope: string, header = "", options = "") {
  const source = `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 Proposed;
  revision: r1;
  profile: test-profile 1;
  ${header}
}
@states both: default, advanced;
${scope} {
  ${options}
  @rule counted C5 { control { count: 1; } }
}`;
  return compileFixture(source, { binding, obligations, profile: profileV1() });
}

function selects(result: ReturnType<typeof compile>, fixture: string) {
  if (!result.ok) throw Error(result.error);
  expect(result.value.claims[0]?.applicability.fixture_id).toBe(fixture);
}

function refuses(result: ReturnType<typeof compile>) {
  if (result.ok) throw Error(`unexpectedly selected fixture ${result.value.claims[0]?.applicability.fixture_id}`);
  expect(result.error).toMatch(/fixture/i);
}

describe("compileDvl — fixture selection", () => {
  test("a state's navigation takes priority over the header", () => {
    selects(compile(mixed, "@state default", "fixture: other;"), "faithful");
  });
  test("a state without navigation or a header has no document", () => {
    refuses(compile(mixed, "@state advanced"));
  });
  test("a group accepts a shared navigation target", () => {
    selects(compile(navigation("same", "same"), "@state @both"), "same");
  });
  for (const scope of ["@state default, advanced", "@state advanced, default"]) {
    test(`${scope} rejects different navigation targets`, () => {
      refuses(compile(distinct, scope));
    });
    test(`${scope} rejects an unknown document alongside a known one`, () => {
      refuses(compile(mixed, scope));
    });
  }
  test("a named group cannot supply a missing document from another member", () => {
    refuses(compile(mixed, "@state @both"));
  });
  test("a matching header supplies the missing document", () => {
    selects(compile(mixed, "@state @both", "fixture: faithful;"), "faithful");
  });
  test("a conflicting header gives the two states different documents", () => {
    refuses(compile(mixed, "@state @both", "fixture: other;"));
  });
  test("a header supplies both documents when neither state navigates", () => {
    selects(compile(unknown, "@state @both", "fixture: shared;"), "shared");
  });
  test("a local fixture resolves conflicting documents", () => {
    selects(compile(distinct, "@state @both", "", "fixture: other;"), "other");
  });
  test("a local fixture resolves a missing document", () => {
    selects(compile(mixed, "@state @both", "", "fixture: chosen;"), "chosen");
  });
  test("a transition uses the starting state's document", () => {
    selects(compile(distinct, "@from default after advance"), "faithful");
  });
  test("a transition cannot borrow the destination's document", () => {
    refuses(compile(navigation(null, "other"), "@from default after advance"));
  });
});

test("a designer can share anonymous constraints before knowing the fixture partition", () => {
  const source = `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 r1;
  profile: test-profile 1;
}
@cite C5 {
  @state default, advanced {
    control { height: >= 44px; width: >= 44px; }
  }
}`;
  const link = (binding: typeof distinct) => compileFixture(source, { binding, obligations, profile: profileV1() });
  const result = link(distinct);
  if (!result.ok) throw Error(result.error);
  const claims = result.value.claims;
  expect(claims).toHaveLength(4);
  expect(new Set(claims.map(c => c.rule_id)).size).toBe(4);
  for (const fixture of ["faithful", "other"]) {
    const group = claims.filter(c => c.applicability.fixture_id === fixture);
    expect(group).toHaveLength(2);
    for (const claim of group) {
      expect(claim.applicability.states).toEqual([fixture === "faithful" ? "default" : "advanced"]);
      expect(claim.span.start).toBe(8);
    }
  }
  expect(link(mixed).ok).toBe(false);
  const shared = link(navigation("faithful", "faithful"));
  if (!shared.ok) throw Error(shared.error);
  expect(shared.value.claims).toHaveLength(2);
  expect(shared.value.claims[0]!.applicability.states).toEqual(["default", "advanced"]);
});
