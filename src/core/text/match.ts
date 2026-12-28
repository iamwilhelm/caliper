// NOTE SIS-1819 U2 / ADR-0094:D90 (PA-26) — the five match modes, each ONE comparison over one normalization, so a
// part's verdict depends only on its text and its value. Both sides are NFC-normalized, every whitespace run (any
// Unicode whitespace, a no-break space included) collapses to one space, and the ends are trimmed; every mode is
// case-sensitive. The modes are an enum and every switch over them is exhaustive with no `default`, so a sixth mode
// cannot be added without its comparison.
import { err, ok, type Result } from "../result";

export enum MatchMode {
  Exact = "exact",
  Numbers = "numbers",
  Word = "word",
  SomeText = "some text",
  Lacks = "lacks",
}

export const MATCH_MODES: readonly string[] = Object.values(MatchMode);

/** ADR-0094:D90's one normalization: NFC, whitespace runs collapsed to one space, ends trimmed. Never removes a space. */
export function normalizeText(s: string): string {
  return s.normalize("NFC").replace(/\s+/gu, " ").trim();
}

const isDigit = (c: string | undefined): boolean => c !== undefined && c >= "0" && c <= "9";

function numberEnd(text: string, start: number) {
  let j = start;
  while (isDigit(text[j])) j++;
  // One dot between two runs is a decimal point, so 1.2.3 reads as [1.2, 3].
  if (text[j] === "." && isDigit(text[j + 1])) {
    j++;
    while (isDigit(text[j])) j++;
  }
  return j;
}

/**
 * ADR-0094:D90 — the numbers in a text, in order: each maximal run of ASCII digits, with one `.` between two runs read
 * as a decimal point. No sign is read (`1-400` is 1 and 400, never −400) and no thousands separator (`1,024` is 1 and
 * 24), so a range reads as two numbers whatever dash it is written with. Iterative, one pass.
 */
export function numbersIn(text: string): readonly number[] {
  const out: number[] = [];
  let i = 0;
  while (i < text.length) {
    if (!isDigit(text[i])) {
      i += 1;
      continue;
    }
    const j = numberEnd(text, i);
    out.push(Number(text.slice(i, j)));
    i = j;
  }
  return out;
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** The code point that ends just before `i` (a surrogate pair read whole), or undefined at the start. */
function pointBefore(text: string, i: number): string | undefined {
  if (i <= 0) return undefined;
  const low = text.charCodeAt(i - 1);
  if (low >= 0xdc00 && low <= 0xdfff && i >= 2) {
    const high = text.charCodeAt(i - 2);
    if (high >= 0xd800 && high <= 0xdbff) return text.slice(i - 2, i);
  }
  return text.slice(i - 1, i);
}

/** The code point that starts at `i`, or undefined past the end. */
function pointAt(text: string, i: number): string | undefined {
  if (i >= text.length) return undefined;
  const cp = text.codePointAt(i);
  return cp === undefined ? undefined : String.fromCodePoint(cp);
}

/**
 * ADR-0094:D90 — `word`: the value occurs where neither neighbor is a Unicode letter or digit. NOTE `\b` is ASCII-only,
 * so "éempty" would count a boundary before "empty"; the neighbors are read as code points against `\p{L}\p{N}`.
 */
export function containsWord(text: string, word: string): boolean {
  if (word === "") return false;
  let from = 0;
  for (;;) {
    const at = text.indexOf(word, from);
    if (at < 0) return false;
    const before = pointBefore(text, at);
    const after = pointAt(text, at + word.length);
    const bounded = (before === undefined || !LETTER_OR_DIGIT.test(before)) && (after === undefined || !LETTER_OR_DIGIT.test(after));
    if (bounded) return true;
    from = at + 1;
  }
}

/** A comparison that ran: whether the text matched, and what was compared. */
export type MatchResult = { readonly matched: boolean; readonly text: string; readonly value: string | readonly number[] | null };

/**
 * A value of the wrong kind that reached the run (a field holding an object where `exact` needs a string, a `word`
 * value holding whitespace): ADR-0094:D90 makes it `unverified: capability-unsupported`, naming the value.
 */
export type WrongKind = { readonly detail: string };

const describe = (v: unknown): string => (typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v) ?? String(v));

/** A non-empty string value, normalized, or the wrong-kind detail. */
function stringValue(mode: MatchMode, value: unknown): Result<string, WrongKind> {
  if (typeof value !== "string") return err({ detail: `\`${mode}\` needs a string value; the value is ${describe(value)}` });
  const v = normalizeText(value);
  if (v === "") return err({ detail: `\`${mode}\` needs a non-empty string value; the value is ${describe(value)}` });
  return ok(v);
}

/**
 * Compare a text with a value under a mode. `value` is ignored for `some text`, which takes none. A value of the wrong
 * kind is an `Err`, never a mismatch: a mismatch would be a fail the page did not earn.
 */
