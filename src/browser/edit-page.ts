// NOTE SIS-1820 U2 / KTD10–KTD12 — an edit run can apply a typed change, check and insert CSS, run a script,
// and fingerprint the page. Each edit failure comes back as `Err` with a diagnostic, never as a
// throw into the run (ADR-0094:D107): a broken edit is a reported outcome, not a crashed run.
//
// The functions passed to `page.evaluate` are self-contained in-page code (no closures over Node values), as in
// `page-script.ts`. Nothing here defines a page global or reads a verdict from an edit.
import type { JSHandle, Page } from "playwright";
import { changeCss, type Change } from "../core/dvl/change";
import type { CaptureGuard } from "./application-readiness";
import { countTopLevelRules } from "../core/edits/css-rules";
import { err, ok, type Result } from "../core/result";
import { withinDeadline } from "./deadline";

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Parse-check `css` (ADR-0094:D107), then insert it as one `style[data-design-edit]`, replacing an earlier one. */
export async function checkAndApplyCss(page: Page, css: string): Promise<Result<void, string>> {
  // NOTE KTD11 — `replaceSync` throws on some syntax and silently drops a rule on other syntax (and drops every
  // `@import`), so both are checked: the throw, and a parsed sheet holding fewer top-level rules than the text. A
  // style rule left with no declaration (empty, or every declaration invalid) is also a dropped rule. Only a sheet
  // that passes is inserted, so a broken edit never touches the page.
  const expected = countTopLevelRules(css);
  try {
    const problem = await page.evaluate(
      ({ text, expectedRules }) => {
        const sheet = new CSSStyleSheet();
        try {
          sheet.replaceSync(text);
        } catch (e) {
          return `the browser refused the CSS: ${e instanceof Error ? e.message : String(e)}`;
        }
        if (sheet.cssRules.length < expectedRules) return `the browser's parser dropped ${expectedRules - sheet.cssRules.length} of ${expectedRules} top-level rules`;
        const stack: CSSRule[] = Array.from(sheet.cssRules);
        while (stack.length > 0) {
          const rule = stack.pop() as CSSRule;
          const children = "cssRules" in rule ? Array.from((rule as CSSGroupingRule).cssRules) : [];
          if (rule instanceof CSSStyleRule && rule.style.length === 0 && children.length === 0) return `the style rule ${rule.selectorText} holds no declaration the browser kept`;
          stack.push(...children);
        }
        // Reaching the state again (ADR-0094:D105) replaces the one marked sheet; sheets never stack.
        const existing = document.querySelector("style[data-design-edit]");
        const style = existing ?? document.createElement("style");
        style.setAttribute("data-design-edit", "");
        style.textContent = text;
        if (existing === null) (document.head ?? document.documentElement).appendChild(style);
        return null;
      },
      { text: css, expectedRules: expected },
    );
    return problem === null ? ok(undefined) : err(problem);
  } catch (e) {
    return err(`the CSS edit could not be applied: ${messageOf(e)}`);
  }
}

/** A hover re-arrival reapplies the edit. A missing node may already be
 * gone. The fingerprint detects a no-op. */
export async function applyChange(page: Page, change: Change): Promise<Result<void, string>> {
  if (change.op === "style") return checkAndApplyCss(page, changeCss(change));
  try {
    const problem = await page.evaluate(operation => {
      const matches = document.querySelectorAll(operation.selector);
      if (matches.length > 1) return `${operation.subject} matched ${matches.length} elements. Expected a unique target.`;
      const node = matches[0];
      if (!node) return null;
      switch (operation.op) {
        case "append-to": {
          const parents = document.querySelectorAll(operation.destination);
          const parent = parents[0];
          if (!parent || parents.length !== 1) return operation.parent + " must match exactly one parent.";
          if (node.contains(parent)) return "Cannot move an element into itself or its descendant.";
          if (node.parentElement !== parent) parent.appendChild(node);
          const next = document.querySelectorAll(operation.destination);
          if (next.length !== 1 || next[0] !== parent || node.parentElement !== parent)
            return "Parent changed after moving " + operation.subject + ". Use a stable parent selector.";
          break;
        }
        case "remove":
          node.remove();
          break;
        case "text":
          node.textContent = operation.value;
          break;
        case "attributes":
          for (const [name, value] of Object.entries(operation.values)) node.setAttribute(name, value);
          break;
      }
      // A unique selector can change its target as a result of the edit
      // itself (e.g. removing :first-child). Reject it before a later hover
      // can mutate the next match and earn credit for a different defect.
      const remaining = document.querySelectorAll(operation.selector);
      if (operation.op === "append-to" && !remaining.length)
        return operation.subject + " stopped matching after the move. Use a stable selector.";
      for (const next of remaining) {
        if (next !== node) return `${operation.subject} matched a different element after the change. Use a stable selector.`;
      }
      return null;
    }, change);
    return problem === null ? ok(undefined) : err(problem);
  } catch (e) {
    return err(`could not change ${change.subject}: ${messageOf(e)}`);
  }
}

