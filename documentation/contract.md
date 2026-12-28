# DVL 2 check reference

[Start with a working case](dvl.md#write-one-case). Name the subjects in
the design, then [bind them](binding.md) when the page exists. The names in
the section headings below also appear in plans and reports. Inside a rule,
use declarations like `height: >= 44px;` and `color: $ink;`.

Use `@cite` when the verifier can assign the check ID. For a stable name
such as `target-height`, write `@rule target-height C1` inside the scope.
A named rule contains one declaration on one subject or one group of related
checks, such as `@geometry`. Commas in a citation list share the same check.
A later declaration cannot replace an earlier one.

### `absent` cardinality — declared absence

A missing observation stays unverified. A measured count of zero is a different result.
For a subject declared `one`, `at-least-one` or `exactly`, zero matches gives
`unverified: subject-missing`. To check that an element is absent, bind it with a
structural locator and test the count directly.

```dvl
@state desktop {
  fixture: pager;
  @rule indicator-absent-on-desktop C-legacy-12 [desktop measure] {
    indicator-dots { count: 0; }
  }
}
```

One stray match fails this rule. A recorded zero passes. Counts default to
browser evidence in named rules. Here the brief asks for a measurement.
To check both sides of an action use `dialog { count: 0 -> 0; }` in a
transition.

## Citing several clauses, where a rule applies, and a rule's states

These forms let one rule state a law that holds across several clauses, widths, text sizes and
states, instead of one rule per combination.

### Citing several clauses

The following rule checks the same height on behalf of two clauses.

```dvl
@state ready {
  @rule target-height C53@r3,C58@r3 [mobile] {
    trigger { height: >= $touch-target-min-mobile; }
  }
}
```

Short clause IDs refer to the document in `source:`. The offline commands
check each citation against the obligation list. For shared revisions and
longer pins see [scope and identity](dvl.md#scope-and-identity).

The two clauses share the rule ID and measurement. Each keeps its own coverage
and verdict. A failure only affects the clauses that cite the failed claim.

### Layout, width and text size

```dvl
@state rest {
  where: all;
  width: by-width;
  text-size: by-size;
  @rule label-in-every-size C1 { label { overflow-x: 0px; } }
}
```

Scope properties precede the first check. Use the following values.

| word | values | meaning |
|---|---|---|
| `where` | `all` (default) \| `mobile` \| `desktop` | the layouts the rule applies in. |
| `width` | `independent` \| `by-layout` (default) \| `by-width` | how much the width can change the answer: not at all, only across the layout breakpoint, or at any width. |
| `text-size` | `independent` (default) \| `by-size` | whether the browser's text size can change the answer. |

The obligation list can use a list of layouts or a `viewport` value
in place of `where`, `width` and `text_size`. A viewport of `mobile` or
`desktop` selects that layout at `by-layout`. `both` means all layouts at
`by-layout`. `any` means all layouts at `independent`.

A rule instance is judged on the **overlap** of its rule's and its clause's `where`, intersected
with the row's layout; an empty overlap is `viewport-mismatch`, as before. What it **needs** is the
stronger of the two width words (`independent` < `by-layout` < `by-width`) and the stronger of the
two size words (`independent` < `by-size`). A rule never weakens its clause, and a clause never
weakens its rule: a `by-layout` rule cannot close a `by-width` row on two widths.

What each word needs, in the instance's range:

- `by-width` needs every listed width (the contract's `widths`, below), each at its layout's
  default height (812 for mobile, 720 for desktop).
- `by-layout` and `independent` need the default width of each layout: 375x812 for mobile,
  1280x720 for desktop.
- With no `widths` list, every word needs the requested viewports instead, as before the list
  existed.
- `by-layout` and `by-width` also need every requested viewport in range, so a requested width with
  no capture leaves the row `unverified`.
- `independent` is judged at every capture in its range and closes on one. With no capture in range
  it is `unverified` with the collection's reason, never a pass.
- `by-size` needs every listed text size (`text-sizes`, below) at each of those widths. Any other
  size word needs 16 only. A rule judged in a state is judged at every text size captured there.

A capture's layout is its width at every text size: 767 is mobile and 768 desktop, whatever the size. A text size is the browser's default font size, set through the browser's own
setting so `rem` lengths and `rem` media queries move as they do for a reader;
the engine suite holds a control for each word.

### The widths and text sizes a contract lists

Set `widths: 320 375 767 768 1280;` and `text-sizes: 16 20;` inside
`@contract` when the design requires those dimensions.

Both lists contain distinct positive integers in CSS pixels. A `widths` list must
include 375 and 1280 for the two layouts, plus 767 and 768 on either side of the
layout breakpoint. Include both sides of any additional threshold named in the brief.
A `text-sizes` list must include 16. Use the source readings to justify every added
width or size.

A rule or clause that needs `by-width` requires `widths`. One that needs `by-size`
requires `text-sizes`. A missing required list blocks the run.

### A rule's states

Use `@state` with a state, a list or a named group. Use
`@from STATE after ACTION` for a transition. This mobile type requirement
applies in two states.

```dvl
@state default, advanced {
  @rule control-type C5 [mobile] { control { matches: $control-mono; } }
}
```

Under an obligation listed at one state,
the rule is judged in every state it names, and one state that breaks fails the row. Under an
obligation listed at several state words (`default,pressed`), the rule serves each cell whose state
it includes and is judged in that state only. A state the run did not request has no capture, so a
rule judged there stays `unverified`, never a pass on fewer states. An outcome entry is classified
on one state, so a rule whose states are anything but exactly that state is `contract-invalid`.

### Load refusals

Malformed source, duplicate rule IDs and unbound state or subject names block a run
before the browser opens. Offline `check`, `compile` and `explain` also reject
unknown clause IDs, unrequested verifier kinds, stale revisions and invalid individual rules. See
[how a run reports citation issues](running.md#what-a-run-writes). A rule-scoped
refusal gives its claims `unverified: contract-invalid` while sibling rules still run.
A contract-scoped refusal blocks the entire run with exit 2 and zero rows.

| refused | scope | code |
|---|---|---|
| a repeated clause in the rule header or on separate `cite` lines | rule | `citation:repeated` |
| `viewport` beside `where`, `width` or `text_size`; neither `viewport` nor `where` | rule | `where:both-forms`, `where:none` |
| an empty or repeated `where` list | rule | `where:empty`, `where:repeated` |
| an empty or repeated state in a state list | rule | `states:empty`, `states:repeated` |
| `text-sizes` without 16, or with a repeat | contract | `text-sizes:no-default`, `text-sizes:repeated` |
| `widths` without 375 or 1280, without 767 or 768, or with a repeat | contract | `widths:no-default`, `widths:no-breakpoint`, `widths:repeated` |
| a `by-width` need with no `widths` or a `by-size` need with no `text-sizes` | contract | `widths:missing`, `text-sizes:missing` |
| an obligation that writes `viewport` beside `where`/`width`/`text_size`, writes neither, or an empty or repeated `where` | contract (blocks, as `obligations-invalid` does) | `obligation-where:both-forms`, `obligation-where:none`, `obligation-where:empty`, `obligation-where:repeated` |
| a `within:` declaration with no `count` or an invalid count | rule | `for_each:count-missing`, `for_each:count-invalid` |
| an undeclared `within` scope or one repeated as a subject | rule | `for_each:scope-undeclared`, `for_each:scope-in-subjects` |
| a record read without a `within` scope or a binding key | rule | `record:no-scope`, `record:unkeyed-scope` |
| a line rule's shape (see [the line rule](#the-line-rule--parts-along-one-line)) | rule | `line:*` |
| a text form's shape, or a match value that is not a tagged source (see [text forms](#text-forms--what-a-region-says)) | rule | `text:*`, `value:*` |
| a text test in the locator of a subject declared absent; a judgment attribute in any subject locator or the `scope_locator` ([binding](binding.md#subjects)) | contract | `binding:text-test-on-absent`, `binding:judgment-attribute` |
| a `same-as` rule judged in its own other state (`state`, a `states` list holding it, or `states: "all"`) | rule | `same-as:self` |
| a `same-as` rule whose other state the binding does not declare | rule | `same-as:undeclared` |
| a `same-as` rule written on a `transition` | rule | `same-as:transition` |

## The operators

Geometry comes from the rendered page in CSS pixels after transforms.
The calibration case `transformed` declares a height of 44px but measures
22px, so its height check fails. Spatial assertions use viewport coordinates
and zero tolerance by default. Write `± 0.5px` on a relationship or
`tolerance: 0.5px;` in a grouped assertion for a half-pixel allowance.

### `numeric-range` — a measurement within bounds

```dvl
@state ready {
  @cite C1 { control { height: >= $touch-target-min-mobile; } }
  @cite C2 { page { overflow-x: 0px; } }
  @cite C3 { indicator-dots { count: 0; } }
  @cite C4 { @range button { width: 44px..64px; } }
}
```

Use an interval to check both bounds together. The examples check the
minimum control height, page overflow, absent indicators and button width.
Write `width` or `height` for the rendered rectangle. Use `content-width`,
`content-height`, `padding-width` and `padding-height` for the corresponding
inner boxes. Use `contrast: >= 4.5;` for a minimum text contrast ratio and
`drawn-marks: >= 1;` for SVG content. The following names describe the readings
in a report.

- `measurement`: `rect.width` · `rect.height` · `overflow_x_excess_px` (how far the subject's
  scrollable content exceeds its box horizontally — `0` on the `page` subject is "no horizontal
  page scroll") · `resolved_count`, and (collector `4`):
  - `overflow_y_excess_px` — the vertical twin, `max(0, scrollHeight − clientHeight)`, the document's
    on the root. Both excesses read whole-pixel scroll sizes, so an excess under 1 px can read `0`.
  - `content_box.width` · `content_box.height` (inside the padding — the content edge) and
    `padding_box.width` · `padding_box.height` (inside the border): the border box inset by the computed
    borders, and by the padding for the content box, in fractional px. A zero-size box measures `0`. The
    collector refuses the boxes — every box measurement is then `unverified: capability-unsupported`,
    naming the reason — when the box is not one fragment (an inline split across lines,
    `display: contents` or `none`), when it reserves scrollbar space (offset size beyond client size by
    more than the borders, with 1 px allowed for the whole-pixel sizes' rounding; an inline box's
    client size is 0, so its boxes refuse), or when it or an
    ancestor has a `transform`, `rotate` or `scale` that is not the identity, or a `zoom` other than 1.
  - `contrast_ratio` — the unrounded WCAG 2.2 ratio between the subject's text `color` and the one
    solid color painted behind it; write it as a floor:
    `{ "measurement": "contrast_ratio", "unit": "ratio", "tolerance": 0, "min": 4.5 }`. The backdrop is
    found by a walk from the element's own background up its ancestors (an open shadow root crosses
    to its host): layers that paint no box are skipped, transparent ones passed, translucent ones kept,
    and the walk stops at the first opaque one; the kept layers are composited from it upward, then the
    text with its alpha. Every color is read with the color keys' normalizer, so a `color(srgb …)` (what
    `color-mix()` computes to) or `oklch()` is `capability-unsupported`. The row is `unverified:
    capability-unsupported`, naming the reason and never a number, when the walk meets a background
    image or gradient, a rendering `::before`/`::after` that paints (a background, border, shadow, outline
    or generated content), no opaque layer before the root
    (the browser's default canvas is not one known color), `opacity` below 1, a `filter`,
    `backdrop-filter` or blend mode on the element or any ancestor, `background-clip: text` or a
    `-webkit-text-fill-color` other than `color`, an SVG element, or a subject with no painted box; or
    when the paint-stack sample at the element's center finds something that is not a layer of the
    walk painting behind it, between the element and its opaque layer — a background, an image, a canvas,
    video or iframe, an SVG, a form control, a border, a shadow, an outline, its own text, or a rendering
    pseudo-element of it that paints —
    or the walk passed an `absolute`/`fixed` layer and the center was not on screen. The observation names the composited colors (`contrast_colors`).
- `unit` must match the measurement: `css-px` for the rect, excess and box measurements, `count` for
  `resolved_count`, `ratio` for `contrast_ratio`.
- `min` / `max`: numbers or `{ role_ref }` to a numeric role; `min_exclusive` / `max_exclusive`
  flip the bound to strict. At least one bound is required.
- One subject. Every resolved element must satisfy the bounds (an `at-least-one` subject with
  twelve buttons reports all twelve heights and fails on any one under the bound).
- A measurement the collector did not record is `unavailable`, never treated as `0`.

### `computed-style` — normalized computed values against a role

```dvl
@state ready {
  @cite C1 { label { matches: $overline; color: $ink-muted-strong; } }
  @cite C2 { toolbar { display: one-of(flex, grid); } }
  @cite C3 {
    @appearance panel {
      border-style: solid;
      border-radius: 4px;
      background-image: none;
      pointer-events: auto;
    }
  }
}
```

The label checks both the approved type role and the color. The toolbar must
use one of two display modes. The panel check groups four requirements into
one result. Write property names with CSS spelling. The report uses the
following normalized fields.

- Properties (the keys of a value bag): `font_size_px`, `line_height_px`, `font_weight` (numeric; `normal`/`bold`
  keywords normalized), `text_transform`, `letter_spacing_em` (the page's px value divided by the
  observed font size), `font_family_first`, `color_srgb`, `background_color_srgb` (lowercase
  `#rrggbb`; an `rgba()` whose alpha ≠ 1 keeps it after a slash, `#rrggbb/0.2`), `display`, `visibility`, `row_gap_px`, and the box
  vocabulary — `border_top_width_px` + `border_top_style` + `border_top_color_srgb`,
  `border_left_width_px` + `border_left_color_srgb`, `border_right_color_srgb`, `border_bottom_color_srgb`,
  and `border_color_srgb` (all four colors must be present and equal), and (so a "2px border" / "ink outline" /
  "inset shadow" clause is a `measure` row, not a reviewer's word) `border_bottom_width_px` +
  `border_right_width_px` (the four widths together reject a side-only frame), `border_radius_px`
  and `border_radius_min_px` (largest and smallest corner respectively. A percentage cannot establish
  a pixel minimum and fails a maximum pixel cap), `outline_width_px` + `outline_style` + `outline_color_srgb`
  (three keys — a width with `outline_style: none` is no outline), `box_shadow_kind` (the value's
  composition `none` · `inset` · `outer` · `inset-and-outer`, never its geometry; a layer whose color has
  zero alpha or whose geometry is all zeros paints nothing and is not counted — Tailwind fills unused
  shadow variables with `0 0 #0000`), `box_shadow_outer_spread_px` (the largest spread among the outer
  shadows — a utility ring's width, `0` when it is held back or absent), `opacity` (numeric),
  `position` (the keyword, lowercased — a row label that stays in frame while its surface scrolls is
  `sticky`), and SVG paint: `fill_srgb` + `stroke_srgb` (the color keys'
  hex, or `none`; a paint server `url(…)` — with or without a fallback — `context-fill` /
  `context-stroke`, or an unreadable color is `unavailable: capability-unsupported`, never its fallback),
  `stroke_width_px` (a px length; `%` or unitless is `capability-unsupported`), `stroke_dasharray_kind`
  (`none` — including a list summing to zero — or `dashed`; a list that is not non-negative lengths,
  percentages or numbers is `capability-unsupported`), and `custom_property` (below). A snapshot
  recorded before collector `3` has no raw paint strings: those keys are `unverified: subject-missing`.
  Collector `4` adds seven keys. A snapshot recorded before it is
  `subject-missing` on each; a recorded value outside a key's forms — the empty string included — is
  `capability-unsupported` quoting it, never a fallback:
  - `text_overflow` — `clip` or `ellipsis` (how text is cut when it overflows; the horizontal excess
    says whether it does).
  - `overflow_y` — `visible` · `hidden` · `clip` · `scroll` · `auto`.
  - `max_height_px` — a plain px length as its number, or `none`, which is no limit: it fails every
    `max` bound, meets a `min`-only bound and matches only `"none"`. A percentage, `calc()`, an
    intrinsic keyword or Chromium's clamp of an infinite length (`3.35544e+07px`) is unsupported.
  - `user_select` — the value in use: the computed keyword with `auto` resolved (an editable element is
    `contain`; else the parent's resolved `none` or `all`; else `text`) — `none` · `text` · `all` · `contain`.
  - `animation_name` — the names in order, `none` entries dropped, joined by `, ` (only-`none` is
    `none`); names compare case-sensitively, only `none` ignores case. A quoted or escaped name is
    unsupported. It reads the name, not whether the animation runs.
  - `white_space` — `normal` · `nowrap` · `pre` · `pre-wrap` · `pre-line` · `break-spaces`; two longhand
    values (a white-space set through its longhands) are unsupported.
  - `rotation_deg` — the element's own rotation from its `rotate`, `scale` and `transform`, composed in
    that order, in degrees in (−180, 180], positive clockwise; a translation does not change it. A
    skew, a reflection, a non-uniform scale with a rotation or any 3D value is unsupported. An exact
    expectation matches the short way round (179 and −179 are 2° apart); an expectation outside
    (−180, 180] — an exact value, a set member or a bound endpoint — is `contract-invalid` for its rule.
  Any other key is `contract-invalid`.
- `custom_property` is the one key whose value is a map, from custom
  property names (each `--…`) to an expected string or an allowed set of strings:
  `--pele-accent: #356233;` and `--pele-surface: one-of(#ffffff, #fff8dd);`.
  Bounds and numbers are not allowed; an empty map, a name without `--`, or an empty expected string is
  `contract-invalid` for that rule alone. The run reads exactly the names the computed-style rules name,
  on those rules' subjects (`getComputedStyle(el).getPropertyValue(name)` — `var()` substituted); the
  binding gains no field. Both sides are trimmed, whitespace-collapsed and lowercased, and a value that
  is one sRGB color compares as its hex. A property the browser reports empty is recorded **missing**
  and the rule **fails** with observation `missing` (never compared as a value, not even the text
  "missing"); a name the snapshot holds no read for is `unverified: subject-missing`. An expected sRGB
  color against color syntax the normalizer cannot read (`oklch()`, `color-mix()`, `hsl()`,
  space-separated `rgb()`, `currentcolor`, a named or system color) is `capability-unsupported`; any
  other differing value fails. In a rule that carries `custom_property`, a confirmed violation (a missing
  read or a wrong value) dominates the parts the run cannot judge (an unread name, an unreadable value,
  an unrecorded or unsupported key): the rule fails, and its detail names what was not judged; a rule
  without `custom_property` keeps the first-unavailable order. Two rules conflict on
  `custom_property` only when they name the same property on the same subject under the same applicability.
- Collector `6` adds the edge fade and the scroll position. A snapshot recorded before it is
  `subject-missing` on each of the three keys.

```dvl
@state scrolled {
  @cite C1 {
    @appearance list {
      scroll-position-x: mid;
      mask-fade-edges: both;
      mask-fade: 28px;
    }
  }
}
```

  - `mask_fade_edges` — `none` · `left` · `right` · `both`, read from the declared `mask-image`, never from
    the pixels it paints. The reader accepts `none` and one shape only: a single
    `linear-gradient` running `to right` or `90deg`, whose stops are fully opaque or fully transparent
    colors at `<n>px` or `calc(100% - <n>px)`. A left fade is `transparent, <opaque> <n>px`; a right fade is
    `<opaque> calc(100% - <n>px), transparent`; `both` is the two in sequence, with the same `n`. Any other
    value (another gradient, a partial alpha, an extra stop, no direction, unequal edges) is
    `capability-unsupported`, quoting it.
  - `mask_fade_px` — the fade's length `n` in px, or `none` when there is no mask.
  - Both keys are refused, `capability-unsupported` naming the property and its value, when any of the
    seven mask-geometry properties is not at its initial value: `mask-size` (`auto`), `mask-repeat`
    (`repeat`), `mask-position` (`0% 0%`), `mask-origin` (`border-box`), `mask-clip` (`border-box`),
    `mask-composite` (`add`) and `mask-mode` (`match-source`). A sized, repeated or offset mask can hide the
    element while its declared edges still read as a fade.
  - `scroll_position_x` — `start` · `mid` · `end`, from the browser's own scroll offset (`scrollLeft`)
    against `overflow_x_excess_px`. `start` is an offset of 0 or less, `end` is within 1 px
    of the range, and anything between is `mid`. A surface that does not overflow reads `start`. It is never
    read from the product's `data-design-scroll`.
  - A fade rule states the scroll position in the same rule (the example above). The fade a scroller
    shows depends on where it stands, so a fade rule without the position assumes it.
- Use `matches: $overline;` for a whole style. Compose approved roles
  explicitly with `use:` in a named style.
- `tolerance:` applies to numeric properties. `one-of(...)` lists allowed
  alternatives. To require a visible outline without inventing an exact
  width, use `outline-width: >= 1px;`. A bound on a string is invalid.
- A color the browser reports as `oklch()` / `color-mix()` / `currentcolor` cannot be normalized
  and is `unavailable` — measure at rest, not mid-transition.
- One subject; every resolved element must match.

### `spatial-relation` — two or more subjects in a frame

```dvl
@state ready {
  @cite C1 {
    gutter-band { contains: page-indicator; }
    cell-0-1 { align-top: row-0; }
    column-0 { left-of: column-1; }
    group-0 { spans: column-0, column-1; }
    edge-browser-sync { connects: node-browser, node-sync ± 4px; }
  }
}
@state rest {
  @rule band-clear-of-text C4 [mobile] {
    @layout gutter-band, doc-text-column { disjoint: y; }
  }
}
```

- `align` — an `edge` (`top` `bottom` `left` `right` `center-x` `center-y`) of `of` equals the
  same edge of `to` within tolerance.
- `contains` — `inner`'s rect lies within `outer`'s; in `@layout outer, inner`, use `contains: x;` or `contains: y;` to check only that
  interval is checked (a sequence arrow's end marker inside its lane horizontally).
- `disjoint` — `a` and `b` do not overlap on `axis`.
- `order` — `before` ends before `after` begins on `axis`, with at least `min_gap`.
- `span` — `header`'s extent equals the union of `members`, **and the members tile it** (sum of
  member widths ≈ union width). A header that merely covers scattered members is not a span.
- `connects` — `edge` is ONE continuous SVG subpath (the collector records `svg_subpaths` for SVG
  geometry; a `path` with two `M`s is two stubs, not a connection) whose rect touches both `from`
  and `to` (gap ≤ tolerance) **and** lies within their joint extent (excess ≤ tolerance). A
  `data-id` naming the endpoints does not establish that the drawn path reaches them:
  one stray segment cannot satisfy every edge, a segment spanning A→C cannot pass as A→B, and two
  stubs sharing the segment's bounding box are two subpaths. A non-SVG edge subject is
  `unverified: capability-unsupported`. Use a few px of tolerance for arrowheads.
- Each subject must resolve to exactly one element with a layout box. DVL infers
  the subject list from the geometry being compared.

### `element-state`

Use one predicate per rule. Each matched element must satisfy it. Zero matches
cannot establish a negative predicate. Missing measurements remain unverified.

```dvl
@state ready {
  @cite C1 { warning { visible: true; } }
  @cite C2 { clear { actionable: true; } }
  @cite C3 { details { contents: sequence("A", "·", "B"); } }
}
```

These check warning visibility, pointer access to the clear control and the
complete text of the details region respectively.
See [selector blocks](dvl.md#group-checks-by-selector) for concise examples.

* Visibility requires a layout box and CSS visibility. It does not test clipping,
  occlusion or whether the element is inside the viewport.
* Pointer actionability also checks native disabled state, inert and
  `aria-disabled="true"` ancestry, and a hit on the element or a descendant
  at its center. A false result can mean that the center is offscreen. A true
  result cannot verify event handling, keyboard access or the result of a click.
* A sequence compares the entire region in DOM order. It skips text nodes without
  rendered extent, with CSS-hidden parents or clipped by simple ancestor overflow.
  It checks visibility, clipping and a center occlusion sample on the region.
  It collapses whitespace within each quoted fragment and permits optional
  spacing between fragments. Each separator must occur in order. It does not
  reconstruct generated content, CSS text transformations, shadow-tree text
  or visual order after CSS reordering. A center sample cannot prove every glyph
  is unobstructed.

### `named-region-text` — the contract text in a named region

```dvl
@state ready { @cite C18 { answer { text: "The browser holds the token."; } } }
```

- The subject is the region (`answer`), not the block; text found elsewhere in the block does
  not count (calibration cases `wrong-answer`, `absent-answer`).
- The short form requires `visible-text`. The element must be present, laid out,
  CSS-visible, unclipped by simple ancestor overflow and unoccluded at its center
  sample. The `hidden-answer` fixture fails even though its text is in the DOM.
- Use `text-exact:` to preserve whitespace.

### `stable-geometry` — the same rects before and after a transition

```dvl
@from default after advance {
  fixture: stable;
  @rule row-stays-put C19 [mobile measure] {
    @geometry sequence-row-0 { unchanged: y, height; }
  }
}
```

- The binding must declare the transition action;
  the collector confirms the `from` state, snapshots, performs the action through real input,
  confirms the `to` state, snapshots again.
- `stable_fields`: any of `x`, `y`, `width`, `height`. Compares **rendered bounds**, not DOM node
identity — rows that keep their nodes and move (calibration `shifting`) fail.

### `attribute-transition` and `presence-transition` — action results before and after

Check that a keyboard action moves focus to the button and changes its
expanded state. These checks compare the two confirmed captures.

```dvl
@from ready after expand {
  @cite C1 {
    @attribute button { aria-expanded: changed; }
    focus-marker { count: 0 -> 1; }
  }
}
```

An attribute must be `changed` or `unchanged`. Counts must be exact
nonnegative integers. Bind `focus-marker` to the corresponding
`:focus-visible` selector. An image of the focused button alone cannot
prove that the keyboard action succeeded.

### `same-as` — a region the same as in another state

```dvl
@state landed {
  fixture: page;
  width: by-width;
  @rule rows-unchanged C1 { @same-as every rows { state: default; } }
}
```

- Each capture of the rule's state is compared with the **other** state's capture at the same
  width and text size, from the same run. Two widths of one layout are two
  captures, each with its own partner. The other state is captured wherever the rule is judged,
  at every width and text size its words name.
- Per subject, the element counts must be equal, and elements pair in document order. Each pair
  compares the rect fields within `tolerance` (`stable_fields`, default all four), the three show
  facts (`has_layout_box`, `css_visible`, `clipped_by_ancestor`), and the rendered texts with
  whitespace collapsed, then exactly. An element that does not show is compared like any other,
  so a part that disappears fails; it is never skipped.
- A `fail` row's `observed` lists each difference as `{ subject, element, field }`, with `field`
  a rect field, a show fact, `text`, or `count` for unequal counts.
- An element with no recorded rendered text is `unverified: capability-unsupported`. A missing
  capture of the other state keeps the collector's reason for that state and size, or
  `state-unreachable` when none was recorded.
- `evidence.counts` names both states.
- It is two captures compared. It is not a quantifier, it depends on no other rule's result, and
  its expected value is an observation, so it is not one of the requests the "Becoming a
  language" stop-loss names. There is no text match mode.

## `within` scopes — a rule judged once per element

Use `@within` to check each element of a bound subject separately. Give
the scope subject and required count. This rule checks name height once
in each of three rows.

```dvl
@state ready {
  @within read-row 3 { @cite C1 { name { height: >= 20px; } } }
}
```

For a group of named rules write `within: read-row 3;` before the first rule.

- **Membership is DOM containment.** Each element of every other subject belongs to the scope
  elements that contain it in the composed tree (an open shadow root counts as inside its host).
  A part drawn outside its row's box by positioning is still in its row. The collector records
  this (collector "5") only for the scope subjects the run's rules name, so a run with no scope
  keeps every snapshot id it had.
- **The rule is judged once per scope element**, over only what that element contains. An element
  no scope element contains is not seen. A subject's cardinality applies inside each scope element:
  `one` means one per row.
- **The rows fold the per-element verdicts:** any failing scope element fails the row, else any
  unjudged one leaves it unverified, else it passes. A failure names every failing element, by its
  key when the scope is keyed ([binding](binding.md#keyed-scopes)), else by its 1-based
  position in document order.
- **`count` is checked in every capture, before anything is judged.** Another non-zero number fails
  the rule's instances and names both numbers; zero is `unverified: subject-missing`. This is what
  catches a condition that skips its own violation: a scope located as "the collapsed rows" on a
  page where one row is open at load finds 2 where the rule says 3, and fails. A rule whose states
  need different counts is written once per count.
- A scope element nested inside another element of its own scope makes that capture
  `unverified: subject-ambiguous`. A snapshot with no membership recorded (an older collector) is
  `subject-missing`, never a pass.
- **Transition rules** check the count in both snapshots and pair each before element with the
  after element of the same key (keyed scopes), else the one at the same position. A key on one side
  only leaves that pair `subject-missing`; a key two elements share leaves it `subject-ambiguous`.
- `evidence.counts.elements[<scope>]` is the fewest scope elements across the judged captures.

## The line rule — parts along one line

`@line` checks several layout claims over the parts of one row. Use `within:` to declare
the row count. The parts and any `starts-at` reference supply the other subjects. Bind every subject. Here the list example has
separate clauses for order and alignment (`C3`) and yielding space (`C6`).

```dvl
@state ready {
  fixture: list;
  within: read-row 17;
  @rule read-row-line C3@r4,C6@r4 {
    @line {
      parts: icon, name 40px, range 24px;
      tolerance: 0.5px;
      in-order: C3;
      on-one-line: C3;
      gives-way: C6 range, name;
      unclaimed: starts-at, even-gaps, equal, nearer-than, hides-only-when-not-fit;
    }
  }
}
```

**Answer all eight claims.** Write each as a property with its clause IDs
and parameters, or explicitly list it under `unclaimed:`. Every citation
must serve a claim. A row with correctly ordered parts that yield space in
the wrong order fails only the second clause. The row names the failed claim.

**Parts.** Write a comma-separated list of unique subject names from left to
right. Append a minimum width and an optional presence count to a name, as in
`parts: icon, name 40px, range 24px where-shown 3;`. Each part can match at most
one element per row. Two matches give `subject-ambiguous`.

- A part **shows** when its element has a layout box, is CSS-visible and is not clipped by an
  ancestor. Occlusion is not read: a part under an opaque overlay still shows.
- An **unmarked** part must have an element in every scope element (none: `subject-missing`). One
  that is present and does not show fails every claim the instance judges, naming the part.
- A part marked **`where-shown N`** is judged only where it shows. Its `count` is the number of
  scope elements of each capture in which it is *present* (shown or not); another non-zero number
  fails every claim the instance judges, naming the part and both numbers, and zero is
  `subject-missing`. A mark loads only when another rule of the contract names the subject as an
  unmarked line part, or with a cardinality other than `absent`: that rule is what says when it
  must show.
- `floor` (CSS px, 0 or more) is required on every part a gives-way or fits claim names, and is
  cited from its clause's reading.

**The claims.** `tolerance:` (CSS px, 0 or more, required) is used by every claim that
compares positions or sizes. Every claim reads the parts that show, in list order, never sorted. A
gap is the next part's left edge minus the earlier part's right edge, in border-box px.

In the table each example uses `C1` for the brief's corresponding layout
promise. Replace it with the clause or comma-separated clauses that justify
the claim. The verifier reports these names with underscores.

| Example declaration | Holds when | Nothing to judge |
| --- | --- | --- |
| `in-order: C1;` | Each part starts no earlier than the previous part ends, allowing the tolerance | Fewer than two showing parts |
| `on-one-line: C1;` | The showing parts share a vertical band of positive height | No showing part |
| `starts-at: C1 row;` | The first showing part's left edge matches the named part or scope's left edge within tolerance. The reference must have one layout box | No showing part |
| `even-gaps: C1;` | Largest minus smallest gap is within tolerance | Fewer than two showing parts |
| `gives-way: C1 range, name;` | A later part is cut only after every earlier part is missing, hidden or at its declared floor within tolerance. Cut means present but hidden, or showing with horizontal overflow | — |
| `equal: C1 width of a, b;` | Largest minus smallest width among named showing parts is within tolerance. Also accepts `height` and `font-size`. A non-pixel font size is unsupported | Fewer than two named parts show |
| `nearer-than: C1 a, b than b, c;` | The first gap plus tolerance is smaller than the second. Each pair is in list order | A named part does not show |
| `hides-only-when-not-fit: C1 a, b within row;` | No named part stays hidden when it could fit within the named container, as defined below | — |

A claim with nothing to judge in a scope element is not counted there. A claim counted in no scope
element of any capture is `unverified: subject-missing`, naming it; judged in one capture, it counts.

**"Hides only when it does not fit"** has fixed arithmetic; no rule writes it. At each capture, in
each scope element, the free room is the right edge of `within`'s **content box** less the line's
start (the first showing part's left edge, or the content box's left edge when none shows), less
the rendered border-box widths of the showing parts (after flex shrinking, fractional px), less the
gaps between them. A named part that is present and hidden fails when the room is at least its
floor plus the gap it would need plus the tolerance. That gap is 0 when no part shows and the
largest gap when two or more show; with exactly one showing part it cannot be measured, and the
claim is `capability-unsupported`. A named part with no element is not judged. A refused content
box (`boxes` records a reason) is `capability-unsupported`. Nothing is rounded: a room of 47.6
against a need of 48 passes, 48.0 fails.

**What a line does not state.** A distance to another scope element's part (a scope sees only its
own element); one value across every element of a subject (`equal` compares parts of one line); a
coupling between two parts (a separator that hides with its name is accounted for in the name's
floor).

The line's own refusals (rule-scoped, `contract-invalid` on each clause the rule names, naming the
rule and the claim or part):

| refused | code |
|---|---|
| no `@line`, an empty `parts`, a malformed part, a part listed twice | `line:missing`, `line:parts-empty`, `line:part-invalid`, `line:part-repeated` |
| a member that is none of `parts` and the eight claims | `line:unknown-member` |
| a missing claim; a claim that is neither `"unclaimed"` nor an object with `cites` | `line:claim-missing`, `line:claim-unanswered` |
| a claim member that is not its parameter (`gap`, `room`), a bad parameter, a repeated part in `order`/`parts`, a `nearer_than` pair not in list order | `line:claim-params` |
| a claim naming a subject that is not a part (`starts_at.part` and `within` excepted) | `line:claim-unknown-part` |
| a gives-way or fits part with no floor | `line:floor-missing` |
| an empty `cites`, a clause cited twice, a clause the rule does not cite, a rule clause no claim cites | `line:cites-empty`, `line:cites-repeated`, `line:cites-foreign`, `line:clause-uncited` |
| a mark with no other rule saying when the part must show | `line:mark-unfounded` |
| no `within` scope, extra subjects, a missing or negative `tolerance` | `line:no-scope`, `line:subjects`, `line:tolerance-missing`, `line:tolerance-negative` |

## Text forms — what a region says

Use `@outline` for a closed sequence of visible parts, `@region` to compare
the text of several regions and `@accessibility` for a tree of accessible
nodes. Each form takes `of: SUBJECT;`. Bind the referenced subjects by name.
The collector reads rendered text for regions and accessibility snapshots
for accessible nodes. Comparisons normalize to NFC, collapse whitespace
runs, trim the ends and preserve case.

For a text match, use a quote from the brief or a field from the fixture.
See [value sources](#where-a-value-comes-from). The simple `text:`
declaration still takes a plain string.

### `closed-outline` — a region holds these parts and nothing else

The brief's clause, in the obligation's `reading` ([obligations](obligations.md#shape)):
`The card reads the plan title "Quarterly plan", then "due", then its due date, and nothing else.`

```dvl
@state default {
  @rule card-outline C12 [mobile] {
    @outline {
      of: card;
      exact: card-title "Quarterly plan";
      exact: "due";
      some-text: card-due;
    }
  }
}
```

List the parts in reading order. Here the title and due date have their
own elements. A text piece such as “due” has no element of its own. Each
element part is listed once and must differ from the enclosing region.
For a conditional part write `some-text: card-due where-shown 2;` when
the part should be present in two of the rows.

The checks run in this order, and the first that does not hold decides:

- The region resolves to one element, and it shows under the capability; a present region that does not
  show fails, naming the facts.
- Each element part resolves to at most one element (two: `subject-ambiguous`). An unmarked part with no
  element is `subject-missing`; one that is present and does not show fails.
- A part marked `where-shown N` contributes nothing where it is absent or does not show. Under
  `within`, its count is the number of scope elements of the capture that hold it, as on a line part. A
  mark loads only when another rule names the subject as an unmarked line part or with a cardinality
  other than `absent` (otherwise `text:mark-unfounded`).
- Each element part sits inside the region in the composed tree, as `within` membership reads it
  (outside: fail). No part sits inside another (`subject-ambiguous`). The parts come in document order as
  listed (fail).
- Each element part's own text matches its match (fail, naming the part and its text).
- The region's text is exactly the parts' texts in list order, with at most one space between two
  consecutive parts and nothing before the first or after the last. Each text piece matches the text
  between its neighbors. Text outside every listed part fails, naming it: a card that also says "Draft"
  between its parts does not pass because each part matched.

A region text over 100,000 characters is `capability-unsupported`.

### `region-equality` — one region's text is other regions' texts

```dvl
@state ready {
  @cite C1 { @region { of: toast-echo; is: status-verb, status-age; } }
}
```

`@region` takes `of:`, a subject, and `is:`, a non-empty ordered list of subjects, each once and
none of them `of`. The rule holds when the text of `of` equals the texts of the `is`
regions in list order, with at most one space between consecutive regions. It is equality, never
containment, and list order, never document order. Each subject resolves to one element that shows, and
no `is` region sits inside another (`subject-ambiguous`). A difference fails naming both texts.

### `accessibility-outline` — a subject's accessibility tree holds these nodes

The reading: `The "Formatting" toolbar holds a pressed "Bold" button, then an "Italic" button.`

```dvl
@state ready {
  @rule formatting-buttons C1 [browser] {
    @accessibility {
      of: toolbar;
      toolbar {
        name: exact "Formatting";
        button { name: exact "Bold"; pressed: true; }
        button: exact "Italic";
      }
    }
  }
}
```

`@accessibility` takes `of:`, a subject, and one or more nodes. The
collector reads Playwright's `ariaSnapshot()` of each element of `of`, only for the subjects an
accessibility outline names, and the engine parses it with its own parser. `of` must
resolve to one element.

- Use a role block for a node with states or children. For a name alone,
  `button: exact "Italic";` is short for `button { name: exact "Italic"; }`.
  A text node takes a match directly, as in `text: word "Save";`.
- Omit `name:` to ignore the name. A snapshot line with no name has the name `""`.
- Write `checked`, `disabled`, `expanded`, `pressed` and `selected` as boolean
  declarations, such as `pressed: true;`. The snapshot records the state when
  true and omits it when false. Use `mixed` for a mixed checkbox or pressed
  state, and an integer for `level`.
- Omit child declarations to leave children unjudged. `children: none;` requires
  no children. Listed children are matched among the node's direct children.
- By default, the top level and each listed child group must have exactly the stated
  nodes in order. This counts all accessible siblings, including text and other roles.
  You may spell out the default as `match: exact;`. A different count fails the count
  claim alone. When counts match, each position checks its own role, name and states.
- Use `match: subset;` once directly inside `@accessibility` when the brief only
  names part of a group. This preserves the former default throughout that block.
  Each listed node takes the earliest unused match after the previous one at the same
  level. Other siblings may appear before, between or after matches. A missing node
  or reversed order still fails. A subset failure names the first unmatched node.
  Name checks such as `button: exact "Bold";` keep
  their own meaning in either mode.
- A snapshot's `/url`-style property lines are ignored.

An unusable snapshot is `unverified`, never a pass and never a fail. No snapshot recorded
(no element; the page changed between the count and the reads, `aria-snapshot-count-moved`; or the read
threw or timed out, `aria-snapshot-failed`) is `subject-missing`. An empty snapshot,
one truncated at 65,536 code units, or one that does not parse is `capability-unsupported`.

### Match modes

| mode | value | holds when |
|---|---|---|
| `exact` | a string | the whole text equals the value. |
| `numbers` | a string, a list of numbers (from a field or `numbers-from-to`), or `[]` | the numbers in the text, in order, equal the value's numbers. |
| `word` | a string with no whitespace | the value occurs where neither neighbor is a Unicode letter or digit. |
| `some-text` | a subject name, or `true` for a text piece | the text is not empty. |
| `lacks` | a string | the text does not contain the value. |

`numbers` reads each run of ASCII digits as a number, with one `.`
between two runs read as a decimal point. It reads no sign and no thousands separator: `1-400` is 1 and
400, and `1,024` is 1 and 24. A string value is read the same way. A value that reaches the run with the
wrong kind (a record field holding an object where `exact` needs a string) is `capability-unsupported`,
naming the value, never a fail.

### Where a value comes from

Inside `@outline`, choose one of the following sources for each match.
The second example reads the current row. The third reads a table with
exactly one row.

| Declaration | Meaning |
| --- | --- |
| `exact: "Quarterly plan";` | Quote from the clause reading |
| `exact: record input.path last-segment;` | Filename in the current record |
| `exact: fixture documents.title;` | Title of the fixture document |
| `numbers: [];` | No numbers |
| `some-text: true;` | Nonempty text |

A value is exactly one tagged source:

- **`"…"`** — the brief's own words. It loads only when it equals, normalized, the whole of one quote
  in the `reading` of a clause the rule cites. A quote of a reading is text between a
  matching pair of straight double quotes, curly double quotes or backticks, on one line. A part of a
  quote is not a quote, and `complete_meaning` is never read. A clause with no `reading` supplies no
  quote. A quote takes no change.
- **`record PATH`** — a field of the scope element's own fixture record. The
  path is a column, then object keys, as a [keyed scope](binding.md#keyed-scopes)'s is. The rule
  needs a `within` clause over a keyed scope (else `record:no-scope` or `record:unkeyed-scope`).
- **`fixture TABLE.PATH`** — a field of the one row of a table of the fixture the
  capture uses. It is read once per capture, so every scope element sees the same value. No
  tables, no such table, no row or a path that does not resolve is `subject-missing`; several rows is
  `subject-ambiguous`.
- **`[]`** — `numbers` only: the text holds no number.

Bare numbers, nonempty lists and multiple sources for the same value are invalid.

### Changes

Append at most one transformation after a record or fixture path.
For example, `numbers: record start numbers-from-to end;` checks a range of line numbers.

| change | gives |
|---|---|
| `last-segment` | the text after the last `/` |
| `last-segment-with-slash` | Last slash and following filename. Requires both. |
| `all-but-last-segment` | the text before the last `/` |
| `first-chars 8` | the first `n` UTF-16 code units (`n` a positive integer) |
| `underscores-as-spaces` | each `_` replaced by a space |
| `json-pretty` | `JSON.stringify(value, null, 2)`; a string of JSON text is parsed first |
| `numbers-from-to end` | the integers from the field to the named end field of the same record or row, at most 10,000; feeds `numbers` only |

A value a change cannot change (no `/`, a value that is not a string, a range above 10,000) is
`subject-missing`, naming the field and the change. The unchanged value is never compared.

### The text forms' refusals

Each is rule-scoped: that rule's clauses read `unverified: contract-invalid` with the message, naming the
rule and the part, and its siblings are still judged.

| refused | code |
|---|---|
| a value that is not a tagged source | `value:copied-literal` |
| a quote that is not a whole quote in the `reading` of a clause the rule cites | `value:not-quoted` |
| an unknown mode; a mode with no value, or `some text` with one; `[]` on a mode other than `numbers`; an empty quote; a `word` quote with whitespace; a malformed record path or fixture field | `value:wrong-kind` |
| a change that is a list, of an unknown kind or with a wrong parameter; a change on a quote; `numbers-from-to` on a mode other than `numbers` | `value:change-invalid` |
| a malformed body, a part listed twice, a part that is the region, a malformed state, extra subjects | `text:shape-invalid` |
| a `where-shown N` mark no other rule founds | `text:mark-unfounded` |

## How rules become a row

The engine groups applicable claims by obligation, evidence kind, state and layout.
For a measurement or browser row, one failed claim fails the row. If none fail,
any unverified claim leaves the row unverified. A row with no applicable rule
cannot pass. See [the obligation list](obligations.md) for review routes and
source-approved exclusions.

Open `design-verify.json` to read each row's expected and observed values.
`failures_by_rule` groups failing rows by the rule that failed them.

A rule that no row consumed — its state is not one of its obligation's state words, or its
(fixture, state) pair is one no capture loaded (`broken` on the valid fixture) — is named in the
run's `run_diagnostics` as `rule-never-evaluated` when the run loaded that fixture at all. A rule for
a fixture the run never requested is expected (a shared product contract carries several consumers'
rules) and is not reported. Read these before believing a green row covered every rule you wrote.

## Adding a form or a step

DVL has a closed set of operations and binding steps. Keep existing programs
meaningful when adding a new form.

- Add the operand types in [operands.ts](../src/core/dvl/operands.ts). Extend the existing
  property or domain block where the operation fits.
- Register a built-in operation in [OPERATIONS](../src/core/operators/registry.ts).
  Declare its accepted keys, required capabilities, capture sides, reads, validation
  and evaluator together. A paired observation needs fresh measurements at the same
  viewport and text size. A transition needs fresh measurements before and after
  the action.
- A `RuleFormDefinition` can supply additional checks and fixture reads.
  - `subjects_of(rule)`: the subjects the generic binding, count and judged-zero checks read for a
    rule of this form. Absent means `rule.subjects`. The line form returns its parts.
  - `record_reads(rule)`: the field paths a rule of this form reads from its scope element's own
    fixture record. The evaluator resolves each per scope element and hands the values to the
    evaluator as `record_values`, keyed by the path joined with `.`; an unresolved read is that
    element's `subject-missing` or `subject-ambiguous`, and the evaluator is not called for it.
  - `refuse(rule, source, binding, obligations)` can check a quoted value against
    its cited clauses' readings.
  - `fixture_reads(rule)`: the `{ table, field }` reads a rule of this form takes from its fixture's
    one-row tables. The evaluator resolves them once per capture and hands them to the evaluator as
    `fixture_values`; an unresolved read is `subject-missing` or `subject-ambiguous`.
- A scoped rule's evaluator receives one observation per scope element, with
  `scope_presence` (per subject, how many scope elements of the capture hold one of its elements).
  A `satisfied` outcome may carry `uncounted`, the claims it had nothing to judge; the evaluator
  makes an instance `subject-missing` when a claim is uncounted in every element and capture.
- Its load-time refusals go through the one load hook (`loadRefusals`) as typed `LoadRefusal`
  values, rule-scoped or contract-scoped, never a thrown error or a second channel.
- The compiler derives one claim per citation. Keep the rule ID, source location,
  revision and profile origins attached when sharing work. The evaluator records
  `evidence.counts` for the observations used.
- It ships with a faithful and a violating control in the engine suite: one run
  where the form passes on a page that keeps the promise and fails on one that breaks it.
- **A new setup step** is a new member of the closed `SetupStepKind` enum and of the setup-step
  union, with a case in `validateBinding`'s exhaustive per-kind check. A free-form string step does
  not load.
- Worked uses: `same-as` (`src/core/operators/same-as.ts`: an operator with a paired observation
  and a `refuse` check that reads the binding) and the `data-change` and `scroll` steps
  (`SetupStepKind`, `binding-schema.ts`, `binding-validate.ts`) were added this way.
- Test extensions in [extension-protocol.test.ts](../src/core/extension-protocol.test.ts).
  It gives `programFor` a test form set and `bindingValidatorWith` a test setup step.
  Source files cannot register code.

## Checklist before you call a contract done

- Every `source_obligation_id` is in the obligation list; every listed `measure` obligation has
  at least one rule (or `unsupported_by_engine`).
- Laws first: no rule remains that a claims-test trim would drop — another rule
  making each of its claims over each of its parts, states, widths and clauses — unless the writer
  kept it on purpose. The engine does not check this; it is the writer's practice.
- Every listed width and text size beyond 375, 767, 768, 1280 and 16 has a named source: a
  reading's width, threshold or size.
- No literal that the profile already has a role for.
- Geometry comparisons use the viewport frame. Choose an explicit tolerance when needed.
- Every subject an assertion names is bound — run once against a fixture and read
  the `subject-missing` rows before running against the product.
- Check absence with a count assertion or a presence transition.
- Every text-form value is a tagged source. Every quoted phrase is a whole quote of the `reading` of a
  clause the rule cites, and that reading is the brief's words, not yours.
- Every fade rule (`mask_fade_edges`, `mask_fade_px`) states `scroll_position_x` in the same rule.
- Expected values come from the DSB or the profile, not from what the page renders today. If a
  run fails and the number in the contract is what you wanted to change, you were about to copy
  the implementation into the source.
