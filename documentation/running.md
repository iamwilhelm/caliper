# Running a contract and reading the result

Use [the DVL guide](dvl.md) for browser-free validation, focused previews and edit worker limits.
Pass DVL source to `--contract`. JSON reports and compiled plans cannot be used as input.

## The command

From the Caliper source directory:

```
bun src/cli/main.ts run \
  --contract calibration/inputs/controls.dvl \
  --profile calibration/profile/frozen-profile-v1.json \
  --obligations calibration/inputs/obligations.json \
  --fixture faithful --viewport 375x812 --state default \
  --out .context/controls-mobile --timeout-ms 8000
```

A [DVL matrix](dvl.md#choose-the-execution-matrix) supplies the entry states and viewports
for `run` and `repeat`. Without a matrix supply both flags. With a matrix, override
either dimension explicitly for a focused run. Always supply `--edits` to execute trusted defects directly.

| flag | meaning |
|---|---|
| `--contract` `--obligations` | Required inputs. Supply `--profile` unless the entry uses `profile: literals 1;`. See [capture](obligations.md). The CLI decodes and validates them before opening a browser. |
| `--url <http…>` **or** `--fixture <id>` **or** `--fixture @binding` | `--url` points to a live page. `--fixture <id>` serves the same generated document for every state. `--fixture @binding` serves the generated document named by each state's single `navigate` step. Missing, ambiguous or unknown fixture selections stop the run before the browser opens. |
| `--harness <module path>` | a project-owned module exporting `harness_id` + `apply(page, baseUrl, timeoutMs)`; loaded, shape-checked, and run before the state's own setup. Its `harness_id` must match the binding state's harness step. Needed for `--url` against an authenticated app. |
| `--viewport WxH[,WxH…]` | every viewport to capture each state at. The row's viewport is the **confirmed** one. Several widths of one class are each judged: the row's `observed` is then keyed by `WxH`, a requested width with no capture leaves the row `unverified`, and each capture's screenshot carries its size (`screenshot-<state>-<class>-<WxH>.png`). A contract that lists `widths` or `text_sizes` captures more than this: see *Derived captures* below. A reviewer row (`rendered`, `perceptual`) is keyed on its class's first capture, and its packet carries every other capture of its state at that class too. |
| `--state <id>` | the binding state to snapshot. If the page is detected in another declared state and an action reaches the requested one, the action is performed and captured; if the requested state's confirmation never holds, its rows are `state-unreachable`. |
| `--out <dir>` | Destination for the current summary and screenshots. Use distinct directories to retain older runs. |
| `--page-load-budget-ms N` | Limit each navigation, including initial acknowledgement when required. Defaults to 500 ms. |
| `--edits <file>` or `--edits @inline` | Select a standalone DVL or JSON file, or @inline. Apply deliberate defects to fresh pages and check which assertions catch each one. Omit for clean pages only. Embedded defects require `@inline`. Review the source first because it can execute scripts in the page. |
| `--approved-reference <path>` | for `perceptual` obligations: the approved artifact the blinded packet cites. Must be a readable file (hashed); otherwise no packet is built and the row stays unverified. |

`repeat --times 3 …` (same flags) runs three times into `<out>/run-1..3` and writes
`<out>/repeat.json` comparing the *semantic* rows (run ids, instance ids, paths and costs are
excluded). It also compares the load matrix and acknowledgement policy, confirmed captures
and screenshot hashes, and deliberate defect results including failed claims. The `timings`
array records each run’s load count, explicit acknowledgements, peak and overruns. A single
overrun still returns exit 6 even if later runs meet every budget.

Each entry in `page_load_timings` has a navigation-relative `wall_ms`. The optional
`phases_ms` values are milestones on that same clock, so do not add them together.
`document`, `interactive`, `load_event` and `requested` identify response completion,
DOM interactivity, browser load and the request for an application acknowledgement.
A development fixture may call `performance.mark("dvl:mounted")` or use other short
`dvl:` names with lowercase letters and underscores. The first 16 such marks are
diagnostics only. They cannot satisfy readiness, move the budget deadline or change
the evidence compared across repeats.

Keep project checks in your own repository. The examples under `calibration/` belong to Caliper and run against bundled fixtures.

## Derived captures: what a run captures

The engine decides each state's captures from what the rules judged in it need. A state is captured at the requested viewports at text size 16, plus the union of what every
rule instance judged there needs:

- a `by-width` instance adds every width the contract lists in its range, each at its layout's
  default height (812 mobile, 720 desktop);
- a `by-layout` or `independent` instance adds the default width of each layout in its range,
  375x812 and 1280x720;
- a `by-size` instance adds each of its widths at every text size the contract lists.

A declared transition is planned the same way over its `from` state. A contract with no `widths`
and no `text_sizes` captures exactly the requested states at the requested viewports at 16, as
every run did before the lists.

**`--viewport` under a list.** The requested viewports are always captured, and the derived
captures are added to them, never intersected with them: if you request
`375x812,1280x720`, a `by-width` row still gets every listed width. A requested width keeps its
meaning for `by-layout` and `by-width` rows: one with no capture leaves the row `unverified`.

**Text sizes.** A text size is the browser's default font size, set through DevTools
(`Page.setFontSizes`) without a reload, so `rem`, `em` and `em` media queries all follow it, as they
follow a reader's setting. Each state is reached at 16 at the widest requested viewport, then
captured at 16 (widest first), then at each other size in ascending order. The size returns to 16
before the next state and before each transition's reset, because a size holds across reloads. A
hover state is re-arrived after every viewport or size change. The collector confirms the size by
reading the page with an `em` media-query probe, and records it as the snapshot's
`environment.text_size_px`. A size the page does not hold is a collection failure
(`capability-unsupported`) for the captures at that size only, and no capture is recorded in its
place. A layout is the width's at every size: 767 is mobile at 20 as at 16.

**Names.** A capture is identified by its state, viewport and text size. Each capture record in the
summary carries `text_size_px` (absent on summaries from before the lists: read it as 16), and so
does each `collection_failures` entry. A screenshot keeps today's name for one width per class at 16
(`screenshot-<state>-<class>.png`). It gains `-<WxH>` when the state captures several widths of that
class, and `-text<n>` at a size other than 16 (`screenshot-default-desktop-text20.png`).

**Budgets.** Every derived capture is one capture: it is checked against the per-capture budget and
counts toward the run budget like any other. A listed contract costs more captures
only in the states whose rules ask for them.

## Exit codes

| code | meaning | what the caller does |
|---|---|---|
| `0` | at least one row, all rows pass, no stale citations and any edit check passes | proceed |
| `1` | a row failed or remains unverified, there are no rows, a citation is stale or an edit check fell short | read the rows and diagnostics |
| `2` | blocked: an input could not be read or validated; **zero rows**, every obligation listed in `reconciliation.missing` | fix the input; nothing about the page is known |
| `3` | producer unavailable: Chromium did not launch, the page could not be reached, the harness failed; **one `unverified: producer-unavailable` row per obligation × kind** | bring the stack up and rerun; the rows are the record that it did not run |
| `5` | invalid arguments | fix the command |
| `6` | page load, capture or run exceeded its budget | read the blocking diagnostic and profile the slow operation |

With `--edits`, a missed or broken edit or an uncovered claim makes the run exit `1` even when every
row passes, and an edits file that cannot be read makes it exit `2`. The budget's `6`
still wins, and a correct-page run that ends at `2` or `3` on its own keeps that code.

## What a run writes

Open `<out>/design-verify.json`. The summary contains input identities, the served
assets, captures with screenshot paths and hashes, rows, the outcome matrix,
diagnostics, reconciliation and costs. `page_load_timings` records the actual
loads. `edit_check` records the verdict of each deliberate defect when requested.

- `reconciliation.missing` non-empty → an obligation got no row. Always a defect in the inputs
  or the engine, never "nothing to check".
- `reconciliation.unlisted` lists any output rows outside the ledger. A rule citing
  an unlisted obligation adds a `contract-invalid:unlisted-obligation` diagnostic
  and creates no row for that citation. Other citations on the same rule still run.
  When the clause is listed but omits this verifier kind, the diagnostic is
  `contract-invalid:unrequested-verifier` and the run skips that check.
- `stale-citation` in `run_diagnostics` names the rule, its authored revision and
  the revision on the obligation list. The command exits 1 even when all measured
  rows pass. The row keeps the listed revision in `contract.source_revision`.
  Each measured rule with a different pin records it in `evidence.counts[].source_revision`.
- `run_diagnostics` → warnings that did not block: a state that could not be collected and why,
  an ambiguous state detection, a screenshot that could not be written, a packet that was not
  built.
- Key problems are `run_diagnostics` warnings, each naming the subject, the element's
  position and the key, reported once per run however many captures saw them:
  `key:missing-attribute`, `key:no-record`, `key:shared-by-elements`, `key:shared-by-records`, and
  `key:records-unavailable` (once per subject and fixture, when the run had no records for it, as a
  `--url` run never does). These key warnings do not change the exit code. A
  key problem's cost is on the rows of the rules that read the element's record, which are
  `unverified` for that element and so cannot pass.
- There is deliberately **no score, count of passes, or verdict field**. The rows are the result.

### A row

```json
{ "status": "pass",
  "contract": { "source_obligation_id": "DSB-9201:C-legacy-3", "source_revision": "…", "complete_meaning": "Indicator = labeled dots …" },
  "applicability": { "surface": "page-indicator", "state": "mobile-rest", "viewport": "mobile", "consumer": "storefront" },
  "artifact": { "build_sha": "37bd0ad2a19966f…", "artifact_revision": "content:afdfd901ba8025aa", "manifest_ref": "dev:bf669392c2d5…" },
  "fixture": { "fixture_id": "afdfd901ba8025aa", "content_hash": "…" },
  "verifier": { "kind": "measure", "rule_id": "dot-shop-overline-type", "operator": { "id": "computed-style", "version": "1" } },
  "evidence": { "run_id": "…", "snapshot_refs": ["ab6b7889d002…"], "expected": { "dot-shop-overline-type": { "font_size_px": 14, "font_weight": 600, "text_transform": "uppercase", "letter_spacing_em": 0.06 }, … }, "observed": { "dot-shop-overline-type": { … "letter_spacing_em": 0.06 }, … }, "unit": "css-px", "tolerance": 0, "artifact_paths": [".../screenshot-mobile-rest.png"] },
  "engine": { "instance_id": "…", "engine_version": "0.1.0", "collector_version": "1", "profile_version": "1", "evidence_state": "current" },
  "rationale": "Rule dot-shop-overline-type (computed-style@1) satisfied: observed {…} meets expected {…} on manifest dev:bf66…; the observation entails the obligation because the rule is the source promise transcribed with its approved role values.",
  "limitations": "Visibility established for display/visibility/hidden-attribute/zero-box, simple ancestor clipping, and sampled center-point occlusion; not established: …" }
```

**What each rule was judged over (`evidence.counts`).** A judged row carries one
entry per rule instance that reached the captures:

```json
"counts": [{ "rule_id": "w-law", "states": 1, "widths": 3, "text_sizes": 1, "elements": { "part": 1 } }]
```

`states`, `widths` and `text_sizes` count the distinct states, widths and sizes the rule actually
read. `elements` gives, per subject, the fewest elements it resolved across those captures, never
the sum: a capture where a set subject resolved 0 shows as 0 beside another that resolved 3. A count
from a capture that was never taken is not counted as zero; that row keeps the missing capture's
reason. Evidence keeps its single-observation shape when one capture was judged, and is keyed by
capture when several were: `WxH`, with `@<n>px` at a size other than 16, prefixed `<state>:` when
the rule was judged in more than one state.

**Failing rows grouped by rule (`failures_by_rule`).** The summary lists, for each
rule that failed at least one row, the rows it failed:

```json
"failures_by_rule": [{ "rule_id": "w-law", "rows": [{ "source_obligation_id": "W:C53", "verifier_kind": "measure", "state": "default", "viewport": "mobile" }, { "source_obligation_id": "W:C58", "verifier_kind": "measure", "state": "default", "viewport": "mobile" }] }]
```

One law that fails three clauses' rows appears once with its three rows; a row that two rules failed
is listed under both. It is a field of `design-verify.json`, never a second file, and it is absent
when no row failed. The CLI prints one line per failing rule (`rule w-law failed 2 rows: …`) before
its last line.

`status` is one of:

| status | field | meaning |
|---|---|---|
| `pass` | — | every rule for this obligation and kind was satisfied on a confirmed snapshot at the confirmed viewport; `expected` / `observed` are keyed by rule id when there are several. |
| `fail` | — | at least one rule was violated; `limitations` begins `Failing rule(s): …` and names any unjudged siblings. |
| `unverified` | `unverified_reason` | no verdict; the reason is one of the closed set below. |
| `not-applicable` | `not_applicable { authority, rationale }` | transported from the obligation list; never a pass. |

Reasons and what to do:

| `unverified_reason` | it means | do |
|---|---|---|
| `subject-missing` | a subject resolved to zero elements (or no rule covers this obligation and kind) | fix the binding's locator, or bind the missing subject, or write the missing rule |
| `subject-ambiguous` | more elements than the cardinality allows | narrow the locator or declare `at-least-one` / `exactly` |
| `state-unreachable` | the requested state's confirmation never held, or a declared action could not be performed | check the confirmation, the action target (occluded? renamed?), and that the page is really in that state |
| `readiness-timeout` | fonts never settled or the subjects' geometry never held still within the deadline | the artifact is unstable or a font never loads; not a lucky-frame situation to retry |
| `viewport-mismatch` | the confirmed viewport is not the rule's (or the obligation's) class | run at the right viewport; check the state's viewport step |
| `capability-unsupported` | the rule needs an observation the collector does not establish (`occlusion-proof`), the kind is temporal (`browser`), or the kind is routed (`rendered` / `perceptual`) | a human or another producer closes it; on an obligation marked `unsupported_by_engine` (a kind no rule covers), the test its `supporting_evidence` names closes it; do not lower `capability_required` to make it decidable |
| `unknown-operator` | the operator id/version is not registered | fix the rule |
| `contract-invalid` | a rule's expectation is malformed, a role could not resolve, duplicate rule ids, conflicting expectations without an exception, rule/obligation consumer mismatch, an invalid locator, an ambiguous inventory scope | fix the contract or binding; the message names the path |
| `conflicting-expectations` | two rules disagree and no exception admits them | fix one or add a scoped exception |
| `stale-artifact` | a freshness decision says the manifest is stale/invalidated | recapture |
| `producer-unavailable` | the run could not observe anything | bring the stack up |
| `reviewer-unavailable` | a perceptual packet was built and dispatched but no reviewer answered | request independent review |


