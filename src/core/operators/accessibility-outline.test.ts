// proves ADR-0094:D34 (the accessibility outline: roles, computed accessible names and states) / ADR-0094:D86 (`of`
//        and `nodes`; role nodes `{ role, name?, states?, children? }` and text nodes `{ text }`; role exact; name and
//        text by a match mode; no name is ""; states drawn from checked/disabled/expanded/pressed/selected and level,
//        `true` when written and `false` when not, checked/pressed may be "mixed", any other state does not load; a
//        node's inline text is one text child; `/` property lines are not nodes; an ordered subsequence with the
//        earliest unused match; `children` matched the same way among direct children; no `children` key does not
//        judge them, `children: []` says none; the first unmatched node is named) / ADR-0094:D88 (the core's own
//        parser of exactly Playwright 1.58.2's line forms) / ADR-0094:D89 (not recorded → subject-missing; "" →
//        capability-unsupported; truncated → capability-unsupported; unparseable — a line outside D88's forms, a
//        skipped indentation level, an unterminated quote, an unknown escape — → capability-unsupported with a detail
//        naming the line; none passes) / ADR-0094:D1 (the matcher is in the core) / ADR-0094:D5 / ADR-0094:D87 ·
//        plan-0652 U6 / KTD6
// Plausible violators: a lenient parser that skips unknown lines (a malformed snapshot still matches the nodes it
// did parse); an empty snapshot read as a tree with no nodes (a fail where D89 asks unverified); a truncated snapshot
// parsed as whole; the inline text read as the node's name; `/url` lines read as child nodes (so `children: []` on a
// link fails); a missing `children` key read as `children: []`; `false` read as "the attribute says false"; an
// unlisted state accepted; order ignored.
//
// NOTE test_writer (SIS-1819): wire shapes in test-support.ts's SIS-1819 block; the snapshot strings below are in the
// line forms ADR-0094:PA-24's probe recorded (Playwright 1.58.2, Chromium 145).
import { describe, expect, test } from "bun:test";
import { InstanceState, UnverifiedReason } from "../enums";
import { ariaRule, exactOf, fixtureValue, judgeText, q, rowOfScoped, sayingOf, someText, textSnapshot, textVerdict, type TextElSpec } from "../test-support";
import { ariaNodeClaim } from "../edits/claims";
import { RuleDisposition } from "../evaluate/evaluate";
import { AriaOutlineNodeKind, parseAriaOutline } from "../text/text-shape";

const READING = 'The panel is the "Tool call" region; its heading is "Read src/a.ts"; it offers "Retry" and a `docs` link; the button says `Say "hi"`; items `one`, `two`; a note "para: with colon"; it ends "done".';
const PANEL = [
  '- region "Tool call":',
  '  - heading "Read src/a.ts" [level=3]',
  '  - button "Retry" [expanded]',
  '  - button "Say \\"hi\\"" [pressed=mixed]',
  "  - list:",
  "    - listitem: one",
  "    - listitem: two",
  '  - link "docs":',
  "    - /url: https://example.test/docs",
  '  - paragraph: "para: with colon"',
  "  - checkbox [checked]",
  "  - text: done",
].join("\n");

const named = (text: string) => exactOf(q(text));
const region = (children?: readonly unknown[]) => ({ role: "region", name: named("Tool call"), ...(children === undefined ? {} : { children }) });
const judge = (nodes: readonly unknown[], panel: TextElSpec | null = { text: "", aria: PANEL }) =>
  judgeText([ariaRule({ of: "panel", nodes })], { snapshots: [textSnapshot({ panel: panel === null ? [] : [panel] })], readings: { "T:C1": READING } });
const verdict = (nodes: readonly unknown[], panel?: TextElSpec | null) => textVerdict(judge(nodes, panel));

