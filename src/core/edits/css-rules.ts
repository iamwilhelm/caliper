// NOTE SIS-1820 U2 / KTD11 / ADR-0094:D107 — the text side of "the parsed sheet holds fewer top-level rules than the
// text". `CSSStyleSheet.replaceSync` throws on some bad syntax and silently drops a rule on other syntax (and always
// drops `@import`), so the browser's parse alone cannot tell an edit applied from an edit half-applied. This count is
// what the AUTHOR wrote, rules the parser would drop included, so a shortfall in the parsed sheet is a dropped rule.
// It is a scanner, not a parser: it only has to find rule boundaries, so it tracks nesting depth and skips strings
// and comments, where a brace or a semicolon is not syntax.

/** Top-level rules: brace blocks at depth 0, and `@` statements ending in `;`. Strings and comments are skipped. */
export function countTopLevelRules(css: string): number {
  let count = 0;
  let depth = 0;
  // Whether the top-level statement being read has begun (its first non-space character decides), and whether it
  // began with `@` (only an at-statement ends at `;`).
  let started = false;
  let isAt = false;
  let i = 0;
  while (i < css.length) {
    const ch = css[i] as string;
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end === -1 ? css.length : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = afterString(css, i);
      continue;
    }
    if (depth === 0 && !started && !/\s/.test(ch)) {
      started = true;
      isAt = ch === "@";
    }
    if (ch === "{") depth += 1;
    else if (ch === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0) {
        count += 1;
        started = false;
      }
    } else if (ch === ";" && depth === 0) {
      if (isAt) count += 1;
      started = false;
    }
    i += 1;
  }
  return count;
}

/** The index just past the string that opens at `start`, honoring backslash escapes; an unclosed string runs to the end. */
function afterString(css: string, start: number): number {
  const quote = css[start];
  let i = start + 1;
  while (i < css.length) {
    if (css[i] === "\\") i += 2;
    else if (css[i] === quote) return i + 1;
    else i += 1;
  }
  return css.length;
}
