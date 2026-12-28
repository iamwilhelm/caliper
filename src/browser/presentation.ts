import type { Page } from "playwright";
import { BrowserDeadlineError, withinDeadline } from "./deadline";

export type SnapshotPresentation = "authored" | "deterministic";

const DETERMINISTIC_CAPTURE_CSS = `
  *, *::before, *::after {
    animation: none !important;
    transition: none !important;
    caret-color: transparent !important;
    scrollbar-color: transparent transparent !important;
    scroll-behavior: auto !important;
  }
  *::-webkit-scrollbar { width: 0 !important; height: 0 !important; }
`;

/** Freeze only capture presentation; acknowledge removal before the next input. */
export async function withSnapshotPresentation<T>(
  page: Page,
  presentation: SnapshotPresentation,
  timeoutMs: number,
  operation: () => Promise<T>,
): Promise<T> {
  if (presentation === "authored") return operation();
  const style = await withinDeadline("capture presentation", timeoutMs + 1000,
    () => page.addStyleTag({ content: DETERMINISTIC_CAPTURE_CSS }));
  let discard = false;
  try { return await operation(); }
  catch (error) {
    discard = error instanceof BrowserDeadlineError;
    throw error;
  }
  finally {
    // A stalled protocol call leaves page work pending; only the owner may close it.
    if (!discard) await withinDeadline("capture presentation release", timeoutMs + 1000,
      () => style.evaluate((node) => node.parentNode?.removeChild(node)));
  }
}
