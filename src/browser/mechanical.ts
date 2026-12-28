import type { Page } from "playwright";
import type { Operation } from "../core/edits/mechanical";
import { err, ok } from "../core/result";

// Measurements here only construct the fault. The normal collector takes a
// fresh observation afterwards, including confirmation and readiness.
export async function applyMechanical(page: Page, operation: Operation) {
  const problem = await page.evaluate(op => {
    const nodes = [...document.querySelectorAll(op.selector)];
    if (!nodes.length) return "Mechanical change matched no element";
    if (nodes.some(n => n.closest("script,style,iframe,object,embed"))) return "Expected a UI element";
    switch (op.op) {
      case "append-text":
        for (const n of nodes) n.append(document.createTextNode(" Unexpected"));
        break;
      case "hide-text":
        for (const n of nodes) if (n instanceof HTMLElement) n.style.setProperty("display", "none", "important");
        break;
      case "add-button": {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Unexpected";
        nodes[0]!.appendChild(button);
        break;
      }
      case "change-text":
        if (nodes.some(n => n.matches("html,body") || n.children.length)) return "Expected leaf text";
        for (const n of nodes) n.textContent = "Changed";
        break;
      case "rename-buttons":
        for (const n of nodes) {
          const selector = 'button,[role="button"]';
          const buttons = n.matches(selector) ? [n] : n.querySelectorAll(selector);
          for (const button of buttons) button.setAttribute("aria-label", "Changed");
        }
        break;
      case "add-hook": {
        // Moving a unique peer preserves the total count when the fixture
        // confirms the state by counting it (for example, one floating menu).
        const matches = document.querySelectorAll('[data-design-subject="' + op.hook + '"]');
        const child = matches.length === 1 ? matches[0]! : document.createElement("span");
        if (child.contains(nodes[0]!) || child.matches("script,style,iframe,object,embed,html,body") || child.querySelector("script,style,iframe,object,embed"))
          return "Cannot relocate this hook";
        child.setAttribute("data-design-subject", op.hook);
        nodes[0]!.appendChild(child);
      }
        break;
      case "outside":
      case "reverse-order": {
        for (const n of nodes) if (n instanceof HTMLElement)
          n.style.setProperty("translate", op.axis === "x" ? op.offset + "px 0" : "0 " + op.offset + "px", "important");
        break;
      }
      case "overflow-x":
        for (const n of nodes) {
          const wide = document.createElement("div");
          wide.style.cssText = "width: 250vw !important; height: 1px; flex-shrink: 0;";
          (n === document.documentElement ? document.body : n).appendChild(wide);
        }
        break;
      case "blur":
        for (const n of nodes) if (n instanceof HTMLElement) n.blur();
    }
    return null;
  }, operation);
  return problem ? err(problem) : ok(undefined);
}
