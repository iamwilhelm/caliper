# Capture design intent

The requirements list records what must remain true and which evidence each promise needs. The agent creates it **before** writing DVL. The user supplies decisions in their own words. A design document is optional.

## Choose the source

Run one of these commands from the Caliper package. Use a new output path for a new decision.

```sh
bun src/cli/main.ts capture --brief checkout.md --out requirements.json
bun src/cli/main.ts capture --request "Keep the full total visible." --ref "Checkout ticket" --state checkout --viewport desktop --out requirements.json
bun src/cli/main.ts capture --preserve "The total stays visible." --confirmed-by "Design owner in ticket 26" --state checkout --viewport desktop --out requirements.json
```

- **Brief.** Use the structured format below or a simple Markdown checklist with an optional title and one top-level dash bullet per promise. Supply the independently approved document hash with `--sha256` when available. Caliper also records a digest of the supplied text. A digest alone cannot prove someone approved it.
- **Conversation or ticket.** Use one exact commitment per line. Include only the approved text. Use `--ref` to name the ticket or decision. Ask only when a choice would change what counts as a pass.
- **Existing interface.** Inspect it before editing. Suggest behaviors worth preserving. Wait for confirmation of each before capture. `--confirmed-by` records the authority or decision link supplied by the agent. Caliper cannot authenticate consent.

For plain text and checklist input, each line becomes a required promise. Defaults cover the state named `default`, both mobile and desktop, and measurement evidence. Set `--state` (one name or a comma-separated list), `--viewport`, `--surface`, `--consumer` and `--verify` to reflect the actual scope. Use `--verify browser` for an interaction or `--verify measure,rendered` to require both geometry and screenshot review. Different scopes need separate cases or the structured format. The structured format retains its own scope, readings, wrong builds and reviewer questions.

## Keep the source independent

Capture creates the requirements file and prints the DVL header. Use that header with the new entry. Refer to the generated promise IDs with `@cite C1`, `@cite C2`, and so on. The built-in `literals 1` profile needs no file. If you use approved role names, pin your own profile and pass `--profile` instead.

Commit the requirements and DVL together. Use the same files for future runs. Repeating capture with identical inputs is safe. A different source needs a fresh output path. Review the difference before updating the DVL. Plain captures include a content revision covering every promise and its routing. For a structured brief increment its revision when it changes. The compiler checks citations, revisions and evidence kinds. Read the reconciliation report for missing coverage.

## Generate from a structured brief

Use `capture --brief` or import `obligationsFromBrief(body, { consumer, sha256 })` from `caliper/workflow/brief-obligations`. The library expects a hash pinned independently of the code under test. A document name such as `CHECKOUT` works in place of a numbered brief.

The supported Markdown template begins with frontmatter containing one numeric
`Revision` and the document title. Here is a small example with a measured
heading and a question for a reviewer.

```md
---
Revision: 3
---
# DSB-9000: Inbox
### Contract (must match)

- **C1** `[introduced:r1][surface:header][state:all][where:all][verify:measure,rendered]`
  The heading identifies the digest.
  - Reading:
    - It says "Daily digest" on one line.
  - Wrong builds:
    - title: the heading says "Weekly digest".
  - Reviewer-only: Is it the first thing the reader notices? Argument: Visual hierarchy requires judgment.

### Illustrative (do NOT treat as spec)
```

The clause supplies all the kinds, surfaces, state words and layout tags. The
frozen revision above is `r3`, even for a clause introduced at `r1`. Only the
reading authorizes text quotes. The wrong example cannot supply a reference.
A reviewer question ends in punctuation before `Argument:` or `No measurement`.
Generation stops if the brief adds separate amendments, an `Obligation IDs`
section or a definition outside the contract's top-level list. Resolve these
cases in a reviewed source register. Code samples and qualified references
in a verification table cannot introduce a claim.

For an execution split, `partitionsOf` routes whole obligations and checks that
the union accounts for every clause. The legacy Doc Components example uses
its own pinned export parser and these same routing checks. Existing reviewed
lists remain valid, including outcomes and limitations that a brief alone
cannot infer.

## Shape

```json
{
  "schema_version": "1",
  "ledger_ref": "sample-controls",
  "obligations": [
    {
      "source_obligation_id": "DSB-9201:C-legacy-3",
      "source_revision": "pages-v1",
      "complete_meaning": "Center the page controls. Each labeled button must switch pages and have a touch target of at least 44 pixels.",
      "applicability": { "surface": "page-indicator", "state": "mobile-rest", "viewport": "mobile", "consumer": "storefront" },
      "verifier_kinds": ["measure", "browser", "rendered"]
    }
  ]
}
```