## Outcome matrix

The report's `matrix.entries` groups each obligation by verifier kind and context
from the run of its own state (an entry with `[measure, browser]` is two lines; a passing `measure`
never hides an unverified `browser`; a routed `perceptual` line keeps its class), where the context
is consumer × surface × viewport × source revision, so another consumer's or revision's healthy pass
never replaces this matrix's placeholder. A fault row's control is found by
its `healthy_control_ref` id in the fault row's own consumer, surface and viewport class, whatever
revision the control's own claim carries: a control from another document pairs, while another
consumer's, surface's or viewport class's healthy row never stands in. A
control seen at two revisions there is present and is named in `inconsistent`. It also writes `healthy_not_passing` (the list a consumer must
find empty before crediting any fault row), `build_identities`, `fixture_hashes_by_class`, and
`inconsistent` (rows that disagree on build or authored fixture, any (id, kind) observed twice from
its own state, and any (id, kind) spanning two contexts — every row is kept, the key is named,
nothing silently wins). The matrix preserves the individual results.

The served-asset observer's settle is bounded by `--timeout-ms`: a response whose body never
finishes (headers sent, stream never closed) becomes a record with a null hash and a
`failure_text` saying the body did not complete — the run still emits its rows and exit code.

## How to review a run

Read `design-verify.json` from the last run against the current build. Inspect failed and missing rows. Fix the application, rebuild, then write fresh results to another directory. Keep unavailable evidence open. Review visual questions separately with the matching screenshots and approved reference.

