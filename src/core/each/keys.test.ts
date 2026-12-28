// proves ADR-0094:D40 (each scope element carries the key the product renders, `data-design-key`; the binding names the
//        fixture field that holds it; a rule may read the element's own record; an element whose key matches no
//        record, and a key two elements share, are reported, never skipped) / ADR-0094:D81 (the key attribute's name
//        is fixed; records are the fixture's `table`, received as input; `field` is a column then object keys,
//        descending into JSON text; a non-string value is no key; exact matching per capture; the four reported
//        problems, each naming the subject, the element and the key; none removes the element from rules that read no
//        record) / ADR-0094:D82 (a record read: subject-missing with no record or an unresolved path, subject-ambiguous
//        on a shared key; refused at load over an unkeyed scope) / ADR-0094:D62 (a form that reads a record enters by
//        the one protocol: the toy below) / ADR-0094:D-legacy-1 (no path takes an index, wildcard, filter or join) /
//        ADR-0094:G2 · plan-0650 U4 / KTD8 / KTD9
// The record-reading form is test-support's TOY_RECORD_FORM: each row's `name` text must be its OWN record's
// `body.arguments.path` (a column, then JSON text, then JSON text inside it — DSB-9202's shape).
// Plausible violators: the ticket's, a shared key that takes the first record (the toy then passes on k2's first
// row); keys compared after trimming or case-folding; a dotted path split on a key holding "."; a diagnostic per
// capture (a run at two widths reports one shared key twice); a key problem that skips the element for every rule
// (the record-free rule then passes over a short row); an empty table read as "every key has no record".
import { describe, expect, test } from "bun:test";
import { InstanceState, UnverifiedReason } from "../enums";
import { BUILTIN_FORMS } from "../operators/registry";
import {
  diagnosticsCoded,
  FAITHFUL_PARTS,
  faithfulMessages,
  forEachRule,
  judgeScoped,
  messageRow,
  MESSAGES_KEY,
  rowOfScoped,
  rowsNamedByRecord,
  sayingOf,
  scopeBinding,
  scopedSnapshot,
  tablesOf,
  TOY_RECORD_FORM,
  toyRecordRule,
  verdictOfScoped,
  type RowSpec,
} from "../test-support";

type Json = Record<string, unknown>;
const FORMS = [...BUILTIN_FORMS, TOY_RECORD_FORM];
const KEY_CODES = ["key:missing-attribute", "key:no-record", "key:shared-by-elements", "key:shared-by-records", "key:records-unavailable"];
/** The toy rule and a record-free per-row rule, judged together over `rows` with `messages` as the fixture's table. */
function judgeKeys(rows: readonly RowSpec[], messages: readonly unknown[] | null = faithfulMessages(), opts: { readonly key?: unknown; readonly rules?: readonly Json[]; readonly widths?: readonly number[] } = {}) {
  const snaps = (opts.widths ?? [375]).map((w) => scopedSnapshot(rows, { viewport: { w, h: 812 } }));
  return judgeScoped(opts.rules ?? [toyRecordRule(), forEachRule()], {
    snapshots: snaps,
    binding: scopeBinding({ key: opts.key ?? MESSAGES_KEY }),
    forms: FORMS,
    // NOTE `null` = the fixture has no tables at all (plan-0650 KTD8), distinct from an empty table.
    ...(messages === null ? {} : { fixture_tables: tablesOf(messages) }),
  });
}
const keyDiagnostics = (j: ReturnType<typeof judgeKeys>) => j.diagnostics.filter((d) => KEY_CODES.includes(d.code));

describe("keys — each row reads its own record (ADR-0094:D40 / ADR-0094:D81 / ADR-0094:D82)", () => {
  test("faithful: k1, k2, k3 each read their own path through two levels of JSON text — the toy passes, and no key problem is reported", () => {
    const j = judgeKeys(rowsNamedByRecord());
    expect(verdictOfScoped(rowOfScoped(j, "K:C1"))).toBe(InstanceState.Pass);
    expect(keyDiagnostics(j)).toEqual([]);
  });

  test("violating: row k2 shows k1's path — fails, naming k2 (a reader of the first record would have passed k1's text on every row)", () => {
    const row = rowOfScoped(judgeKeys(rowsNamedByRecord(["src/a.ts", "src/a.ts", "src/c.ts"])), "K:C1");
    expect(row.state).toBe(InstanceState.Fail);
    expect(sayingOf(row)).toContain("k2");
  });

  test("records are matched by key, not by position: the table in another order still gives each row its own record", () => {
    const [a, b, c] = faithfulMessages();
    expect(verdictOfScoped(rowOfScoped(judgeKeys(rowsNamedByRecord(), [c, a, b]), "K:C1"))).toBe(InstanceState.Pass);
  });

  test("the key itself may sit inside JSON text: field [body, key] reaches it", () => {
    const messages = ["k1", "k2", "k3"].map((k, i) => ({ body: JSON.stringify({ key: k, arguments: JSON.stringify({ path: `src/${"abc"[i]}.ts` }) }) }));
    const j = judgeKeys(rowsNamedByRecord(), messages, { key: { table: "messages", field: ["body", "key"] } });
    expect(verdictOfScoped(rowOfScoped(j, "K:C1"))).toBe(InstanceState.Pass);
  });

  test("a column whose name holds a dot is one step, never split: field [\"call.id\"]", () => {
    const messages = faithfulMessages().map((m) => ({ "call.id": m["call_id"], body: m["body"] }));
    expect(verdictOfScoped(rowOfScoped(judgeKeys(rowsNamedByRecord(), messages, { key: { table: "messages", field: ["call.id"] } }), "K:C1"))).toBe(InstanceState.Pass);
  });
});

