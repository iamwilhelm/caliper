// proves ADR-0094:D3 (rendered bounds, not min-height) / ADR-0094:D4 / R13 / R18 / R22 / AC11 / AC27 / §5(c) invariants
// Plausible violators: a snapshot type where `manifest_ref` is optional (so a pass can be fed by
// an orphan observation); a computed_style bag that admits `min-height` (so the `transformed`
// proxy becomes representable); facts derived from one another instead of six independent booleans.
import { describe, expect, test } from "bun:test";
import { DeliveryEvent } from "../enums";
import {
  COLLECTOR_4_RAW,
  element,
  measuredBoxes,
  moduleScriptSnapshot,
  recordedElement,
  rect,
  refusedBoxes,
  refusedContrast,
  snapshot,
  STYLE_RECORD,
  style,
  subject,
  userSelectRecord,
  walkedContrast,
  without,
  WORKER_OUTCOMES_STATES,
  workerOutcomesSnapshot,
} from "../test-support";
import { decodeSnapshot } from "./snapshot-schema";

describe("snapshot-schema — manifest identity is required (AC27)", () => {
  test("a faithful snapshot decodes", () => {
    const res = decodeSnapshot(JSON.parse(JSON.stringify(snapshot())));
    expect(res.ok).toBe(true);
  });

  test("a snapshot without manifest_ref is rejected", () => {
    const orphan = without(snapshot(), "manifest_ref");
    expect(decodeSnapshot(orphan).ok).toBe(false);
  });

  test("a snapshot whose manifest_ref is a bare string label is rejected", () => {
    expect(decodeSnapshot({ ...snapshot(), manifest_ref: "fresh" }).ok).toBe(false);
  });
});

