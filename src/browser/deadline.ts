/** Host-clock deadline: page.evaluate does not inherit Playwright's locator timeout.
 * A timeout does not cancel the operation. The page owner must discard timed-out work.
 */
export class BrowserDeadlineError extends Error {
  constructor(readonly phase: string, readonly timeoutMs: number) {
    super(`${phase} did not finish within ${timeoutMs}ms; discard the affected page`);
    this.name = "BrowserDeadlineError";
  }
}

/** One semantic phase uses one monotonic clock, including all of its nested reads. */
export function phaseBudget(timeoutMs: number): { remaining(): number; expired(): boolean } {
  const deadline = performance.now() + timeoutMs;
  return {
    remaining: () => Math.max(0, deadline - performance.now()),
    expired: () => performance.now() >= deadline,
  };
}

export async function withinDeadline<T>(phase: string, timeoutMs: number, operation: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new BrowserDeadlineError(phase, timeoutMs)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
