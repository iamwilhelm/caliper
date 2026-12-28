import { compileFixture } from "../core/test-binding";
// proves ADR-0094:D103 (an edits file is `{ schema_version: "1", edits: [...] }`; each edit holds exactly `edit_id`,
//        `cites` (one `{ id, revision }`), `builds`, `state` and one non-empty body, `css` or `script`) /
//        ADR-0094:D104 (a file that is not JSON, or lacks schema_version "1" and a non-empty `edits` list, makes the
//        check invalid; every other problem breaks only its own edit, and a duplicate `edit_id` breaks both) /
//        ADR-0092:D13 (`builds` is the brief's sentence, carried verbatim and never read) · plan-0654 U1
// Plausible violators rejected here: a loader that rejects the whole file on the first bad edit (one bad edit would
// hide the others' results); one that throws on an unreadable path; one that breaks only the second of two edits
// sharing an id; one that reads an empty `css` string as a body; one that passes through a clause the obligation
// list holds but no rule cites (the edit run would judge nothing); one that compares the citation's revision.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { controlsBinding, controlsObligations, obligation, profileV1 } from "../core/test-support";
import { controlsDvl } from "./test-cli";
import type { ObligationList } from "../core/schema/obligations-schema";
import { EditBodyKind, LoadedEditKind, loadEdits, type EditsContext, type LoadedEdit } from "./edits-load";

type Raw = Record<string, unknown>;
const dir = mkdtempSync(join(tmpdir(), "dv-edits-load-"));
let n = 0;
/** Write `text` to a fresh file and return its path. */
const fileOf = (text: string): string => {
  const p = join(dir, `edits-${n++}.json`);
  writeFileSync(p, text);
  return p;
};
const jsonFile = (v: unknown) => fileOf(JSON.stringify(v));

// The controls contract cites DSB-9200:C5 (control height) among others; its binding declares `default` and `advanced`.
const CLAUSE = "DSB-9200:C5";
const ORPHAN = "DSB-9200:C99";
const binding = controlsBinding();
const compiled = compileFixture(controlsDvl, { binding, obligations: controlsObligations(), profile: profileV1() });
if (!compiled.ok) throw new Error(compiled.error);
const program = compiled.value;
const context = (obligations: ObligationList = controlsObligations()): EditsContext => ({ program, binding, obligations });
const withOrphan = (): ObligationList => {
  const base = controlsObligations();
  return { ...base, obligations: [...base.obligations, obligation(ORPHAN)] as ObligationList["obligations"] };
};

const edit = (edit_id: string, extra: Raw = {}): Raw => ({ edit_id, cites: { id: CLAUSE, revision: "r1" }, builds: `the control is shorter than the touch target (${edit_id})`, state: "default", css: '[data-subject="control"]{height:20px}', ...extra });
const file = (edits: unknown): Raw => ({ schema_version: "1", edits });
const without = (o: Raw, key: string): Raw => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

/** Load a file and require that it loaded (not `invalid`). */
function loaded(path: string, ctx: EditsContext = context()) {
  const r = loadEdits(path, ctx);
  if (!r.ok) throw new Error(`expected the file to load, got invalid: ${r.error}`);
  return r.value;
}
const kinds = (edits: readonly LoadedEdit[]) => edits.map((e) => (e.kind === LoadedEditKind.Runnable ? `${e.edit.edit_id} runnable` : `${e.edit_id ?? "?"} broken`));
const brokenError = (e: LoadedEdit | undefined): string => {
  if (e === undefined || e.kind !== LoadedEditKind.Broken) throw new Error(`expected a broken edit, got ${JSON.stringify(e)}`);
  return e.error;
};

describe("edits-load — the file level: an edits file that cannot be enumerated makes the check invalid (ADR-0094:D104)", () => {
  const invalid = (path: string): string => {
    const r = loadEdits(path, context());
    if (r.ok) throw new Error(`expected invalid, got ${JSON.stringify(r.value)}`);
    return r.error;
  };

  test("ADR-0094:D104: an unreadable path is invalid naming the path, and the loader never throws", () => {
    const missing = join(dir, "no-such-edits.json");
    expect(invalid(missing)).toContain("no-such-edits.json");
  });

  test("ADR-0094:D104: text that is not JSON is invalid with a message", () => {
    expect(invalid(fileOf("{ not json"))).toMatch(/\S/);
  });

  test("ADR-0094:D104: a schema_version other than \"1\", or none, is invalid naming schema_version", () => {
    expect(invalid(jsonFile({ schema_version: "2", edits: [edit("e1")] }))).toContain("schema_version");
    expect(invalid(jsonFile({ edits: [edit("e1")] }))).toContain("schema_version");
    expect(invalid(jsonFile({ schema_version: 1, edits: [edit("e1")] }))).toContain("schema_version");
  });

  test("ADR-0094:D103 / ADR-0094:D104: an empty, missing or non-list `edits` is invalid naming edits", () => {
    expect(invalid(jsonFile(file([])))).toContain("edits");
    expect(invalid(jsonFile({ schema_version: "1" }))).toContain("edits");
    expect(invalid(jsonFile(file({ e1: edit("e1") })))).toContain("edits");
  });

  test("ADR-0094:D104: a JSON value that is not an object (a list) is invalid", () => {
    expect(invalid(jsonFile([edit("e1")]))).toMatch(/\S/);
  });

  test("ADR-0094:D103: a faithful file loads with its path, the sha256 of its bytes, and every edit runnable in file order", () => {
    const text = JSON.stringify(file([edit("e1"), edit("e2", { css: undefined, script: "document.body.dataset.x = '1';" })]));
    const path = fileOf(text);
    const f = loaded(path);
    expect(f.path).toBe(path);
    expect(f.sha256).toBe(createHash("sha256").update(text).digest("hex"));
    expect(kinds(f.edits)).toEqual(["e1 runnable", "e2 runnable"]);
  });
});

