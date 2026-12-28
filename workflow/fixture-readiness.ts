import type { ReadinessRequest } from "../src/browser/application-readiness";

export type { ReadinessRequest };

type Target = Pick<Window, "__caliperReady">;

/** Register at mount. Track deferred rendering when it is scheduled, including the delay before it starts. */
export function installFixtureReadiness(target: Target) {
  let pending = 0;
  let idle: Promise<void>;
  let finish: () => void;
  let failed = false;
  let receipt: string | undefined;

  async function track<T>(work: () => Promise<T>): Promise<T> {
    receipt = undefined;
    if (pending++ === 0) idle = new Promise<void>(resolve => { finish = resolve; });
    try {
      return await work();
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      if (--pending === 0) finish();
    }
  }

  async function acknowledge({ generation }: ReadinessRequest) {
    // Work can register more work before the previous acknowledgement resumes.
    while (pending > 0) await idle;
    if (failed) throw Error("fixture rendering failed");
    receipt = generation;
    return generation;
  }
  // Even work that finishes between two samples invalidates the old receipt.
  target.__caliperReady = Object.assign(acknowledge, {
    isCurrent: (generation: string) => receipt === generation,
  });

  return {
    track,
    dispose() {
      if (target.__caliperReady === acknowledge) delete target.__caliperReady;
    },
  };
}
