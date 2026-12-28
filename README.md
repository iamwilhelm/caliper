# Caliper

Caliper lets coding agents verify the rendered UI in Chromium. Start with a brief, a request, or an existing behavior the owner wants to preserve. The agent records the approved intent separately from the test.

## From a source checkout

Install Bun and run these commands at the root of a Git clone. Evidence tests require a commit for freshness checks.

```sh
bun install
bun src/cli/main.ts setup
bun src/cli/main.ts --help
bun test --timeout 30000
```

To use Caliper in another project, run `bun run pack:beta --destination /tmp` here and follow the archive instructions below. The package version determines the filename.

## Private beta

Install Bun (tested with 1.4.5) and obtain the private tarball from the maintainer. From your project root, run

```sh
bun add --dev ./caliper-0.1.0.tgz
bun run caliper setup
bun run caliper init
```

Keep the archive available at the same relative path for future installs. Store it privately, outside public version control. To upgrade, add the new versioned archive and repeat setup and init. Use the updated lockfile for subsequent frozen installs.

Setup downloads the headless Chromium shell matched to Caliper’s Playwright and verifies it launches. On Linux, install any system libraries Playwright reports missing. Init adds a project skill and a small example. It skips identical files and stops on conflicts. Compare edited files with their package originals before moving them aside and retrying. It leaves existing project instructions alone.

Start a fresh agent session and ask it to use Caliper. If the agent does not discover project skills, give it this prompt.

> Read .agents/skills/caliper/SKILL.md and run both example checks. Show me the measurement that fails, then check the repaired fixture.

Use `bun run caliper` in your project wherever the source examples below use `bun src/cli/main.ts`. Package paths such as `documentation/` live under `node_modules/caliper/`.

**Maintainers** can run `bun run pack:beta --destination /tmp` from a clean Caliper package directory. Inspect the archive before sharing. It includes TypeScript source, bundled fixtures and guides. Never reuse a version for different contents. This command does not publish.

## Capture a request

```sh
bun src/cli/main.ts capture --request "Keep the total visible." --state checkout --viewport desktop --out requirements.json
```

Use the printed header in the DVL entry file. The agent writes assertions for the generated IDs and supplies the page bindings. Read [capture intent](documentation/obligations.md) for all three paths or [the agent guide](documentation/LLM.txt) for the workflow.

## Start with DVL