## Page loads: the three kinds

Every page load a run makes is one of three kinds, counted apart in the summary's
`costs.page_loads` and summed across lanes:

- `state_matrix` — a load of a document the page does not hold, to reach a state;
- `transition_resets` — the reload before each transition, so the transition starts from a clean
  page;
- `step_resets` — the reload before a state on the document the page holds, when the page holds an
  earlier state's `data-change` or `scroll` steps. A step that failed still counts:
  it may have changed the page before it failed.

A run with no stepped state writes `step_resets: 0` and loads exactly as before. N stepped states
on one document cost N − 1 step resets, because the stepped states run after that document's
step-free states and the page is not reloaded after the last state. The printed
line shows `page loads <state_matrix>+<transition_resets>+<step_resets>=<total>`. A summary written
before `step_resets` existed has no such field: read it as 0.

A run given `--edits` counts the edit check's loads apart, under `edit_check.page_loads`: see below. They are never added to `costs.page_loads`.

## The edit check

A wrong build the brief names is checked as a **page edit**: a CSS rule or a short
script that turns the correct fixture page into that wrong build, in the verifier's browser. The contract must pass on the correct page, and each edit must make at least one rule
citing its clause fail.

Write [deliberate defects](dvl.md#deliberate-defects) in the case and use
`--edits @inline`, or keep a set next to the case and use `--edits defects.dvl`.
In this example the title color must use the accent (C4).

```dvl
@dvl 2;
@defects for toolbar;
@defect title-recolored for C4@r1 in default {
  builds: "The title uses the body color.";
  title { color: #1a1a1a; }
}
```

**External JSON edits.** `--edits <path>` can also name a JSON file
beside the contract.

```json
{ "schema_version": "1",
  "edits": [ { "edit_id": "title-recolored", "cites": { "id": "DSB-NNNN:C4", "revision": "r1" },
               "builds": "the title is the body color, not the accent",
               "state": "default", "css": "#title{color:#1a1a1a}" } ] }
```

Each edit has exactly one body, `css` or `script`. A file that cannot be read or enumerated makes the
check `invalid` (exit 2). Any other problem breaks only that edit: an unknown member, both bodies or
neither, a duplicate id (both edits), an unknown state, or a clause the obligations do not hold or no
rule cites. With no `--edits` the run is exactly as before.

**The run.** Each edit runs on its own fresh browser context, after the correct-page run has been
judged, so no edit ever touches the page whose verdict counts. The edit run
reaches the edit's state through the binding's steps, applies the edit every time that state is
reached (after its data-change and scroll steps, and after the to-state's confirmation of a
transition into it), and captures the state at the keys the correct-page run captured. A `script`
edit must be idempotent, because a hover re-arrival re-applies it on the same page. Before
the edit, the run fingerprints the page at every key, which resizes it through each key and back. Every
fingerprint waits for the readiness settle. After each before-fingerprint, the state is re-confirmed on
the page that fingerprint just settled, and a snapshot is collected only when the state does not hold. Before the edit is applied, the state is re-confirmed on a collected snapshot. So on a
page that rebuilds on resize, the edit lands on the state rather than on elements the rebuild replaces,
and each before/after pair is read at the same point of the page's rebuild. A `same-as`
rule's other state is captured without the edit. The edit run writes no row, screenshot or capture
record.

**Outcomes**:

- `caught` — a rule citing the edit's clause fails on the edited page and passed on the correct page.
  `unverified` is never a catch.
- `missed` — the edit changed the page and no such rule failed, including when no rule of the clause
  is judged in the edit's state.
- `broken` — the script threw, rejected or ran past the capture budget; the CSS lost a rule to the
  parser (a dropped selector, an empty rule, a rule with no valid declaration, an `@import`); the
  state was unreachable or was captured at no key; the page never settled; or the edit changed
  nothing. "Changed nothing" compares a whole-page fingerprint (tag, attributes, text, box, computed
  style) before and after the edit. Its named limits read as "changed nothing", so they fail closed:
  a canvas, an image's pixels, a closed shadow root, and a pseudo-element's content or style. One invalid declaration inside a rule that keeps another is dropped unseen.
- `not-run` — the correct-page run ended blocked or unavailable, so no edit ran.

**Coverage.** Every judged rule's claims are in the check: a line rule's claimed
claims, a closed outline's parts plus `nothing-else`, an accessibility outline's nodes, and one claim
for any other rule. A claim no caught edit fails is `uncovered`. A rule that never passes on the
correct page leaves its claims uncovered.

**The summary.** `edit_check` holds the file's path and sha256, the status, one entry per edit
(caught with its failing instances and their failed claims, missed with each judged instance on both
pages, broken with the error), the uncovered claims, the counts, the edit run's `wall_ms` and its
`page_loads`: `edit_loads` (one fresh load per loadable edit, plus a `same-as` other state on another
document), `transition_resets` and `step_resets`. The printed line is
`edit check <status>: N caught · N missed · N broken · N uncovered · loads … · N ms`. A design-contract
leaf reads `edit_check` from that run only, and is not ready while it has a missed edit, a broken
edit, an uncovered claim or an `invalid` check.

### Cost, and when the edit check runs

Measured 2026-11-27 on the engine's calibration pack (the inline page in
`src/cli/edit-check-cli.test.ts`), on an otherwise idle 18-core machine (load ≈ 0.15 per core), three
runs each, default workers:

| run | correct-page run | edit check | edits (loadable) | edit loads |
|---|---|---|---|---|
| main pack, no `--edits` | 4.96–5.12 s | — | — | — |
| main pack, `--edits` | 22.96–23.06 s in all | 17.93–18.05 s | 16 (14) | 14 + 2 transition resets + 1 step reset |
| red pack, `--edits` | 8.41–8.45 s in all | 5.02–5.10 s | 4 (4) | 4 |

That is about 1.3 s per loadable edit: one fresh load, the captures of its state, and its resets. A
contract with 34 edits on a ~23 s correct-page run projects to 23 + 34 × 1.3 ≈ 67 s,
under the 120 s run budget (`RUN_BUDGET_MS`).

**Decision: the edit check runs on every run given `--edits`.** It is never skipped because "the
contract and its edits did not change", for two reasons. Mechanical evidence is re-executed, never
credited from an earlier run, and the reviewer reads the edit check only from the run made
after its last code change. And what an edit catches depends on the product's
markup too: a markup change can turn an edit into a no-op or let the contract miss it, with neither
file changing. Revisit the budget if the projected duration exceeds it.

## Two operational gotchas

- Check the version served by your app before testing. An unexpected update banner can block a click and leave a state unreachable.
- `--state` must be a **declared** state id (`desktop`, not `desktop-rest`). An undeclared state
  yields `state-unreachable` rows rather than a usage error, because a binding that dropped a
  required state is exactly the case those rows exist for (pack case `missing-binding-state`).