describe("keys — the four problems are reported, and none is skipped (ADR-0094:D81 / ADR-0094:D40)", () => {
  test("a key that matches no record (row 3 is k9): one key:no-record naming the row subject and k9; the toy is subject-missing", () => {
    const j = judgeKeys(rowsNamedByRecord(undefined, ["k1", "k2", "k9"]));
    const d = diagnosticsCoded(j, "key:no-record");
    expect(d).toHaveLength(1);
    expect(d[0]!.message).toContain("row");
    expect(d[0]!.message).toContain("k9");
    expect(verdictOfScoped(rowOfScoped(j, "K:C1"))).toBe(UnverifiedReason.SubjectMissing);
  });

  test("never skipped: the k9 row's short name still fails the record-free rule beside it", () => {
    const rows: RowSpec[] = rowsNamedByRecord(undefined, ["k1", "k2", "k9"]).map((r, i) => (i === 2 ? { ...r, parts: { name: { ...FAITHFUL_PARTS.name, text: "src/c.ts", height: 10 } } } : r));
    expect(rowOfScoped(judgeKeys(rows), "S:C1").state).toBe(InstanceState.Fail);
  });

  test("a row without the attribute: one key:missing-attribute naming the subject and the element's position; the toy is subject-missing; the record-free rule passes", () => {
    const j = judgeKeys(rowsNamedByRecord(undefined, ["k1", "k2", undefined]));
    const d = diagnosticsCoded(j, "key:missing-attribute");
    expect(d).toHaveLength(1);
    expect(d[0]!.message).toContain("row");
    expect(d[0]!.message).toMatch(/\b3\b/);
    expect(verdictOfScoped(rowOfScoped(j, "K:C1"))).toBe(UnverifiedReason.SubjectMissing);
    expect(verdictOfScoped(rowOfScoped(j, "S:C1"))).toBe(InstanceState.Pass);
  });

  test("a key two rows share (k1, k1, k3): one key:shared-by-elements naming k1; the toy is subject-ambiguous, never the first record's verdict", () => {
    const j = judgeKeys(rowsNamedByRecord(["src/a.ts", "src/a.ts", "src/c.ts"], ["k1", "k1", "k3"]));
    const d = diagnosticsCoded(j, "key:shared-by-elements");
    expect(d).toHaveLength(1);
    expect(d[0]!.message).toContain("k1");
    expect(verdictOfScoped(rowOfScoped(j, "K:C1"))).toBe(UnverifiedReason.SubjectAmbiguous);
    expect(verdictOfScoped(rowOfScoped(j, "S:C1"))).toBe(InstanceState.Pass);
  });

  test("a key two records share (k2 twice, the first record matching the text): key:shared-by-records naming k2, and the toy is subject-ambiguous — the first record does not decide", () => {
    const j = judgeKeys(rowsNamedByRecord(), [...faithfulMessages(), messageRow("k2", "src/other.ts")]);
    const d = diagnosticsCoded(j, "key:shared-by-records");
    expect(d).toHaveLength(1);
    expect(d[0]!.message).toContain("k2");
    expect(verdictOfScoped(rowOfScoped(j, "K:C1"))).toBe(UnverifiedReason.SubjectAmbiguous);
  });

  test("negative control: the same table with the shared key made unique passes", () => {
    expect(verdictOfScoped(rowOfScoped(judgeKeys(rowsNamedByRecord(), [...faithfulMessages(), messageRow("k4", "src/other.ts")]), "K:C1"))).toBe(InstanceState.Pass);
  });

  test("diagnostics are reported once per (subject, problem, key), not once per capture: a shared key at two widths is one diagnostic", () => {
    const j = judgeKeys(rowsNamedByRecord(["src/a.ts", "src/a.ts", "src/c.ts"], ["k1", "k1", "k3"]), faithfulMessages(), { widths: [320, 375] });
    expect(diagnosticsCoded(j, "key:shared-by-elements")).toHaveLength(1);
  });
});