describe("accessibility outline — faithful and violating controls (ADR-0094:D86 / ADR-0094:D87)", () => {
  test("ADR-0094:D86: region \"Tool call\" with a level-3 heading and an expanded \"Retry\" passes, no refusal", () => {
    const j = judge([region([{ role: "heading", name: named("Read src/a.ts"), states: { level: 3 } }, { role: "button", name: named("Retry"), states: { expanded: true } }])]);
    expect(j.refusals).toEqual([]);
    expect(textVerdict(j)).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D86: a listed node the snapshot lacks fails, naming the first unmatched node", () => {
    const j = judge([region([{ role: "heading", name: named("Read src/a.ts") }, { role: "button", name: exactOf(q("docs")) }])]);
    expect(textVerdict(j)).toBe(InstanceState.Fail);
    expect(sayingOf(rowOfScoped(j, "T:C1"))).toContain("docs");
  });

  test("ADR-0094:D86: an ordered subsequence — unlisted nodes between matches are allowed (heading, then the link)", () => {
    expect(verdict([region([{ role: "heading" }, { role: "link", name: named("docs") }])])).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D86: order counts — the button listed before the heading fails", () => {
    expect(verdict([region([{ role: "button", name: named("Retry") }, { role: "heading", name: named("Read src/a.ts") }])])).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D86: a node takes the earliest unused match: two listed buttons consume the two snapshot buttons; a third listed button fails", () => {
    expect(verdict([region([{ role: "button" }, { role: "button" }])])).toBe(InstanceState.Pass);
    expect(verdict([region([{ role: "button" }, { role: "button" }, { role: "button" }])])).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D86: top-level nodes are the snapshot's top level — the heading listed at top level (not under the region) fails", () => {
    expect(verdict([{ role: "heading", name: named("Read src/a.ts") }])).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D86: role is matched exactly (\"Region\" fails)", () => expect(verdict([{ role: "Region" }])).toBe(InstanceState.Fail));
});

describe("accessibility outline — names, inline text and children (ADR-0094:D86)", () => {
  test("ADR-0094:D86 / ADR-0094:D88: a quoted name with JSON escapes reads `Say \"hi\"`", () => {
    expect(verdict([region([{ role: "button", name: exactOf(q('Say "hi"')) }])])).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D86: a node's inline text is one text child, not its name: `listitem: one` has the name \"\"", () => {
    const list = (item: unknown) => region([{ role: "list", children: [item] }]);
    expect(verdict([list({ role: "listitem", children: [{ text: exactOf(q("one")) }] })])).toBe(InstanceState.Pass);
    expect(verdict([list({ role: "listitem", name: exactOf(q("one")) })])).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D86: a node with no name has the name \"\": `some text` on the list's name fails, never vacuously true", () => {
    expect(verdict([region([{ role: "list", name: someText() }])])).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D88: a quoted inline text keeps its colon (\"para: with colon\") as one text child", () => {
    expect(verdict([region([{ role: "paragraph", children: [{ text: named("para: with colon") }] }])])).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D86: `- text:` lines are text nodes (\"done\")", () => expect(verdict([region([{ text: named("done") }])])).toBe(InstanceState.Pass));

  test("ADR-0094:D86: `children: []` says none — the list (two items) fails it; no `children` key does not judge them", () => {
    expect(verdict([region([{ role: "list", children: [] }])])).toBe(InstanceState.Fail);
    expect(verdict([region([{ role: "list" }])])).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D86: `/url` property lines are not nodes: the link with `children: []` passes", () => {
    expect(verdict([region([{ role: "link", name: named("docs"), children: [] }])])).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D86: children are a subsequence of direct children (item `two` alone passes; `two` then `one` fails)", () => {
    const item = (t: string) => ({ role: "listitem", children: [{ text: exactOf(q(t)) }] });
    expect(verdict([region([{ role: "list", children: [item("two")] }])])).toBe(InstanceState.Pass);
    expect(verdict([region([{ role: "list", children: [item("two"), item("one")] }])])).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D86: children are direct children only: a listitem listed as the region's child fails", () => {
    expect(verdict([region([{ role: "listitem" }])])).toBe(InstanceState.Fail);
  });
});

describe("accessibility outline — states (ADR-0094:D86)", () => {
  test("ADR-0094:D86: `expanded: true` matches `[expanded]`; `expanded: false` does not", () => {
    expect(verdict([region([{ role: "button", name: named("Retry"), states: { expanded: true } }])])).toBe(InstanceState.Pass);
    expect(verdict([region([{ role: "button", name: named("Retry"), states: { expanded: false } }])])).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D86: `false` matches a node where the state is not written (the heading is not expanded)", () => {
    expect(verdict([region([{ role: "heading", states: { expanded: false } }])])).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D86: `level` is an integer: 3 matches `[level=3]`, 2 does not", () => {
    expect(verdict([region([{ role: "heading", states: { level: 3 } }])])).toBe(InstanceState.Pass);
    expect(verdict([region([{ role: "heading", states: { level: 2 } }])])).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D86: `pressed: \"mixed\"` matches `[pressed=mixed]`; `pressed: true` does not", () => {
    expect(verdict([region([{ role: "button", name: exactOf(q('Say "hi"')), states: { pressed: "mixed" } }])])).toBe(InstanceState.Pass);
    expect(verdict([region([{ role: "button", name: exactOf(q('Say "hi"')), states: { pressed: true } }])])).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D86: `checked: true` matches `[checked]`", () => expect(verdict([region([{ role: "checkbox", states: { checked: true } }])])).toBe(InstanceState.Pass));

  test("ADR-0094:D86: an unlisted state (`focused`) does not load (contract-invalid)", () => {
    expect(verdict([region([{ role: "button", states: { focused: true } }])])).toBe(UnverifiedReason.ContractInvalid);
  });

  test("ADR-0094:D86: \"mixed\" only for checked and pressed: `expanded: \"mixed\"` does not load", () => {
    expect(verdict([region([{ role: "button", states: { expanded: "mixed" } }])])).toBe(UnverifiedReason.ContractInvalid);
  });

  test("ADR-0094:D86: a non-integer `level` (2.5) does not load", () => {
    expect(verdict([region([{ role: "heading", states: { level: 2.5 } }])])).toBe(UnverifiedReason.ContractInvalid);
  });
});

describe("accessibility outline — shape refused at load (ADR-0094:D86 / ADR-0094:D91)", () => {
  test("ADR-0094:D86: an empty `nodes` list does not load", () => expect(verdict([])).toBe(UnverifiedReason.ContractInvalid));
  test("ADR-0094:D91: a name written as a copied literal does not load (value:copied-literal)", () => {
    const j = judge([{ role: "region", name: exactOf("Tool call") }]);
    expect(j.refusals.map((r) => r.code)).toContain("value:copied-literal");
  });
});

describe("accessibility outline — unusable snapshots are unverified, never a pass or a match (ADR-0094:D89)", () => {
  // Every malformed string below would match this outline if the bad line were skipped or the cut ignored.
  const OUTLINE = [region([{ role: "heading", name: named("Read src/a.ts") }])];
  const GOOD = '- region "Tool call":\n  - heading "Read src/a.ts" [level=3]';

  test("ADR-0094:D89 negative control: the well-formed twin passes", () => expect(verdict(OUTLINE, { text: "", aria: GOOD })).toBe(InstanceState.Pass));

  test("ADR-0094:D89: no `aria_snapshot` field on the element (an older snapshot) is subject-missing", () => {
    expect(verdict(OUTLINE, { text: "" })).toBe(UnverifiedReason.SubjectMissing);
  });

  test("ADR-0094:D89: the `of` subject with no element is subject-missing", () => expect(verdict(OUTLINE, null)).toBe(UnverifiedReason.SubjectMissing));

  test("ADR-0094:D89: the empty string is capability-unsupported (not a tree with no nodes, which would fail)", () => {
    expect(verdict(OUTLINE, { text: "", aria: "" })).toBe(UnverifiedReason.CapabilityUnsupported);
  });

  test("ADR-0094:D89: a truncated snapshot is capability-unsupported even when its kept prefix matches", () => {
    expect(verdict(OUTLINE, { text: "", aria: GOOD, aria_truncated: true })).toBe(UnverifiedReason.CapabilityUnsupported);
  });

  const malformed: readonly [string, string, string][] = [
    ["a line outside D88's forms (no dash)", `${GOOD}\n  garbage line here`, "garbage line here"],
    ["a YAML mapping line Playwright never writes", `${GOOD}\n  key: value`, "key: value"],
    ["an indentation that skips a level", `${GOOD}\n      - button "Bad indent"`, "Bad indent"],
    ["an odd indentation (three spaces)", `${GOOD}\n   - button "Odd indent"`, "Odd indent"],
    ["a tab indentation", `${GOOD}\n\t- button "Tab indent"`, "Tab indent"],
    ["an unterminated quoted name", `${GOOD}\n  - button "Unclosed`, "Unclosed"],
    ["an unknown escape in a name", `${GOOD}\n  - button "Esc\\qape"`, "qape"],
    ["an unterminated state bracket", `${GOOD}\n  - button "Bracket" [expanded`, "Bracket"],
  ];
  for (const [what, aria, named_in_detail] of malformed) {
    test(`ADR-0094:D89: ${what} is capability-unsupported, with a detail naming the line — never a pass`, () => {
      const j = judge(OUTLINE, { text: "", aria });
      expect(textVerdict(j)).toBe(UnverifiedReason.CapabilityUnsupported);
      expect(sayingOf(rowOfScoped(j, "T:C1"))).toContain(named_in_detail);
    });
  }

  // NOTE test_writer (SIS-1819 review i-p7c0): Playwright writes a quoted string as a JSON string, so a raw tab or
  // other raw control character inside the quotes is a string JSON rejects — an unparseable line under D89. The
  // plausible violator hands the quoted text to JSON.parse unguarded, so the judge throws instead of returning
  // `unverified`; a lenient one strips the character and passes.
  const rawControl: readonly [string, string, string][] = [
    ["a raw tab inside a quoted name", `${GOOD}\n  - button "Raw\ttab"`, "Raw"],
    ["a raw tab inside a quoted inline text", `${GOOD}\n  - paragraph: "inline\ttab"`, "inline"],
    ["a raw U+0001 control character inside a quoted name", `${GOOD}\n  - button "Ctl\u0001char"`, "Ctl"],
  ];
  for (const [what, aria, named_in_detail] of rawControl) {
    test(`ADR-0094:D89: ${what} is capability-unsupported naming the line — never a throw, never a pass`, () => {
      let j: ReturnType<typeof judge> | null = null;
      expect(() => {
        j = judge(OUTLINE, { text: "", aria });
      }).not.toThrow();
      if (j === null) throw new Error("judge returned nothing");
      expect(textVerdict(j)).toBe(UnverifiedReason.CapabilityUnsupported);
      expect(sayingOf(rowOfScoped(j, "T:C1"))).toContain(named_in_detail);
    });
  }

  test("ADR-0094:D89: a malformed snapshot is not a match for an outline it would otherwise fail either (never `fail`)", () => {
    const j = judge([region([{ role: "slider" }])], { text: "", aria: `${GOOD}\n  garbage line here` });
    expect(textVerdict(j)).toBe(UnverifiedReason.CapabilityUnsupported);
  });
});

// ================================================================ SIS-1820 review finding i-5dv7
// proves ADR-0094:D110 (an accessibility outline's claims are each listed node, nested nodes included, named by its
//        path) / ADR-0094:D111 (an accessibility outline names its failed nodes, as a structured list) ·
//        TR-16f0d23a44f645979e5b7ee32d6c3d2f
// Plausible violator: a failure among a matched node's children named only through the parent (the top-level node
// that "finds no match" because a listed child differs), so a nested node's claim can never be covered.
// NOTE test_writer (SIS-1820): in the child case the toolbar's own role and name match the snapshot's toolbar, and it
// lists no states, so whatever "matches its own role and name" is taken to include, only the child differs.
const TOOLBAR = ['- toolbar "Formatting":', '  - button "Bolder" [pressed]', '  - button "Italic"'].join("\n");
const TOOLBAR_READING = 'The "Formatting" toolbar holds a pressed "Bold" button, then "Italic".';
const BUTTONS_ONLY = ['- button "Bold" [pressed]', '- button "Italic"'].join("\n");
const TOOLBAR_NODES = [{ role: "toolbar", name: named("Formatting"), children: [{ role: "button", name: named("Bold"), states: { pressed: true } }, { role: "button", name: named("Italic") }] }];
const failedClaimsOfAria = (aria: string): readonly string[] => {
  const j = judgeText([ariaRule({ of: "panel", nodes: TOOLBAR_NODES })], { snapshots: [textSnapshot({ panel: [{ text: "", aria }] })], readings: { "T:C1": TOOLBAR_READING } });
  expect(j.refusals).toEqual([]);
  const fails = j.rule_verdicts.filter((v) => v.rule_id === "panel-aria" && v.disposition === RuleDisposition.Fail);
  expect(fails.length).toBeGreaterThan(0);
  return [...new Set(fails.flatMap((v) => (v.disposition === RuleDisposition.Fail ? v.failed_claims : [])))];
};
const parsedToolbar = () => {
  const p = parseAriaOutline({ of: "panel", nodes: TOOLBAR_NODES });
  if (!p.ok) throw new Error(`toolbar outline does not parse: ${JSON.stringify(p.error)}`);
  return p.value.body.nodes;
};

describe("accessibility outline — the failed nodes are named by path (ADR-0094:D110 / ADR-0094:D111)", () => {
  test("ADR-0094:D111: the toolbar matches but its listed button \"Bold\" reads \"Bolder\" — failed_claims names the child node 1.1, not the toolbar", () => {
    const [toolbar] = parsedToolbar();
    const child = toolbar!.kind === AriaOutlineNodeKind.Role && toolbar!.children !== null ? toolbar!.children[0]! : undefined;
    if (child === undefined) throw new Error("the toolbar node lists no children");
    const claims = failedClaimsOfAria(TOOLBAR);
    expect(claims).toContain(ariaNodeClaim([0, 0], child));
    expect(claims).not.toContain(ariaNodeClaim([0], toolbar!));
  });

  test("ADR-0094:D111 control: the toolbar itself is absent (its buttons sit at top level) — failed_claims names the toolbar node 1", () => {
    const [toolbar] = parsedToolbar();
    expect(failedClaimsOfAria(BUTTONS_ONLY)).toContain(ariaNodeClaim([0], toolbar!));
  });
});

// ================================================================ SIS-1820 review finding i-3sq4 (recurrence of i-5dv7)
// proves ADR-0094:D110 (an accessibility outline's claims are each listed node, nested nodes included) /
//        ADR-0094:D111 (a failing instance reports the claims it failed; a claim no caught edit fails is uncovered) ·
//        TR-76a2d17e1f1242abb8d10fb7e0131781
// Invariant: a claim appears in failed_claims only if the instance fails it under EVERY way the outline could have
// matched it — failed_claims never credits a claim that a different matching host would satisfy.
// Contract (mayor's recorded default, polecat-issue-2, unratified): when a listed parent node with children finds no
// full match, every snapshot node from the matching cursor whose own role, name AND states match the parent is a
// "host". A child claim is named only when it fails under every host (the intersection of the hosts' child walks);
// with no common claim, or no host at all, the parent itself is named.
// Edges: (1) one host, a child fails → that child; (2) two hosts failing different children → the parent; (3) two
// hosts failing the same child → that child; (4) no host because the parent's states differ → the parent; (5)
// `children: []` that does not match → the parent; (6) nested: the hosts' walks agree only at the middle level → the
// middle node, not a grandchild and not the top.
// Plausible violators: the first host's child walk taken as the answer (edge 2 names a child that the other toolbar
// matches); the union of the hosts' failures; hosts gathered by role and name only, ignoring states (edge 4); a
// child walk run for `children: []` (edge 5); the recursion credited at the deepest level of one host (edge 6).
const SHAPE_READING = 'The "Formatting" toolbar holds a "Text" group of "Bold", then "Italic".';
const button = (name: string) => ({ role: "button", name: named(name) });
const toolbarOf = (children: readonly unknown[], extra: Record<string, unknown> = {}) => ({ role: "toolbar", name: named("Formatting"), ...extra, children });
const failedClaimsOf = (nodes: readonly unknown[], aria: string): readonly string[] => {
  const j = judgeText([ariaRule({ of: "panel", nodes })], { snapshots: [textSnapshot({ panel: [{ text: "", aria }] })], readings: { "T:C1": SHAPE_READING } });
  expect(j.refusals).toEqual([]);
  const fails = j.rule_verdicts.filter((v) => v.rule_id === "panel-aria" && v.disposition === RuleDisposition.Fail);
  expect(fails.length).toBeGreaterThan(0);
  return [...new Set(fails.flatMap((v) => (v.disposition === RuleDisposition.Fail ? v.failed_claims : [])))].sort();
};
// The claim of the node at `path` (0-based indices), built from the parsed outline so the name is the loader's own.
const claimAt = (nodes: readonly unknown[], path: readonly number[]): string => {
  const p = parseAriaOutline({ of: "panel", nodes });
  if (!p.ok) throw new Error(`outline does not parse: ${JSON.stringify(p.error)}`);
  let level = p.value.body.nodes;
  let node = level[path[0]!];
  for (const i of path.slice(1)) {
    if (node === undefined || node.kind !== AriaOutlineNodeKind.Role || node.children === null) throw new Error(`no node at ${path.join(".")}`);
    level = node.children;
    node = level[i];
  }
  if (node === undefined) throw new Error(`no node at ${path.join(".")}`);
  return ariaNodeClaim(path, node);
};
const BOLD_ITALIC = [toolbarOf([button("Bold"), button("Italic")])];

describe("accessibility outline — a claim is named only when every matching host fails it (ADR-0094:D110 / ADR-0094:D111)", () => {
  test("ADR-0094:D111 (i-3sq4): edge 1 — one \"Formatting\" toolbar holds \"Bold\" then \"Underline\" — failed_claims is exactly the child node 1.2 \"Italic\"", () => {
    const aria = ['- toolbar "Formatting":', '  - button "Bold"', '  - button "Underline"'].join("\n");
    expect(failedClaimsOf(BOLD_ITALIC, aria)).toEqual([claimAt(BOLD_ITALIC, [0, 1])]);
  });

  test("ADR-0094:D111 (i-3sq4): edge 2 — two \"Formatting\" toolbars, one holding only \"Bold\" (fails 1.2) and one only \"Italic\" (fails 1.1) — no child fails under both, so failed_claims is exactly the toolbar node 1", () => {
    const aria = ['- toolbar "Formatting":', '  - button "Bold"', '- toolbar "Formatting":', '  - button "Italic"'].join("\n");
    expect(failedClaimsOf(BOLD_ITALIC, aria)).toEqual([claimAt(BOLD_ITALIC, [0])]);
  });

  test("ADR-0094:D111 (i-3sq4): edge 3 — two \"Formatting\" toolbars both lacking \"Italic\" — failed_claims is exactly the child node 1.2 \"Italic\"", () => {
    const aria = ['- toolbar "Formatting":', '  - button "Bold"', '  - button "Underline"', '- toolbar "Formatting":', '  - button "Bold"'].join("\n");
    expect(failedClaimsOf(BOLD_ITALIC, aria)).toEqual([claimAt(BOLD_ITALIC, [0, 1])]);
  });

  test("ADR-0094:D111 (i-3sq4): edge 4 — the listed toolbar is disabled but the snapshot's \"Formatting\" toolbar is not (its states match no node, so no host) — failed_claims is exactly the toolbar node 1, not its missing child", () => {
    const nodes = [toolbarOf([button("Bold"), button("Italic")], { states: { disabled: true } })];
    const aria = ['- toolbar "Formatting":', '  - button "Bold"'].join("\n");
    expect(failedClaimsOf(nodes, aria)).toEqual([claimAt(nodes, [0])]);
  });

  test("ADR-0094:D111 (i-3sq4): edge 5 — the toolbar is listed with `children: []` but the snapshot's toolbar holds \"Bold\" — failed_claims is exactly the toolbar node 1", () => {
    const nodes = [toolbarOf([])];
    const aria = ['- toolbar "Formatting":', '  - button "Bold"'].join("\n");
    expect(failedClaimsOf(nodes, aria)).toEqual([claimAt(nodes, [0])]);
  });

  test("ADR-0094:D111 (i-3sq4): edge 6 — nested: toolbar A holds two \"Text\" groups (one only \"Bold\", one only \"Italic\", so A's walk stops at group 1.1), toolbar B holds no \"Text\" group (fails 1.1) — failed_claims is exactly the group node 1.1, neither a grandchild nor the toolbar", () => {
    const nodes = [toolbarOf([{ role: "group", name: named("Text"), children: [button("Bold"), button("Italic")] }])];
    const aria = [
      '- toolbar "Formatting":',
      '  - group "Text":',
      '    - button "Bold"',
      '  - group "Text":',
      '    - button "Italic"',
      '- toolbar "Formatting":',
      '  - group "Other":',
      '    - button "Bold"',
      '    - button "Italic"',
    ].join("\n");
    expect(failedClaimsOf(nodes, aria)).toEqual([claimAt(nodes, [0, 0])]);
  });

  // NOTE test_writer (SIS-1820 review i-h0wn, TR-52520bd9522a4bafb4d1c44964c50102): refinement of the contract above —
  // before intersecting, each host's claim set is extended upward to its path ancestors below the parent, and the
  // DEEPEST common claims are named. Host A names only the grandchild 1.1.2, so its set extends to {1.1.2, 1.1}; host B
  // names 1.1; the deepest common claim is 1.1. Plausible violator: a plain intersection of the hosts' sets, which is
  // empty here and so falls back to naming the toolbar — a claim coarser than the evidence supports.
  test("ADR-0094:D111 (i-h0wn): one host names grandchild 1.1.2 and another names child 1.1 — the deepest common claim is 1.1, not the parent", () => {
    const nodes = [toolbarOf([{ role: "group", name: named("Text"), children: [button("Bold"), button("Italic")] }])];
    const aria = [
      '- toolbar "Formatting":',
      '  - group "Text":',
      '    - button "Bold"',
      '- toolbar "Formatting":',
      '  - group "Other":',
      '    - button "Bold"',
      '    - button "Italic"',
    ].join("\n");
    expect(failedClaimsOf(nodes, aria)).toEqual([claimAt(nodes, [0, 0])]);
  });

  // NOTE test_writer (SIS-1820 review i-w1qv, TR-52520bd9522a4bafb4d1c44964c50102): a MISSING `{ record }` or
  // `{ fixture }` source never reaches this walk — the evaluator resolves both before the operator runs
  // (for-each.ts recordReadsOf, fixture-values.ts resolveFixtureValues), so a missing one makes the whole instance
  // unverified with no failed_claims. The value that can stop the walk lazily is one that resolved but cannot be used:
  // here a fixture field holding the number 3 under `exact`, which needs a string (match.ts). The verdict's own walk
  // fails on the toolbar before it reads that value (no host child is "Bold"); the claim walk, entering the host,
  // names 1.1 "Bold" and then stops on 1.2's value. Contract: a stop under a host names the parent and ends the walk,
  // so the later listed slider — which also fails — is not named. Plausible violators: the stop dropped (the walk
  // carries on and names the slider), the host's partial claims kept (1.1 named), or the parent left unnamed.
  test("ADR-0094:D111 (i-w1qv): a host's child walk stops on a value it cannot use (a missing source is resolved before the operator) — failed_claims is the parent and nothing after it", () => {
    const nodes = [toolbarOf([button("Bold"), { role: "button", name: exactOf(fixtureValue("documents", ["count"])) }]), { role: "slider" }];
    const aria = ['- toolbar "Formatting":', '  - button "Italic"'].join("\n");
    const j = judgeText([ariaRule({ of: "panel", nodes })], {
      snapshots: [textSnapshot({ panel: [{ text: "", aria }] })],
      readings: { "T:C1": SHAPE_READING },
      fixture_tables: { faithful: { documents: [{ count: 3 }] } },
    });
    expect(j.refusals).toEqual([]);
    expect(textVerdict(j)).toBe(InstanceState.Fail);
    const fails = j.rule_verdicts.filter((v) => v.rule_id === "panel-aria" && v.disposition === RuleDisposition.Fail);
    expect(fails.length).toBeGreaterThan(0);
    const claims = [...new Set(fails.flatMap((v) => (v.disposition === RuleDisposition.Fail ? v.failed_claims : [])))].sort();
    expect(claims).toEqual([claimAt(nodes, [0])]);
  });
});

test("exact groups reject surplus siblings at any listed level and preserve unspecified descendants", () => {
  const inspect = (aria: string) => textVerdict(judgeText([
    ariaRule({ of: "panel", exact: true, nodes: [region([{ role: "button", name: named("Retry") }])] }),
  ], { snapshots: [textSnapshot({ panel: [{ text: "", aria }] })], readings: { "T:C1": READING } }));
  const good = '- region "Tool call":\n  - button "Retry": label';
  expect(inspect(good)).toBe(InstanceState.Pass);
  for (const bad of [good + '\n- button "Next"', good + '\n  - button "Retry"', '- button "Extra"\n' + good])
    expect(inspect(bad)).toBe(InstanceState.Fail);
});