describe("edits-load — an edit's members: exactly ADR-0094:D103's set, with one non-empty body (ADR-0094:D103 / ADR-0094:D104)", () => {
  test("ADR-0094:D103: a runnable CSS edit carries its id, citation, state and body, and `builds` verbatim (ADR-0092:D13)", () => {
    const sentence = "  The control shows at 20px — shorter than the touch target.  ";
    const f = loaded(jsonFile(file([edit("e1", { builds: sentence, cites: { id: CLAUSE, revision: "a revision the obligation list does not hold" } })])));
    const e = f.edits[0];
    if (e === undefined || e.kind !== LoadedEditKind.Runnable) throw new Error(`expected runnable, got ${JSON.stringify(e)}`);
    // The revision is carried and never compared (ADR-0094:D60's citation form, PA-35's ruling).
    expect(e.edit).toEqual({ edit_id: "e1", cites: { id: CLAUSE, revision: "a revision the obligation list does not hold" }, builds: sentence, state: "default", body: { kind: EditBodyKind.Css, css: '[data-subject="control"]{height:20px}' } });
  });

  test("ADR-0094:D103: a script edit's body is the script, verbatim", () => {
    const script = "document.querySelector('[data-subject=\"control\"]').style.height = '20px';";
    const e = loaded(jsonFile(file([without(edit("e1", { script }), "css")]))).edits[0];
    if (e === undefined || e.kind !== LoadedEditKind.Runnable) throw new Error(`expected runnable, got ${JSON.stringify(e)}`);
    expect(e.edit.body).toEqual({ kind: EditBodyKind.Script, script });
  });

  // Each malformed edit sits between two faithful ones: only it breaks, and its neighbors still load (the negative
  // control for a loader that rejects the file on the first bad edit).
  const MALFORMED: readonly [string, Raw, string][] = [
    ["a missing edit_id", without(edit("x"), "edit_id"), "edit_id"],
    ["a missing cites", without(edit("bad"), "cites"), "cites"],
    ["a missing builds", without(edit("bad"), "builds"), "builds"],
    ["a missing state", without(edit("bad"), "state"), "state"],
    ["an extra member", edit("bad", { note: "an extra member" }), "note"],
    ["both bodies", edit("bad", { script: "void 0;" }), "script"],
    ["no body", without(edit("bad"), "css"), "css"],
    ["an empty css body", edit("bad", { css: "" }), "css"],
    ["an empty script body", without(edit("bad", { script: "" }), "css"), "script"],
    ["an empty edit_id", edit(""), "edit_id"],
    ["an empty builds sentence", edit("bad", { builds: "" }), "builds"],
    ["a cites list instead of one citation", edit("bad", { cites: [{ id: CLAUSE, revision: "r1" }] }), "cites"],
    ["a citation with no revision", edit("bad", { cites: { id: CLAUSE } }), "cites"],
  ];
  for (const [what, bad, names] of MALFORMED) {
    test(`ADR-0094:D104: ${what} breaks only that edit, naming ${names}; the edits beside it stay runnable`, () => {
      const f = loaded(jsonFile(file([edit("before"), bad, edit("after")])));
      expect(f.edits).toHaveLength(3);
      expect(f.edits[0]?.kind).toBe(LoadedEditKind.Runnable);
      expect(f.edits[2]?.kind).toBe(LoadedEditKind.Runnable);
      expect(brokenError(f.edits[1])).toContain(names);
    });
  }

  test("ADR-0094:D104: an edit that is not an object breaks only itself", () => {
    const f = loaded(jsonFile(file([edit("before"), "an edit", edit("after")])));
    expect(kinds(f.edits)).toEqual(["before runnable", "? broken", "after runnable"]);
  });

  test("ADR-0094:D103 / ADR-0094:D104: an edit_id used twice breaks BOTH edits, naming the id; a third edit still loads", () => {
    const f = loaded(jsonFile(file([edit("twin"), edit("solo"), edit("twin", { css: '[data-subject="control"]{height:10px}' })])));
    expect(kinds(f.edits)).toEqual(["twin broken", "solo runnable", "twin broken"]);
    expect(brokenError(f.edits[0])).toContain("twin");
    expect(brokenError(f.edits[2])).toContain("twin");
  });

  // SIS-1820 review finding i-18o0 (TR-16f0d23a44f645979e5b7ee32d6c3d2f): the duplicate count must see an edit that
  // is malformed for another reason, or a valid edit beside a malformed twin runs as though its id were its own.
  test("ADR-0094:D104: an edit_id used twice breaks BOTH edits even when the second is malformed (missing builds); the valid twin names the id, and a third edit still loads", () => {
    const f = loaded(jsonFile(file([edit("twin-a"), without(edit("twin-a"), "builds"), edit("solo-c")])));
    expect(kinds(f.edits)).toEqual(["twin-a broken", "twin-a broken", "solo-c runnable"]);
    expect(brokenError(f.edits[0])).toContain("twin-a");
    expect(brokenError(f.edits[1])).toMatch(/\S/);
  });
});