describe("keys — exact string equality, and what a key is (ADR-0094:D81)", () => {
  test("no trimming or case folding: an element keyed `K1 ` matches no record `k1`", () => {
    const j = judgeKeys(rowsNamedByRecord(undefined, ["K1 ", "k2", "k3"]));
    expect(diagnosticsCoded(j, "key:no-record").map((d) => d.message.includes("K1"))).toEqual([true]);
    expect(verdictOfScoped(rowOfScoped(j, "K:C1"))).toBe(UnverifiedReason.SubjectMissing);
  });

  test("a record whose value at `field` is a number has no key: the element keyed `3` reports key:no-record", () => {
    const j = judgeKeys(rowsNamedByRecord(undefined, ["k1", "k2", "3"]), [messageRow("k1", "src/a.ts"), messageRow("k2", "src/b.ts"), messageRow(3, "src/c.ts")]);
    expect(diagnosticsCoded(j, "key:no-record")).toHaveLength(1);
  });
});

describe("keys — a record read that does not resolve (ADR-0094:D82)", () => {
  test("a body that is not JSON: the read is subject-missing for that row, and it is not a key problem", () => {
    const [a, b] = faithfulMessages();
    const j = judgeKeys(rowsNamedByRecord(), [a, b, { call_id: "k3", body: "plain text, not JSON" }]);
    expect(verdictOfScoped(rowOfScoped(j, "K:C1"))).toBe(UnverifiedReason.SubjectMissing);
    expect(keyDiagnostics(j)).toEqual([]);
  });

  test("a missing object key on the path (no `path` in k3's arguments) is subject-missing", () => {
    const [a, b] = faithfulMessages();
    expect(verdictOfScoped(rowOfScoped(judgeKeys(rowsNamedByRecord(), [a, b, { call_id: "k3", body: JSON.stringify({ arguments: JSON.stringify({ file: "src/c.ts" }) }) }]), "K:C1"))).toBe(UnverifiedReason.SubjectMissing);
  });

  test("ADR-0094:D-legacy-1: an array met mid-path is unresolved (no index is taken) — subject-missing", () => {
    const [a, b] = faithfulMessages();
    expect(verdictOfScoped(rowOfScoped(judgeKeys(rowsNamedByRecord(), [a, b, { call_id: "k3", body: JSON.stringify({ arguments: [JSON.stringify({ path: "src/c.ts" })] }) }]), "K:C1"))).toBe(UnverifiedReason.SubjectMissing);
  });

  test("plan-0650 KTD8: a fixture with no tables gives key:records-unavailable once, and every record read is subject-missing", () => {
    const j = judgeKeys(rowsNamedByRecord(), null, { widths: [320, 375] });
    expect(diagnosticsCoded(j, "key:records-unavailable")).toHaveLength(1);
    expect(verdictOfScoped(rowOfScoped(j, "K:C1"))).toBe(UnverifiedReason.SubjectMissing);
    expect(diagnosticsCoded(j, "key:no-record")).toEqual([]);
  });
});

describe("keys — a record read is refused at load where it has no keyed scope (ADR-0094:D82 / plan-0650 KTD9)", () => {
  test("over a scope whose binding subject declares no key: contract-invalid naming the rule", () => {
    const j = judgeScoped([toyRecordRule(), forEachRule()], { snapshots: [scopedSnapshot(rowsNamedByRecord())], binding: scopeBinding(), forms: FORMS, fixture_tables: tablesOf(faithfulMessages()) });
    const row = rowOfScoped(j, "K:C1");
    expect(verdictOfScoped(row)).toBe(UnverifiedReason.ContractInvalid);
    expect(sayingOf(row)).toContain("name-is-own-path");
    expect(verdictOfScoped(rowOfScoped(j, "S:C1"))).toBe(InstanceState.Pass);
  });

  test("with no for_each at all: contract-invalid", () => {
    const { for_each: _f, ...unscoped } = toyRecordRule();
    expect(verdictOfScoped(rowOfScoped(judgeKeys(rowsNamedByRecord(), faithfulMessages(), { rules: [unscoped] }), "K:C1"))).toBe(UnverifiedReason.ContractInvalid);
  });
});

describe("keys — the binding's key shape is decoded at load (ADR-0094:D81 / ADR-0094:D63)", () => {
  for (const [what, key] of [["an empty field list", { table: "messages", field: [] }], ["a field step that is a number", { table: "messages", field: ["body", 0] }], ["a dotted string in place of a list", { table: "messages", field: "body.call_id" }], ["an empty table name", { table: "", field: ["call_id"] }]] as const) {
    test(`${what} does not load, while the well-formed key beside it does`, () => {
      expect(() => judgeScoped([forEachRule()], { binding: scopeBinding({ key: MESSAGES_KEY }) })).not.toThrow();
      expect(() => judgeScoped([forEachRule()], { binding: scopeBinding({ key }) })).toThrow(/binding does not validate/);
    });
  }
});
