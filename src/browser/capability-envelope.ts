// NOTE ADR-0094 D4 / R22 / spec Q9 / AC24 — the collector's PUBLISHED capability
// envelope: exactly what its visibility facts establish, and what they do not.
// A rule that requires a stronger guarantee than this list (comprehensive
// occlusion proof, generated content, complex clipping) is `unverified:
// capability-unsupported` — partial sampling is never promoted into a universal
// visibility claim. Bump `ref` when the page script's facts change meaning.
import { ObservationCapability } from "../core/enums";

// "dv-envelope-2" (SIS-1769 KTD4): the page script gained the drawn-mark count, the raw SVG paint
// properties and the custom-property reads. The count is a declared FACT, not a capability: no rule
// "requires" it — the module-script closing rule reads it (ADR-0094:D10, D11) — so the capability list
// every snapshot and summary stamps is unchanged.
// "dv-envelope-3" (SIS-1815 KTD3): the page script gained the raw style values, the resolved user-select, the
// vertical excess, the content and padding boxes and the backdrop walk with its paint-stack sample. Each is a
// declared fact read by an existing operator (ADR-0094:D45), not a capability, so the list stays unchanged.
// "dv-envelope-4" (SIS-1817 KTD4): the page script gained scope membership, recorded only for the scope subjects the
// contract's `for_each` rules name. It is a declared fact a `for_each` rule reads (ADR-0094:D75), not a capability.
// "dv-envelope-5" (SIS-1819 KTD4, KTD5, KTD7): the page script gained the declared mask and its geometry, the
// horizontal scroll offset, and document order for the subjects text forms name; the collector gained the
// accessibility snapshot for the subjects accessibility outlines name. Each is a declared fact an existing or new
// operator reads (ADR-0094:D84, D88, D97, D100), not a capability, so the list stays unchanged.
export const capabilityEnvelope = {
  ref: "dv-envelope-7",
  capabilities: [
    ObservationCapability.Presence,
    ObservationCapability.LayoutBox,
    ObservationCapability.CssVisible,
    ObservationCapability.VisibleText,
    ObservationCapability.ClippingSimple,
    ObservationCapability.OcclusionSample,
  ] as ObservationCapability[],
  declared_facts: [
    "computed_style: border-style shorthand, pointer-events and background-image presence without image URLs or bytes",
    "activation: the element's native disabled state, inert and aria-disabled markers on its ancestry, and whether its center hit the element or a descendant at capture time",
    "visible_sequence: DOM text from CSS-visible parents with text ranges of positive extent that pass the simple clipping check, in document order",
    "drawn_marks: the SVG geometry and text elements (path, rect, circle, ellipse, line, polyline, polygon, text, tspan, textPath) in an observed element's subtree, itself included, that are css-visible with bounding-box extent on at least one axis, counted through open shadow roots (ADR-0094:D11)",
    "computed_style: the raw text-overflow, overflow-y, max-height, transform, rotate, scale, animation-name and white-space strings (ADR-0094:D45)",
    "user_select: the computed user-select keyword and the value its auto resolves to — contain on an editable element, else the flat-tree parent's resolved none or all, else text (ADR-0094:D46)",
    "overflow_y_excess_px: max(0, scrollHeight − clientHeight), the vertical overflow excess beside the horizontal one, the document's on the root (ADR-0094:D48)",
    "boxes: the content box (inside the padding) and the padding box (inside the border), the border box inset by the computed borders and padding; refused when the box is not one fragment, reserves scrollbar space, or it or an ancestor has a non-identity transform, rotate, scale or zoom (ADR-0094:D49)",
    "contrast: the raw text color and the background colors of the backdrop walk from the element up to its first opaque layer, and whether the elementsFromPoint sample ran; or the reason no one solid color is known behind the text — a background image, a painting ::before/::after, no opaque layer, opacity/filter/blend compositing, background-clip text or a text fill color, an SVG element, no painted box, a foreign painter in the sample, a positioned layer with no sample (ADR-0094:D50, D51, D66)",
    "scopes: per scope subject a for_each rule names, the indexes (document order) of the scope elements that contain an observed element in the composed tree, itself included, crossing open shadow roots to their hosts and following a slotted node to its assigned slot; never geometric containment (ADR-0094:D75)",
    "mask_image: the computed mask-image string of every observed element — the declared mask, never the pixels it paints; computed-style@1 reads it as the edge fade (ADR-0094:D97)",
    "mask_geometry: the computed mask-size, mask-repeat, mask-position, mask-origin, mask-clip, mask-composite and mask-mode strings of every observed element; any non-initial value refuses the edge-fade keys (ADR-0094:D97 as amended by PA-30)",
    "scroll_left_px: the element's scrollLeft as the browser reports it (negative in a right-to-left scroller), read in the same observation as the overflow excess, before any capture resets the scroll (ADR-0094:D100)",
    "aria_snapshot: for each element of a subject an accessibility-outline rule names, the string Playwright's locator.ariaSnapshot() returns, at most 65,536 UTF-16 code units, with aria_snapshot_truncated marking a longer one; nothing is recorded when the element count changed between resolution and the snapshot or the call failed (ADR-0094:D88)",
    "document_order: for each element of a subject a text-form rule names, its position in one pre-order walk of the composed tree, open shadow root content at its host's place (ADR-0094:D84)",
  ],
  unsupported: [
    "activation sampling cannot establish a click handler, keyboard operation, or a future action result",
    "visible sequences omit generated content and shadow tree text and do not apply CSS text transformation",
    "comprehensive occlusion proof (only the rect center is hit-tested)",
    "generated content (::before/::after) and text painted by canvas/SVG",
    "complex clipping (clip-path, masks, nested transforms with overflow)",
    "color-mix()/oklch()/currentcolor computed colors (reported, not normalized)",
    "on-screen keyboard, touch arbitration, and other device-only states",
    "drawn marks inside a canvas, an image (img/object/embed) or a closed shadow root are not counted: a zero count there never establishes an empty figure",
    "a contrast backdrop painted by something that is not a layer of the walk is seen only by the paint-stack sample: only when the element's center is on screen, and never under pointer-events: none (ADR-0094:D51)",
    "the overflow excesses read the layout's whole-pixel scroll sizes, so an excess under 1 px can read 0 (ADR-0094:D48)",
    "scope membership crosses open shadow roots only: an element inside a closed shadow root is never observed, so no scope element is recorded as containing it (ADR-0094:D75)",
    "the accessibility snapshot does not write a false state: [expanded=false] and the like are omitted, so a false state cannot be told from a node with no such state (ADR-0094:D88)",
    "the accessibility snapshot sees only the accessibility tree: nothing the browser excludes from it (aria-hidden, display: none, inert content) is seen (ADR-0094:D88)",
    "the edge-fade keys read the declared mask-image, not the painted mask: a mask whose geometry is not initial is refused, never measured (ADR-0094:D97)",
  ],
} as const;
