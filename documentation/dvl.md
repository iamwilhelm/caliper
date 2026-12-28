# Writing a design contract in DVL 2

Start with the [authoring quick reference](authoring.md). For a linked case, `check` returns declared multiplicity, record keys, states and actions under `fixture_inventory`. `inspect` returns `observed_inventory` for the captured subjects. Set `DVL_INVENTORY=1` on a full run for the same counts on standard state captures. A projected-out subject is unknown. When element payloads were collected, `keyed` counts elements carrying a key. For a declared record key, `records` maps elements in DOM order to one-based fixture table positions, `missing` or `ambiguous`. Neither the record keys nor their contents are printed. Expanded setup steps include line numbers and guards so that repeated actions can be traced.

Before drafting, run `vocabulary --contract fixture.dvl --subjects title,row,save` to find declared names, missing bindings and action destinations without launching a browser. Imports must resolve. An empty designer module can contain just `@dvl 2;` for this step. A vocabulary result never verifies the design.

For one drafting pass, add `--brief scope.md --obligations obligations.json`. This includes the requested evidence kinds per clause. An automatic authoring check blocks an assertion assigned to an unrequested kind on a listed clause, even when a sibling passes. This prints a scoped brief, declared subjects, selector and attribute names, action destinations and the quick reference to stdout. The verifier sends nothing to a provider. Supply a trusted brief with the exact scope, dimensions and any important exclusions. Derive expected counts and values only from the approved source and fixture declarations. Observations from a build are diagnostic only. Keep them out of the drafting packet. An agent can return one fragment with `@bind` followed by `@cite` blocks. Put the bindings in the fixture entry and the citations in its designer module. Keep existing rules. The entry owns its own header. A separate module containing only `@cite` blocks needs no header. Use the [authoring host](#verify-a-final-submission) to run the complete linked case with automatic probes and independent defects before accepting the result.

For an unfamiliar structure, set `DVL_TREE` to one bound name on a single-capture `inspect` to diagnose a failure. Full runs ignore this option. A failed tree read or a multi-capture plan sets `tree_unavailable`. The preview reports the time separately in `tree_ms`. Only the extra diagnostic time is outside the preview budget. Each tree contains a state, viewport, match count and a bounded list of tags, parent indexes and simple design hooks. The tree is advisory and captured after the clean snapshot. It omits text, URLs, CSS and field values. SVG internals and shadow roots are outside the walk. A truncated tree cannot prove absence.

A `.dvl` file describes what must hold on the rendered page. It can also bind names to
selectors, states and actions, and include examples of deliberately broken pages. Two
independent inputs remain outside the case. The profile owns approved values. The
obligation list owns the promises and which kinds of evidence each needs.

## First pass from intent to verified case

[Capture the independent commitments](obligations.md) from a brief, a ticket or conversation, or confirmed behavior of an existing UI. Use the generated DVL header. When this guide refers to the brief, use the approved commitments from that source.

Read this section before drafting either file. Start with each promise in the brief.
Pick the state, subject and observation that could disprove it. Keep fixture names,
selectors and defect implementations out of the designer's file.

1. **Designer.** Group declarations under one `@cite`. Most checks need no
   `@rule` name. Use the declaration directly under the subject. Save
   `@rule ID` for one assertion that needs a stable external name. Use
   `@browser` for browser evidence and `@measure` for a measurement when
   both are required. A layout limited to phones belongs inside `@mobile`.
   Share anonymous checks with `@state a, b { ... }`. Linking separates states
   that use different fixture documents. A pinned rule needs one document.
   Lint the whole module once it contains rules.
2. **Implementer.** Read the fixture and run `scaffold`. Reuse its existing
   selectors. The generated hooks are placeholders. For an unlabelled icon,
   inspect the markup and scope a stable selector to the containing control,
   for example `save-icon: @hook(save) svg;`. A binding says which nodes to read. The rule says how many must
   match. For repeated items use `every` in both, even if a tiny fixture has just
   one. For zero matches use `count: 0;` on a subject bound to the forbidden
   elements. For a before/after check, use `@from STATE after ACTION`.
   The action already names the destination. Distinguish controls that exist
   before an action from those only added after it. A rule shared across
   states requires its subjects to match in **each** of them.
3. **Before writing defects**, run `check` without an edits file. Read
   `missing_routes`, `defect_targets`, `failure_examples` and `boundary_probes`.
   Get the unchanged page passing. A failing clean row needs investigation even
   when every injected defect gets caught. To isolate one rule use `focus`
   without edits. For one viewport and state use `inspect`.
   For a quick sensitivity check, add `--mechanical auto` to `run`, or set
   `DVL_MECHANICAL=auto` on a wrapper that launches it. No defect file is
   needed. The verifier changes the page in memory and checks each targeted
   claim on fresh captures. For example, a 44px minimum height can generate a
   36px button. Read `mechanical_check.incomplete` for targets that didn't
   fail and `manual` for unsupported requirements. An empty run, an ineffective
   change or missing evidence for a generated target fails this check.
   When a clean rule fails or lacks evidence, the automatic check reports
   `not-run` and lists outstanding targets. Correct the issue and rerun.
   Independent examples still run. A green result only shows sensitivity. An incorrect 24px minimum could
   pass its own generated test. Keep the approved examples and deliberate
   defects below, even when the automatic check passes.
4. **Deliberate defects.** Run `draft` once on the linked contract. It prints
   one primary slot per approved wrong-build sentence in a cited clause.
   Read the sentence in `failure_examples`. Keep only slots this case judges,
   and name the other verifier for each excluded sentence. Choose the state.
   Replace `change: choose;` with the specific fault the sentence describes.
   Commented changes are alternatives derived from the rules. Check each
   number against the brief. An already-weak assertion can suggest a fault
   that misses the intended boundary.
   For movement, keep a separate probe per promised subject and axis. Replace
   `APPROVED` with the tolerance from the brief including units, such as
   `0.5px`. Replace `builds: choose;` with the matching example reference.
   For older briefs without structured examples the draft gives candidates
   only. Retain one primary per applicable sentence and quote it verbatim.
   Never invent a sentence to cover a claim. Route gaps to the brief owner.
   Read `probe_claims` in the check output. Each key is a rule ID for
   `focus`. Each entry lists the source line, states and possible claims.
   Two rules on the same line may need separate probes in different states.
   A multi-part outline can need changes to individual parts and an extra
   unexpected sibling for `nothing-else`. Only a passing claim on the clean
   page that fails on a changed page can earn a catch.
   Copy the clause and state from `defect_targets`. Copy the unquoted
   `example(...)` from the matching approved sentence in `failure_examples`.
   For an older brief with no identifiers, quote its wrong-build sentence.
   Use bound names for typed changes. Group names only when the same style
   on all of them reproduces one fault. Run `check` with all edits to see the errors
   together, then verify the complete case. Never remove a promise just to clear
   an uncovered assertion.

### Text and layout traps

Inside one subject, `title { @outline { exact: "Save"; } }` means
`@outline { of: title; exact: "Save"; }`. The same applies to `@accessibility`
and `@region`. For a group or repeated subject, name the region explicitly at
the state level.

A strict equality belongs on the smallest element holding the value. A wildcard
after a shortened identifier could swallow the rest of the original identifier.
Compare the identifier on its own. For a repeated item, match its own keyed
record. This example checks one item's exact reference and the continuation
number on its note.

```dvl
@cite C4 {
  @state details {
    @within item 1 {
      @outline { of: reference; exact: record body.code first-chars 6; }
      @outline { of: note; word: "resume"; }
      @outline { of: note; integer: record body.offset; }
    }
  }
}
```

`integer` compares the list of numbers in the text with a single integer field.
Use `numbers` for a list or string. The default text check requires visible text,
including checks for clipping and occlusion. If the approved requirement concerns
content inside a scroll region that need not be in view, put `capability: css-visible;`
first in a dedicated text-only `@state` block. Keep any separate requirement to
be readable on screen. Never broaden the subject or reduce visibility just to
silence a failure.

Use the tolerance from the brief on the measurement itself, for example
`body { height: <= 288px ± 0.5px; }`. This checks an upper limit of 288.5px.
For an exact gap, write `lower { gap-above: 8px from upper ± 0.5px; }`.
For full width compare both edges with the parent. For equal position across an
action compare each required axis. Keep each suggested boundary probe distinct.

### Choosing a defect

From the verifier package, save a new draft with shell overwrite protection.
The file is ordinary fixture source that you review and commit. The verifier
never generates it during a run.

```sh
set -C
bun src/cli/main.ts draft --contract contract.dvl --profile profile.json --obligations obligations.json > defects.dvl
bun src/cli/main.ts check --contract contract.dvl --profile profile.json --obligations obligations.json --edits defects.dvl
```

Review the draft between those commands. Read the approved examples in
`check` before choosing changes. Some cases need entirely manual changes.
Unresolved placeholders block the edit check. The `defect_plan` covers
the whole contract. Its `sentences` list gives the states and references
for each clause. Its `probes` link changes to rules, claims and possible
states. Resolve `example_issues` before submitting. These are authoring
warnings about unknown quotes or multiple primary edits for one example.
They cannot determine whether the edit faithfully reproduces the sentence.
When no list is available, compare quotes with the brief directly.
The draft picks one eligible state per suggestion. Check that the scenario
actually occurs there. `matching_edits` lists identical typed changes, and
`uncited_examples` lists approved examples still awaiting a decision about
whether these rules judge them. `manual` lists claims without a mechanical
change, including negative counts and multi-part outlines.

Suggestions cannot establish coverage. Check the independent design limits
before accepting any generated value. Keep the reviewed tests when a rule
changes. Run the full case with `--edits` and inspect the actual failing
claims and any uncovered ones. Keep existing handwritten cases, including
those that test a different fault in the same rule.

| What should go wrong | Example payload inside one defect |
| --- | --- |
| Wrong text or missing element | `title { text: "Wrong"; }` or `save { remove: true; }` |
| A floating element moves inside a clipped body | `menu { append-to: body-panel; }` |
| Incorrect CSS | `save { border-color: #333; padding-inline: 12px; }` |
| Both buttons shrink on phones | `@media (max-width: 767px) { save, cancel { height: 28px; } }` |
| Only desktop breaks | `@media (min-width: 768px) { save { height: 20px; } }` |
| Only one axis moves beyond a reviewed tolerance | `save { y: beyond 0.5px; }` |

`append-to` moves the existing element into one bound parent. Both selectors
must be stable and unambiguous. A missing or ambiguous destination, a cycle,
or a move that changes nothing cannot earn a catch. For styles beyond the typed
vocabulary, use a single quoted `css:` payload with real CSS selectors.

## Design the checks before the page exists

Write a designer module in Git and link to it from the brief. A module can say
which named controls must stay put without knowing any DOM selectors. The
[provider example](examples/provider/design.dvl) checks that choosing Custom on
desktop preserves both button positions within half a CSS pixel. Its brief gives
that requirement the local name C33.

```css
@subjects add-button, cancel-button;

@desktop {
  @cite C33 {
    @from provider-menu after choose-custom {
      add-button, cancel-button {
        x: unchanged ± 0.5px;
        y: unchanged ± 0.5px;
      }
    }
  }
}
```

Run these commands from the Caliper source directory.

```sh
case_dir=documentation/examples/provider
bun src/cli/main.ts lint --contract "$case_dir/design.dvl"
```

`lint` checks the designer file alone. It prints the required subjects, states,
actions, rule count and diagnostics as JSON. Corrections on stderr carry line and
column numbers. Supply `--profile` when using approved roles such as `$ink`.
The pure TypeScript API is `lintDesign(text, profile?)`. A clean lint result
says nothing about the page or whether the brief is fully covered.

**One property per declaration.** Use `property: value;` inside a subject
block. A comma applies the declarations to each named subject. Omit
`@subjects` to infer the names or list them to catch spelling mistakes.
Use `@state` for a settled view and `@from … after …` for an interaction.
`@mobile` and `@desktop` narrow the layouts. Cite the brief once around
related constraints. Rule IDs are generated. Every applicable constraint
must hold, even when another block appears later or has a narrower scope.
There is no specificity, cascade or last declaration wins.

Here the caption gap is measured from the drawing surface. The caption
spacing and the phone indicator position are separate promises.

```css
@cite C2 {
  @state rendered {
    caption {
      gap-above: 8px from surface ± 0.5px;
      font-size: 17px;
      line-height: 28px;
    }
  }
}
@cite C3 {
  @mobile {
    @state conversation {
      indicator { center-x: band ± 1px; }
    }
  }
}
```

| Write in a subject block | What it checks |
| --- | --- |
| `height: <= 288px;` | Rendered rectangle height including transforms |
| `max-height: 288px;` | Computed CSS cap. A short box may still have the wrong cap |
| `overflow-y: auto;` | CSS scroll policy |
| `overflow-y: > 0px;` | Actual excess content, in CSS pixels |
| `font-family: "Iowan Old Style";` | First family in the computed stack, independent of glyph fallback |
| `border-color: #426485;` | All four sides must have this color. Use `border-left-color` and its three siblings for individual edges |
| `border-style: solid;` | All sides have the same style |
| `border-radius: 4px;` | All four corners measure 4px. For just the largest or smallest corner use `border-radius-max` or `border-radius-min` |
| `background-image: none;` | Computed image absence. The collector omits URLs and inline bytes |
| `pointer-events: auto;` | Pointer policy. Use `actionable: true;` for the separate activation check |
| `below: title 8px;` | Minimum gap from title. Use `gap-above` for an exact gap |
| `inside: panel;` | Containment in a peer rectangle |
| `count: 0 -> 1;` | One element appears across an action |
| `width: unchanged;` | Width before and after the same action agrees exactly |

### Where CSS spelling can mislead

DVL tests observations on a rendered page. All applicable constraints must hold.
A shorthand cannot erase another constraint. This table records the declaration
audit from the [six authoring cases](../calibration/authoring).

| Family | What to expect |
| --- | --- |
| Border | A single width, style or color applies to all four edges. `border-color: one-of(#123, #456)` accepts either uniform color. Mixing the two fails. The color alone does not prove a visible border. Check width and style too. `border: none` means no computed width on any edge. |
| Width and radius bounds | A lower bound applies to the smallest edge or corner, an upper bound to the largest. Explicit `-min` and `-max` names always select that extreme. A percentage corner cannot prove a positive pixel minimum. |
| Background | `background: transparent` requires transparent black and no image layers. A gradient fails. `background-color: transparent` allows an image. Neither checks ancestor paint or pseudo-elements. |
| Fonts and text | `font-family` checks only the first computed family. It cannot identify the font used for each glyph. Letter spacing uses em. A line height in px needs a resolved pixel length. `text-overflow: ellipsis` checks the policy. It cannot prove that text actually got truncated. |
| Colors and shadow | Use normalized sRGB or rgba() for translucent values. Eight-digit translucent hex and the browser's rgba() serialization can compare differently. `box-shadow` checks the kind of painted layers, not a CSS shadow recipe. A spread or ring needs its own check. |
| Layout | Width and height are rendered rectangles. Row gap is a computed style. Specify a relationship such as `gap-above` to check actual separation. A numeric overflow check measures excess. A keyword checks the CSS policy. |
| Interaction | Visibility, opacity and pointer policy describe different facts. Use `actionable` for hit testing and a fixture action for the outcome. `user-select` checks the resolved policy. |
| Motion and SVG | `rotate` includes the element's own transform. Animation names are case-sensitive and do not prove movement. SVG fill and stroke accept solid color or none. A paint server cannot be verified as its fallback color. |
| Names and cardinality | `button: exact "Vote"` matches one name. `@accessibility` requires exactly the listed nodes in order at each declared level. Add `match: subset;` to allow extra siblings. DOM cardinality is a separate `count` assertion. Include it when a duplicate must fail rather than make an observation unavailable. |

For repeated items, `every name` checks every matching element and requires
at least one match. Use `@within row 3` to compare elements within each
of three rows. Group settled states with `@state open, saving`. Keep
one binding for each semantic name. If checks need a common reference
use a profile role. Use double quotes around literal text. The color
vocabulary is sRGB hex and `transparent`. The designer grammar accepts
a subset of CSS with additional operators for measurements and actions.

**Connect the design to a page.** The implementer imports the file from a
[case](examples/provider/contract.dvl) using `@import "./design.dvl";`. They map
names to real elements, supply the states, confirmations and actions, and own
the fixtures and deliberate defects. Keep the [obligation list](examples/provider/obligations.json)
independent so a missing check stays visible. When the cited requirements
share exactly one mechanical evidence kind, the linker selects it. If both
are possible, the check supplies its default. Use `@browser` or `@measure`
to specify a route explicitly. One assertion never proves two routes.
Run the linked check before
opening Chromium.

```sh
bun src/cli/main.ts check --contract "$case_dir/contract.dvl" \
  --profile calibration/profile/frozen-profile-v1.json \
  --obligations "$case_dir/obligations.json"
bun test src/cli/design.test.ts
```

The test serves an isolated example in Chromium. It checks the original page
and a version that moves the buttons up 18px and changes one border side.
Use the ordinary full run on your implementation and demonstrate that
a deliberate violation fails the intended rule. Keep a readiness check
independent of the property under test.

## Verify a final submission

When automating a drafting session, launch it through `author`. The caller supplies a trusted author
command after `--`. That command writes the final linked files and exits. It may request feedback
while drafting. The host then loads the final contract and imports, runs every declared state and
viewport, applies automatic probes and the independent edits, and returns the verification exit code.
An author error blocks submission. Neither a previous report nor an agent's own success message counts.

```sh
case_dir=calibration/authoring/ballot
bun src/cli/main.ts author --contract "$case_dir/contract.dvl" \
  --profile calibration/profile/frozen-profile-v1.json --obligations "$case_dir/obligations.json" \
  --url "$fixture_url" --edits "$case_dir/defects.dvl" -- bun "$trusted_author_script"
```

Give the host a dedicated output directory. It clears the previous report before launch and
any draft report on author exit, including failure. Require exit zero before consuming the report.
Keep the entry matrix, profile, obligations, harness, independent defect file and grader under host
control. Limit author writes to the imported design and binding modules.
The host launches the specified program directly with the caller's permissions. It provides
no sandbox of its own. Keep model output out of the command. Supply a contract with a complete
matrix. The host sets the 500 ms load budget and refuses state, viewport and rule filters.
The report records the replayable verification command only. For an already written case use
`run` with `--mechanical auto` and `--edits` directly.

## Time a design handoff

For a timed task, give the designer and implementer the same absolute journal path. Run one
command at a time. From the Caliper source directory, start before reading the brief.

```sh
timer="$PWD/workflow/authoring-time.ts"
journal="$(mktemp -d /tmp/dvl-author.XXXXXX)/events.jsonl"
bun "$timer" "$journal" start
# Write design.dvl, then time each feedback request, including retries.
bun "$timer" "$journal" exec lint bun src/cli/main.ts lint --contract design.dvl
bun "$timer" "$journal" pause
```

Pause for handoffs, unrelated implementation and other interruptions. Resume by
naming the work being done. Return to `design` when repairing the assertions.

```sh
bun "$timer" "$journal" bindings
bun "$timer" "$journal" exec scaffold bun src/cli/main.ts scaffold --contract design.dvl
# Wire the fixture, then switch phases before writing the first deliberate defect.
bun "$timer" "$journal" defects
# From the consuming package, wrap its existing verifier command.
bun "$timer" "$journal" exec verify bun run caliper run --contract caliper/example/contract.dvl --obligations caliper/example/requirements.json --fixture style-measurements-faithful
bun "$timer" "$journal" finish
bun "$timer" "$journal" report
```

The label after `exec` can be `lint`, `scaffold`, `draft`, `compile`, `check`, `explain`,
`clean`, `focus` or `verify`. Commands require a writable, active journal before launch.
Once launched, the wrapper preserves command output and exit status even if logging fails.
The optional journal contains only phase boundaries, labels, timestamps and exit
codes. The verifier itself writes no timing journal. Keep the journal separate from
verification evidence and remove it after collecting the report.

`active_ms` excludes pauses. Each phase's `total_ms` already includes `feedback_ms`
spent running wrapped commands. The remainder, `other_ms`, includes reading,
provider latency, file edits and any unwrapped work. Use `attempts` to distinguish
a fast failed check from a successful run. Compare defect coverage and clean verdicts
separately. An unfinished or overlapping run cannot supply a complete timing report.
Intervals use the machine's wall clock across processes. Discard the journal after a
clock adjustment, forced termination without a recorded exit, or a timing error.

## Hand off a design and test the limits

From the Caliper source directory, generate the missing parts of a case without writing any files.

```sh
case_dir=documentation/examples/provider
bun src/cli/main.ts scaffold --contract "$case_dir/design.dvl"
bun src/cli/main.ts scaffold --contract "$case_dir/design.dvl" --entry "$case_dir/contract.dvl"
bun src/cli/main.ts draft --contract "$case_dir/contract.dvl" --profile calibration/profile/frozen-profile-v1.json --obligations "$case_dir/obligations.json"
```

With no entry the fragment assumes a sibling contract. With an entry it skips imported
modules and names already bound. Check each proposed hook against the application.
Replace the navigation, confirmation and action placeholders. An inferred action name
doesn't tell the verifier what to click, what the destination should be, or when it's safe
to measure. Keep the fixture, selectors and executable edits in the consumer's case.
Use `lint` and `scaffold` with `--profile` for approved tokens.

Run `check` after linking. Each `missing_routes` item identifies an independent mechanical
requirement with no current citation of that kind. Check partial cases against their
siblings. An empty list cannot establish that every required state has been exercised.

For a transition with unchanged x or y, `boundary_probes` proposes one typed defect body
per subject and axis. Compare each suggestion to the approved reading. Preserve the
approved tolerance in the defect even when an implementation change alters a check.
For example, one of the provider probes moves only Add vertically.

```dvl
@defect jump-add for C33 in custom-form {
  builds: "Choosing Custom moves Add vertically.";
  add-button { y: beyond 0.5px; }
}
```

Use the approved example reference when the brief supplies one. The limit must match
a cited assertion for that subject, axis, revision and destination. A missing axis or
a changed tolerance breaks the probe. The browser translates the target by the limit
plus half a CSS pixel. A failure on another axis or sibling earns no credit.
The verifier also exercises the geometry operator on isolated copies of the captured
subject data at zero, both signed limits, half a pixel outside each, and ±18px when
outside the limit. These synthetic checks never count as clean observations or defect
catches. Continue to write independent defects for other measurements and interactions.

Use `focus --rule ID` without edits to preview a clean rule across the requested
layouts. Pass reviewed `--edits` to evaluate its defects. The command selects the rule's states, comparison partners, transitions and candidate
edits by citation and state. It retains requested widths, text sizes, readiness and budgets.
The preview names sibling rules that catch edits sharing the same clause and state.
Their catches cannot cover the focused assertion. A focused run with edits
requires a passing measurement and effective edits. For one state and viewport
use `inspect`. Both previews print to stdout and leave full reports and screenshots alone.
Only the full verified case counts for review.

## Try a rule

Run these commands in the Caliper source directory. The [example](../calibration/inputs/controls.dvl)
checks typography, rendered width and height, answer text, row stability and page overflow.

```sh
inputs=(
  --contract calibration/inputs/controls.dvl
  --profile calibration/profile/frozen-profile-v1.json
  --obligations calibration/inputs/obligations.json
)
bun src/cli/main.ts explain "${inputs[@]}" --state default --viewport 375x812
bun src/cli/main.ts check "${inputs[@]}" --state default --viewport 375x812
bun src/cli/main.ts inspect "${inputs[@]}" --state default --viewport 375x812 \
  --rule control-height-min --fixture faithful
bun src/cli/main.ts inspect "${inputs[@]}" --state default --viewport 375x812 \
  --rule control-height-min --fixture transformed
```

The first preview reports a 44px rectangle. The second control has the same declared
minimum height, but a transform shrinks its rendered height to 22px. It fails.

| Command | What you get |
| --- | --- |
| `check` | Browser-free JSON plan with validation, scheduled states, sizes, transitions and optional `--edits` counts. Uses the declared matrix, defaulting to all binding states at 375×812 and 1280×720. Match any explicit run overrides. Edits assume every planned capture succeeds. |
| `compile` | JSON inspection of the instructions, their citation and source metadata and mandatory evidence. Pass the DVL, profile and obligations. |
| `explain` | Human-readable instructions, shared reads, citations and the planned browser batches. Accepts the same options as `check`. |
| `inspect` | A diagnostic preview for one requested state and viewport. Optional `--rule` selects one rule. The planner can still add required widths, text sizes or transitions. No edits, screenshots or report. An empty verdict set cannot pass. |
| `run`, `repeat` | The existing [evidence workflow](running.md). Supply `--contract path.dvl` directly. Include the complete requested matrix and any required edits. |

Only a full run can establish coverage. A focused preview omits other states and edits.

## Write one case

The [provider case](examples/provider/contract.dvl) imports the button constraints
above. Here is the complete link from those names to an interactive page.

```dvl
@dvl 2;
@contract provider 1 {
  source: DIALOG r1;
  profile: sample 1;
  consumer: example;
}
@import "./design.dvl";

@matrix {
  enter: provider-menu;
  transition-only: custom-form;
  viewports: 1280x720;
}

@binding provider {
  inventory: main;
  readiness: fonts-raf2-stable:v1 5000ms;
}
@bind {
  add-button: #add;
  cancel-button: #cancel;
  custom-option: #custom;
  form: #form;
}
@scene provider-menu {
  navigate: provider;
  confirm: custom-option count 1;
}
@scene custom-form { confirm: form attribute data-choice "custom"; }
@action choose-custom { click: custom-option; to: custom-form; }
```

Read the two halves together. The design says what must remain true after
`choose-custom`. The case tells the browser how to reach the menu, trigger
the choice and recognize the result. The buttons can jump and the state
will still be confirmed, allowing the checks to catch that mistake.

### Scope and identity

* Begin entry files with `@dvl 2;`. Give `@contract` its ID and version. Set
  `source:` to the document ID and full revision and `profile:` to the approved
  profile ID and version. The consumer defaults to the one given in `@binding`.
  Mark a fixture-only claim with `evidence: fixture-based;` on the contract or
  the affected group.
* A clause inherits the source revision unless `revision:` supplies another
  default. Write `@cite C1,C2@r2` for a second clause at another revision.
  For longer pins use `pin: DOCUMENT:C1 "FULL REVISION";` and cite `DOCUMENT:C1`.
  `check`, `compile` and `explain` reject unknown and stale references or
  evidence kinds the clause never requested. A run preserves the measurements
  for listed clauses and reports stale pins with both revisions. It cannot pass
  with a stale pin.
* Rule IDs derive from scope, subject, citations and check. To keep an ID
  stable across edits to the expectation, use `@rule ID CLAUSES` inside a state
  or transition. Use `explain` to find IDs for `inspect --rule`.
* Keep the [binding](binding.md) independent. A scene identifies the state,
  a locator identifies the subject, and a check judges it. Do not search for
  a correct label when the label itself is under test.

### Choose the observation

| Property | What it proves |
| --- | --- |
| `count: 2;`, `count: >= 1;`, `absent: true;` | Structural DOM matches, including hidden nodes. Use `count: 0 -> 0;` for both sides of an action. |
| `visible: true;` | The element has a layout box and passes CSS visibility. Check the warning itself when its visibility matters. `false` requires a matching element too. |
| `actionable: true;` | Visible, enabled, outside inert or ARIA-disabled ancestors and reachable by pointer at its center in this capture. A real action with an observed result is still needed to test behavior. |
| `contents: sequence("A", "·", "B");` | The whole visible DOM text in order. Each separator is required. Whitespace between fragments is optional and spans may split words. See [limits](contract.md#element-state). |
| `text: "Save";` | Normalized text of a visible region, possibly including hidden descendants. Use `text-exact: "Save";` to preserve whitespace. |
| `matches: quiet;`, `matches: $control-mono;` | Explicit composition using a named style or profile role. |
| `font-size: >= 12px;`, `opacity: <= 0.8;` | Inclusive numeric style bounds. A lower bound on border width or radius checks the minimum side or corner, an upper bound the maximum. |
| `background: transparent;`, `border: none;`, `shadow: none;` | Background color alone, zero maximum border width, and no painted box shadow. These are shortcuts for `background-color`, `border-width: 0px;` and `box-shadow`. |
| `contrast: >= 4.5;` | Contrast of text and supported backdrop. |
| `drawn-marks: >= 1;` | Visible SVG text or geometry with extent. Check direction, shape, color and occlusion separately. |
| `height: >= 44px;`, `overflow-x: 0px;` | Rendered geometry and excess. `overflow-x: hidden;` instead checks the computed keyword. |
| `below: name 4px;`, `right-of: icon;` | At least the specified gap, default zero. Also `above` and `left-of`. Name the other subject directly. |
| `center-y: icon;`, `inside: panel;` | Edge or center alignment, or rectangle containment. Also `align-top`, `align-bottom`, `align-left`, `align-right`, `align-center-x` and `contains`. Layout comparisons accept `± 0.5px`. |

### Deliberate defects

```dvl
@defect short-label for C11 in default {
  builds: "The button is only 20 pixels tall on phones.";
  @media (max-width: 767px) {
    control { height: 20px; min-height: 0; }
  }
}

@defect wrong-label for C11 in default {
  builds: "The button displays the wrong action.";
  control { text: "Remove"; }
}
```

The button-size and label promises above share a clause (C11). Use one mutation per edit.
For a brief with a **Wrong builds** list, run `check` before adding the defect.
Pick the row in `failure_examples` for the approved sentence. Paste its reference,
unquoted, as the value of `builds`. Generated ledgers store the list in
`wrong_builds` separately from the text an assertion can quote. Archived
ledgers can carry the list in their original `reading`. Inspect `example_diagnostics`
for malformed lists. A defect using one will fail. The edit loader resolves the
sentence from the cited obligation. Moving the example to another clause,
changing the wording or revision, or deleting it breaks the edit. Reordering
items leaves references intact. Ask the design owner to approve changes in intent
in the brief before refreshing the ledger and references. For fixtures without
an approved example list, use the quoted form above.

Refer to a bound subject with one native CSS selector. The compiler checks the
target, operation and operands before launch. Choose the smallest intervention
that reproduces the wrong build.

* `control:hover { color: #112233; }` applies an important declaration to
  every matching element in the selected state. Use an optional `:hover` or
  `:focus-visible` suffix. Wrap the change in `@media (max-width: 767px)` to include widths of at
  most 767 CSS pixels. The browser reevaluates this condition on resize.
* `save, cancel { height: 28px; }` applies one style block to every match
  of either name. List each bound name once. This counts as one defect
  and cannot prove that each button is checked independently. Use a single
  name for a pseudo-class suffix, a DOM change or a movement probe.
* Use lengths, keyword values, hex colors or color variables such as
  `var(--color-ink,#112233)`. Supported properties cover common sizes, spacing,
  borders, typography and layout. Duplicate or overlapping properties fail.
* `control { text: "Remove"; }`, `control { remove: true; }` and
  `control { role: "button"; tabindex: "0"; }` require a unique match.
  Use a structural selector for these operations. A target that depends
  on browser state such as `:hover` or `:focus` can move when the page
  reflows, so it breaks the edit. Styles may still use those selectors.
  Multiple matches break the edit before any element changes. The edit also
  breaks if it makes the selector match a different element. For example,
  removing `:first-child` can make its sibling the next target on hover.
  Attributes are limited to `class`, `role` and `tabindex`. A missing target
  leaves the page unchanged. A defect that changes nothing at any captured
  width is broken, and cannot count as a catch.
* For other changes, use `css:` or `script:` with a double-quoted string or
  verbatim text in triple double quotes, e.g. `css: """#send { color: red }""";`.
  These escape hatches require trusted source.

Keep large sets in a sibling `defects.dvl` and pass `--edits defects.dvl`.
Start the file with `@dvl 2;` followed by `@defects for CONTRACT_ID;`, then
list defects as above. A short citation like `for C11` inherits the unique linked
rule revision. Pin explicitly with `for C11@r1` to retain that revision independently.
An approved example reference remains bound to the original revision and text.
Only the explicitly selected file can supply executable bodies. Imports
cannot. Each edit keeps its own ID, citation, state, and fingerprint check.

**Run embedded defects only from trusted source.** The scripts execute in the page.
`check` and `explain` include them in the plan automatically without opening Chromium.
`inspect` previews the clean page. Omit `--edits` on `run` or `repeat` to collect only
clean-page evidence. The CLI and report identify how many embedded defects were skipped.
Include `--edits @inline` to test the defects. A malformed defect
gets its own `broken` result while valid siblings and clean checks still run. Offline
validation reports the offending line. A separate `--edits file.json` works for DVL
without embedded defects.

For a self-contained source use `prepareRun({ dvl, profile, obligations })` to get the program,
binding and optional `inlineEdits` in memory. Use `readInlineBinding(dvl)` to resolve
just the binding when selecting the initial fixture. For cases with imports,
use `readDvlFile` or `readBindingFile` from `caliper/workflow/dvl-source` as described below.
No generated binding, edit file or intermediate program needs to be written to disk.

## Choose the execution matrix

Declare `@matrix` once in the entry file when the default run needs adjustment.
For example, a form can open in either of two states. A successful submission
has to be reached by actually clicking Submit.

```dvl
@matrix {
  enter: empty filled;
  transition-only: submitted;
  viewports: 375x812 767x812 768x1024 1280x720;
  defects: inline;
}
```

- `enter` lists the states to visit directly, in order. Repeat it to wrap long
  sequences. Use double quotes for names with spaces. Omit it to include all
  bound states in declaration order except those marked `transition-only`.
- `transition-only` reserves a state for the after side of a transition.
  The planner must reach it from an entry. A smaller entry list cannot omit
  a required claim, transition source, comparison partner or review route.
  For obligations spanning several bound states or layouts, the matrix must
  keep every row, even when a row still needs a rule. An explicit review route
  can select different screenshot states for a reviewer.
- `viewports` lists the starting dimensions. The default is `375x812 1280x720`.
  The planner still adds any sizes required by the checks.
- `defects: inline;` or `defects: defects.dvl;` selects the defect source for a trusted
  registered case. An external file lives beside the entry. A direct run or a
  path-based invocation still requires explicit `--edits` authorization.

`check`, `explain`, `run` and `repeat` use the declaration. A supplied `--state`
or `--viewport` overrides that dimension for the invocation. Keep the full
matrix for evidence. Use `inspect` with one explicit state and viewport to debug.
Budgets and the list of trusted harness modules stay with the host.

## Group checks by selector

When the implementation is known, `@css` can bind selectors directly.
In this example each of two rows has a filename and a size. The first
promise concerns the gap inside that row (C1). The second requires
all the toolbar controls to have a minimum height on phones (C2).

```dvl
@state ready {
  @css {
    @cite C1 {
      @within 2 .row {
        .size { below: .name 4px; align-left: .name; }
      }
    }
    @mobile {
      @cite C2 { .toolbar { all button { height: >= 44px; } } }
    }
  }
}
```

Use `@css` directly inside `@state` or `@from`. Write `@cite` and layout
filters inside the CSS block. A selector expects one match by default.
`all SELECTOR` checks each match and requires at least one. A nested selector
identifies a descendant of a single parent. For repeated parents,
`@within COUNT SELECTOR` keeps layout comparisons inside each parent.
`@within NAME COUNT` uses an existing binding for the parent. Refer to named
subjects with `one NAME` or `every NAME` inside `@css`. Outside `@css`,
ordinary names are always semantic subjects.

Prefer named subjects for reuse across markup changes, setup, actions
and defects. Use the same [properties](#choose-the-observation) and
measurements in both forms.

## Share declarations

A relative import loads another source once per compilation. Start shared
files with `@dvl 2;`. A file of designer constraints alone can omit the
header. For example, put these mappings in `controls.dvl`.

```dvl
@dvl 2;
@selectors {
  editor: [data-panel="editor"];
  toolbar: :ref(editor) [role="toolbar"];
}
@bind within toolbar { send: button.send; }
```

The case imports the declarations and can reuse the same selectors in its own
subjects, inventory and setup targets.

```dvl
@import "./controls.dvl";
@bind within toolbar { absent disabled-send: button.send:disabled; }
@targets within toolbar { menu: button[aria-haspopup]; }
```

`within toolbar` prefixes a single CSS chain with the toolbar selector and
a space. Every named selector must be a single CSS chain. Use `:is(button, a)`
to group alternatives. Put Playwright engine prefixes and `>>` chains directly
in unscoped subjects. Keep quoted attribute values on a single line. Lines
beginning with `//` are comments, so spell an XPath locator as `xpath=//...`. `:ref(editor)`
composes literal fragments outside quotes. A reference can appear before its
definition. Names must be unique within each kind of declaration. No order,
specificity or override rule chooses a winner. An unknown name, duplicate
definition or cycle stops compilation.

Paths resolve against the importing file. Shared dependencies of multiple
imports load once. Keep executable defects in the entry file. For two cases
that reuse checks with different locators, see [map](../calibration/inputs/map.dvl)
and [alternate markup](../calibration/inputs/alt-markup-4x4.dvl).

In TypeScript, import `readDvlFile` from `caliper/workflow/dvl-source`
and call `prepareRun({ ...readDvlFile(path), profile, obligations })`.
For a virtual filesystem supply `resolveImport(specifier, from)` returning
`{ id, text }` with a stable module ID. The compiler keeps all linked declarations
and instructions in memory.

## Write a check once

To verify the mobile toolbar at rest and while busy, use one shared state
group. The button must exist and be large enough (C1 and C2). A badge must
be absent (C3). Checking the button prevents a missing toolbar from satisfying
the absence check by itself.

```dvl
@attributes { hook: data-design-subject; }
@selectors { toolbar: @hook(toolbar); }
@bind within toolbar {
  send: button.send;
  absent badge: @hook(badge);
}

@mobile {
  @state ready, busy {
    @cite C1,C2 { send { height: >= 44px; } }
    @cite C3 { badge { count: 0; } }
  }
}
```

`@bind` supports a single match by default, `every` for one or more,
`exactly N` and `absent`. For keyed rows use `every row key TABLE FIELD:`.
An attribute alias inserts a quoted equality selector such as
`[data-design-subject="badge"]`. Use letters, digits, dots, hyphens and
underscores in alias values. For other values use CSS.

- `@state ready, busy` shares one rule across states. Use
  `@states active: ready, busy;` and `@state @active` to name the set.
  The compiler infers the document from the scene's navigation or the
  contract's `fixture:` default. Set a shared `fixture:` explicitly when
  needed. Split a rule if the documents need independent evidence.
- `@each ready, busy` emits separate IDs suffixed by the state name. Use it
  when another tool or a defect needs those separate identities.
- `@from ready after submit` names a transition. `count: 0 -> 0;` checks both
  sides. A check of the final state alone cannot establish what changed.
- Reuse a named style with `matches:`. Compose explicitly with `use:`.
  Duplicate properties in a composition fail even when equal.

```dvl
@style label { font-size: 13px; font-weight: 500; }
@style muted { use: label; opacity: 0.8; }
@state ready { @cite C4 { caption { matches: muted; } } }
```

Use `@checks` to give two controls the same minimum size (C1). The resulting
checks are called `send-width`, `send-height`, `cancel-width` and `cancel-height`.

```dvl
@checks target {
  @rule width C1 { self { width: >= 44px; } }
  @rule height C1 { self { height: >= 44px; } }
}
@state ready { @use target for send as send; }
@state busy { @use target for cancel as cancel; }
```

`as` gives the ID prefix. `self` stands for the subject supplied by `for`. Omit `for SUBJECT` when the group uses fixed subjects. Reuse never
substitutes arbitrary text. A group cannot call another group. Duplicate IDs,
unused groups and unknown names fail compilation. The compiled claim records
the definition and use locations. Imported declarations follow the same rules.

Run `check` and read `authoring_hints` for repeated checks and setup sequences.
The hints are advisory. After refactoring compare rule identities, citations,
states, widths, captures and defect coverage. Retain separate evidence for
distinct inputs and actions. `explain` shows the actual plan.

## Prepare a state

Use `@setup` to describe how to reach a page before checking it. For example, two
states may both require opening the search panel. The results state also needs a
query. This fragment assumes the binding declares `search-open`, `search-results`
and an observable confirmation for each.

```dvl
@targets {
  open-search: role=button[name="Search"];
  input: role=searchbox;
  first results: [data-region="results"] :is(article, [role="listitem"]);
}

@setup open {
  @unless-visible input { click: open-search; }
  wait: input visible;
}
@setup search {
  use: open;
  fill: input "draft notes";
  press: Enter;
  wait: results visible;
}

@prepare search-open { use: open; mode: shared; }
@prepare search-results { use: search; mode: shared; }
```

The executor applies the selected sequence after any harness navigation and before
the arrival action and remaining page steps. Each state still has to pass its own
confirmation. The verifier measures the page afresh after setup.

* A target names a Playwright locator used only during setup. Existing binding
  subjects are also available by name. A target cannot shadow one or supply
  assertion evidence. Use `first` only when selecting the first match is intentional.
* Name targets and sequences with letters, digits, dots, underscores, colons or
  hyphens. An `@setup` block runs declarations in order. `use: NAME;` includes
  another setup in place. Forward references work. A sequence must be nonempty,
  acyclic and at most 64 levels deep with up to 1,024 expanded operations.
* `@prepare A, B { use: NAME; }` assigns the same code to two binding states. Each state
  can have one assignment. The compiler validates all definitions and expands
  only assigned sequences. An unassigned state keeps its existing behavior.
* `@setup open reduced-motion` asks the page to honor `prefers-reduced-motion: reduce`
  while opening the panel. Included steps inherit the preference. Clicks still
  use Playwright's stability and hit checks. The executor restores the previous
  preference before the next ordinary step and before confirmation, measured
  actions, edits, scroll replay or screenshots. Loads keep their normal timing.
  Opt in only when setup motion is incidental. Compare the measurements and
  screenshots at every width, since changing motion can affect scroll position.

| Operation | Effect |
| --- | --- |
| `click: TARGET;`, `hover: TARGET;`, `focus: TARGET;` | Act on the named element. |
| `fill: TARGET "value";` | Replace the current field value. Use `""` to clear it. |
| `press: KEY;`, `type: "value";` | Send a key chord such as `Shift+Enter` or type into the focused control. |
| `wait: TARGET visible;` | Wait for the named condition. Other choices are `hidden`, `attached` and `detached`. |
| `move: X Y;`, `scroll: TARGET end\|origin;` | Move the pointer to viewport coordinates or hold a scroller at the bottom or top. |

Wrap operations in conditions. All must hold for the operation to run.
`@below 768px` excludes 768px and `@from 768px` includes it. Only width conditions
can enclose `use`. Conditions that depend on the page are evaluated at the operation
they guard. A missing element has no matching attribute and is invisible.
Use an explicit wait before the guard if the element must first appear.
Values in double quotes use JSON string escapes.

```dvl
@setup choose {
  @below 768px { @if-visible trigger { click: trigger; } }
  @from 768px { @unless-visible menu { hover: trigger; } }
  @unless-attribute trigger aria-expanded "true" { click: trigger; }
  @if-attribute trigger aria-expanded "true" { focus: menu; }
}
```

The optional `mode:` in `@prepare` describes which execution strategies are safe.

* Leave it off to run the whole sequence on a fresh load.
* `mode: on-load;` opens a session on each navigation.
  Consecutive states naming that session keep earlier interactions, such as
  open rows in a transcript. A transition reset or separate edit run must
  open the session again.
* `mode: shared;` permits another shared state to continue from a
  compatible prefix on the same clean page. This requires the same document, no
  intervening action or resize, and a fresh confirmation on the same element.
  The preceding state must have a single successful capture at the entry size.
  If a screenshot scrolls the page or frames a particular subject, the next
  state starts over. For example, after observing the open panel above, the verifier can continue
  directly with `fill`. A divergent route starts from a new load.
* `mode: isolated;` declares that the entire setup, including any
  harness bootstrap, can run in its own fresh browser context alongside other
  jobs. The arrival must be independent of earlier states.

Choose one mode. Every capture collects new observations. A failed step
blocks the affected state and reports its source line. The sequence shares
one timeout. The executor holds a declared scroll endpoint across resizes
and restores it after the screenshot code resets scroll positions. A width
condition on the scroll also limits where the endpoint is restored. When a
resize disables the scroll, the list returns to its origin before measurement. An initial
`end` requires overflow. If the list later fits, its end is at zero.
Use `scroll: workspace origin;` after opening a panel when focus can scroll a
parent container. A nested list retains its own position. The target must
still exist even if it already sits at the top.

Use `explain` to see the steps at the entry width, the source lines, the
prefixes eligible for reuse and the replays for transitions and defects.
Set `DVL_TIMINGS=1` during a run for timing samples by operation.

## Read a plan

Each numbered value in the program has a single definition. For example, two
independent bounds on one control can use the same height.

```text
%0 = select.single "control"
%1 = read.rect %0
%2 = rect.height %1 one [css-px]
%3 = assert.range %2 >=44 css-px ±0
%4 = assert.range %2 <=64 css-px ±0
```

The arrows in `explain` point to the assertions that consume a read or the
source lines and citations that consume an assertion. The batch list below
the program shows the fields needed at each viewport, state, text size and
edit. Two sides of a transition have distinct reads. Every capture takes
fresh measurements, including a return to the same state. Rule focus keeps
confirmation, keyed records, outcomes and inventory evidence.

## More ways to check a design

For a single number use `>=`, `<=`, `>`, `<` or exact equality. Bounds can
use numeric profile roles. Layout relationships compare viewport coordinates
with zero tolerance unless you specify one. Use `spans: left, right;` to
check horizontal extent and `connects: start, end;` for an edge.

Use a grouped check when several pieces must describe the same observation.
Here the toolbar must stay within a height range (C1), the label and input
must be 4 to 8 pixels apart (C2), and the button must move neither horizontally
nor vertically when the form is submitted (C3).

```dvl
@state ready {
  @cite C1 { @range toolbar { height: 44px..64px; } }
  @cite C2 { @layout label, input { gap-y: 4px..8px; } }
}
@from ready after submit {
  @cite C3 {
    @geometry button {
      unchanged: x, y;
      tolerance: 0.5px;
    }
  }
}
```

For one assertion on a specific number of elements use `@range 2 tabs`.
An exact positive integer specifies the match count. Use `every` for one
or more. A grouped check is evaluated as one assertion. A subject block
with two independent properties produces two assertions.

A [grid](../calibration/inputs/map.dvl) names the row and column witnesses,
groups, cells and exceptional cells. A [sequence](../calibration/inputs/sequence.dvl)
names lanes, frames, arrows and an action. Both emit ordinary measurements
with distinct identities. The compiler checks witness coverage before a
fixture can run.

Choose a block by the promise you need to check. Put it under `@cite` or
inside a named `@rule`, as in the examples above.

| Promise | Block and example |
| --- | --- |
| The height is between two limits | [`@range`](contract.md#numeric-range--a-measurement-within-bounds) |
| The fade matches the current scroll position | [`@appearance`](contract.md#computed-style--normalized-computed-values-against-a-role) |
| Two elements have a specific gap or never overlap | [`@layout`](contract.md#spatial-relation--two-or-more-subjects-in-a-frame) |
| Several edges stay put after an action | [`@geometry`](contract.md#stable-geometry--the-same-rects-before-and-after-a-transition) |
| A DOM attribute changes after an action | [`@attribute`](contract.md#attribute-transition-and-presence-transition--action-results-before-and-after) |
| Two independent states show the same geometry | [`@same-as`](contract.md#same-as--a-region-the-same-as-in-another-state) |
| A row keeps its parts ordered and one gives up space first | [`@line`](contract.md#the-line-rule--parts-along-one-line) |
| A region contains exactly the given parts and text | [`@outline`](contract.md#closed-outline--a-region-holds-these-parts-and-nothing-else) |
| A summary repeats the content of other regions in order | [`@region`](contract.md#region-equality--one-regions-text-is-other-regions-texts) |
| A toolbar has a pressed button with a specific name | [`@accessibility`](contract.md#accessibility-outline--a-subjects-accessibility-tree-holds-these-nodes) |

See [bindings](binding.md) for keyed rows, action timing, assets, faults,
scroll and application readiness.

## Runtime costs

The browser rechecks ordinary CSS matches on each readiness frame. A replacement
node starts a new sequence of stable frames. Once settled, it resolves selectors,
checks the inventory scope and measures the current nodes in one browser call.
A node shared across assertions contributes one set of measurements. Playwright
handles open shadow roots and alternate locator engines.

An unsupported selector goes through Playwright while ordinary CSS stays in the
browser batch. The verifier remembers which syntax the browser accepts. It
resolves matching elements again for each observation.

Independent jobs share one browser and separate queues for navigation, setup
actions and measurement. Queue time counts toward the run budget. Each
operation's deadline starts on admission.

Each deliberate defect gets a fresh context. Its page visits every required
size before the change, returns to the arrival layout, applies the change and
repeats the same sizes. A transition has its own page and captures both sides.
The compiled program and setup instructions stay in memory throughout the run.

The compiled plan names individual attribute reads such as
`attribute:aria-expanded`. Every keyed subject also contributes
`attribute:data-design-key` so the evaluator can match its fixture records.
Readiness and native control inventory still cover the binding. Each capture can
replace the 350 ms quiet window with a [fresh acknowledgement](binding.md#application-readiness).
Timed interaction checks keep their own response deadlines.

The default page load limit is 500 ms. Set a positive integer with
`--page-load-budget-ms` or, when using a wrapper, `DVL_PAGE_LOAD_BUDGET_MS`.
The flag takes precedence. The browser measures from navigation start through
the load event and the initial acknowledgement when enabled. This excludes
time queued for a page, later actions, resizing, screenshots and capture checks.
A single load above the limit causes exit 6, even if all design checks pass.
The verifier finishes collecting evidence first.

In `design-verify.json`, `page_load_timings` lists the fixture, state, viewport,
elapsed milliseconds, whether the acknowledgement was explicit and any edit ID.
The blocking `slow-page-load` diagnostic names the slowest load and the count over
`budget.page_load_ms`. Investigate startup and initial rendering on that page.
A missing required signal is a collection failure bounded by the operation
timeout.

Independent navigable fixtures served with `--base-url` can use isolated pages in
parallel. Each action starts on a fresh page at its declared width. Both clean and
edited pages capture a state's widths in descending order on the same page.
A deliberate edit takes its before and after measurements on that page.
The default limit is twice the available CPU count, capped at 24 pages.
With Playwright locators, the independent page pool admits up to one page per
CPU, capped at 12. Each page can measure while the others wait for stability.
If the matrix requires ordered execution or the harness requires application
acknowledgements, locator measurements are limited to six at a time.

Application fixtures requiring an acknowledgement start with one navigation
and up to four pages for clean captures. Independent edits start with up to
one page per measurement slot (six at most). When three navigations can overlap they
can use up to eight pages with Playwright locators. Clean captures and
isolated edits share the navigation limit. Three consecutive fast first
loads in independent contexts can raise it. A block of related states counts
only its first navigation toward growth. Slow loads reduce the limit even on
resets. Work already in progress finishes. Waiting pages and transfers use
the new limits. Ordered edits keep their separate worker limit.

- With Playwright locators, at most four application navigations can overlap.
  Document transfers take turns. Once the browser fires its load event, the
  next transfer can overlap the previous page's acknowledgement.
- With native selectors, up to six independent application navigations can
  overlap. At three or more, the page pool can expand to the regular limit
  of two pages per CPU, capped at 24.
- Ordered application runs and ordered edit lanes navigate one at a time.
  Jobs without required application readiness can start one load per three
  CPUs (rounded down, minimum one).

Dependent steps, timed interactions, observed network assets, fault scenarios,
text resizing and explicit worker settings retain ordered execution.
Use `--workers 1` on a constrained host. `--edit-workers 1..8` sets a separate
edit limit. Live URLs default to one worker.

Set `DVL_TIMINGS=1` to print browser timing samples to stderr. Each series gives
the count, median and 95th percentile in milliseconds. Parallel durations overlap.
Use `costs.wall_ms` for the complete verifier run, including edits. Compare the
same states, dimensions, expected and observed values, edit records, screenshot
hashes and served assets across runs.