describe("edits-load — what an edit may name: a declared state and a clause some rule cites (ADR-0094:D104)", () => {
  test("ADR-0094:D104: a state the binding does not declare breaks the edit, naming the state", () => {
    const f = loaded(jsonFile(file([edit("ok"), edit("ghost", { state: "ghost" })])));
    expect(kinds(f.edits)).toEqual(["ok runnable", "ghost broken"]);
    expect(brokenError(f.edits[1])).toContain("ghost");
  });

  test("ADR-0094:D104: an edit on the binding's other declared state (`advanced`) is runnable", () => {
    expect(kinds(loaded(jsonFile(file([edit("adv", { state: "advanced" })]))).edits)).toEqual(["adv runnable"]);
  });

  test("ADR-0094:D104: a clause the obligation list does not hold breaks the edit, naming the clause", () => {
    const f = loaded(jsonFile(file([edit("unknown", { cites: { id: "DSB-9200:C404", revision: "r1" } }), edit("ok")])));
    expect(kinds(f.edits)).toEqual(["unknown broken", "ok runnable"]);
    expect(brokenError(f.edits[0])).toContain("DSB-9200:C404");
  });

  test("ADR-0094:D104: a clause the obligation list holds but no rule of the contract cites breaks the edit, naming the clause", () => {
    const f = loaded(jsonFile(file([edit("orphan", { cites: { id: ORPHAN, revision: "r1" } }), edit("ok")])), context(withOrphan()));
    expect(kinds(f.edits)).toEqual(["orphan broken", "ok runnable"]);
    expect(brokenError(f.edits[0])).toContain(ORPHAN);
  });

  test("ADR-0094:D104: every clause the contract's rules cite is accepted (the faithful side of the two clause refusals)", () => {
    const cited = [...new Set(program.claims.map((claim) => claim.source_obligation_id))];
    expect(cited.length).toBeGreaterThan(1);
    const f = loaded(jsonFile(file(cited.map((id, i) => edit(`e${i}`, { cites: { id, revision: "r1" } })))));
    expect(f.edits.every((e) => e.kind === LoadedEditKind.Runnable)).toBe(true);
  });
});

test("a selected DVL defect file names its contract, cannot import scripts, and preserves per-edit errors", () => {
  const path = join(dir, "defects.dvl");
  const head = "@dvl 2;\n@defects for " + program.id + ";\n";
  const source = head + `@defect small for C5@r1 in default {
  builds: "Shorter button";
  control { height: 20px; }
}
@defect broken for C5@r1 in default {
  builds: "Missing subject";
  missing { remove: true; }
}
@defect fallback for C5@r1 in default {
  builds: "Dynamic edit";
  script: """// Preserve this comment.
const node = document.querySelector("button");""";
}`;
  writeFileSync(path, source);
  const result = loaded(path);
  expect(result.sha256).toBe(createHash("sha256").update(source).digest("hex"));
  expect(kinds(result.edits)).toEqual(["small runnable", "broken broken", "fallback runnable"]);
  expect(brokenError(result.edits[1])).toMatch(/line 9:.*missing/);
  expect(result.edits[0]).toMatchObject({ edit: { cites: { id: CLAUSE, revision: "r1" } } });
  for (const invalid of [head, head + '@import "./unsafe.dvl";', source.replace(head, "@dvl 2;\n@defects for wrong;\n"), source + "\n@state extra {}"]) {
    writeFileSync(path, invalid);
    expect(loadEdits(path, context()).ok).toBe(false);
  }
});