describe("snapshot-schema — subjects and cardinality (R18 / R20)", () => {
  test("a subject with resolved_count 0 and no elements still appears after decode", () => {
    const res = decodeSnapshot(snapshot({ subjects: [subject("answer", [])] }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.subjects).toEqual([{ semantic_id: "answer", resolved_count: 0, elements: [] }]);
  });

  test("resolved_count must be a non-negative integer", () => {
    const s = snapshot({ subjects: [{ semantic_id: "control", resolved_count: -1, elements: [] }] });
    expect(decodeSnapshot(s).ok).toBe(false);
    const f = snapshot({ subjects: [{ semantic_id: "control", resolved_count: 1.5, elements: [element()] }] });
    expect(decodeSnapshot(f).ok).toBe(false);
  });
});

describe("snapshot-schema — the min-height proxy is unrepresentable (R13 / AC11)", () => {
  test("computed_style admits only the normalized supported property set", () => {
    const withMin = element({ computed_style: { ...style(), min_height: "44px" } as never });
    expect(decodeSnapshot(snapshot({ subjects: [subject("control", [withMin])] })).ok).toBe(false);
    const withHyphen = element({ computed_style: { ...style(), "min-height": "44px" } as never });
    expect(decodeSnapshot(snapshot({ subjects: [subject("control", [withHyphen])] })).ok).toBe(false);
  });

  test("rect fields are numbers (fractional css px), with no integer constraint", () => {
    const frac = element({ rect: { x: 16.25, y: 16.5, width: 63.75, height: 43.999 } });
    const res = decodeSnapshot(snapshot({ subjects: [subject("control", [frac])] }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.subjects[0]?.elements[0]?.rect).toEqual({ x: 16.25, y: 16.5, width: 63.75, height: 43.999 });
  });

  test("an element without a rect is rejected (a missing measurement is not a snapshot field default)", () => {
    const noRect = without(element(), "rect");
    expect(decodeSnapshot(snapshot({ subjects: [subject("control", [noRect as never])] })).ok).toBe(false);
  });
});

describe("snapshot-schema — visibility facts are six independent booleans (R22)", () => {
  test("dropping css_visible is rejected", () => {
    const el = element();
    const partial = without(el.facts, "css_visible");
    const s = snapshot({ subjects: [subject("answer", [{ ...el, facts: partial as never }])] });
    expect(decodeSnapshot(s).ok).toBe(false);
  });

  test("a `visible` summary boolean is not part of facts (no derived fact)", () => {
    const el = element();
    const s = snapshot({ subjects: [subject("answer", [{ ...el, facts: { ...el.facts, visible: true } as never }])] });
    expect(decodeSnapshot(s).ok).toBe(false);
  });

  test("text carries text_content separately from facts (textContent is never `visible text`)", () => {
    const el = element({ text: { text_content: "The browser holds the token." }, facts: { ...element().facts, css_visible: false } });
    const res = decodeSnapshot(snapshot({ subjects: [subject("answer", [el])] }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const decoded = res.value.subjects[0]?.elements[0];
    expect(decoded?.text.text_content).toBe("The browser holds the token.");
    expect(decoded?.facts.css_visible).toBe(false);
  });
});

describe("snapshot-schema — environment is confirmed data (R16)", () => {
  test("viewport must be numeric w/h, never a class label", () => {
    const s = snapshot();
    expect(decodeSnapshot({ ...s, environment: { ...s.environment, viewport: "mobile" } }).ok).toBe(false);
  });

  test("readiness_policy needs an id and a timeout", () => {
    const s = snapshot();
    expect(decodeSnapshot({ ...s, environment: { ...s.environment, readiness_policy: { id: "x" } } }).ok).toBe(false);
  });
});

// ------------------------------------------------------------------ SIS-1341
// proves SIS-1341:AC3 (R17: the served-asset identity rides on the snapshot's environment) / R47 (identity changes when the environment does) / KTD5
// `environment.served_assets` is the NETWORK witness placed beside the page-confirmed environment (F5): what the
// session delivered, keyed by the declared asset id, with the body hash — a 200 alone is not delivery.
// Plausible violators: a record that stores status only; `served_assets` accepted with a bare URL string.
describe("snapshot-schema — served assets on the environment (R17 / KTD5)", () => {
  const record = { asset_id: "layout-worker", url: "http://127.0.0.1:4321/layout-worker.js", delivery: DeliveryEvent.Response, status: 200, sha256: "d2".repeat(32), size: 1024, worker_started: true };

  test("a snapshot whose environment carries one served-asset record decodes and keeps the record verbatim", () => {
    const res = decodeSnapshot(JSON.parse(JSON.stringify(snapshot({ environment: { ...snapshot().environment, served_assets: [record] } }))));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.environment.served_assets).toEqual([record]);
  });

  test("a snapshot WITHOUT served_assets still decodes (every shipped snapshot has none)", () => {
    expect(decodeSnapshot(JSON.parse(JSON.stringify(snapshot()))).ok).toBe(true);
  });

  test("a requestfailed record carries null status/sha256/size and worker_started false (an aborted delivery is recorded, not dropped)", () => {
    const failed = { asset_id: "layout-worker", url: record.url, delivery: DeliveryEvent.RequestFailed, status: null, sha256: null, size: null, worker_started: false, failure_text: "net::ERR_ABORTED" };
    expect(decodeSnapshot(JSON.parse(JSON.stringify(snapshot({ environment: { ...snapshot().environment, served_assets: [failed] } })))).ok).toBe(true);
  });

  test("a record with an unknown delivery event, a bare-string record, or a non-hex sha256 is rejected at its path", () => {
    const env = snapshot().environment;
    const unknownEvent = decodeSnapshot({ ...snapshot(), environment: { ...env, served_assets: [{ ...record, delivery: "cached" }] } });
    expect(unknownEvent.ok).toBe(false);
    if (!unknownEvent.ok) expect(unknownEvent.error.path).toBe("environment.served_assets.0.delivery");
    expect(decodeSnapshot({ ...snapshot(), environment: { ...env, served_assets: [record.url] } }).ok).toBe(false);
    const badHash = decodeSnapshot({ ...snapshot(), environment: { ...env, served_assets: [{ ...record, sha256: "200" }] } });
    expect(badHash.ok).toBe(false);
    if (!badHash.ok) expect(badHash.error.path).toBe("environment.served_assets.0.sha256");
  });

  test("a record without worker_started is rejected (delivery ≠ construction; both are recorded separately)", () => {
    const { worker_started: _w, ...noWorker } = record;
    const res = decodeSnapshot({ ...snapshot(), environment: { ...snapshot().environment, served_assets: [noWorker] } });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.path).toBe("environment.served_assets.0.worker_started");
  });
});

// ------------------------------------------------------------------ SIS-1769
// proves ADR-0094:D13 (each served-asset record holds its request's resource type; a record without it still
//        decodes) / ADR-0094:D11 (the drawn-mark count is an observation fact; a snapshot without it decodes)
//        ADR-0094:D15 (raw computed fill / stroke / stroke-width / stroke-dasharray beside the existing properties)
//        ADR-0094:D18 (a custom-property read is a value or `missing`, never `""`) / ADR-0094:D4 (separate facts)
//        plan-0624 U2 / U3 / U5 / U6 / KTD3 / KTD5 / KTD10
// Plausible violators: a resource type stored as an enum (one new Playwright value would fail every summary);
// a drawn-mark count folded into `facts` (a derived visibility fact); a missing read stored as the empty
// string (it would compare as a value); a `missing` variant that also carries a value.
describe("snapshot-schema — served-asset resource type (ADR-0094:D13 / KTD5)", () => {
  const record = { asset_id: "figure-module", url: "http://127.0.0.1:4321/figure-module.js", delivery: DeliveryEvent.Response, status: 200, sha256: "3d".repeat(32), size: 2048, worker_started: false };
  const withRecords = (served_assets: unknown[]) => JSON.parse(JSON.stringify(snapshot({ environment: { ...snapshot().environment, served_assets: served_assets as never } }))) as unknown;

  test("a record carrying resource_type decodes and keeps it verbatim (Playwright's own string: script, fetch, other)", () => {
    for (const resource_type of ["script", "fetch", "other", "xhr"]) {
      const res = decodeSnapshot(withRecords([{ ...record, resource_type }]));
      expect({ resource_type, ok: res.ok }).toEqual({ resource_type, ok: true });
      if (res.ok) expect((res.value.environment.served_assets?.[0] as { resource_type?: string } | undefined)?.resource_type).toBe(resource_type);
    }
  });

  test("a requestfailed record carries a resource type too (an aborted module load is still a script request)", () => {
    const failed = { ...record, delivery: DeliveryEvent.RequestFailed, status: null, sha256: null, size: null, failure_text: "net::ERR_ABORTED", resource_type: "script" };
    expect(decodeSnapshot(withRecords([failed])).ok).toBe(true);
  });

  test("a record WITHOUT resource_type (collected before the field existed) still decodes", () => {
    expect(decodeSnapshot(withRecords([record])).ok).toBe(true);
  });

  test("an empty resource_type is rejected at its path while a non-empty one is admitted (absence is the missing key, never the empty string)", () => {
    expect(decodeSnapshot(withRecords([{ ...record, resource_type: "script" }])).ok).toBe(true);
    const res = decodeSnapshot(withRecords([{ ...record, resource_type: "" }]));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.path).toBe("environment.served_assets.0.resource_type");
  });
});

describe("snapshot-schema — drawn-mark count (ADR-0094:D11 / D4 / KTD3)", () => {
  const withMarks = (drawn_marks: unknown) => snapshot({ subjects: [subject("figure", [{ ...element(), drawn_marks } as never])] });

  test("an element with a non-negative integer drawn_marks decodes and keeps the count (0 included)", () => {
    for (const n of [0, 1, 37]) {
      const res = decodeSnapshot(JSON.parse(JSON.stringify(withMarks(n))));
      expect({ n, ok: res.ok }).toEqual({ n, ok: true });
      if (res.ok) expect((res.value.subjects[0]?.elements[0] as { drawn_marks?: number } | undefined)?.drawn_marks).toBe(n);
    }
  });

  test("a negative, fractional or string count is rejected where an integer count is admitted", () => {
    expect(decodeSnapshot(withMarks(2)).ok).toBe(true);
    for (const bad of [-1, 1.5, "3"]) expect({ bad, ok: decodeSnapshot(withMarks(bad)).ok }).toEqual({ bad, ok: false });
  });

  test("an element without drawn_marks still decodes (snapshots an older collector wrote)", () => {
    expect(decodeSnapshot(JSON.parse(JSON.stringify(snapshot()))).ok).toBe(true);
  });

  test("the count is its own element fact, not a member of `facts` (presence, box, visibility and the count stay separate)", () => {
    const el = element();
    expect(decodeSnapshot(withMarks(3)).ok).toBe(true);
    const inFacts = snapshot({ subjects: [subject("figure", [{ ...el, facts: { ...el.facts, drawn_marks: 3 } as never }])] });
    expect(decodeSnapshot(inFacts).ok).toBe(false);
  });
});

describe("snapshot-schema — raw SVG paint properties (ADR-0094:D15)", () => {
  test("computed_style admits raw fill, stroke, stroke_width and stroke_dasharray strings as Chromium serializes them", () => {
    const paint = { fill: 'url("#dv-gradient") rgb(53, 98, 51)', stroke: "rgb(64, 41, 0)", stroke_width: "2px", stroke_dasharray: "4px, 2px" };
    const res = decodeSnapshot(JSON.parse(JSON.stringify(snapshot({ subjects: [subject("mark", [element({ computed_style: style(paint as never) })])] }))));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.subjects[0]?.elements[0]?.computed_style).toMatchObject(paint);
  });

  test("a computed_style without them still decodes (the operator reports the key as not recorded)", () => {
    expect(decodeSnapshot(JSON.parse(JSON.stringify(snapshot()))).ok).toBe(true);
  });

  test("the hyphenated CSS names are not admitted where the snake_case ones are (one spelling per property)", () => {
    expect(decodeSnapshot(snapshot({ subjects: [subject("mark", [element({ computed_style: style({ stroke_width: "2px" } as never) })])] })).ok).toBe(true);
    const hyphen = element({ computed_style: { ...style(), "stroke-width": "2px" } as never });
    expect(decodeSnapshot(snapshot({ subjects: [subject("mark", [hyphen])] })).ok).toBe(false);
  });
});

