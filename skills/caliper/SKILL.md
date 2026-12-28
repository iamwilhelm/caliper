---
name: caliper
description: Verify rendered UI changes against approved design requirements in Chromium. Use for layout regressions, interactions, and checks that should survive future edits.
---

Run `bun run caliper --help` at the project root. Read `node_modules/caliper/documentation/LLM.txt` for the installed language and CLI. If Chromium is missing, run `bun run caliper setup` with permission to download the browser. Use only trusted contracts, harnesses and edit scripts.

## First run

The example measures whether content fits in a panel. Run both commands from the project root.

```sh
bun run caliper run --contract caliper/example/contract.dvl --obligations caliper/example/requirements.json --fixture style-measurements-violating --out .design-verify/broken
bun run caliper run --contract caliper/example/contract.dvl --obligations caliper/example/requirements.json --fixture style-measurements-faithful --out .design-verify/fixed
```

Expect exit 1 with 50 px of overflow, then exit 0. These fixtures test the installation. They give no evidence about the user's UI.

## Check a real change

1. Find existing requirements and DVL contracts. Reuse them. Identify the approved decision, affected states, interactions and widths. Ask only about unresolved choices that change acceptance.
2. For a new case, run `bun run caliper capture` with one approved source. Use `--request` for a request, `--brief` for a local brief or checklist, or `--preserve` with `--confirmed-by` only after the owner confirms the proposed behavior. Set the state, viewport and output path. Never infer intent from current rendering. Keep the generated requirements separate from tests.
3. Use the printed header, cite each promise, then bind selectors and actions to the real application. Consult `node_modules/caliper/documentation/dvl.md`. Run `check` before `run`. Use the app URL and verify the intended state was reached.
4. Demonstrate that the intended rule fails on a deliberate fault. Restore the app and rerun the same contract. Never weaken checks to pass. Report the measured difference, failing rule, report path and any missing evidence or visual judgment still needed.
