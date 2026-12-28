import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const skill = ".agents/skills/caliper/SKILL.md";

test("install the private tarball in an unrelated project and verify both example layouts", () => {
  const dir = mkdtempSync("/tmp/caliper-beta-");
  try {
    const run = (cwd: string, args: string[], code = 0) => {
      const result = Bun.spawnSync([process.execPath, ...args], { cwd, env: { ...process.env, NODE_PATH: "" } });
      const output = result.stdout.toString() + result.stderr.toString();
      expect(result.exitCode, output).toBe(code);
      return output;
    };
    run(root, ["run", "pack:beta", "--destination", dir, "--quiet"]);
    writeFileSync(join(dir, "package.json"), '{"private":true}');
    const archives = readdirSync(dir).filter(name => name.endsWith(".tgz"));
    expect(archives).toHaveLength(1);
    run(dir, ["add", "--dev", "./" + archives[0]]);
    run(dir, ["-e", 'await import("caliper/workflow/conformance")']);
    const pkg = join(dir, "node_modules/caliper");
    expect(existsSync(join(pkg, "src/cli/onboarding.test.ts"))).toBe(false);
    expect(readFileSync(join(pkg, "documentation/LLM.txt"), "utf8")).toContain("bun run caliper");
    const cli = (args: string[], code = 0) => run(dir, ["run", "caliper", ...args], code);
    cli(["setup", "--typo"], 5);
    cli(["setup"]);
    cli(["init", "--typo"], 5);
    expect(existsSync(join(dir, skill))).toBe(false);
    cli(["init"]);
    cli(["init"]);
    const guide = readFileSync(join(dir, skill), "utf8");
    expect(guide).toContain("name: caliper");
    const commands = guide.split("\n").filter(line => line.startsWith("bun run caliper run "));
    expect(commands).toHaveLength(2);
    const [broken, fixed] = commands.map(line => line.split(" ").slice(3));
    expect(cli(broken!, 1)).toContain("outside the range: 50");
    expect(cli(fixed!)).toContain("all 1 row(s) pass");
    writeFileSync(join(dir, skill), "my instructions");
    cli(["init"], 2);
    expect(readFileSync(join(dir, skill), "utf8")).toBe("my instructions");
    rmSync(join(dir, skill));
    symlinkSync(join(dir, "package.json"), join(dir, skill));
    cli(["init"], 2);
    rmSync(join(dir, ".agents"), { recursive: true });
    mkdirSync(join(dir, "other"));
    symlinkSync("other", join(dir, ".agents"));
    cli(["init"], 2);
    expect(existsSync(join(dir, "other/skills"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 90000);