describe("snapshot-schema — custom-property reads are a value or missing (ADR-0094:D17 / D18 / KTD10)", () => {
  const withReads = (custom_properties: unknown) => snapshot({ subjects: [subject("host", [{ ...element(), custom_properties } as never])] });

  test("a value read and a missing read decode side by side and keep their variants", () => {
    const reads = { "--dv-accent": { kind: "value", value: "#356233" }, "--dv-unset": { kind: "missing" }, "--dv-literal": { kind: "value", value: "missing" } };
    const res = decodeSnapshot(JSON.parse(JSON.stringify(withReads(reads))));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect((res.value.subjects[0]?.elements[0] as { custom_properties?: unknown } | undefined)?.custom_properties).toEqual(reads);
  });

  test("a bare string read, a missing variant carrying a value, a value variant with no value, and an unknown kind are rejected where the two variants are admitted", () => {
    expect(decodeSnapshot(withReads({ "--a": { kind: "value", value: "#356233" }, "--b": { kind: "missing" } })).ok).toBe(true);
    for (const bad of [{ "--a": "#356233" }, { "--a": { kind: "missing", value: "" } }, { "--a": { kind: "value" } }, { "--a": { kind: "absent" } }, { "--a": null }]) {
      expect({ bad, ok: decodeSnapshot(withReads(bad)).ok }).toEqual({ bad, ok: false });
    }
  });

  test("an element without custom_properties still decodes (a run whose rules name no custom property)", () => {
    expect(decodeSnapshot(JSON.parse(JSON.stringify(snapshot()))).ok).toBe(true);
  });
});

