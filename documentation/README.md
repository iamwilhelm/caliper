# Writing design contracts — reference

[Capture the approved requirements](obligations.md) from a request, a local brief or a confirmed behavior. Write the assertions in [DVL](dvl.md) and lint them before the page exists. Bind the subjects to the page for browser verification. Only shared design tokens need a separate profile.

| file you write | doc | one-line job |
|---|---|---|
| `requirements.json` | [obligations.md](obligations.md) | **what must be proven** — one entry per approved promise, with the kinds of evidence it needs |
| `<project>/design-contracts/profile/*.json` | [profile.md](profile.md) | **the approved values** — design-system roles with provenance, transcribed once |
| `<project>/design-contracts/<case>/contract.dvl` | [dvl.md](dvl.md) | Assertions, state groups, styles and [operator details](contract.md) |
| `@bind`, `@scene` and `@action` in DVL | [binding.md](binding.md) | **where things are on this page** — locators, states, actions; never a judgment |
| — | [running.md](running.md) | the CLI, the outputs, exit codes, and how to read a row |

`LLM.txt` in this directory is the same material written for an agent: terse, imperative, with
the checks an author runs before calling a contract done.

## The mental model in thirty seconds

The approved requirements define the promises. Each promise gets a stable id (`DSB-9201:C-legacy-3`) and a list of the
**kinds** of evidence that can prove it: `measure` (geometry and computed style, decided by the
engine), `browser` (presence, behavior and transitions), `rendered` (a human or the design-review skill looks at the screen), `perceptual` (a
blinded reviewer answers a reader question). The engine reports results for each required combination of promise, evidence kind, state and layout. Reconciliation exposes missing obligations. A kind without evidence remains unverified.

To decide a `measure` kind the engine needs three things kept deliberately apart:

- the **contract** says *what would have to be true* — "the `dot-shop` subject's computed type
  equals the `overline` role", "the `gutter-band` subject's height is exactly 48 css-px";
- the **profile** says *what `overline` is* — `14 / 600 / uppercase / +0.06em`, with the design
  system section and content hash it was transcribed from;
- the **binding** says *where `dot-shop` is on this page* — `button:text-is("Shop")` — and how to
  reach and confirm the page state the rule applies in.

A rule never contains a locator. A binding never contains an expected value. A profile value is
never copied from the implementation's CSS. Those three separations are what make a contract
survive a refactor, a design-system change, and a second consumer.

## Authoring order

1. Run `capture` with the approved promises → `obligations.md`.
2. For named roles, check the profile and transcribe missing values → `profile.md`.
3. Write laws first, each citing the clauses it serves, and trim by claims → `dvl.md`.
4. Bind each subject, declare states and the actions that reach them → `binding.md`.
5. Run against a fixture or the live app; read `design-verify.json`; iterate until every unverified row
   is one you intended → `running.md`.

The engine is project-agnostic: its frozen regression inputs live in
`calibration/`. Contracts, profiles, obligation lists and login harnesses
for a live surface live with the project that owns them and are passed to the CLI by path.
