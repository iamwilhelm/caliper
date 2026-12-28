import type { Page } from "playwright";
import type { SetupGuard, SetupInstruction, SetupTarget } from "../core/dvl/setup";
import { err, ok, type Result } from "../core/result";
import { phaseBudget } from "./deadline";

// Replay has two destinations. A width change can deactivate a previously
// established endpoint while leaving the same scroller mounted. Release it
// before measuring, just as the full-page screenshot will do.
type ScrollPosition = "initial" | "end" | "origin" | "release";
async function positionList(nodes: Element[], mode: ScrollPosition) {
  if (!nodes.length && mode === "release") return;
  if (nodes.length !== 1) throw Error("scroll requires one target");
  const el = nodes[0]!;
  const atOrigin = mode === "origin" || mode === "release";
  const offset = () => atOrigin ? 0 : el.scrollHeight - el.clientHeight;
  // A focus or smooth-scroll update queued by the preceding action can
  // still land on the next frame. Reassert only a displaced origin once,
  // then require the same settling check before allowing any measurement.
  const position = async () => {
    el.scrollTo({ top: offset(), behavior: "instant" });
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  };
  await position();
  if (mode === "origin" && el.isConnected && Math.abs(el.scrollTop) > 0.5) await position();
  // Only the initial request for the end requires overflow. A resize or edit can make
  // the entire list fit, with both endpoints at zero.
  if (!el.isConnected || (mode === "initial" && offset() <= 0) || Math.abs(el.scrollTop - offset()) > 0.5)
    throw Error("no scroll range or did not reach " + (atOrigin ? "origin" : "end"));
}

// Playwright retries an unstable target with increasing delays, eventually
// sleeping half a second after a single moving frame. While the document is
// animating, follow the target at display cadence first. The locator then
// resolves it afresh and performs all normal actionability and hit tests.
async function followMovingTarget(nodes: Element[], remainingMs: number) {
  if (nodes.length !== 1 || !document.getAnimations().some(a => a.playState === "running")) return;
  const until = performance.now() + remainingMs;
  const el = nodes[0]!;
  let previous = el.getBoundingClientRect();
  while (el.isConnected && performance.now() < until) {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const box = el.getBoundingClientRect();
    if (box.x === previous.x && box.y === previous.y && box.width === previous.width && box.height === previous.height) return;
    previous = box;
  }
}

/** A single phase budget covers every action, including predicate reads.
 * Locators resolve at use time, so an earlier action can replace the target. */
export async function preparePage(page: Page, steps: readonly SetupInstruction[], timeoutMs: number,
  record: (key: string, ms: number) => void, scroll: "restore" | ((step: SetupInstruction) => void)): Promise<Result<void, string>> {
  const budget = phaseBudget(timeoutMs);
  function opts() {
    const timeout = Math.ceil(budget.remaining());
    if (!timeout) throw Error("setup deadline expired");
    return { timeout };
  }
  function locate(target: SetupTarget) {
    const locator = page.locator(target.locator);
    return target.first ? locator.first() : locator;
  }
  async function holds(g: SetupGuard) {
    switch (g.kind) {
      case "below":
      case "from": {
        const width = page.viewportSize()?.width;
        if (width === undefined) throw Error("unknown viewport width");
        return (width < g.width) === (g.kind === "below");
      }
      case "if-visible":
      case "unless-visible":
        return await locate(g.target).isVisible() === (g.kind === "if-visible");
      case "if-attribute":
      case "unless-attribute":
        // Like visibility, a guard samples the current DOM. An explicit wait
        // is required when the target has yet to mount.
        return await locate(g.target).evaluateAll((nodes, { attribute, value }) => {
          if (nodes.length > 1) throw Error("attribute guard requires a unique target");
          return nodes[0]?.getAttribute(attribute) === value;
        }, { attribute: g.attribute, value: g.value }) === (g.kind === "if-attribute");
    }
  }
  async function perform(step: SetupInstruction) {
    switch (step.kind) {
      case "press": return page.keyboard.press(step.key);
      case "type": return page.keyboard.type(step.value);
      case "move": return page.mouse.move(step.x, step.y);
      case "wait": return locate(step.target).waitFor({ state: step.state, ...opts() });
      case "fill": return locate(step.target).fill(step.value, opts());
      case "click": {
        const locator = locate(step.target);
        await locator.evaluateAll(followMovingTarget, opts().timeout);
        return locator.click(opts());
      }
      case "hover": return locate(step.target).hover(opts());
      case "focus": return locate(step.target).focus(opts());
      case "scroll": {
        const locator = locate(step.target);
        await locator.waitFor({ state: "visible", ...opts() });
        await locator.evaluateAll<void, ScrollPosition>(positionList, step.position === "origin" ? "origin" : scroll === "restore" ? "end" : "initial");
        // Only a scroll that actually ran establishes a hold. Re-resolve the
        // locator at each size without replaying DOM predicates or actions.
        if (scroll !== "restore") scroll({ ...step, guards: step.guards.filter(g => "width" in g) });
      }
    }
  }
  // Release inactive positions first. An active declaration may refer to
  // the same list through another alias and must always win.
  const inactive = new Set<SetupInstruction>();
  if (scroll === "restore") {
    for (const step of steps) {
      if (step.kind !== "scroll") continue;
      try {
        for (const guard of step.guards) {
          if (await holds(guard)) continue;
          inactive.add(step);
          await locate(step.target).evaluateAll<void, ScrollPosition>(positionList, "release");
          break;
        }
      } catch (error) {
        return err(`setup line ${step.line} (scroll): ${String(error).split("\n")[0]}`);
      }
    }
  }
  // Only setup can opt in. Never replay a media override when holding a
  // scroller for a measurement, and leave an existing preference alone.
  let overridden = false;
  async function setMotion(reduce: boolean) {
    if (reduce === overridden) return;
    if (reduce && await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)) return;
    await page.emulateMedia({ reducedMotion: reduce ? "reduce" : "no-preference" });
    overridden = reduce;
  }
  try {
    steps: for (const step of steps) {
      if (inactive.has(step)) continue;
      try {
        opts();
        if (scroll !== "restore") {
          await setMotion(step.motion === "reduce");
          for (const guard of step.guards) if (!await holds(guard)) continue steps;
        }
        const start = performance.now();
        await perform(step);
        record("setup." + step.kind, performance.now() - start);
        opts();
      } catch (error) {
        return err(`setup line ${step.line} (${step.kind}): ${String(error).split("\n")[0]}`);
      }
    }
  } finally {
    await setMotion(false);
  }
  return budget.expired() ? err("setup deadline expired") : ok(undefined);
}