// proves ADR-0094:D21 (a module-script record carries `module_evaluated`, the session's JS-coverage fact; a record
//        collected without it still decodes) / plan-0624 PA-5 interface
// Plausible violators: a schema that rejects the field (the evaluated faithful record could never reach a summary);
// one that admits a non-boolean (a truthy string would read as evaluated).
describe("snapshot-schema — served-asset module_evaluated (ADR-0094:D21)", () => {
  const record = { asset_id: "figure-module", url: "http://127.0.0.1:4321/figure-module.js", delivery: DeliveryEvent.Response, status: 200, sha256: "3d".repeat(32), size: 2048, worker_started: false, resource_type: "script" };
  const withRecords = (served_assets: unknown[]) => JSON.parse(JSON.stringify(snapshot({ environment: { ...snapshot().environment, served_assets: served_assets as never } }))) as unknown;

  test("a record with module_evaluated true or false decodes and keeps it", () => {
    for (const module_evaluated of [true, false]) {
      const res = decodeSnapshot(withRecords([{ ...record, module_evaluated }]));
      expect({ module_evaluated, ok: res.ok }).toEqual({ module_evaluated, ok: true });
      if (res.ok) expect((res.value.environment.served_assets?.[0] as { module_evaluated?: boolean } | undefined)?.module_evaluated).toBe(module_evaluated);
    }
  });

  test("a non-boolean module_evaluated is rejected at its path while a boolean is admitted", () => {
    expect(decodeSnapshot(withRecords([{ ...record, module_evaluated: true }])).ok).toBe(true);
    for (const bad of ["true", 1, null]) {
      const res = decodeSnapshot(withRecords([{ ...record, module_evaluated: bad }]));
      expect({ bad, ok: res.ok }).toEqual({ bad, ok: false });
      if (!res.ok) expect(res.error.path).toBe("environment.served_assets.0.module_evaluated");
    }
  });

  test("a record without module_evaluated (a Worker record, or one collected before the field) still decodes", () => {
    expect(decodeSnapshot(withRecords([record])).ok).toBe(true);
  });
});

