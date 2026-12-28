import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { launchVerifierBrowser, closeVerifierBrowser } from "./browser-launch";

// Resolve beside Caliper even if the host app has a different Playwright on PATH.
export async function setup(): Promise<string> {
  const cli = join(dirname(require.resolve("playwright/package.json")), "cli.js");
  const install = Bun.spawn([process.execPath, cli, "install", "chromium", "--only-shell"], {
    stdout: "inherit", stderr: "inherit",
  });
  if (await install.exited !== 0) throw Error("Playwright could not install Chromium. Check the download log above.");
  const browser = await launchVerifierBrowser();
  try {
    return `Chromium ${browser.version()} ready. Run bun run caliper init in your project.\n`;
  } finally {
    await closeVerifierBrowser(browser);
  }
}

const templates = [
  ["skills/caliper/SKILL.md", ".agents/skills/caliper/SKILL.md"],
  ["example/contract.dvl", "caliper/example/contract.dvl"],
  ["example/requirements.json", "caliper/example/requirements.json"],
] as const;

export function init(cwd: string): string {
  // Check all destinations before writing any. Never follow a project symlink
  // or silently replace instructions or expectations the owner has edited.
  const pending = [];
  for (const [source, target] of templates) {
    const contents = readFileSync(join(import.meta.dir, "../..", source));
    let parent = cwd;
    for (const name of target.split("/").slice(0, -1)) {
      parent = join(parent, name);
      const entry = lstatSync(parent, { throwIfNoEntry: false });
      if (entry && !entry.isDirectory()) throw Error(`Expected a directory at ${parent}. Refusing to follow links.`);
    }
    const file = join(cwd, target);
    const existing = lstatSync(file, { throwIfNoEntry: false });
    if (!existing) pending.push({ file, contents });
    else if (!existing.isFile() || !readFileSync(file).equals(contents)) {
      throw Error(`Keeping existing ${target}. Compare with node_modules/caliper/${source} and move the conflict before retrying.`);
    }
  }
  for (const { file, contents } of pending) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents, { flag: "wx" });
  }
  return `Caliper ready. Ask your agent to read .agents/skills/caliper/SKILL.md.
Try the passing example:
bun run caliper run --contract caliper/example/contract.dvl --obligations caliper/example/requirements.json --fixture style-measurements-faithful
`;
}