/** Run `body` in the page as the body of an async function; a throw, a rejection, or no settle within `budgetMs` is `Err`. */
export async function runScriptEdit(page: Page, body: string, budgetMs: number): Promise<Result<void, string>> {
  // NOTE KTD10 — the body is evaluated as a STRING through DevTools `Runtime.evaluate`, which a page's
  // Content-Security-Policy does not govern (an in-page `new AsyncFunction` would be blocked by a later `script-src`
  // without 'unsafe-eval'). The newline before the close keeps a trailing `//` comment from swallowing it. The bound
  // is Node-side (`withinDeadline`): a never-settling page promise cannot hold the run, though the page keeps the
  // pending work, so the caller discards a timed-out page.
  const source = `(async () => {\n${body}\n})().then(() => undefined)`;
  try {
    await withinDeadline("edit script", budgetMs, () => page.evaluate(source));
    return ok(undefined);
  } catch (e) {
    return err(`the script edit failed: ${messageOf(e)}`);
  }
}

/** ADR-0094:D108's fingerprint of the composed tree, except the edit's own style sheet. */
export async function pageFingerprint(page: Page, guard?: JSHandle<CaptureGuard>): Promise<string> {
  // NOTE KTD12 — hashed in the page, so a fingerprint is 16 hex characters rather than megabytes of serialized tree.
  // Two FNV-1a 32-bit hashes with different seeds give 64 bits. A collision can only make a real edit read as
  // unchanged, which is `broken` and blocks readiness, so the error direction is fail-closed.
  // Walked: every element, crossing OPEN shadow roots (a closed root's `shadowRoot` is null, the named limit), with
  // its tag, sorted attributes, own text, border box and every computed property. Pseudo-elements are not read
  // (ADR-0094:D116). Only the edit's own `style[data-design-edit]` is skipped: skipping every `<style>` would hide a
  // script edit that rewrites a page sheet.
  return page.evaluate(sample => {
    if (sample && !sample.current()) throw Error("application readiness changed before the fingerprint");
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193 ^ 0x9e3779b9;
    const fold = (s: string): void => {
      // Keep the inner loop on local 32-bit integers. Publishing both hashes
      // to the closure per character roughly doubles the cost on large pages.
      let a = h1 | 0;
      let b = h2 | 0;
      for (let i = 0; i < s.length; i += 1) {
        const c = s.charCodeAt(i);
        a = Math.imul(a ^ c, 0x01000193);
        b = Math.imul(b ^ c, 0x01000193);
      }
      // A separator so adjacent fields cannot run together into the same stream.
      h1 = Math.imul(a ^ 0x1f, 0x01000193) >>> 0;
      h2 = Math.imul(b ^ 0x1f, 0x01000193) >>> 0;
    };
    const visit = (el: Element): void => {
      if (el.tagName === "STYLE" && el.hasAttribute("data-design-edit")) return;
      fold(`<${el.tagName}`);
      for (const a of Array.from(el.attributes).map((x) => `${x.name}=${x.value}`).sort()) fold(a);
      let own = "";
      for (const n of Array.from(el.childNodes)) if (n.nodeType === Node.TEXT_NODE) own += n.textContent ?? "";
      fold(own);
      const r = el.getBoundingClientRect();
      fold(`${r.x},${r.y},${r.width},${r.height}`);
      const cs = getComputedStyle(el);
      const count = cs.length;
      for (let i = 0; i < count; i += 1) {
        const name = cs.item(i);
        fold(`${name}:${cs.getPropertyValue(name)}`);
      }
      const root = el.shadowRoot;
      if (root !== null) {
        fold("#shadow");
        for (const child of Array.from(root.children)) visit(child);
      }
      for (const child of Array.from(el.children)) visit(child);
      fold(">");
    };
    visit(document.documentElement);
    return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
  }, guard);
}