// ------------------------------------------------------------------ SIS-1815
// proves ADR-0094:D45 (collector 4 records the raw text-overflow, overflow-y, max-height, transform, rotate, scale,
//        animation-name and white-space strings, the user-select record, the vertical excess, the boxes and the contrast
//        observation; every new field is optional) / ADR-0094:D27 (this leaf's part: a snapshot an older collector
//        wrote decodes to exactly itself) / ADR-0094:D15 (existing keys unchanged) / ADR-0094:D49 (the boxes, or a reason
//        in their place) / ADR-0094:D50 (the walk's raw colors, element first, opaque last) / ADR-0094:D51 (the recorded
//        reason; whether the sample ran) / ADR-0094:D4 (the records are separate facts, beside `facts`)
//        ADR-0094:PA-3 (raw strings in computed_style, as SIS-1769's paint strings) / ADR-0094:PA-7 / plan-0648 U2 / KTD2
// Plausible violators: `optionalWith(…, { default })` (an older snapshot gains a key, while every `ok`-only test stays
// green); the boxes as two optional fields beside a reason field (a record holding a box AND a reason decodes); free-
// string reasons (a misspelled reason decodes); an empty layer list (a walk with no opaque layer looks walked); a ratio
// stored in the record (a second place the number could come from); a record folded into `facts`.
const roundTrip = (s: unknown) => JSON.parse(JSON.stringify(s)) as unknown;
const B = STYLE_RECORD.boxRefusal;
const C = STYLE_RECORD.contrastRefusal;
const contentBox = rect(22, 26, 100.5, 40);
const paddingBox = rect(14, 21, 114.75, 52);
/** Every collector-4 record on one element, in the shapes plan-0648 KTD2 fixes. */
const FULL_RECORDS = {
  user_select: userSelectRecord("auto", "none"),
  overflow_y_excess_px: 12.5,
  boxes: measuredBoxes(contentBox, paddingBox),
  contrast: walkedContrast("rgb(26, 26, 26)", ["rgba(0, 0, 255, 0.25)", "rgb(255, 255, 255)"]),
};
const collector4 = () => snapshot({ subjects: [subject("control", [recordedElement(FULL_RECORDS, { computed_style: style(COLLECTOR_4_RAW as never) })])] });
const withRecord = (records: Record<string, unknown>) => roundTrip(snapshot({ subjects: [subject("control", [recordedElement(records)])] }));
const decodedElement = (input: unknown) => {
  const res = decodeSnapshot(input);
  return res.ok ? (res.value.subjects[0]?.elements[0] as unknown as Record<string, unknown>) : undefined;
};

