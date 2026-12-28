// proves ADR-0094:D93 (a `{ fixture }` value reads the one row of the fixture's table, received as D81's records are;
//        no row is subject-missing, several rows subject-ambiguous, a path that does not resolve subject-missing, each
//        naming the table and the path) / ADR-0094:D82 (a `{ record }` value names the element's own record in a
//        for_each over a keyed scope; over a scope with no key, or with no for_each, it does not load; an element with
//        no matching record is subject-missing) / ADR-0094:D91 / ADR-0094:D62 (values reach the text forms through
//        the one protocol) / ADR-0092:D4 (the tables are the fixture's, received as input) · plan-0652 U7 / KTD9
// The record-valued rows reuse SIS-1817's keyed `row` scope and its messages table (each row's record holds
// `body.arguments.path` as JSON text inside JSON text); the outline is of each row's `name`.
// Plausible violators: taking the first row of a multi-row table; resolving a `{ fixture }` value per scope element
// against the element's own record (a for_each rule then reads the wrong row or none); reading the table of another
// fixture than the capture's; an unresolved path compared as `undefined` or as the empty string; a `{ record }` value
// loading where no key exists.
import { describe, expect, test } from "bun:test";
import { InstanceState, UnverifiedReason } from "../enums";
import { RefusalScope } from "../validate/load-refusals";
import {
  exactOf,
  faithfulMessages,
  fixtureValue,
  judgeText,
  messageRow,
  outlineRule,
  pieceOf,
  RECORD_PATH,
  recordValue,
  refusalCodes,
  rowOfScoped,
  sayingOf,
  scopeBinding,
  tablesOf,
  textBinding,
  textSnapshot,
  textVerdict,
} from "../test-support";

type Tables = Record<string, Record<string, readonly unknown[]>>;
const docsTables = (rows: readonly unknown[], fixture_id = "faithful"): Tables => ({ [fixture_id]: { documents: rows } });
const fixtureOutline = (field: readonly string[] = ["title"], table = "documents") => outlineRule({ of: "header", parts: [pieceOf(exactOf(fixtureValue(table, field)))] });
const judgeFixture = (text: string, tables: Tables | undefined, field?: readonly string[], fixture_id = "faithful", table?: string) =>
  judgeText([fixtureOutline(field, table)], { snapshots: [textSnapshot({ header: [{ text }] }, { fixture_id })], ...(tables === undefined ? {} : { fixture_tables: tables }) });

describe("fixture values — the one row of a table (ADR-0094:D93)", () => {
  test("ADR-0094:D93: the one row's `title` \"Main\" equals the header: pass", () => expect(textVerdict(judgeFixture("Main", docsTables([{ title: "Main" }])))).toBe(InstanceState.Pass));
  test("ADR-0094:D93: a header that differs from the row's value fails", () => expect(textVerdict(judgeFixture("Notes", docsTables([{ title: "Main" }])))).toBe(InstanceState.Fail));

  test("ADR-0094:D93: a table with no row is subject-missing, naming the table and the path", () => {
    const j = judgeFixture("Main", docsTables([]));
    expect(textVerdict(j)).toBe(UnverifiedReason.SubjectMissing);
    const s = sayingOf(rowOfScoped(j, "T:C1"));
    expect(s).toContain("documents");
    expect(s).toContain("title");
  });

  test("ADR-0094:D93: a table with two rows is subject-ambiguous — never the first row's pass", () => {
    const j = judgeFixture("Main", docsTables([{ title: "Main" }, { title: "Other" }]));
    expect(textVerdict(j)).toBe(UnverifiedReason.SubjectAmbiguous);
    expect(sayingOf(rowOfScoped(j, "T:C1"))).toContain("documents");
  });

  test("ADR-0094:D93: a path that does not resolve is subject-missing, naming the path", () => {
    const j = judgeFixture("Main", docsTables([{ title: "Main" }]), ["subtitle"]);
    expect(textVerdict(j)).toBe(UnverifiedReason.SubjectMissing);
    expect(sayingOf(rowOfScoped(j, "T:C1"))).toContain("subtitle");
  });

  test("ADR-0094:D93 / ADR-0094:D81: a path descends into a column holding JSON text (`meta` → `name`)", () => {
    expect(textVerdict(judgeFixture("Main", docsTables([{ meta: JSON.stringify({ name: "Main" }) }]), ["meta", "name"]))).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D93: a table the fixture does not hold is subject-missing, naming the table", () => {
    const j = judgeFixture("Main", docsTables([{ title: "Main" }]), ["title"], "faithful", "threads");
    expect(textVerdict(j)).toBe(UnverifiedReason.SubjectMissing);
    expect(sayingOf(rowOfScoped(j, "T:C1"))).toContain("threads");
  });

  test("ADR-0094:D93 / ADR-0092:D4: a run that received no tables at all is subject-missing (never a pass)", () => {
    expect(textVerdict(judgeFixture("Main", undefined))).toBe(UnverifiedReason.SubjectMissing);
  });

  test("ADR-0094:D93: the table is the capture's fixture's: a capture of fixture `other` does not read `faithful`'s row", () => {
    const tables: Tables = { ...docsTables([{ title: "Main" }]), ...docsTables([{ title: "Other" }], "other") };
    expect(textVerdict(judgeFixture("Main", tables, ["title"], "other"))).not.toBe(InstanceState.Pass);
  });
});

