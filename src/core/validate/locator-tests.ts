// NOTE SIS-1819 U9 / KTD8 / ADR-0094:D95 (PA-29) / ADR-0094:D99 (PA-31) / ADR-0094:D102 (PA-34) — a pure reader of a
// binding locator for the binding check. It reads the locator in a CLOSED grammar and refuses everything else as
// unreadable, so the check fails closed instead of modelling Playwright's open selector grammar. Two review cycles
// patched that model spelling by spelling (XPath `@attr`, upper-case names, opaque engine bodies), and each cycle found
// more spellings Playwright reads as a text test or a judgment attribute (a nested `internal:has="…"` body, a CSS
// escape, a namespace prefix, a quoted-string segment, a `*` capture, `text = …`, XPath starting `(//`): an open reader
// can only lose that race. The grammar (D102) is the forms the shipped bindings use: `>>` segments, each plain CSS
// (`:has()`, `:not()`, `:is()` and D95's pseudo-classes included), `css=<CSS>`, `nth=<integer>`, or a D95-listed engine
// written exactly. In that grammar every text test (D95) and every attribute name (D99) is visible wherever it sits —
// inside `:has()`, `:not()`, `:is()` and on either side of `>>` — and a quoted string's contents are never read as a
// test (`[data-x="has-text("]` holds none). A regex over the raw locator is the rejected alternative: it cannot tell a
// quoted label from a test.
import { err, ok, type Result } from "../result";

/**
 * NOTE ADR-0094:D99 — the closed list of `data-design-*` attributes that state a judgment the browser can measure, not
 * an identity. An attribute joins it in place, in the pull request that finds it stating a judgment; every other hook
 * (the subject hook, `data-design-key`, `data-design-scroll`, a hook a product adds later) loads.
 */
export const JUDGMENT_ATTRIBUTES = ["data-design-overflow"] as const;

/** ADR-0094:D95 — the attributes whose CSS attribute selector tests an element's words. */
const TEXT_ATTRIBUTES = ["aria-label", "title", "alt", "placeholder", "value"] as const;

/** Why a locator could not be read. */
export type Unreadable = { readonly detail: string };

/** What a readable locator holds: the text tests it writes (D95), each named once; the attribute names it tests (D99), lowercased; whether an XPath segment reads an attribute. */
type Reading = { readonly textTests: ReadonlySet<string>; readonly attributes: ReadonlySet<string>; readonly xpathReadsAttribute: boolean };

const unreadable = (locator: string, why: string): Unreadable => ({ detail: `the locator ${JSON.stringify(locator)} ${why}, so it could not be read` });

// =============================================================================================
// Segments across `>>`

/**
 * NOTE review i-8gtz (ADR-0094:D95) / ADR-0094:D102 (polecat-issue-2) — the D95 engines whose UNQUOTED body the check
 * reads as plain text up to the next `>>`: an apostrophe there (`text=Don't save`) opens no quote. Each is a text test
 * whatever its body says, and its body names no attribute. `internal:attr=` is not here: its body is a CSS attribute
 * selector, read as CSS. Playwright reads only `text=` that way; for the other four its `>>` split is quote-aware, so
 * `internal:text=foo" >> css=[data-x=" >> [data-design-overflow] >> text="]` is three segments to Playwright and two to
 * an opaque reader, which hides the judgment attribute (D99) inside a quoted value. D102 therefore also splits such a
 * body quote-aware (`"`, `'` and `` ` `` open a quote, as in Playwright's pinned `parseSelectorString`) and calls the
 * locator unreadable when the two splits differ, or when that scan never closes its quote and a `>>` follows (Playwright
 * would swallow the rest of the chain). `internal:text=Don't save`, with no `>>` after it, is one segment either way.
 */
const PLAIN_TEXT_ENGINES = ["text=", "internal:text=", "internal:has-text=", "internal:has-not-text=", "internal:label="] as const;

/** The index of the quote that closes the one opening at `open` (backslash escapes skipped), or `undefined`. */
function closingQuote(s: string, open: number): number | undefined {
  const quote = s[open];
  for (let i = open + 1; i < s.length; i += 1) {
    if (s[i] === "\\") i += 1;
    else if (s[i] === quote) return i;
  }
  return undefined;
}

/** The engine Playwright itself reads opaque: its quote-blind `>>` split applies only to `text=` (`shouldIgnoreTextSelectorQuote`). */
const OPAQUE_IN_PLAYWRIGHT = "text=";