describe("snapshot-schema — collector 4's records are optional and additive (ADR-0094:D45 / ADR-0094:D27)", () => {
  test("ADR-0094:D27: every snapshot an older collector shape produces decodes to a value deep-equal to its input with no added key — while a collector-4 snapshot carrying every new field also decodes", () => {
    const older: [string, unknown][] = [
      ["snapshot()", snapshot()],
      ["moduleScriptSnapshot() (collector 3: paint strings, drawn marks, custom properties, served assets)", moduleScriptSnapshot({ host_custom_properties: { "--dv-accent": { kind: "value", value: "#356233" } as never } })],
      ["workerOutcomesSnapshot(healthy)", workerOutcomesSnapshot(WORKER_OUTCOMES_STATES.healthy)],
    ];
    for (const [name, s] of older) {
      const input = roundTrip(s);
      const res = decodeSnapshot(input);
      expect({ name, ok: res.ok }).toEqual({ name, ok: true });
      if (res.ok) expect({ name, decoded: res.value as unknown }).toStrictEqual({ name, decoded: input });
    }
    const res = decodeSnapshot(roundTrip(collector4()));
    expect(res.ok).toBe(true);
  });

  test("ADR-0094:D45: a collector-4 snapshot keeps every new raw string and record verbatim", () => {
    const el = decodedElement(roundTrip(collector4()));
    expect(el).toBeDefined();
    expect(el?.["computed_style"]).toMatchObject(COLLECTOR_4_RAW);
    expect(el).toMatchObject(roundTrip(FULL_RECORDS) as Record<string, unknown>);
  });

  test("an unknown element key still fails decode where the collector-4 records are admitted (excess keys stay rejected)", () => {
    expect(decodeSnapshot(roundTrip(collector4())).ok).toBe(true);
    expect(decodeSnapshot(withRecord({ contrast_ratio: 21 })).ok).toBe(false);
    expect(decodeSnapshot(withRecord({ content_edge: measuredBoxes(contentBox, paddingBox) })).ok).toBe(false);
  });

  test("each record decodes alone: an element may carry any subset of the new fields", () => {
    for (const [key, value] of Object.entries(FULL_RECORDS)) {
      expect({ key, ok: decodeSnapshot(withRecord({ [key]: value })).ok }).toEqual({ key, ok: true });
    }
    for (const [key, value] of Object.entries(COLLECTOR_4_RAW)) {
      const s = roundTrip(snapshot({ subjects: [subject("control", [element({ computed_style: style({ [key]: value } as never) })])] }));
      expect({ key, ok: decodeSnapshot(s).ok }).toEqual({ key, ok: true });
    }
  });
});

describe("snapshot-schema — the eight raw strings sit in computed_style (ADR-0094:D45 / ADR-0094:PA-3)", () => {
  test("the snake_case raw strings are admitted, an empty one included (a recorded empty value is a value, not an absence); the hyphenated CSS names are not", () => {
    for (const [key, value] of Object.entries({ ...COLLECTOR_4_RAW, max_height: "3.35544e+07px", white_space: "preserve-breaks nowrap", text_overflow: "" })) {
      const s = roundTrip(snapshot({ subjects: [subject("control", [element({ computed_style: style({ [key]: value } as never) })])] }));
      expect({ key, value, ok: decodeSnapshot(s).ok }).toEqual({ key, value, ok: true });
    }
    for (const hyphen of ["text-overflow", "overflow-y", "max-height", "animation-name", "white-space", "user-select", "user_select"]) {
      const s = snapshot({ subjects: [subject("control", [element({ computed_style: { ...style(), [hyphen]: "x" } as never })])] });
      expect({ hyphen, ok: decodeSnapshot(s).ok }).toEqual({ hyphen, ok: false });
    }
  });

  test("a raw string is a string: a number in its place is rejected where the string is admitted", () => {
    const at = (value: unknown) => snapshot({ subjects: [subject("control", [element({ computed_style: style({ max_height: value } as never) })])] });
    expect(decodeSnapshot(at("288px")).ok).toBe(true);
    expect(decodeSnapshot(at(288)).ok).toBe(false);
  });
});