## Checking evidence across reports

Run this from the app package with a complete run and its obligation list. The evidence check reads HEAD to verify freshness, so use a Git checkout with at least one commit.
The command reads the reports and images, writes a JSON index to stdout and leaves the original verdicts intact.

```sh
bun node_modules/caliper/workflow/review-packets.ts evidence \
  --run "$run/design-verify.json" --obligations "$list" \
  --session "$session" --approved-reference "$reference"
```

Use the same approved reference for a run that dispatches perceptual packets.
Omit the session and reference flags from `evidence` to see which visual questions still need review.
For a repair, give `--session` a comma-separated list of sealed session files covering all questions.
If `prepare --changed-only` reuses every answer, supply `--judged-by` at preparation to name the
independent reviewer. Include that sealed session for its complaint dispositions even when it has no new packets.
A visual answer must match the current question, fixture, rule or contract and binding,
and every image the packet would show. An `unverified` answer may be retried.
Two matching pass or fail verdicts are ambiguous.
The command checks the seal, the recorded independence of the two passes and the approved reference.
It cannot authenticate the reviewer. The latest sealed disposition of each complaint determines
whether it remains open. Tied timestamps for the same complaint are ambiguous.
When a complaint cites rows from earlier runs, supply their original `design-verify.json` files
as a comma-separated list in `--prior-run`. The verifier matches each citation against the
exact report hash recorded by that session. Only `--run` supplies current mechanical evidence.

The index separates mechanical passes, exclusions, open issues, routed placeholders and independent visual answers.
Each mechanical pass must link to screenshots in the report, including its required layout.
Exit 0 means the supplied evidence covers the checklist and meets the recorded budgets, including the 500 ms page limit.
Exit 1 means some evidence is open, failed or stale. Exit 2 rejects invalid inputs, including a partial report missing required rows. Exit 5 signals incorrect usage.
Check `defects` for deliberate defect coverage. A null value means no defect run was supplied.
This command evaluates the supplied run. Build freshness against the current checkout and release approval remain separate checks.

When one case measures a subject for another, import `verifyCaseEvidence` and `Delegation`
from `caliper/workflow/partitions`. The app supplies the case files and requested matrix,
current build and fixture manifests, and one route per delegated obligation and state.
Each route names the reference and owning cases, consumers and expected row count.
The verifier checks both full reports against their DVL, fixtures, screenshots, budgets and deliberate defects.
Each missing subject must have a unique passing owner with matching source, kind, surface, state and viewport.
The returned links cite both original runs and instances. Inspect `unsupported` for remaining work.
Declare reciprocal routes in the consumer and check its app-specific requirements there.