/** Where Playwright's quote-aware split ends the segment whose body starts at `from` (the next `>>` outside a quote), or `undefined` when a quote never closes. */
function quoteAwareEnd(locator: string, from: number): number | undefined {
  let quote: string | undefined;
  for (let i = from; i < locator.length; i += 1) {
    const c = locator[i]!;
    if (c === "\\") i += 1;
    else if (c === quote) quote = undefined;
    else if (quote === undefined && (c === '"' || c === "'" || c === "`")) quote = c;
    else if (quote === undefined && c === ">" && locator[i + 1] === ">") return i;
  }
  return quote === undefined ? locator.length : undefined;
}

/** Where the segment starting at `start` ends (the next `>>` outside a quoted string, or the end), or why it cannot be read. */
function segmentEnd(locator: string, start: number): Result<number, Unreadable> {
  const lead = start + locator.slice(start).length - locator.slice(start).trimStart().length;
  const engine = PLAIN_TEXT_ENGINES.find((e) => locator.startsWith(e, lead));
  const opens = locator[lead + (engine?.length ?? 0)];
  if (engine !== undefined && opens !== '"' && opens !== "'") {
    const next = locator.indexOf(">>", lead);
    const end = next === -1 ? locator.length : next;
    const body = locator.slice(start, end);
    if (body.includes("\\")) return err(unreadable(locator, "has a backslash outside a quoted string"));
    if (engine === OPAQUE_IN_PLAYWRIGHT || !/["'`]/.test(body)) return ok(end);
    // D102: the opaque split must agree with Playwright's quote-aware one, or the check would read different segments.
    const aware = quoteAwareEnd(locator, lead + engine.length);
    if (aware === undefined && next !== -1) return err(unreadable(locator, `has a \`${engine}\` body whose quote never closes before a \`>>\``));
    if (aware !== undefined && aware !== end) return err(unreadable(locator, `has a \`${engine}\` body that Playwright splits across \`>>\` differently, inside a quote`));
    return ok(end);
  }
  for (let i = start; i < locator.length; i += 1) {
    const c = locator[i]!;
    if (c === '"' || c === "'") {
      const close = closingQuote(locator, i);
      if (close === undefined) return err(unreadable(locator, `has an unterminated ${c} quote`));
      i = close;
    } else if (c === "\\") return err(unreadable(locator, "has a backslash outside a quoted string"));
    else if (c === ">" && locator[i + 1] === ">") return ok(i);
  }
  return ok(locator.length);
}

/** The locator's `>>` segments, trimmed, or why it cannot be split: an unterminated quote, or a backslash outside a quoted string (D102). */
function segmentsOf(locator: string): Result<readonly string[], Unreadable> {
  const segments: string[] = [];
  for (let start = 0; ; ) {
    const end = segmentEnd(locator, start);
    if (!end.ok) return end;
    segments.push(locator.slice(start, end.value).trim());
    if (end.value === locator.length) return ok(segments);
    start = end.value + 2;
  }
}

// =============================================================================================
// The CSS the grammar admits

/** ADR-0094:D95 — the text-testing pseudo-classes, each with how many quoted-string arguments it takes (least, most). */
const TEXT_PSEUDOS: ReadonlyMap<string, readonly [number, number]> = new Map([
  ["has-text", [1, 1]],
  ["text", [1, 1]],
  ["text-is", [1, 1]],
  ["text-matches", [1, 2]],
]);
/** The pseudo-classes whose argument is a selector list (`:has()` takes relative selectors). */
const SELECTOR_PSEUDOS: readonly string[] = ["has", "not", "is", "where"];
/** The pseudo-classes whose argument is an `An+B` step. */
const STEP_PSEUDOS: readonly string[] = ["nth-child", "nth-last-child", "nth-of-type", "nth-last-of-type"];
// A typed DOM edit may be reapplied after layout. Browser state such as
// :hover can transfer to another node after the synchronous mutation check.
const STRUCTURAL_PSEUDOS = new Set([
  "root", "scope", "empty", "first-child", "last-child", "only-child",
  "first-of-type", "last-of-type", "only-of-type",
]);
type SelectorUse = "binding" | "style" | "mutation";
const ATTRIBUTE_OPERATORS = ["=", "~=", "^=", "$=", "*="] as const;

class Unread extends Error {}

/**
 * A reader of one CSS selector list in the admitted grammar: compound selectors (type or `*`, `#id`, `.class`,
 * `[attr op value flag]`, `:pseudo`) joined by descendant, `>`, `+` and `~`. A pseudo-class with an argument is a
 * selector-list one, one of D95's text ones or an `An+B` one. Anything else — a pseudo-element, a namespace `|`, a token
 * outside these — throws `Unread`, which `readCss` turns into the unreadable result. It records every text test and
 * attribute name it passes, at any depth.
 */
class CssReader {
  private i = 0;
  readonly textTests = new Set<string>();
  readonly attributes = new Set<string>();

  constructor(private readonly s: string, private readonly use: SelectorUse) {}

  readAll(mode: "list" | "chain"): void {
    if (mode === "list") this.selectorList(false);
    else this.complex(false);
    this.ws();
    if (this.i !== this.s.length) this.fail(`an unexpected ${JSON.stringify(this.s[this.i])}`);
  }

  private fail(what: string): never {
    throw new Unread(`${what} at position ${this.i} of ${JSON.stringify(this.s)}`);
  }

  private ws(): boolean {
    const from = this.i;
    while (this.i < this.s.length && /\s/.test(this.s[this.i]!)) this.i += 1;
    return this.i > from;
  }

  private ident(): string | undefined {
    const m = /^-?[A-Za-z_][A-Za-z0-9_-]*/.exec(this.s.slice(this.i));
    if (m === null) return undefined;
    this.i += m[0].length;
    return m[0];
  }

  private string(): void {
    const close = closingQuote(this.s, this.i);
    if (close === undefined) this.fail("an unterminated quote");
    this.i = close + 1;
  }

  private selectorList(relative: boolean): void {
    this.complex(relative);
    for (this.ws(); this.s[this.i] === ","; this.ws()) {
      this.i += 1;
      this.complex(relative);
    }
  }

  private combinator(): boolean {
    if (!">+~".includes(this.s[this.i] ?? "x")) return false;
    this.i += 1;
    return true;
  }

  private complex(relative: boolean): void {
    this.ws();
    if (relative && this.combinator()) this.ws();
    this.compound();
    for (;;) {
      const spaced = this.ws();
      if (this.combinator()) this.ws();
      else if (!spaced || this.i >= this.s.length || ",)".includes(this.s[this.i]!)) return;
      this.compound();
    }
  }

  private compound(): void {
    let parts = 0;
    if (this.s[this.i] === "*") {
      this.i += 1;
      parts += 1;
    } else if (this.ident() !== undefined) parts += 1;
    for (;;) {
      const c = this.s[this.i];
      if (c === "#" || c === ".") {
        this.i += 1;
        if (this.ident() === undefined) this.fail(`a ${c} with no name`);
      } else if (c === "[") this.attribute();
      else if (c === ":") this.pseudo();
      else break;
      parts += 1;
    }
    if (parts === 0) this.fail(this.i < this.s.length ? `an unexpected ${JSON.stringify(this.s[this.i])}` : "a missing selector");
    // A compound followed by anything but whitespace, a combinator, `,`, `)` or the end is outside the grammar
    // (`*text=Save`, `text = Save`, `internal:has="…"`).
    if (this.i < this.s.length && !/[\s>+~,)]/.test(this.s[this.i]!)) this.fail(`an unexpected ${JSON.stringify(this.s[this.i])}`);
  }

  /** NOTE ADR-0094:D102 — a `|` anywhere in the selector's syntax (a namespace prefix, `|=`) is refused: a namespace spells a name the check would not see. */
  private noBar(): void {
    if (this.s[this.i] === "|") this.fail("a `|` inside an attribute selector");
  }

  private attribute(): void {
    this.i += 1;
    this.ws();
    this.noBar();
    const name = this.ident();
    if (name === undefined) this.fail("an attribute selector with no plain name");
    const lower = name.toLowerCase();
    this.attributes.add(lower);
    if ((TEXT_ATTRIBUTES as readonly string[]).includes(lower)) this.textTests.add(`[${lower}]`);
    this.ws();
    this.noBar();
    if (this.s[this.i] === "]") {
      this.i += 1;
      return;
    }
    const op = ATTRIBUTE_OPERATORS.find((o) => this.s.startsWith(o, this.i));
    if (op === undefined) this.fail("an attribute selector with no operator the check reads");
    this.i += op.length;
    this.ws();
    const number = /^-?[0-9][0-9.]*/.exec(this.s.slice(this.i));
    if (this.s[this.i] === '"' || this.s[this.i] === "'") this.string();
    else if (number !== null) this.i += number[0].length;
    else if (this.ident() === undefined) this.fail("an attribute selector with no value");
    this.ws();
    if (/[iIsS]/.test(this.s[this.i] ?? "") && !/[A-Za-z0-9_-]/.test(this.s[this.i + 1] ?? "")) this.i += 1;
    this.ws();
    this.noBar();
    if (this.s[this.i] !== "]") this.fail("an attribute selector that does not close");
    this.i += 1;
  }

  private pseudo(): void {
    this.i += 1;
    if (this.s[this.i] === ":") this.fail("a pseudo-element");
    const raw = this.ident();
    if (raw === undefined) this.fail("a `:` with no name");
    const name = raw.toLowerCase();
    const textArgs = TEXT_PSEUDOS.get(name);
    if (this.use !== "binding" && (textArgs || name === "visible")) this.fail(`:${raw} requires Playwright`);
    const takesArgument = textArgs !== undefined || SELECTOR_PSEUDOS.includes(name) || STEP_PSEUDOS.includes(name);
    if (this.s[this.i] !== "(") {
      if (takesArgument) this.fail(`\`:${raw}\` with no argument`);
      if (this.use === "mutation" && !STRUCTURAL_PSEUDOS.has(name)) this.fail(`:${raw} is not a structural selector`);
      return;
    }
    if (!takesArgument) this.fail(`\`:${raw}()\`, a pseudo-class whose argument the check does not read`);
    this.i += 1;
    if (textArgs !== undefined) {
      this.textTests.add(`:${name}()`);
      this.stringArgs(raw, textArgs);
    } else if (SELECTOR_PSEUDOS.includes(name)) this.selectorList(name === "has");
    else {
      const step = /^\s*(?:odd|even|[+-]?\d*n(?:\s*[+-]\s*\d+)?|[+-]?\d+)\s*/.exec(this.s.slice(this.i));
      if (step === null) this.fail(`\`:${raw}()\` with an argument that is not a step`);
      this.i += step[0].length;
    }
    this.ws();
    if (this.s[this.i] !== ")") this.fail(`\`:${raw}(\` that does not close`);
    this.i += 1;
  }

  private stringArgs(raw: string, [least, most]: readonly [number, number]): void {
    for (let n = 0; n < most; n += 1) {
      this.ws();
      if (n > 0 && this.s[this.i] !== ",") break;
      if (n > 0) this.i += 1;
      this.ws();
      if (this.s[this.i] !== '"' && this.s[this.i] !== "'") {
        if (n < least) this.fail(`\`:${raw}()\` whose argument is not a quoted string`);
        break;
      }
      this.string();
    }
  }
}

type CssReading = { readonly textTests: ReadonlySet<string>; readonly attributes: ReadonlySet<string> };

/** One CSS selector list read in the admitted grammar, or why it is outside it. */
function readCss(css: string, mode: "list" | "chain" = "list", use: SelectorUse = "binding"): Result<CssReading, string> {
  const reader = new CssReader(css, use);
  try {
    reader.readAll(mode);
  } catch (e) {
    if (e instanceof Unread) return err(e.message);
    throw e;
  }
  return ok({ textTests: reader.textTests, attributes: reader.attributes });
}

// =============================================================================================
// A DVL fragment must be CSS before composition. Reading it as a full
// Playwright locator would also admit other engines, including implicit XPath.
export function selectorProblem(css: string, use?: SelectorUse): string | undefined {
  const parsed = readCss(css, "chain", use);
  return parsed.ok ? undefined : parsed.error;
}

// One segment, and the whole locator

/** A quoted engine body (`"Save"`, `'Save'i`), whole: one quoted string and an optional `i` or `s` flag. */
const isQuotedBody = (body: string): boolean => /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')[is]?$/.test(body);

const reading = (textTests: Iterable<string>, attributes: Iterable<string> = [], xpathReadsAttribute = false): Reading => ({ textTests: new Set(textTests), attributes: new Set(attributes), xpathReadsAttribute });

/**
 * NOTE ADR-0094:D102 — whether an XPath expression reads an attribute: an `@`, or the `attribute` axis with any spacing
 * before `::`, outside an XPath 1.0 string literal (`'…'` or `"…"`, no escapes). XPath spells an attribute in more ways
 * than a reader can list, so the judgment check refuses any XPath that reads one; an XPath that reads none cannot name
 * a judgment attribute, and stays a plain text test (D95), loading on a present subject.
 */
const xpathReadsAttribute = (xpath: string): boolean => {
  const outsideStrings = xpath.replace(/"[^"]*"|'[^']*'/g, "");
  return outsideStrings.includes("@") || /attribute\s*::/.test(outsideStrings);
};

/** One trimmed `>>` segment read in the ADR-0094:D102 grammar, or why it is outside it. */
function readSegment(segment: string): Result<Reading, string> {
  if (/^nth=-?\d+$/.test(segment)) return ok(reading([]));
  if (segment.startsWith("nth=")) return err("`nth=` takes an integer");
  // ADR-0094:D95 — any `xpath=` selector or one that starts with `/` is a text test.
  if (segment.startsWith("xpath=") || segment.startsWith("/")) return ok(reading(["xpath"], [], xpathReadsAttribute(segment.startsWith("xpath=") ? segment.slice("xpath=".length) : segment)));
  const plain = PLAIN_TEXT_ENGINES.find((e) => segment.startsWith(e));
  if (plain !== undefined) {
    const body = segment.slice(plain.length);
    if ((body.startsWith('"') || body.startsWith("'")) && !isQuotedBody(body)) return err(`the \`${plain}\` body ${JSON.stringify(body)} is not one quoted string`);
    return ok(reading([plain]));
  }
  const engine = ["internal:attr=", "internal:role=", "role=", "css="].find((e) => segment.startsWith(e));
  const css = readCss(engine === undefined ? segment : segment.slice(engine.length));
  if (!css.ok) return err(css.error);
  const { textTests, attributes } = css.value;
  if (engine === "internal:attr=") return ok(reading(["internal:attr=", ...textTests], attributes));
  // A role selector's `[name=…]` is the accessible name again — the label, so a text test (D95).
  if (engine === "role=" || engine === "internal:role=") return ok(reading(attributes.has("name") ? ["role selector with [name]"] : [], attributes));
  return ok(reading(textTests, attributes));
}

/** The whole locator read in the ADR-0094:D102 grammar, or why it cannot be read. */
function readLocator(locator: string): Result<Reading, Unreadable> {
  const segments = segmentsOf(locator);
  if (!segments.ok) return segments;
  const textTests = new Set<string>();
  const attributes = new Set<string>();
  let readsAttribute = false;
  for (const segment of segments.value) {
    const read = readSegment(segment);
    if (!read.ok) return err(unreadable(locator, `has the segment ${JSON.stringify(segment)}, which is not plain CSS, \`css=\`, \`nth=<integer>\` or an engine ADR-0094:D95 lists written exactly (${read.error}; ADR-0094:D102)`));
    read.value.textTests.forEach((t) => textTests.add(t));
    read.value.attributes.forEach((a) => attributes.add(a));
    readsAttribute ||= read.value.xpathReadsAttribute;
  }
  return ok({ textTests, attributes, xpathReadsAttribute: readsAttribute });
}

/** ADR-0094:D95 — every text test in the locator, each named once by the token that wrote it. */
export function textTestsOf(locator: string): Result<readonly string[], Unreadable> {
  const read = readLocator(locator);
  return read.ok ? ok([...read.value.textTests]) : read;
}

/**
 * ADR-0094:D99 — every judgment attribute the locator names in an attribute selector.
 * NOTE ADR-0094:D102 — an XPath segment that reads an attribute (`xpathReadsAttribute`) is unreadable for this check
 * rather than "no attribute": its attribute names are not read, so it cannot be shown free of a judgment attribute.
 */
export function judgmentAttributesOf(locator: string): Result<readonly string[], Unreadable> {
  const read = readLocator(locator);
  if (!read.ok) return read;
  if (read.value.xpathReadsAttribute) return err(unreadable(locator, "has an XPath segment that reads an attribute, whose names the judgment-attribute check does not read (ADR-0094:D102)"));
  return ok([...read.value.attributes].filter((n) => (JUDGMENT_ATTRIBUTES as readonly string[]).includes(n)));
}