| field | required | meaning |
|---|---|---|
| `schema_version` | yes | always `"1"` |
| `ledger_ref` | yes | where the ids come from — the frozen register or an approved checklist. A path or doc reference; the engine copies it into every run result as `obligation_list_ref`. |
| `note` | no | the author's free-text remark on the whole list (why it is empty, which register it was cut from). Nothing reads it. Any other unknown top-level key, `_note` included, refuses the list. |
| `obligations[].source_obligation_id` | yes | Stable ID of the promise. Each DVL assertion must cite at least one listed ID. |
| `source_revision` | yes | Revision of the frozen wording. The DVL citation must match this value. |
| `complete_meaning` | yes | the promise **in the source's own words**, complete. Not a paraphrase, not the rule's paraphrase. The row carries it so a reader never has to open the DSB to know what was claimed. |
| `reading` | no | the clause's text **exactly as the brief writes it**, the only text a text form's `{ quote }` value is checked against. See *The reading* below. |
| `reviewer_only` | no | the clause's `Reviewer-only:` text **exactly as the brief writes it, without its argument**: the part no rule can state, which the clause's `rendered` and `perceptual` rows judge. See *The reviewer-only part* below. |
| `applicability.surface` | yes | the named region of the product the promise is about (`page-indicator`, `doc-page`, `stage`). Free text, but use the same word the DSB uses. |
| `applicability.state` | yes | the state the promise applies in (`mobile-rest`, `first-run`, `gesture`). Must be a state the binding declares if any `measure` rule is to run; a state no binding can reach yields `state-unreachable` rows, which is correct. |
| `applicability.viewport` | one of `viewport` or `where` | `mobile` \| `desktop` \| `both` \| `any`. Or write `where` + `width` + `text_size` instead, never both (*Where an obligation applies* below). |
| `applicability.consumer` | yes | which consumer this listing is for (`storefront`, `calibration`). A rule whose `applicability.consumer` differs cannot close this obligation. |
| `verifier_kinds` | yes, ≥1 | the kinds of evidence that can prove it: `measure`, `browser`, `rendered`, `perceptual`. See below. |
| `not_applicable` | no | `{ authority, rationale }` — a **source-approved** scoping-out. The engine transports it as a `not-applicable` row (never a pass, never counted as verified). `authority` must name who approved it; empty strings are rejected. |
| `unsupported_by_engine` | no | `{ limitation, supporting_evidence[] }` — the engine's vocabulary cannot decide this kind. It applies to each `measure`/`browser` kind of the entry that no rule covers: that row is `unverified: capability-unsupported` with the limitation text, and the supporting-evidence pointers (a smoke script, a unit test) are recorded beside it. A kind that has rules is judged by them as usual. The engine never passes an unsupported row; cite a passing test that covers the same promise. |
| `metadata_origin` | no | free text recording how this entry was derived (e.g. `freezing-consumer-derived (register 2026-09-12)`). |

### The reading

```json
{ "source_obligation_id": "DSB-9202:C12", "source_revision": "r4",
  "complete_meaning": "The card shows only the plan title and its due date. (agent note: covers the compact card too)",
  "reading": "The card reads the plan title \"Quarterly plan\", then \"due\", then its due date, and nothing else.",
  … }
```