describe("fixture values under for_each — one row for every scope element (ADR-0094:D93 / plan-0652 U7 pitfall)", () => {
  // Three keyed rows whose `name` each reads "Main"; the messages table holds each row's own record, which has no
  // `title`. A `{ fixture }` value re-resolved against the element's own record would be subject-missing.
  const snap = textSnapshot({
    row: [0, 1, 2].map((i) => ({ text: "", key: `k${i + 1}` })),
    name: [0, 1, 2].map((i) => ({ text: "Main", in: { row: [i] } })),
  });
  test("ADR-0094:D93: every row's `name` equals the one documents row's title: pass", () => {
    const rule = outlineRule({ of: "name", parts: [pieceOf(exactOf(fixtureValue("documents", ["title"])))] }, { for_each: { subject: "row", count: 3 } });
    const j = judgeText([rule], { snapshots: [snap], fixture_tables: { faithful: { messages: faithfulMessages(), documents: [{ title: "Main" }] } } });
    expect(textVerdict(j)).toBe(InstanceState.Pass);
  });
});

describe("record values — the element's own record (ADR-0094:D82 / ADR-0094:D91)", () => {
  const rows = (texts: readonly string[], keys: readonly string[] = ["k1", "k2", "k3"]) =>
    textSnapshot({
      row: texts.map((_, i) => ({ text: "", key: keys[i]! })),
      name: texts.map((t, i) => ({ text: t, in: { row: [i] } })),
    });
  const recordRule = (overrides: Record<string, unknown> = { for_each: { subject: "row", count: 3 } }) =>
    outlineRule({ of: "name", parts: [pieceOf(exactOf(recordValue(RECORD_PATH)))] }, overrides);
  const judgeRecords = (snap: ReturnType<typeof rows>, messages: readonly unknown[] = faithfulMessages(), rule = recordRule(), binding: unknown = textBinding()) =>
    judgeText([rule], { snapshots: [snap], fixture_tables: tablesOf(messages), binding });

  test("ADR-0094:D82: each row's `name` is its own record's path: pass", () => expect(textVerdict(judgeRecords(rows(["src/a.ts", "src/b.ts", "src/c.ts"])))).toBe(InstanceState.Pass));

  test("ADR-0094:D82: one row naming another row's path fails, naming that row's key", () => {
    const j = judgeRecords(rows(["src/a.ts", "src/c.ts", "src/c.ts"]));
    expect(textVerdict(j)).toBe(InstanceState.Fail);
    expect(sayingOf(rowOfScoped(j, "T:C1"))).toContain("k2");
  });

  test("ADR-0094:D82: a row whose key matches no record is subject-missing (no other row's value is borrowed)", () => {
    expect(textVerdict(judgeRecords(rows(["src/a.ts", "src/b.ts", "src/c.ts"], ["k1", "k2", "k9"])))).toBe(UnverifiedReason.SubjectMissing);
  });

  test("ADR-0094:D82: a key two records share is subject-ambiguous", () => {
    const messages = [...faithfulMessages(), messageRow("k2", "src/b2.ts")];
    expect(textVerdict(judgeRecords(rows(["src/a.ts", "src/b.ts", "src/c.ts"]), messages))).toBe(UnverifiedReason.SubjectAmbiguous);
  });

  test("ADR-0094:D82: a `{ record }` value on a rule with no for_each does not load", () => {
    const j = judgeRecords(rows(["src/a.ts", "src/b.ts", "src/c.ts"]), faithfulMessages(), recordRule({}));
    expect(textVerdict(j)).toBe(UnverifiedReason.ContractInvalid);
    expect(j.refusals.some((r) => r.scope === RefusalScope.Rule)).toBe(true);
  });

  test("ADR-0094:D82: a `{ record }` value over a scope with no key does not load", () => {
    const j = judgeRecords(rows(["src/a.ts", "src/b.ts", "src/c.ts"]), faithfulMessages(), recordRule(), scopeBinding({}));
    expect(textVerdict(j)).toBe(UnverifiedReason.ContractInvalid);
  });

  test("ADR-0094:D82 / ADR-0094:D94: a change applies to a record value (last-segment of \"src/a.ts\" is \"a.ts\")", () => {
    const rule = outlineRule({ of: "name", parts: [pieceOf(exactOf(recordValue(RECORD_PATH, { kind: "last-segment" })))] }, { for_each: { subject: "row", count: 3 } });
    expect(textVerdict(judgeRecords(rows(["a.ts", "b.ts", "c.ts"]), faithfulMessages(), rule))).toBe(InstanceState.Pass);
    expect(refusalCodes(judgeRecords(rows(["a.ts", "b.ts", "c.ts"]), faithfulMessages(), rule), "header-outline")).toEqual([]);
  });
});
