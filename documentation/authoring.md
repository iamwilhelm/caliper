# DVL 2 quick reference

Use only semantic names from the task or your bindings. Never copy values from these unrelated examples. Read the task scope first, then its brief. Start with the observation that distinguishes the intended result from a plausible mistake. Use the fixture inventory for counts and record keys. A missing observation means unknown. For a union of selectors verify every intended branch. Never copy a measured value into an expectation.

```dvl
@cite C1 {
  @state ready, expanded {
    every item { height: >= 44px; }
    label { span-x: container ± 0.5px; }
  }
  @desktop {
    @from ready after expand {
      save, cancel { movement: unchanged ± 0.5px; }
      title { x: unchanged ± 0.5px; }
    }
  }
}
```

- Inside a state, use one subject per match or a comma list. Repeat `every` for each plural subject. Use `@within row 1 { ... }` for a single keyed row or replace 1 with its exact count. Related peers each need one match **inside each row**. Previously opened rows may stay open. For different records per state write `@rows short within item 1, long within other-item 1 { ... }` inside a citation. This replaces both @state and @within. Never put @rows under @state.
- `@mobile` and `@desktop` restrict layout. Use the requested evidence kinds for each clause. If only one is requested, omit the evidence wrapper. If two evidence kinds are required, put copy and accessible names under `@browser` and geometry and appearance under `@measure`. The fixture action owns its destination. Never add a destination inside a transition. On a transition use `count: 0 -> 1;` for a newly focused subject. An absence check uses `count: 0;` on a subject selecting the forbidden case.
- `span-x: start to end ± 0.5px;` pins the two outer edges separately. Use `center-y: peer ± 0.5px;`, `right-of: peer;`, `above: peer;` or `gap-above: 8px from peer;`. Order alone permits other content before or after. For a flush first or last item check `align-top` or `align-bottom` against its container. For a whole item in a row check `inside: row;` too.
- Keep strict limits strict. Only use a tolerance on the measurement the brief allows it for. Separate order checks by state when the list of parts changes.
- Appearance accepts `background: transparent;`, `border: none;`, `shadow: none;`, `outline-style: none;`, `border-color: #345678;`, `border-width: 2px;`. A single border color covers all four sides. A background color shorthand also rules out image layers. Use `background-color` to allow images. Measure the actual height with `height: <= 160px ± 0.5px;`, internal scrolling with `overflow-y: one-of(auto, scroll);` and horizontal excess with `overflow-x: 0px;`.

```dvl
@cite C2 {
  @rows short within item 1, long within other-item 1 {
      heading, folder, filename { count: 1; }
      heading { visible-text: exact record title; }
      folder { content: exact record path all-but-last-segment; }
      filename { content: exact record path last-segment-with-slash; }
      details { content-order: heading, description, footer; }
      footer { content: word "page"; content: integer record number; }
  }
}
```

- `content` checks text in a CSS-visible region, even if scrolled or clipped. Use `visible-text` when it must also pass visibility checks. For readability also check the approved contrast and size, for example `contrast: >= 4.5;` and `font-size: 16px;` when the brief requires those thresholds. `content-order` requires only the listed nonempty parts in that order. `visible-order` adds visibility. Do not use content-order for a line that also contains separators outside its parts. When the brief specifies a sequence, check both its content order and its visual geometry.
- When the brief requires exactly one of each part in a record, assert `count: 1;` inside its row. The row count constrains records. A text or geometry check on one part can become unverified on duplicates. Inside `@rows` or `@within`, use the bare name for that part's record text and layout comparisons, even if its binding uses `every`. Share only what is identical between records.
- Quote only approved literals. A quoted literal alone in content or visible-text means exact. Exact text may use `record body.id first-chars 6`. A split path must preserve the slash. Use `last-segment` only for a bare filename. A word check can accept extra directories. For a single region use `content: exact record path;`.
- For exactly two accessible controls use `group { @accessibility { button: exact "Save"; button: exact "Close"; } }`. Each listed level requires exactly those accessible nodes, in order. To check only part of a list, add `match: subset;` inside `@accessibility`. Use `count: 1;` for a unique DOM subject. For exact displayed copy use `text: "Save";`.
- Write missing selectors in bindings.dvl, for example `@bind { title: @hook(title); every item: :ref(row); }`. A selector alias uses :ref(name). Use @hook(name) only for an actual hook. A union of two surfaces must resolve both. Do not duplicate bindings. Keep the full fixture and earlier coverage. See dvl.md for the CLI and contract.md for specialized operations.