Write `reading` for every clause a text form cites with a `{ quote }` value. Copy it from the brief,
not from the page and not from the rule. A text form's quote loads only when it equals, normalized, the
whole of one quote in the reading of a clause the rule cites; otherwise the rule is refused,
`value:not-quoted` ([contract](contract.md#where-a-value-comes-from)). A quote of the reading is the text
between a matching pair of straight double quotes, curly double quotes or backticks, on one line. So
`"Quarterly plan"` and `"due"` above are quotes, and `plan` or `Quarterly` alone are not.

`complete_meaning` is never searched for quotes, because it may carry agent annotations, and a value
quoted from them would be an agent quoting itself. A clause with no `reading` supplies no quote, so a
`{ quote }` citing only that clause does not load. Every other field and every other rule is unaffected
by `reading`; an obligation list written before it decodes as before.

### The reviewer-only part

A clause may carry both a reading and a reviewer-only half. Copy the brief's `Reviewer-only:`
sub-item into `reviewer_only`, without its argument for why no number exists. A reviewer packet for that
clause then asks only that part ("is the following perceptible? Judge only this part of the claim: …"), and
names the row's `reading` as what the engine's rules measure, so the reviewer neither fails nor leaves
`unverified` a row over a value a rule already measured. The packet still carries `complete_meaning` as the
source claim, for context. A clause with no `reviewer_only` is asked whole, as before; a wholly reviewer-only
clause writes `reviewer_only` and no `reading`.

## Where an obligation applies: the where, width and text-size words

An obligation says where its promise applies in one of two forms: the legacy `viewport` word, or
the words a brief's clause carries. Copy the clause's tags verbatim, with no translation: `[where:…][width:…][text_size:…]` become the fields of the same names, and an older
clause's `[viewport:…]` stays the legacy `viewport`. Leave out a `width` or `text_size` the clause
does not tag, so the default applies.

```json
"applicability": { "surface": "figure", "state": "rendered", "where": "all", "width": "independent", "consumer": "doc-components" }
```

| word | values | meaning |
|---|---|---|
| `where` | `all` \| `mobile` \| `desktop` \| a list of layouts | the layouts the promise applies in |
| `width` | `independent` \| `by-layout` (default) \| `by-width` | how much the width can change the answer |
| `text_size` | `independent` (default) \| `by-size` | whether the browser's text size can change the answer |

A text size is the browser's default font size, an integer in CSS px, and 16 is the default. The run sets it with the browser's own font-size setting, so `rem` lengths and `rem`
media queries move as they do for a reader. `by-size` is captured at every listed size
and `independent` at 16 only; a capture's layout follows its px width at every size. The engine suite holds controls for each.

The legacy words are aliases: `mobile` and `desktop` are that layout at `by-layout`;
`both` is `all` at `by-layout`; `any` is `all` at `independent`. Writing `viewport` beside any of
the three words, writing neither `viewport` nor `where`, or an empty or repeated `where` list blocks
the run (exit 2), as an undecodable list does.

**Row labels.** The rows an obligation yields keep the labels they always had, so stored judgments
keep their keys:

- an every-layout `independent` obligation is one row labelled `any` (an `all` + `independent`
  obligation is the retrofitted `any`);
- any other obligation is one row per layout in its `where`, labelled `mobile` or `desktop`, so
  `both` and `all` + `by-layout` give two rows;
- a `by-width` obligation is still one row per layout, never one row per width: the row is judged at
  every listed width of its layout, and when several captures were judged its `observed` is keyed by
  capture (`375x812`, `1280x720@20px`).

A routed or transported row (`rendered`, `perceptual`, `not_applicable`) is not split per layout and
carries one label: `both` for every layout at `by-layout` or `by-width`, `any` for every layout at
`independent`, the layout otherwise.

**Keep one obligation per promise.** A DVL rule can serve several clauses at once. Write `C1,C2 target-height` to cite two clauses with the same
height requirement. Each keeps its own scope, evidence and verdict. See
[how to cite several clauses](contract.md#citing-several-clauses).

## Outcome matrix entries

A feature that promises a normal outcome, a designed-failure outcome and an invalid-input outcome is
evaluated as an **outcome matrix**: one entry per class in the same list, each citing its own product
promise (`source_obligation_id`s must be distinct — rules and reconcile keys are keyed by source id),
each carrying an `outcome` block:

```json
"outcome": {
  "outcome_class": "healthy" | "induced-fault" | "invalid-input",
  "expected_outcome": { "state": "<binding state>", "faces": { "rendered": "<subject>", "error": "<subject>", "diagnostic": "<subject>" } },
  "closing_asset": { "asset_id": "<binding observed_assets id>", "expected_sha256": "<sha256 of the served bytes>" },   // healthy only (required)
  "supporting_evidence": [ { "family": "injected-result" | "fake-worker" | "source-compile" | "build-completion" | "asset-url-assertion", "ref": "<test or artifact>" } ],
  "fault_trigger_ref": "<binding fault_triggers id>", "healthy_control_ref": "<the healthy entry's source id>",   // induced-fault only (required)
  "invalid_fixture_ref": { "fixture_id": "<id>", "fixture_hash": "<sha256>" }                                        // invalid-input only (required; no faces)
  // invalid-input only: "expected_outcome": { "state": "<binding state>", "absent": ["<the rich widget subject>", "<the error face subject>"] }
}
```

The class is DECLARED and never inferred from what was observed. `expected_outcome.state` must
equal the entry's `applicability.state` — the rules are judged and the class decided on ONE
snapshot (the validator rejects a mismatch AND `evaluate` refuses it as `contract-invalid`, and a
rule of an outcome entry addressing another state is `applicability-mismatch`; otherwise error-face
rules judged on the fault state could pass while the clean healthy state closes the row). `faces`
are binding subjects the classifier keys on, and it keys on them POSITIVELY: a healthy
row needs its `rendered` face resolved AND rendered — a layout box and css-visibility (a blank,
pending, or `display:none` face is `fail: rule-violation`, not a pass on asset delivery), an
induced-fault row needs its `error` face likewise rendered under the applied trigger, and an invalid-input row names in `expected_outcome.absent` the subjects that must resolve
0 — an Absent rule on some other element does not stand in for them. `closing_asset.asset_id` must be a declared `observed_asset` of the binding
under evaluation — checked at `prepareRun` AND again in `evaluate`, so a snapshot collected under
another binding cannot close. `invalid_fixture_ref` is compared to the snapshot's manifest
(`fixture_id` + `fixture_hash`); a mismatch terminates `unverified: contract-invalid`. The refinement is by class: a healthy entry can never name a fault trigger; an
induced-fault entry must name its trigger AND its healthy control on the same surface/consumer (the
control's `source_revision` is its own claim's and need not equal the fault entry's, so a control may
come from another document); an
invalid-input entry declares its fixture identity and must have a rule declaring each of its
`expected_outcome.absent` subjects `absent` (presence is then a `fail`, never a silent unverified). `prepareRun` blocks a malformed
matrix as `obligations-invalid`.

How rows terminate (spec-0409 §4.3): healthy + rendered + rules pass + the declared asset delivered
200 with the declared hash AND a Worker started from it → `pass` (`evidence.evidence_class:
closing`, `evidence.served_asset`; a `fetch()` of the genuine bytes with `worker_started: false`
is `closing-evidence-missing`). For a `boundary: "module-script"` asset `worker_started` is not read; instead the row passes only on a record delivered 200
with the declared hash AND `resource_type: "script"` (a load of the bytes as code; `fetch`, `xhr` and
a record with no resource type do not count) AND `module_evaluated: true` (the page's JS coverage saw
the module's code run — a `<link rel="modulepreload">` reads `script` but evaluates nothing), AND the `faces.rendered` subject drew — each resolved
element holds at least one drawn mark and some rule of this obligation × kind lists the subject. The
closing evidence then carries `evidence.drawn_marks`, one count per figure element in element order.
Any missing part is `closing-evidence-missing` with one diagnostic naming every missing part; a zero
or absent count is never a `fail` (the collector cannot see into a canvas or a closed shadow root);
healthy + the declared error face observed → **`fail`, `outcome.failure_tag: ambient`** (the diagnostic
text is captured — this would be a false pass); healthy + rendered but the asset not
delivered / wrong hash / not observed → `unverified: closing-evidence-missing` (every supporting family
listed as `can_close: false`); healthy under a state that applied a fault → `unverified:
contaminated-state`; induced-fault + no applied trigger record for its own state → `unverified:
trigger-unrecorded`; induced-fault + trigger applied + rendered face → `fail: trigger-ineffective`;
induced-fault + error face + diagnostic/retained-source rule fails or region absent → `fail:
rule-violation`; invalid-input → the declared-absent rule decides. A fault-row pass never closes a
healthy row.

## Choosing `verifier_kinds`

For a brief whose clauses carry readings, the kinds come from the clause: the claims
of its `Reading:` are `measure` or `browser`, and its `Reviewer-only:` half is `rendered` or
`perceptual`. Copy them, and check them against the clause's `[verify:]` tag; a tag that disagrees is
a hole for the brief's owner, not a choice for the list's writer. The guidance below applies to the
clauses of a brief written before readings, and to that check.

Ask, for each promise, what could actually prove it.

- **`measure`** — geometry or computed style at a confirmed state and viewport: sizes, alignment,
  containment, order, text in a named region, stability across a transition, a role's type
  values, a color. The engine decides these. If you list `measure`, the contract must have at
  least one rule for the obligation, or the row is `unverified: subject-missing (no rule …)`.
- **`browser`** covers observable behavior such as presence, keyboard focus and the
  result of activating a control. Use a transition when the claim needs evidence
  from both sides of the action. For a promise outside the available operators,
  such as memory across sessions, supply `unsupported_by_engine` and cite the
  supporting test. The verifier leaves the unsupported row unverified.
- **`rendered`** — "does it look right": placement, hierarchy, that it reads as a pager. The
  engine routes these (`capability-unsupported: routed`); an independent reviewer closes them from
  screenshots and live interaction.
- **`perceptual`** — "does a reader see the relationship without reading every mark". The engine
  builds a blinded packet (claim, approved reference, screenshot, reader question) for the
  independent reviewer. Without an answer the row is `unverified: reviewer-unavailable`.

A promise often needs more than one kind. C-legacy-3 above needs `measure` (the type and target
sizes), `browser` (a tap switches pages), and `rendered` (centered, reads as an indicator). List
all of them — an omitted kind is an omitted row, and nothing downstream will ask for it.

## Rules of thumb

- **One promise, one entry.** Do not merge two promises to save rows; the row is the unit the
  ledger and reviewers reason about. A law may cite several clauses (ADR-0094:D37), and still meets
  one entry per clause.
- **Never edit an entry to make a run pass.** A row that fails is information about the product;
  a row that is unverified is information about what the engine or the binding cannot yet do.
  Change the product, the binding, or the engine — or scope the promise out *with authority*.
- **Keep the requirements alongside the contract.** Keep the revision used for each run so reviewers can compare the original promises with the reported rows.