Use DVL 2 for assertions, bindings, setup and deliberate defects. Start with [semantic constraints](documentation/dvl.md#design-the-checks-before-the-page-exists).
Use `bun src/cli/main.ts lint --contract documentation/examples/provider/design.dvl`
before the application has selectors. Link the unchanged file with `@import "./design.dvl";` when
bindings and fixtures are ready.

Write [a compact contract](documentation/dvl.md) with explicit reusable styles and rendered
measurements. [Group expectations by subject](documentation/dvl.md#write-a-check-once)
to check related elements in the same state or row. Try the [control example](calibration/inputs/controls.dvl), validate it with
`check` and preview one rule with `inspect`. A [single DVL case](documentation/dvl.md#write-one-case)
can include selectors, state setup, actions and deliberate defects alongside its assertions.
Keep approved profile values and obligations in their own JSON files. Share declarations through [DVL imports](documentation/dvl.md#share-declarations).
External edit files still work. To execute embedded defects in trusted DVL, pass `--edits @inline`.

## From source to evidence

DVL compiles once to a typed instruction program. Each value has a single definition
(static single assignment, or SSA). Two limits on the same height share a rectangle read
and a height calculation. Each citation keeps its own source location, verdict and edit
attribution. Run `explain` to see the values, their users and the actual capture batches.

The collector measures the rendered page. The evaluator uses immutable observations.
Missing evidence leaves a row unverified with a reason. Geometry and computed style
alone cannot decide perception, meaning or accessibility. Rendered and perceptual
obligations remain available to a reviewer.

For a rendered question that compares mobile and desktop, put the state names in
`compare_across_layouts` on its `review_evidence_routes` entry. Keep the primary fixture
and its `binding_states`. Each reviewer gets the primary views first, then the comparison
views from both layouts, including states backed by other fixtures. Each image appears
once in the packet. A missing, unconfirmed or altered comparison leaves the question
unverified. Changing either layout invalidates the comparison for both reviewers.

## Package boundaries

| entry point | contents | may import |
|---|---|---|
| `.` (`src/index.ts`) | DVL compiler, schemas, profile resolution, the operators (`src/core/operators/registry.ts` lists the built-in ids), the rule-instance machine, evaluate/reconcile/run-result, ledger translation, packets | nothing with a browser, filesystem, network, clock, or model — pinned by `src/core/boundary.test.ts` |
| `./browser` (`src/browser/index.ts`) | `collectSnapshot`, `captureTransition`, readiness, environment, the capability envelope; takes a **caller-owned** Playwright `Page` | the core; Playwright as types |
| `bin caliper` (`src/cli/main.ts`) | `run` / `repeat`: launches an ephemeral headless Chromium per run, drives setup/harness/readiness/captures, evaluates, writes `design-verify.json` and screenshots | both |

Caliper pins Playwright in its own manifest. Run `bun run browser:install` to fetch Chromium on a fresh machine. The smoke test launches that browser. Consumers can enforce shared browser versions in their own integration suites.

## Authoring a contract for a new requirement

Field-by-field references for each file live in [`documentation/`](documentation/README.md)
(`obligations.md`, `profile.md`, `dvl.md`, `contract.md`, `binding.md`, `running.md`); `documentation/LLM.txt` is the
same material written for an agent. The steps below are the short version.

1. **Approved values.** Use `profile: literals 1;` for literal values. For shared tokens, a profile such as `calibration/profile/frozen-profile-v1.json` holds the
   design-system roles (typography, control sizes, colors, radius, spacing, breakpoint) with
   per-role provenance (`source.document_id` / `document_revision` / `section` / `content_hash`).
   Add a role only by transcribing an approved document; the schema has no "observed" provenance
   kind, so a value copied from `main.css` or from the implementation is unrepresentable (AC4).
   Changing an approved value is **one edit here** — every rule bound to the role re-evaluates
   (pack case `profile-v2-faithful`).
2. **Feature relationships** live in `contract.dvl`. Cite each promise by its clause ID,
   specify the states or action and declare what to measure. Reuse named styles and state
   groups explicitly. See [DVL](documentation/dvl.md) for examples.
3. **Locate subjects in DVL.** Map names to selectors in `@bind`, describe how to enter
   and confirm a state in `@scene` and name each observed interaction in `@action`.
   Set the inventory scope and readiness policy in `@binding`.
   A binding cannot carry an expected value, comparison, or callback: the schema rejects excess
   keys (`binding-validate.test.ts`). Prefer ARIA/structural locators; add a `data-design-subject`
   attribute to a component only when nothing stable identifies it (the pager's gutter band).
4. **What must be evidenced → the obligation list** (`obligations.json`, spec KTD5): every
   applicable `DSB-NNNN:Cn` with its kinds. The row set is `obligations × kinds`; an obligation
   missing here is a missing row (`reconciliation.missing`, F1). Items the vocabulary cannot decide
   carry `unsupported_by_engine` with the limitation text and supporting-evidence pointers.
5. **Run.** `bun src/cli/main.ts run --contract … --profile … --obligations … [--edits @inline]
   (--url … --harness <module path> | --fixture <id>) --viewport 375x812 --state <id> --out <dir>`
   and read `design-verify.json`. Review the [exit codes](documentation/running.md#exit-codes)
   and the budget before acting on a result. Use `repeat --times N` for a reproducibility check.

## Operator vocabulary (closed, versioned — R11/R12)

The table shows representative calibration cases. The [check reference](documentation/contract.md)
also covers visibility, pointer access, comparisons across states, lines of parts,
text outlines, matching region text and accessibility trees.

| operator@1 | decides | negative control (pack) | faithful control (pack) |
|---|---|---|---|
| `numeric-range` | a rendered measurement (`rect.width`, `rect.height`, `overflow_x_excess_px`, `resolved_count`) within explicit bounds | `small`, `transformed` (declared 44, rendered 22) | `larger` (48 ≥ 44), `faithful` |
| `computed-style` | normalized computed values (font-size and line-height px, numeric weight, transform, letter-spacing em, family, sRGB color, display, visibility) vs a role or allowed set | `oversized` | `faithful`, `class-rename` |
| `spatial-relation` | `align` (edge/center), `contains` (optionally per axis), `disjoint`, `order`, `span` in a named frame with explicit tolerance | `serialized`, `v1`, `v3`, `v4` | `v6-map-4x4`, `v6-map-3x6`, `v5-labeled-reorder`, `alt-markup-4x4` |
| `named-region-text` | the contract text in the NAMED subject under the required visibility capability | `wrong-answer`, `hidden-answer` | `faithful` |
| `stable-geometry` | declared rect fields stable across a confirmed transition | `shifting`, `sequence-shifting-lanes` | `stable`, `sequence-faithful` |
| `attribute-transition` | one named DOM attribute changes or remains byte-identical across a confirmed action | changed value for `unchanged`; unchanged value for `changed` | matching changed/unchanged transition controls |
| `presence-transition` | one named subject changes between exact before/after resolved counts across a confirmed action | focus subject already present or still absent | keyboard action changes `:focus-visible` from 0 to 1 |

Adding a family requires defined semantics plus a faithful control and an intended-reason
violating control in the pack before registration. There is no expression-language operator.


## Outcome matrix

A feature with normal / designed-failure / invalid-input outcomes is evaluated as an **outcome
matrix** in the same obligation list (`documentation/obligations.md` → "Outcome matrix entries"):
the binding declares fault triggers applied on the request layer and the served assets whose
delivery the session records; the classifier fails a healthy row `ambient` when the designed error
face appears with no recorded trigger, refuses a fault row without an applied trigger record
(`trigger-unrecorded`), and closes a healthy row only on the declared asset delivered with the
declared body hash (`closing-evidence-missing` otherwise; injected-result / fake-worker /
source-compile / build-completion / asset-url-assertion evidence is `supporting`, `can_close: false`).
The `worker-outcomes` fixture family (`fixtures/worker-outcomes.ts`) serves a real `/layout-worker.js`
and gives every guard a faithful and a violating control. The report includes the outcome matrix. New typed reasons: `trigger-unrecorded`, `contaminated-state`,
`closing-evidence-missing`. The served-asset record is a NETWORK witness (status + body sha256), not
a perceptual one; it says the bytes arrived and a Worker started, never that the figure is legible.

**Module-script dependencies.** An observed asset may declare
`boundary: "worker"` (the default when absent: the rule above, unchanged) or `"module-script"`, a
dependency loaded as code on the main thread. A module has no "Worker started" event, so a
module-script healthy row closes only on two independent halves, both recorded in the row's closing
evidence: (a) a served-asset record of a **script load** (`resource_type: "script"`, Playwright's
`request.resourceType()`) delivered 200 with the declared sha256 — a `fetch()` of the same bytes is not
a load (D13) — that the page **evaluated** (`module_evaluated: true`, from the page's JS coverage, which
the run starts before navigation only when the binding declares a module-script asset; a
`<link rel="modulepreload">` reads `script` but runs nothing, D21); (b) the entry's `faces.rendered` subject **drew**: every resolved element holds at least
one drawn mark (`drawn_marks`, below) and some rule of the obligation lists that subject, so "passes its
checks" never passes on zero checks (D10). Any missing part is `closing-evidence-missing`, naming every
missing part; a zero or absent mark count is never a `fail` (D11). `fixtures/module-script-outcomes.ts`
is the module family: a faithful page, an empty figure, a stub at another hash, a stub on its error
face, fetched bytes beside a canned figure, and a modulepreload-only page beside a canned figure
(D12, D14, D22).

## Capability envelope (`dv-envelope-7`)

Established: presence · layout box · css-visible (display/visibility/hidden/opacity via
`checkVisibility`) · visible-text (all of the above, unclipped, unoccluded at the rect center) ·
simple ancestor clipping · sampled center-point occlusion. **Not** established: comprehensive
occlusion proof; generated content and canvas/SVG text; complex clipping (clip-path, masks, nested
transforms); `color-mix()`/`oklch()`/`currentcolor` computed colors (reported, not normalized —
measure the pager dot at rest); device-only states (on-screen keyboard, touch arbitration). A rule
that needs more than the envelope is `unverified: capability-unsupported`.

Declared fact (collector `3`): `drawn_marks`, recorded on every observed
element — the SVG geometry and text elements (`path`, `rect`, `circle`, `ellipse`, `line`,
`polyline`, `polygon`, `text`, `tspan`, `textPath`) in its subtree, itself included, that are
css-visible with bounding-box extent on at least one axis, counted through open shadow roots. Marks
inside a `canvas`, an image, or a closed shadow root are **not** counted, so a zero there never
establishes an empty figure. The collector also records the raw SVG `fill`, `stroke`, `stroke-width`
and `stroke-dasharray`, and the custom properties the contract's rules name (below).

Declared facts (collector `4`), recorded on every observed element: the
raw `text-overflow`, `overflow-y`, `max-height`, `transform`, `rotate`, `scale`, `animation-name` and
`white-space`; the computed `user-select` and the value its `auto` resolves to; the vertical overflow
excess beside the horizontal one; the content and padding boxes (or why they are not one box); and the
contrast observation — the raw text color and the background colors of the backdrop walk up to the
first opaque layer, with whether the `elementsFromPoint` sample ran, or the reason no one solid color is
known behind the text. **Not** established: a backdrop painted by something that is not a layer of the
walk is seen only by the sample — only when the element's center is on screen, never under
`pointer-events: none`; both overflow excesses are whole pixels, so an excess under 1 px can read 0.

Declared fact (collector `5`): `scopes`, recorded only for the scope subjects the contract's
`for_each` rules name — per scope subject, the indexes (in document order) of the scope elements that contain an
observed element in the composed tree, itself included, crossing open shadow roots to their hosts and following a
slotted node to its assigned slot; never geometric containment. **Not** established: an element inside a closed shadow
root is never observed, so no scope element is recorded as containing it.

Declared facts (collector `6`). When requested, the computed
`mask-image` (the declared mask, never the pixels it paints), the mask geometry (`mask-size`, `mask-repeat`,
`mask-position`, `mask-origin`, `mask-clip`, `mask-composite`, `mask-mode`; any non-initial value refuses the edge-fade
keys), and `scrollLeft` as the browser reports it (negative in a right-to-left scroller), read with the overflow excess
before any capture resets the scroll. For each element of a subject a text form names: `document_order`, its position
in one pre-order walk of the composed tree, open shadow root content at its host's place. For each element of a subject
an accessibility outline names: `aria_snapshot`, the string Playwright's `ariaSnapshot()` returns, at most 65,536
UTF-16 code units, with `aria_snapshot_truncated` marking a longer one; nothing is recorded when the element count
changed between resolution and the snapshot, or the call failed. **Not** established: the accessibility snapshot omits
a false state (`[expanded=false]` and the like), so a false state cannot be told from no such state, and it sees only
the accessibility tree, so nothing `aria-hidden`, `display: none` or inert; the edge-fade keys read the declared mask,
not the painted one, and a mask whose geometry is not initial is refused, never measured.

Every snapshot waits for fonts, two animation frames, then three matching frames of the
subjects' geometry and painted styles with no running animations. A [fresh acknowledgement
from the fixture](documentation/binding.md#application-readiness) replaces the additional
350 ms wait. Use `app-ack-stable:v1` to require that signal, including during a late mount.
Without a handler, `fonts-raf2-stable:v1` keeps the 350 ms window.

## How browser work is scheduled

The compiler builds an in-memory program from DVL. The planner specializes reads
for each state, viewport and edit. The matrix driver executes actions in order.
An isolated entry can begin a separate browser context. Its dependent steps,
scrolls and transitions stay together. Captures and deliberate edits always
read fresh observations. Only the final report and requested evidence go to disk.

Application navigation begins one page at a time. Three fast first loads in
independent browser contexts can make room for another navigation. Reloads
never raise the limit. A slow load can reduce it even during a transition
reset or an edit. The [runtime guide](documentation/dvl.md#runtime-costs)
describes the limits and which work can overlap. All queue time counts toward
elapsed run time.

## Where the contracts live

This package is project-agnostic: it ships the engine, collector, CLI, generic fixture generators,
and a frozen calibration corpus in `calibration/`. The calibration contracts, bindings, profile,
and fixture-hash oracle are verifier-owned so its tests do not read a consumer package. A project
keeps its own design system, DSB contracts, obligation lists, and login harness next to its code
and passes them to the CLI by path.

A harness is a module you point `--harness <path>` at; it must export `harness_id` and
`apply(page, baseUrl, timeoutMs) → Promise<Result<{ path }, string>>` (see `documentation/binding.md`).

## Costs (this machine, Chromium 145, pack of 2026-09-12)

Browser waits have host-clock deadlines as well as page-side settling deadlines.
A collector deadline returns `unverified: producer-unavailable` with a
`collector-deadline` diagnostic. The collector does not own its page: its caller
must discard that page after this failure. The CLI aborts a stalled matrix and
closes its browser; it does not continue measuring on the affected page.
Tests create isolated contexts and use bounded setup/cleanup helpers. Context
shutdown failure closes the owned browser and fails the hook. Browser shutdown
has a bounded Chromium protocol fallback; inability to confirm shutdown is a
failure, never a successful cleanup. The verifier does not search for or kill
other sessions' browser processes.

A completed page load over **500 ms** fails the run with exit 6 and a blocking
`slow-page-load` diagnostic. Set `--page-load-budget-ms N` or
`DVL_PAGE_LOAD_BUDGET_MS=N` to change the limit. The [timing records](documentation/dvl.md#runtime-costs)
include edit loads. Load, capture and run budgets preserve the evidence. Operation
deadlines separately prevent indefinite waits.

Independent, navigation-only `--base-url` fixtures use a [bounded queue](documentation/dvl.md#runtime-costs)
by default. Each state keeps its widths on one page. Each action starts on a fresh page.
Ordered fixture runs and `--fixture` default to two viewport-class workers.
Explicit `--workers 2` keeps the requested state and action sequence in each class.
State screenshots use the unsplit matrix's widest layout for initial loads and arrival actions,
then resize to capture an established state. They do not prove per-viewport entry reachability.
Each transition resets, reaches its source state, and performs its action at its declared
capture viewport. Desktop setup cannot hide a mobile interaction that is unreachable.
Hover is re-established at the capture viewport after a resize, as in serial mode.
Jobs share one manifest request per fixture and one fallback DOM identity per fixture.
The whole matrix finishes and all contexts close before the next run starts.
`--workers 1` retains the serial baseline. Explicit `--url` runs default to one
worker; opting into two requires a page source that supports independent contexts.
A worker failure waits for active peer cleanup, then fails the complete run.
Fault-injected matrices retain one lane: their receipts currently identify
state/trigger, without a viewport key, so independent viewport witnesses cannot
safely share that evidence contract.

The calibration pilot (two states × two classes, including transition
checks; six alternating runs) reduced median elapsed time from 4.21 s to 2.79 s
(34%). Verdicts, observations, coverage and screenshot bytes matched on every
run. This measures the calibration fixture, not the product fixture matrix.
The timing figures below are historical measurements from a consumer pilot.

Fixture runs: ~1.0 s wall per case including the ephemeral Chromium launch (`collect` 125–380 ms,
`evaluate` 2–5 ms); the three readiness-fault cases dominate (5–25 s, waiting out their timeouts).
Pack of 40 cases: 75 s. No aggregate score is computed anywhere.

## Interaction timing

Timed bindings declare `scenario_readiness` (an application-owned ready/hydrated
signal and setup timeout) and an action `response`. Navigation's `load` event
does not establish handler readiness. An immediate response names rendered text
or a painted style; an async response names visible `pending` and `complete`
predicates plus `completion_timeout_ms`. All predicates refer to bound subjects.

The browser observer starts at the earliest matching trusted input event and
confirms the changed, visible predicate across two rendering opportunities.
Response must arrive within **150ms**; `ideal_met` records whether it arrived
within 100ms. Async completion has its own declared budget measured from that
same input. Host IPC, screenshot stabilization and transport grace cannot grant
extra response time. A hidden or already-satisfied predicate cannot pass.

Click pointer approach, hover parking and key focus happen before arming. The
declared response text/style and rendered visibility must then stay unchanged
for 350ms, within the same dispatch budget. Other authored animation remains
active, including response movement. This baseline isolates observed setup
feedback; faithful application declarations are still required.

`interaction_receipts` in the run summary retain the input generation, viewport,
browser timestamps and measured response. A native-disabled pointer attempt
produces suppression evidence over 150ms, with no fabricated response latency.
Legacy bindings remain collectable but provide no timing receipt. Library callers
can require timing with `captureTransition({ …, require_timing: true })` or use
`awaitScenarioReadiness` and `performMeasuredAction` from `caliper/browser`.

A failed timed action invalidates further timed input on that document until a
reload: delayed work from the failed action must not satisfy the next action.
Transport deadlines additionally require the caller to discard its owned page.
Screenshot stabilization uses the readiness policy described above. Fixture
presentation freezing is scoped to capture and removed before subsequent input.

## Verification

`bun test` (pure + real-browser; a Chromium launch failure is red, never a skip) · `bun run
typecheck` · `bun run lint` · `bun run lint:knip`. Consumer packs may add product-specific cases,
but their generic cases point at this package's frozen calibration corpus.

Browser collection failures carry a required `page_disposition` of `reuse` or `discard`. Owners must abort the lane and release their owned context for `discard`; diagnostic names do not determine lifetime. Fatal protocol deadlines skip further DOM cleanup, including capture-style removal, because context disposal owns that cleanup. Responsive semantic misses remain `reuse`, subject to the separate failed-action generation guard.

The Bun launcher retains its own exited child-process objects until the verifier process exits, preventing the Bun extra-stdio finalization defect described in [Playwright issue42692](https://github.com/microsoft/playwright/issues/42692). Retention applies only during an active owned browser launch; unrelated spawns pass through. This intentionally retains JavaScript handles, while bounded shutdown awaits actual native browser exit. If protocol shutdown or native exit fails, it terminates only the tracked owned child and confirms exit under another bounded wait. Confirmed native exit is authoritative when Bun's broken transport cache still claims connected; untracked browsers must confirm protocol disconnection.
