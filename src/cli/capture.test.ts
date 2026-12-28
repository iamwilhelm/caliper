import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "./main";

async function inProject(
  run: (dir: string, invoke: (...args: string[]) => Promise<{ code: number; out: string; error: string }>) => Promise<void>,
) {
  const cwd = mkdtempSync("/tmp/caliper-intent-");
  try {
    await run(cwd, async (...args) => {
      let out = "",
        error = "";
      const code = await main(args, {
        cwd,
        stdout: (s) => {
          out += s;
        },
        stderr: (s) => {
          error += s;
        },
      });
      return { code, out, error };
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("capture preserves the request independently and prints a usable pin, with no profile or brief", () =>
  inProject(async (dir, invoke) => {
    const file = join(dir, "requirements.json");
    const args = [
      "capture",
      "--request",
      "Keep the total visible.\nInclude the discount.",
      "--state",
      "checkout",
      "--viewport",
      "desktop",
      "--out",
      file,
    ];
    const result = await invoke(...args);
    expect(result.code, result.error).toBe(0);
    const list = JSON.parse(readFileSync(file, "utf8"));
    expect(list.obligations.map((o: { complete_meaning: string }) => o.complete_meaning)).toEqual([
      "Keep the total visible.",
      "Include the discount.",
    ]);
    const entry = join(dir, "case.dvl");
    writeFileSync(
      entry,
      result.out +
        `
@state checkout { where: desktop; @cite C1 { receipt { overflow-y: <= 0px; } } @cite C2 { discount { count: 1; } } }
@matrix { enter: checkout; viewports: 1280x720; }
@binding local { inventory: main; readiness: fonts-raf2-stable:v1 5000ms; }
@bind { receipt: main; discount: #discount; }
@scene checkout { navigate: checkout; confirm: discount count 1; }`,
    );
    const compile = ["compile", "--contract", entry, "--obligations", file];
    const valid = await invoke(...compile);
    expect(valid.code, valid.error).toBe(0);
    expect(JSON.parse(valid.out).claims.length).toBe(2);
    expect((await invoke(...args)).out).toEqual(result.out);
    const contract = readFileSync(entry, "utf8");
    writeFileSync(entry, contract.replace("profile: literals", "profile: custom"));
    expect((await invoke(...compile)).code).not.toBe(0);
    writeFileSync(entry, contract);
    const changed = args.map((a) => (a.startsWith("Keep") ? "Remove the discount." : a));
    expect((await invoke(...changed)).code).not.toBe(0);
    const other = join(dir, "changed.json");
    expect((await invoke(...changed.slice(0, -1), other)).code).toBe(0);
    expect((await invoke(...compile.slice(0, -1), other)).code).not.toBe(0);
    const edited = structuredClone(list);
    edited.obligations[0].complete_meaning = "Hide the total.";
    writeFileSync(file, JSON.stringify(edited));
    expect((await invoke(...compile)).code).not.toBe(0);
    list.obligations.pop();
    writeFileSync(file, JSON.stringify(list));
    expect((await invoke(...compile)).code).not.toBe(0);
  }));

test("preservation needs explicit confirmation, and capture refuses ambiguity", () =>
  inProject(async (dir, invoke) => {
    const base = ["capture", "--out", "list.json"];
    const preserve = ["--preserve", "Keep Cancel at its current position."];
    for (const args of [
      [],
      preserve,
      ["--request", " "],
      ["--request", "a", "--request", "b"],
      ["--request", "a", ...preserve],
      ["--request", "a", "--verify", "bogus"],
      [...preserve, "--confirmed-by", " "],
    ])
      expect((await invoke(...base, ...args)).code).not.toBe(0);
    const result = await invoke(
      ...base,
      ...preserve,
      "--confirmed-by",
      "Design owner, ticket 26",
      "--verify",
      "browser,rendered",
    );
    expect(result.code, result.error).toBe(0);
    const list = JSON.parse(readFileSync(join(dir, "list.json"), "utf8"));
    expect(list.obligations[0].applicability.state).toBe("default");
    expect(list.obligations[0].metadata_origin).toContain("Design owner, ticket 26");
    expect(list.obligations[0].verifier_kinds).toEqual(["browser", "rendered"]);
  }));

test("local brief accepts a short checklist or fully routed clauses without a remote service", () =>
  inProject(async (dir, invoke) => {
    const path = join(dir, "brief.md");
    const args = ["capture", "--brief", path, "--out"];
    writeFileSync(path, "# Checkout\n- Show total.\n- Keep discounts visible.");
    expect((await invoke(...args, "a.json")).code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "a.json"), "utf8")).obligations).toHaveLength(2);
    writeFileSync(path, "# Checkout\n- Keep total.\nIgnored prose");
    expect((await invoke(...args, "b.json")).code).not.toBe(0);
    const brief =
      "---\nRevision: 4\n---\n# CHECKOUT: Summary\n### Contract (must match)\n- **C7** `[introduced:r1][surface:receipt][state:checkout][where:all][verify:measure]` Show total.\n  - Reading:\n    - The total fits.\n  - Wrong builds:\n    - total: The row clips.";
    writeFileSync(path, brief);
    const sha = createHash("sha256").update(brief).digest("hex");
    const formal = await invoke(...args, "formal.json", "--sha256", sha);
    expect(formal.code, formal.error).toBe(0);
    expect(formal.out).toContain("source: CHECKOUT r4;");
    expect(JSON.parse(readFileSync(join(dir, "formal.json"), "utf8")).obligations[0].wrong_builds).toHaveLength(1);
    expect((await invoke(...args, "bad.json", "--sha256", "a".repeat(64))).code).not.toBe(0);
  }));

test("checklists reject indented subpoints instead of silently promoting them", () =>
  inProject(async (dir, invoke) => {
    const file = join(dir, "checklist.md");
    writeFileSync(file, "- Show discounts.\n  - sample value");
    const result = await invoke("capture", "--brief", file, "--out", "requirements.json");
    expect(result.code).not.toBe(0);
    expect(result.error).toContain("top-level");
  }));