describe("snapshot-schema — user_select and the vertical excess (ADR-0094:D45 / ADR-0094:D46 / ADR-0094:D48)", () => {
  test("user_select holds the computed keyword and the resolved value; a bare string, a record missing either half, or an extra key is rejected", () => {
    expect(decodedElement(withRecord({ user_select: userSelectRecord("auto", "none") }))?.["user_select"]).toEqual({ computed: "auto", resolved: "none" });
    for (const bad of ["none", { computed: "auto" }, { resolved: "none" }, { computed: "auto", resolved: "none", inherited: true }, null]) {
      expect({ bad, ok: decodeSnapshot(withRecord({ user_select: bad })).ok }).toEqual({ bad, ok: false });
    }
  });

  test("overflow_y_excess_px is a number beside overflow_x_excess_px (0 included); a string is rejected", () => {
    for (const n of [0, 50, 12.5]) expect({ n, value: decodedElement(withRecord({ overflow_y_excess_px: n }))?.["overflow_y_excess_px"] }).toEqual({ n, value: n });
    expect(decodeSnapshot(withRecord({ overflow_y_excess_px: "50px" })).ok).toBe(false);
  });
});

describe("snapshot-schema — the boxes record is a closed union (ADR-0094:D49 / plan-0648 KTD2)", () => {
  test("the measured variant decodes with both boxes; missing either box, or a box with a non-numeric coordinate, is rejected", () => {
    expect(decodedElement(withRecord({ boxes: measuredBoxes(contentBox, paddingBox) }))?.["boxes"]).toEqual(roundTrip(measuredBoxes(contentBox, paddingBox)));
    expect(decodeSnapshot(withRecord({ boxes: measuredBoxes(rect(0, 0, 0, 0), rect(0, 0, 0, 0)) })).ok).toBe(true);
    for (const bad of [
      { kind: STYLE_RECORD.boxKind.measured, content_box: contentBox },
      { kind: STYLE_RECORD.boxKind.measured, padding_box: paddingBox },
      { kind: STYLE_RECORD.boxKind.measured, content_box: { ...contentBox, width: "100px" }, padding_box: paddingBox },
    ]) {
      expect({ bad, ok: decodeSnapshot(withRecord({ boxes: bad })).ok }).toEqual({ bad, ok: false });
    }
  });

  test("the refused variant decodes for each of ADR-0094:D49's three reasons, and only for them; a missing reason or detail is rejected", () => {
    for (const reason of Object.values(B)) expect({ reason, ok: decodeSnapshot(withRecord({ boxes: refusedBoxes(reason) })).ok }).toEqual({ reason, ok: true });
    for (const bad of [{ kind: STYLE_RECORD.boxKind.refused, detail: "x" }, refusedBoxes("not one fragment"), refusedBoxes("transformed"), { kind: STYLE_RECORD.boxKind.refused, reason: B.notOneFragment }]) {
      expect({ bad, ok: decodeSnapshot(withRecord({ boxes: bad })).ok }).toEqual({ bad, ok: false });
    }
  });

  test("negative control: a record holding fields of both variants, or an unknown kind, is rejected while each pure variant decodes", () => {
    expect(decodeSnapshot(withRecord({ boxes: measuredBoxes(contentBox, paddingBox) })).ok).toBe(true);
    expect(decodeSnapshot(withRecord({ boxes: refusedBoxes(B.nonIdentityTransform) })).ok).toBe(true);
    for (const bad of [
      { ...measuredBoxes(contentBox, paddingBox), reason: B.notOneFragment },
      { ...refusedBoxes(B.notOneFragment), content_box: contentBox, padding_box: paddingBox },
      { kind: "estimated", content_box: contentBox, padding_box: paddingBox },
    ]) {
      expect({ bad, ok: decodeSnapshot(withRecord({ boxes: bad })).ok }).toEqual({ bad, ok: false });
    }
  });
});