export function matches(mode: MatchMode, text: string, value: unknown): Result<MatchResult, WrongKind> {
  const t = normalizeText(text);
  switch (mode) {
    case MatchMode.SomeText:
      return ok({ matched: t !== "", text: t, value: null });
    case MatchMode.Exact: {
      const v = stringValue(mode, value);
      return v.ok ? ok({ matched: t === v.value, text: t, value: v.value }) : v;
    }
    case MatchMode.Lacks: {
      const v = stringValue(mode, value);
      return v.ok ? ok({ matched: !t.includes(v.value), text: t, value: v.value }) : v;
    }
    case MatchMode.Word: {
      const v = stringValue(mode, value);
      if (!v.ok) return v;
      if (/\s/u.test(v.value)) return err({ detail: `\`word\` needs a value with no whitespace; the value is ${describe(value)}` });
      return ok({ matched: containsWord(t, v.value), text: t, value: v.value });
    }
    case MatchMode.Numbers: {
      const want = numbersOfValue(value);
      if (!want.ok) return want;
      const got = numbersIn(t);
      return ok({ matched: got.length === want.value.length && got.every((n, i) => n === want.value[i]), text: t, value: want.value });
    }
  }
}

/** A `numbers` value: a list of finite numbers as written, or a string read by D90's number reading. */
function numbersOfValue(value: unknown): Result<readonly number[], WrongKind> {
  if (typeof value === "string") return ok(numbersIn(normalizeText(value)));
  if (Array.isArray(value) && value.every((n) => typeof n === "number" && Number.isFinite(n))) return ok(value as readonly number[]);
  return err({ detail: `\`numbers\` needs a list of finite numbers or a string; use integer: record FIELD; for one integer. The value is ${describe(value)}` });
}

/** The region and the nonempty expectation are already normalized. Only
 * cutting next to a space can leave leading or trailing whitespace. */
export function stringEnds(text: string, starts: ReadonlySet<number>, mode: MatchMode.Word | MatchMode.Exact | MatchMode.Lacks, value: string, add: (end: number) => void) {
  if (!value) return;
  if (mode === MatchMode.Word) return wordEnds(text, starts, value, add);
  if (mode === MatchMode.Exact) {
    for (const pos of starts) {
      const start = text[pos] === " " ? pos + 1 : pos;
      if (!text.startsWith(value, start)) continue;
      const end = start + value.length;
      add(end);
      if (text[end] === " ") add(end + 1);
    }
    return;
  }
  // For lacks, every end before the first complete forbidden occurrence works.
  // Visit starts in order so an already emitted interval never needs rescanning.
  let occurrence = -1;
  let emitted = -1;
  for (let pos = 0; pos <= text.length; pos++) {
    if (!starts.has(pos)) continue;
    if (occurrence < pos) {
      occurrence = text.indexOf(value, pos);
      if (occurrence < 0) occurrence = text.length + 1;
    }
    const until = Math.min(text.length, occurrence + value.length - 1);
    for (let end = Math.max(pos, emitted + 1); end <= until; end++) add(end);
    emitted = until;
  }
}

// A substring boundary can itself delimit a word. Visit each occurrence once.
// A cut inside a surrogate pair leaves a lone code unit, just as slice does.
function wordEnds(text: string, starts: ReadonlySet<number>, word: string, add: (end: number) => void) {
  let first = text.length;
  for (const pos of starts) first = Math.min(first, pos);
  for (let at = text.indexOf(word, first); at >= 0; at = text.indexOf(word, at + 1)) {
    const before = pointBefore(text, at);
    if (!starts.has(at) && before && LETTER_OR_DIGIT.test(before) && !(before.length === 2 && starts.has(at - 1))) continue;
    const end = at + word.length;
    add(end);
    const after = pointAt(text, end);
    if (!after || !LETTER_OR_DIGIT.test(after)) {
      for (let i = end + 1; i <= text.length; i++) add(i);
      return;
    }
    if (after.length === 2) add(end + 1);
  }
}

// A segment with k numbers must contain the first k-1 numbers in full.
// Only its last number can end partway through a digit run. Never reparse
// the preceding list when trying a different end for that number.
export function numberEnds(text: string, starts: ReadonlySet<number>, want: readonly number[], add: (end: number) => void) {
  const nextDigit = (i: number) => {
    while (i < text.length && !isDigit(text[i])) i++;
    return i;
  };
  for (let pos = 0; pos <= text.length; pos++) {
    if (!starts.has(pos)) continue;
    const first = nextDigit(pos);
    if (!want.length) {
      for (let end = pos; end <= first; end++) add(end);
      pos = first;
      continue;
    }
    if (first === text.length) break;
    // Starting later in these leading separators or zeros can only remove
    // possible ends. The first nonzero in the same run is equivalent too.
    pos = first;
    while (text[pos] === "0" && isDigit(text[pos + 1])) pos++;
    let start = first;
    for (let k = 0; k < want.length && start < text.length; k++) {
      const limit = numberEnd(text, start);
      const target = want[k]!;
      if (k + 1 < want.length) {
        if (Number(text.slice(start, limit)) !== target) break;
        start = nextDigit(limit);
        continue;
      }
      // Extending a nonnegative decimal cannot decrease it. A cut after
      // the dot alone still reads the same integer.
      for (let end = start + 1; end <= limit; end++) {
        const value = Number(text.slice(start, end));
        if (value > target) break;
        if (value !== target) continue;
        add(end);
        if (end === limit) {
          const next = nextDigit(end);
          for (let e = end + 1; e <= next; e++) add(e);
        }
      }
    }
  }
}
