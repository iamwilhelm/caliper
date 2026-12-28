# Bind a DVL case to a page

In DVL 2 a binding tells the collector which elements to observe and how to reach a state.
Rules decide what those observations mean. Product data stays in the app fixture.
Write the declarations alongside the [checks](dvl.md#write-one-case), or
[import shared declarations](dvl.md#share-declarations). The compiler validates
one combined mapping before launching Chromium.

## Shape

```dvl
@binding conversation for messaging {
  inventory: main;
  readiness: fonts-raf2-stable:v1 8000ms;
}
@selectors { panel: [data-panel="conversation"]; }
@bind within panel {
  send: button.send;
  messages: [role="log"];
}
@scene ready {
  navigate: conversation;
  confirm: send count 1;
}
@scene sent { confirm: messages attribute data-status "sent"; }
@action submit {
  keys: Enter on send;
  to: sent;
}
```

Use `@scene` to reach and confirm a state and `@state` to specify what must hold
there. `@action` gives the trigger and destination for a measured `@from` transition.
Use [setup](dvl.md#prepare-a-state) for steps that only prepare the page.

The case supplies the contract ID. Omit `for CONSUMER` to inherit its `consumer`
header. When checks explicitly name a different consumer, verification reports
the mismatch. Use a double-quoted string for a name with whitespace.

The in-memory binding has these fields.

| field | meaning |
|---|---|
| `binding_id` | identity; every row records it under `inputs.binding_ids`. |
| `contract_id` | the contract this binds. |
| `consumer_id` | must equal `applicability.consumer` on the rules and the obligation list — a renamed consumer makes every rule `subject-missing`, which is the intended outcome of pointing a contract at the wrong product (pack case `missing-consumer-binding`). |
| `subjects[]` | one per semantic id the contract (including its expansions) names. |
| `states[]` | every state a rule's `applicability.state`, a transition's `from`/`to`, or an action's `expected_after_state` names. |
| `actions[]` | every `action_id` a transition names, plus any action that *reaches* a requested state from another declared state. |
| `native_control_inventory.scope_locator` | the governed region for R21 (below). |

## Subjects

```dvl
@bind { dot-shop: button:text-is("Shop"); }
```

- `locator` is a Playwright locator string: CSS, `:has()`, `:text-is()`, `:not()`, attribute
  selectors, comma lists. It is resolved with `page.locator(locator).elementHandles()` — every
  match, never the first.
- The default is one match. Use `every NAME:` for one or more, `exactly N NAME:`
  for a fixed count or `absent NAME:` for none.
- `expected_cardinality` is how many matches this consumer *should* produce: `one`,
  `at-least-one`, `exactly N`, or `absent`. The collector records the actual count; the rule's
  own cardinality is what gets enforced at evaluation. Keep the two in agreement (a rule that
  requires `one` over a subject bound `at-least-one` will be `subject-ambiguous` when two match).
- **Prefer what the product already exposes:** ARIA (`button[aria-label="Workspace menu"]`,
  `[aria-current="page"]`), visible text for a present subject (`button:text-is("Shop")`), structure
  (`:has(> …)`).
  Class names can change during a refactor. When nothing stable identifies an element, add one
  `data-design-subject="<semantic-id>"` attribute to the component and bind to that and mention it in the DSB so the hook is understood as part of
  the design contract, not decoration.
- **A subject declared absent is not found by its text**. An absent subject has no
  element to identify, so a text test in its locator could only find it by its words, and a stray
  element with other words would read as "absent". The binding does not load for the contract (exit 2,
  `binding:text-test-on-absent`, one per subject, naming the subject, the test and the declaration). A
  subject is declared absent by a rule that names it with cardinality `absent`, by its own
  `@bind { absent NAME: SELECTOR; }`, or by a `presence-transition` rule expecting a count of
  0 before or after. The text tests are `:has-text()`, `:text()`, `:text-is()`, `:text-matches()`, the
  `text=` and `internal:text=` / `internal:has-text=` / `internal:has-not-text=` / `internal:label=` /
  `internal:attr=` engines, `xpath=` (or a segment starting with `/`), `role=…[name=…]`, and the attribute
  selectors `[aria-label]`, `[title]`, `[alt]`, `[placeholder]` and `[value]`. A test counts anywhere in the
  locator, inside `:has()`, `:not()` or `:is()` and on either side of `>>`; text inside a quoted attribute
  value is not a test. A locator whose quote never closes cannot be read, and is refused the same way.
  Find an absent subject by its structure or an identity hook instead: `indicator-dots` is
  `[data-design-subject="page-indicator"] > button`, so a desktop indicator drawn with any labels still
  resolves and fails `indicator-absent-on-desktop`.
- **A present subject may still be found by its visible text**: `dot-shop` above is
  `button:text-is("Shop")`. The check reads only subjects declared absent.
- **No locator names a judgment attribute**. A judgment attribute is a `data-design-*`
  attribute through which the product states a judgment the browser can measure; binding to it lets the
  product grade itself. The closed list today is `data-design-overflow`. A subject `locator` or the
  `native_control_inventory.scope_locator` that names one in an attribute selector does not load (exit
  2, `binding:judgment-attribute`, naming the subject or the scope). Identity hooks load:
  `data-design-subject`, `data-design-key`, `data-design-scroll`, and any hook a product adds that names
  what an element is. Measure the judgment instead (`overflow_x_excess_px` for overflow,
  `scroll_position_x` for the scroll position; see [contract](contract.md)).
- Two conventional subjects: `page` (`html`) for page-level measurements such as horizontal
  overflow, and `body`.
- State-dependent subjects are bound by the observable that distinguishes them, not by which
  element the author expects: `dot-active` is "the dot with `aria-current="page"`", not "the first
  dot". Use the current-page attribute even when the default page changes.
- **Model-expanded subjects** must all be bound: the region, each cell / row / column / group id
  from a map model; each `lane-<actor>`, `arrow-<id>`, `arrow-<id>-start`, `arrow-<id>-end`,
  and each row from a sequence model. In the fixtures these are `data-subject` attributes; a
  product consumer would use its own structure.

### Keyed scopes

A subject a rule uses as its `for_each` scope may declare a key, so each scope element can be matched
with its own fixture record:

```dvl
@bind { every read-row key messages call_id: [data-design-subject="read-row"]; }
```

Use `key TABLE FIELD ...` with a separate word per path segment. For example,
`key messages body arguments path` descends three levels and `key messages "a.b"`
reads one column named `a.b`. Use `@bind within NAME` to restrict the locator to a shared selector.

- A scope element's key is the value of its **`data-design-key`** attribute. The name is fixed; the
  product renders it (for a read row, the tool-use id).
- The records are the rows of the fixture's `table`. In a base-URL run the engine keeps the
  `rows.tables` of the fixture payload it already fetches; in a `--fixture` run it reads the
  engine's calibration registry; a `--url` run has none. The engine reads no product schema.
- `field` is a path: a column, then zero or more object keys. A step whose value is a string
  holding JSON text is parsed and descended into, so `["body", "arguments", "path"]` reaches a
  value inside JSON inside JSON. No path takes an array index, a wildcard, a filter or a join. A
  record's key is the value at `field` when it is a string; a number is no key. Keys compare by
  exact string equality.
- Each problem is a run diagnostic, never a skip ([running](running.md#what-a-run-writes)): an
  element without the attribute, a key no record holds, a key two elements share, a key two
  records share, and a fixture that gave the run no records. The element is still judged by every
  rule that does not read its record; only a rule that reads the record is unverified for it.
- **Find an element by its key** when its accessible name is what a rule checks:
  `[data-design-key="toolu_01…"]` keeps the row even when its name is wrong, so the name rule fails
  alone instead of every rule on the row reading `subject-missing`. `data-design-key` is a name a
  locator may use.
- A data-change step that adds a row after load gives it a key the fixture's checked-in
  rows do not hold, so it reports `key:no-record`.

## States

A state is an **observable condition**, entered by setup steps and proved by a confirmation the
collector evaluates on the live page. The label is never trusted: a snapshot is taken under a
state's name only after its confirmation holds, and if it never holds the rows for that state
are `unverified: state-unreachable` with what *was* observed.

```dvl
@scene mobile-rest {
  viewport: 375 812;
  harness: demo-login;
  capture: gutter-band;
  readiness: fonts-raf2-stable:v1 8000ms;
  confirm: gutter-band count 1;
}
```

Use `state-entry: per-layout;` in `@binding` when crossing a responsive
breakpoint remounts the page. Each layout then starts in a fresh context and runs its
own ordered setup and actions. One worker runs those contexts serially. With two
workers they can run together. A state with a viewport step starts at the requested
widths in that layout when possible. Assertions and paired states still contribute
every required capture. Without the option the verifier enters at the widest
requested width and resizes for subsequent observations.

The optional `capture: SUBJECT;` changes screenshot framing only. A state may
override the default readiness policy and timeout once.

- Ordered setup steps
  - `viewport: WIDTH HEIGHT;` — sets the context viewport (the run's `--viewport` sets
    the initial one; this step is what a state declares).
  - `harness: ID;` — names the login/seed routine this state needs. The
    routine itself is a **module the project owns**, passed to the CLI as `--harness <path>`; it
    exports `harness_id` and `apply(page, baseUrl, timeoutMs)` returning
    `{ ok: true, value: { path } } | { ok: false, error }`, and must never throw. The engine
    checks the module's `harness_id` against the step's; a missing or different harness is
    `producer-unavailable`. The collector never sees it (no credentials cross that boundary).
    For example, a test login harness can sign in with a seeded account and then visit the run's `--url`.
  - `navigate: FIXTURE;` — names the fixture for the record; the run's
    `--url` / `--fixture` decides the document.
  - `data-change: ID;` — asks the page to apply one of its
    fixture's named changes, after the state is reached. See "Steps that act on the page" below.
  - `scroll: SUBJECT DY [DX];` — scrolls one declared subject by a
    distance, after the state is reached. See below.
- `readiness` — both policies wait for fonts, two animation frames and three consecutive
  matching samples of geometry and painted style without running animations. A state
  that never settles within the deadline is `unverified: readiness-timeout`. Use
  [application readiness](#application-readiness) for fixtures with deferred work.
- `confirmation` — one of three observations, evaluated on the page:
  - `confirm: SUBJECT count N;` — the subject resolves to exactly n elements (`count: 0` is how
    the desktop state says "no gutter band");
  - `confirm: SUBJECT attribute NAME "value";` — the subject's first element has that attribute
    value;
  - `confirm: SUBJECT text "value";` — the subject's first element's trimmed text equals it.

  Choose a confirmation that **distinguishes** the state from its neighbors. If two states'
  confirmations hold at once, the run records a `state-ambiguous` diagnostic and takes the
  first declared — write confirmations so that never happens.

### Keep state identity separate from copy

Suppose an application has finished rendering a failed release. The fixture
acknowledges that rendering has settled. A state attribute identifies which
result the application rendered. The assertion checks what the user sees.

```dvl
@binding release {
  inventory: main;
  readiness: app-ack-stable:v1 3000ms;
}
@bind {
  panel: [data-panel="release"];
  notice: [data-design-subject="release-error"];
}
@scene failed {
  navigate: release-failed;
  confirm: panel attribute data-phase "failed";
}
@state failed {
  @cite C8 {
    notice { text: "Couldn't clear this copy. Try again."; }
  }
}
```

If `notice` is mounted only for this failure, `confirm: notice count 1;` also
distinguishes the state. A generic status element shared with loading and
success needs a separate state marker. Keep selectors and setup waits
independent of the words being measured.

For a direct entry or a state with `@prepare`, the compiler rejects
`confirm: notice text "...";` when a rule reads the same element's text.
It reports the rule, line, state and subject. This includes subjects sharing
the same expanded locator. Different selectors can still find the same DOM
node, so review these by hand. An incoming action does not exempt a state
that loads its own document. Two cases without `@prepare` retain strict
text confirmation when it can be the only evidence of an action. One is a
destination named by a transition rule from another state, with no
setup steps or matrix entry. A binding action alone is insufficient. The other is an editor confirming the exact single character sent
by its keyboard action. In those cases the verifier reports
`action-text-confirmation` in the check hints and run diagnostics if a text
assertion overlaps it. A wrong value can still prevent confirmation there.
If the page already shows those words before an arrival action, the state
is unreachable. The verifier cannot tell if the action took effect.

An edit runs after the state is confirmed. The settled snapshot must still
show the requested state, even at one width and after a transition.
A wrong label on a confirmed page can fail a check. Losing the state leaves
that capture unavailable. Each edit entry lists `collection_failures` from
its run, including failed clean comparison partners. Check `state_id` for the
affected state or `from|action` for the failed transition. A failure here
does not establish that the edit caused it.

### Application readiness

Use `readiness: app-ack-stable:v1 8000ms;` for a case or state that requires an acknowledgement. The verifier waits for the fixture
to install its handler, even when mounting finishes after the load event.
For `fonts-raf2-stable:v1`, a handler present at the check opts in automatically.
Otherwise the verifier retains its 350 ms quiet window.

Install the helper when the fixture mounts. Register each deferred render **when
you schedule it**, including the wait for data or a debounce timer. Resolve the
work after the resulting changes reach the DOM.

```ts
import { installFixtureReadiness } from "caliper/workflow/fixture-readiness";

const readiness = installFixtureReadiness(window);
onCleanup(readiness.dispose);

async function refresh() {
  await readiness.track(async () => {
    const rows = await fetchRows();
    await renderRows(rows);
  });
}
```

If the fixture intentionally renders a fault or retries a request, handle that
inside `track` and finish rendering the expected state before resolving. A
rejection that escapes `track` means rendering failed and blocks the fixture
until it remounts.

For a synchronous fixture, installing the helper after wiring the handlers is
enough. Unregistered future work is invisible to the verifier. Keep the quiet
window if your fixture cannot account for that work.

The verifier sends `window.__caliperReady` a fresh request with
`{ generation, phase, width, height }` on load and before each capture. The
handler returns the same generation once work has finished. A missing required
handler, rejection, stale generation, lost handler or viewport change fails
verification. A fresh acknowledgement replaces only the 350 ms wait.

When a served application requires this policy, the verifier sets
`window.__caliperRequestsReadiness` to `true` before navigation. A
fixture may start its independent preparation early. The flag itself never
acknowledges a load.

A harness places navigation and any required routing in `apply`. The load
budget includes the application's acknowledgement on the landed document.
For user actions that follow that mount, export an optional
`afterLoad(page, baseUrl, timeoutMs)` returning `Promise<Result<void, string>>`.
This step has its own setup deadline and counts toward total runtime. It must
stay on the acknowledged document. The verifier still requires the state's
confirmation and a fresh acknowledgement before measurement.

### Steps that act on the page: `data-change` and `scroll`

Some states exist only after something happens on the page: a result lands, a list is scrolled.
Two steps reach them. Both run **after** the state's arrival (its load, then its arrival action
if it has one) and **before** its confirmation, in the order written.

- **`data-change`** names a change id and nothing else. The engine calls the page's own protocol,
  `window.__designFixture.applyChange(change_id)`, and reads only its answer: `{ ok: true }`, or
  `{ ok: false, error }`. The change's writes live in the fixture, so no binding carries a product row and the engine names no product table. The step fails when the page has no protocol, answers `{ ok: false }`
  (an unknown change id, a write that touched no row), or throws.
- **`scroll`** names a subject the binding declares with cardinality `one`, and a distance in css
  px from where the subject is when the step runs: `dy`, and `dx` (0 when absent). A negative
  distance scrolls back. The subject must be the document's scrolling element (`html`) or a
  scroll container (`overflow` `auto` or `scroll`; `hidden` is not one) with room to move on each
  moved axis. The move is instant, so a page's `scroll-behavior: smooth` never animates past the
  read. The step fails when the subject is not exactly one element, cannot scroll on a moved
  axis, or ends more than 0.5 px from the target (a move past the end is clamped, and a clamped
  offset is never accepted). At load, a subject the binding does not declare, a subject not
  declared `one`, and `dx` and `dy` both 0 are refused.

What a step means for the captures:

- A failed step fails **every** capture of its state: one `unverified: state-unreachable`
  collection failure per planned text size, whose detail names the step, the change id or
  subject, and the page's error. No snapshot, record or screenshot is kept under the state's
  label, and the steps written after it do not run.
- **Load identity.** The run reads the document's `performance.timeOrigin` when the arrival
  completes and before the first step, and every capture of the state must be taken on that load.
  A page that reloads itself (a change persisted and reloaded, a resize that reloads) makes the
  capture `state-unreachable`, its detail naming the reload, even when the page shows the change
  afterwards. The snapshot records it as `environment.load_identity`, outside the snapshot id.
- **Scroll hold.** Before every capture of a scrolled state, at every width and text size, the run
  sets each scrolled subject back to the offset its step reached and confirms it within 0.5 px.
  A capture whose offset cannot be held (a narrower width whose content now fits) fails at that
  width alone. The snapshot records the offsets as `environment.step_scroll_offsets`, inside the
  snapshot id. A full-page screenshot re-applies the hold after its origin reset, so the pixels
  show the scrolled state.
  - Limit: a state with a `capture_subject` takes its screenshot with `locator.screenshot`, which
    may scroll the page to bring the subject into view. The snapshot still holds the step's offset;
    only the subject-framed pixels may not.
- A transition from a stepped state re-establishes it after its reset by its arrival **and then
  its steps**; a step that fails there fails the transition `state-unreachable`.

**When a run reloads.** A page that holds an earlier state's steps is
reloaded before the next state on its document, and the reload is counted as
`page_loads.step_resets`. To keep those reloads few, a stepped state moves to just after the last
step-free state on its document, so the step-free states are captured first; stepped states keep
their order among themselves, and a binding with no step runs in today's order with today's load
counts. A state with no document of its own is on the page it is reached from. A state that needs
another state's change must declare that change itself: it is never captured on a page an
earlier state changed.

What these steps do not do: they do not replay a reply stream, and they do not drive the
clipboard. C25 (the streamed reply) stays a QA script.


## Fault triggers and observed assets

Use `fault: TRIGGER;` in the applicable state. The trigger declaration owns the
request pattern and optional message. Use `assets: none;` or `triggers: none;` only
when an explicitly empty list matters to the consumer.

```dvl
@asset elk-layout-worker { url: "**/static/js/elk-layout-engine.js"; }
@asset figure-module {
  url: "**/figure-module.js";
  boundary: module-script;
}
@trigger elk-reject {
  fault: layout-rejection;
  mechanism: route-fulfill-stub;
  url: "**/static/js/elk-layout-engine.js";
  message: "induced layout rejection";
}
@trigger elk-stall {
  fault: layout-timeout;
  mechanism: route-abort;
  url: "**/static/js/elk-layout-engine.js";
}
```

An **observed asset** is a served dependency whose delivery the run records from the session's own
network events (URL, status, body sha256, whether a Worker started from it, and the request's
`resource_type`) into `environment.served_assets`; the healthy row's `closing_asset` names one of
these ids. Its optional `boundary` says how the dependency reaches the page, which decides what closes
the row: `"worker"` — the default when the key is absent, so every binding
written before the field means what it meant — closes on a Worker started from the delivered script;
`"module-script"` (code loaded on the main thread) closes on a `script` load of the declared bytes that
the page evaluated (the run starts the page's JS coverage before navigation when a module-script asset
is declared, and records `module_evaluated` on its records) AND a drawn, checked figure (`obligations.md` → "How rows terminate"). Any other value is a decode error
(a blocked run), never a Worker asset. The boundary names the dependency's kind; it judges nothing. A **fault
trigger** is data the CLI applies on the request layer BEFORE navigation, as a state's setup step
`{ "kind": "fault", "trigger_id": "elk-reject" }`: `route-fulfill-stub` answers the pattern with an
engine-generated Worker script (`register` → `{id, data: null}`, everything else → `{id, error: new
Error(message)}` — an Error instance, so the page's diagnostic is the message and never
`[object Object]`); `route-abort` aborts the request so the page's own deadline yields its timeout
face. Application is CONFIRMED from the session's records (route invocations + the stub-hash
response / the request failure) — never from the fact that the step was declared. A pattern that
would intercept the document (`**`, `*`, or one matching the navigated URL) is refused: a fault acts
on a served dependency, never on the authored source. No code enters a binding: the stub is generated
from `message`.

The run writes `trigger_records` (`state_id`, `trigger_id`, `applied`, `observation`,
`route_invocations`) into `design-verify.json`. A per-layout binding also records `layout`
on each receipt. A fault applied on one layout cannot prove it occurred on the other.
A screenshot with `confirmed: false` is diagnostic evidence only and cannot enter a review packet.
Two faults on distinct loads may share an error-face marker. Each requires
its own applied trigger record. Assert the diagnostic text separately so
a swapped message fails verification.

## Actions

```dvl
@action tap-doc { click: dot-doc; to: mobile-rest; }
@action focus-doc { keys: Tab; to: focused; }
@action save {
  keys: Enter on submit;
  to: saved;
  pending: status text "Saving";
  complete: status text "Saved" within 1000ms;
}
```

Use `click`, `hover`, `native-disabled-activate` or `keys: KEY [on SUBJECT];`.
An explicit keyboard target receives focus first. Optional response declarations
measure feedback. Declare `@scenario-ready { timeout: 2000ms; confirm: form count 1; }` for the application readiness gate. Under the action, use one of

- `immediate: status text "Saved";` for immediate feedback
- `pending` and `complete` together as above for asynchronous feedback
- `native-suppressed: STATE;` when a disabled control must leave a state unchanged

Visible feedback can use `style PROPERTY "value"` instead of `text "value"`.
Supported properties are `background-color`, `color`, `opacity` and `transform`.

- Performed through the browser's real input pipeline (Playwright), so pointer-capture and
  actionability semantics apply — an occluded target (a "new version available" banner over the
  dots) makes the action fail, which is recorded as `state-unreachable` with the reason.
- `expected_after_state` names a declared state; its confirmation is awaited after the action.
  The capture is `before` snapshot (state `from`, confirmed) → action → `after` snapshot (state
  `to`, confirmed). `stable-geometry` rules read both.
- The run also uses actions to **reach** a requested state: if `--state pressed` is asked for,
  the page is detected in `default`, and an action's `expected_after_state` is `pressed`, that
  action is performed first.

## Native control inventory (R21)

```dvl
@binding pager {
  inventory: nav[aria-label="Pages"];
  readiness: fonts-raf2-stable:v1 8000ms;
}
```

Every `button`, `a[href]`, `input`, `select`, `textarea`, `[role=button]` inside the scope that
is **not** a bound subject (and not inside a bound control) is reported as an
`unbound-native-control:<path>` row — `unverified: subject-missing`, "disposition required".
A control the contract forgot cannot hide behind the ones it remembered. Bind it, exclude it
with authority, or fix it. The scope must resolve to at most one region (more is
`contract-invalid`); zero is allowed, because the governed surface may be absent in some states
(desktop has no pager).

## Checklist before you call a binding done

- Every subject the contract and its expansions name is present; run against a fixture and read
  the `subject-missing` rows.
- Every locator is the most product-stable one available; class-name locators are listed in the
  PR as debt.
- No subject declared absent (by a rule's `absent`, its own `expected_cardinality`, or a
  `presence-transition` count of 0) has a text test in its locator. Present subjects may keep theirs.
- No locator, the `scope_locator` included, names a judgment attribute (`data-design-overflow`).
  Identity hooks such as `data-design-subject` are fine.
- Each state is identifiable on its document and under its applied triggers.
- Every action's target is a bound subject and its `expected_after_state` is declared.
- No key that is not in the schema. If you want to write "expect" in a binding, the thing you
  want belongs in the contract.