describe("snapshot-schema — the contrast record is a closed union of raw colors (ADR-0094:D50 / ADR-0094:D51 / plan-0648 KTD2)", () => {
  test("the walked variant decodes with either sample value and keeps the layers in order; an empty layer list, an unknown sample value, or a ratio in the record is rejected", () => {
    const layers = ["rgba(0, 0, 255, 0.25)", "rgba(255, 0, 0, 0.5)", "rgb(255, 255, 255)"];
    for (const sample of Object.values(STYLE_RECORD.contrastSample)) {
      expect({ sample, contrast: decodedElement(withRecord({ contrast: walkedContrast("rgb(0, 0, 0)", layers, sample) }))?.["contrast"] }).toEqual({ sample, contrast: walkedContrast("rgb(0, 0, 0)", layers, sample) });
    }
    for (const bad of [walkedContrast("rgb(0, 0, 0)", []), walkedContrast("rgb(0, 0, 0)", layers, "skipped"), { ...walkedContrast("rgb(0, 0, 0)", layers), ratio: 21 }, { ...walkedContrast("rgb(0, 0, 0)", layers), foreground: 0 }]) {
      expect({ bad, ok: decodeSnapshot(withRecord({ contrast: bad })).ok }).toEqual({ bad, ok: false });
    }
  });

  test("the refused variant decodes for each of ADR-0094:D51's page-side reasons, and only for them", () => {
    for (const reason of Object.values(C)) expect({ reason, ok: decodeSnapshot(withRecord({ contrast: refusedContrast(reason) })).ok }).toEqual({ reason, ok: true });
    for (const bad of [refusedContrast("gradient"), refusedContrast("unreadable"), { kind: STYLE_RECORD.contrastKind.refused, detail: "x" }]) {
      expect({ bad, ok: decodeSnapshot(withRecord({ contrast: bad })).ok }).toEqual({ bad, ok: false });
    }
  });

  test("negative control: a record holding fields of both variants is rejected while each pure variant decodes", () => {
    expect(decodeSnapshot(withRecord({ contrast: walkedContrast("rgb(0, 0, 0)", ["rgb(255, 255, 255)"]) })).ok).toBe(true);
    expect(decodeSnapshot(withRecord({ contrast: refusedContrast(C.compositing) })).ok).toBe(true);
    for (const bad of [{ ...walkedContrast("rgb(0, 0, 0)", ["rgb(255, 255, 255)"]), reason: C.compositing }, { ...refusedContrast(C.compositing), layers: ["rgb(255, 255, 255)"] }]) {
      expect({ bad, ok: decodeSnapshot(withRecord({ contrast: bad })).ok }).toEqual({ bad, ok: false });
    }
  });
});

describe("snapshot-schema — the new records stay beside facts (ADR-0094:D4)", () => {
  test("facts keeps exactly its six booleans: a new record folded into facts is rejected while beside facts it decodes", () => {
    const el = element();
    expect(Object.keys(el.facts).sort()).toEqual(["clipped_by_ancestor", "css_visible", "has_layout_box", "occluded_sample", "present", "transformed"]);
    for (const [key, value] of Object.entries(FULL_RECORDS)) {
      expect({ key, beside: decodeSnapshot(withRecord({ [key]: value })).ok }).toEqual({ key, beside: true });
      const folded = snapshot({ subjects: [subject("control", [{ ...el, facts: { ...el.facts, [key]: value } } as never])] });
      expect({ key, folded: decodeSnapshot(folded).ok }).toEqual({ key, folded: false });
    }
  });
});
