import { expect, test } from "bun:test";
import { installFixtureReadiness } from "./fixture-readiness";

const request = { generation: "current", phase: "capture", width: 375, height: 812 } as const;

test("a fixture waits for registered work, including a nested task added before the first completes", async () => {
  const page: Pick<Window, "__caliperReady"> = {};
  const fixture = installFixtureReadiness(page);
  const first = Promise.withResolvers<void>();
  const nested = Promise.withResolvers<void>();
  const work = fixture.track(async () => {
    await first.promise;
    void fixture.track(() => nested.promise);
  });
  let done = false;
  const ready = Promise.resolve(page.__caliperReady!(request)).then(token => { done = true; return token; });
  first.resolve();
  await work;
  await Promise.resolve();
  expect(done).toBe(false);
  nested.resolve();
  expect(await ready).toBe("current");
  expect(await page.__caliperReady!({ ...request, generation: "next" })).toBe("next");
});

test("a failed render cannot acknowledge readiness", async () => {
  const page: Pick<Window, "__caliperReady"> = {};
  const fixture = installFixtureReadiness(page);
  await expect(fixture.track(async () => { throw Error("failed render"); })).rejects.toThrow("failed render");
  await expect(Promise.resolve(page.__caliperReady!(request))).rejects.toThrow();
});

test("an old fixture cannot uninstall a new fixture's readiness handler", () => {
  const page: Pick<Window, "__caliperReady"> = {};
  const old = installFixtureReadiness(page);
  const current = installFixtureReadiness(page);
  old.dispose();
  expect(page.__caliperReady).toBeFunction();
  current.dispose();
  expect(page.__caliperReady).toBeUndefined();
});
