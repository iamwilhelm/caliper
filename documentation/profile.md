# The profile — `<project>/design-contracts/profile/<system>-profile.json`

For literal expectations, use `profile: literals 1;` and omit `--profile`. For shared tokens supply a profile and pin its ID and version. The bundled `sample 1` profile is a standalone snapshot for examples and tests. Its source names and transcription records identify where the values came from. Caliper never resolves those names to live services.

A profile holds approved design-system values and their sources. DVL refers to
roles by name, for example `label { matches: $overline; }`. The compiler resolves
those references once and keeps their provenance with the claims.

The entry file pins the profile ID and version inside `@contract` with a declaration such as
`profile: storefront 1;`. A mismatch blocks compilation before the browser
starts. In the `profile-v2-faithful` calibration case, changing the minimum target
size to 48px and adopting version 2 makes the same height assertion fail for a
44px control.

## Caliper sample

Revision 1 defines the following test values. The compact and touch controls exercise different size limits. The answer text is deliberately larger than the control label. The ink colors provide contrasting examples for style checks.

Each role in the [sample profile](../calibration/profile/frozen-profile-v1.json) cites its own line below. The hash covers that line as UTF-8 without a trailing newline.

```text
control-mono = {"font_size_px":12,"font_weight":400}
answer = {"font_size_px":19}
control-height-xs = 24 css-px
touch-target-min-mobile = 44 css-px
breakpoint-mobile-max = 768 css-px
overline = {"font_size_px":14,"font_weight":600,"text_transform":"uppercase","letter_spacing_em":0.06}
ink = {"color_srgb":"#16324f"}
ink-muted-strong = {"color_srgb":"#405875"}
```

## Shape

This excerpt shows one role of each type.

```json
{
  "schema_version": "1",
  "profile_id": "sample",
  "profile_version": "1",
  "source": {
    "document_id": "Caliper sample",
    "document_revision": "1"
  },
  "roles": {
    "overline": {
      "value": {
        "font_size_px": 14,
        "font_weight": 600,
        "text_transform": "uppercase",
        "letter_spacing_em": 0.06
      },
      "source": {
        "kind": "design-system",
        "document_id": "Caliper sample",
        "document_revision": "1",
        "section": "overline",
        "content_hash": "62093c6770e8c45f278d0c6556420ab84154eb42457fd7afb6e22cc4940ee782"
      }
    },
    "touch-target-min-mobile": {
      "value": 44,
      "unit": "css-px",
      "source": {
        "kind": "design-system",
        "document_id": "Caliper sample",
        "document_revision": "1",
        "section": "touch-target-min-mobile",
        "content_hash": "14c1d39efe417ff307e4c47a8ef86b5f8878e8a593e4ed0810cb4f64cf033f85"
      }
    },
    "ink": {
      "value": {
        "color_srgb": "#16324f"
      },
      "source": {
        "kind": "design-system",
        "document_id": "Caliper sample",
        "document_revision": "1",
        "section": "ink",
        "content_hash": "635eee1f6fcf61b4db26229171363ec448588b753bcacee3797954b1685c78a6"
      }
    }
  },
  "transcriptions": []
}
```

| field | required | meaning |
|---|---|---|
| `profile_id`, `profile_version` | yes | Must match the DVL `profile` header. Bump the version when any value changes. |
| `source` | yes | the document the profile as a whole transcribes. |
| `roles.<name>.value` | yes | one of three shapes, chosen by how rules will use the role (below). |
| `roles.<name>.unit` | for numeric references | Use the unit of the measurement, such as `css-px` for a height. Omit for style bags and colors. |
| `roles.<name>.source.kind` | yes | `design-system` or `design-brief`. **There is no "observed" or "implementation" kind** — a value copied from `main.css` or from what the app happens to render is unrepresentable on purpose (AC4). |
| `roles.<name>.source.section` | yes | the section of the document the value sits in, so a reviewer can find it. |
| `roles.<name>.source.content_hash` | yes | sha256 of the transcribed source text. It is provenance, not a lock: the engine does not re-fetch the document. |
| `transcriptions[]` | yes (may be empty) | who transcribed what, when — the audit trail for the whole file. |

## The three value shapes and which rules can use them

| shape | example role | usable as |
|---|---|---|
| **number** with a unit | `touch-target-min-mobile` is 44 CSS px | `control { height: >= $touch-target-min-mobile; }`. The compiler checks the unit. |
| **style bag** | `overline` defines font size, weight, text transform and letter spacing | `label { matches: $overline; }`. See [computed styles](contract.md#computed-style--normalized-computed-values-against-a-role) for supported properties. |
| **color bag** | `ink` defines `color_srgb` | `title { color: $ink; }`. Use `matches: $ink;` to check every property of the role. |

## Rules of thumb

- **Transcribe, don't infer.** If the design system says "overline: 14 · 600 · uppercase ·
  +0.06em", the bag is exactly those four keys. Do not add `font_family_first` because the app
  happens to use one font — that is an observation, and it would turn the profile into a mirror of
  the implementation.
- **A role the system does not define is not a role.** When a promise needs a value the design
  system never wrote down, put the literal in the *contract* rule with the DSB as its source, not
  in the profile.
- **Keep numbers in one place.** Use a role when the system defines one.
- **Provenance is per role, not per file.** Roles transcribed from different sections carry
  different `section` and `content_hash` values; a DSB-sourced role (`kind: design-brief`) lives in
  the same file with its own provenance.
- **Bump `profile_version` when a value changes.** Update the `profile` header in
  the DVL files that should adopt the new version. Run `check` with the intended
  profile and obligation list before collecting fresh evidence.
