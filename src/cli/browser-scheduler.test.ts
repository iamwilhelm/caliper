import { expect, test } from "bun:test";
import { controlsBinding } from "../core/test-support";
import { SetupStepKind } from "../core/schema/binding-schema";
import { uniformMatrixPlan } from "./matrix";
import { layoutJobs, browserQueues } from "./browser-scheduler";

test("partition at independent entry points but retain each dependent action, size and reset", () => {
  const binding = controlsBinding();
  const first = binding.states[0]!;
  const states = ["rest", "advanced", "direct", "child", "last"];
  const plan = uniformMatrixPlan({
    binding: { ...binding, state_entry: "per-layout", actions: [], states: states.map(state_id => ({
      ...first, state_id, setup: ["advanced", "child"].includes(state_id) ? [] : [{ kind: SetupStepKind.Navigate, fixture_id: state_id }],
    })) },
    states, viewports: [{ w: 375, h: 812 }, { w: 1280, h: 720 }],
    transitions: [{ transition: { from: "direct", action_id: "advance", to: "child" }, viewport: { w: 375, h: 812 } }],
    setup: ["advanced", "direct", "last"].map(state_id => ({ state_id, name: state_id, mode: "isolated", steps: [] })),
  });
  const jobs = layoutJobs(plan)!;
  const groups = [["rest", "advanced"], ["direct", "child"], ["last"]];
  expect(jobs.map(j => j.states.map(s => s.state_id))).toEqual([...groups, ...groups]);
  expect(jobs.map(j => j.arrival_viewport?.w)).toEqual([1280,1280,1280,375,375,375]);
  expect(jobs.flatMap(j => j.transitions)).toEqual([...plan.transitions]);
  expect(layoutJobs({ ...plan, setup: [] })).toBeUndefined();
  expect(layoutJobs({ ...plan, document: { fixture_id: "controls" } })).toBeUndefined();
});

test("slow mounts reduce edit concurrency before the hard deadline without skipping queued work", async () => {
  const queues = browserQueues({ cpu: 18, mounts: true, independent: true, usesLocators: true, loadLimit: 500 });
  for (let i = 0; i < 3; i++) queues.forPage("clean").observeLoad(110);
  const gates = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
  const seen: number[] = [];
  const jobs = gates.map((gate,i) => queues.forPage("isolated-edit").navigate(async () => {
    seen.push(i);
    await gate.promise;
    return i;
  }));
  await Bun.sleep(0);
  expect(seen).toEqual([0, 1]);
  queues.forPage("clean").observeLoad(410);
  gates[0]!.resolve();
  await jobs[0];
  await Bun.sleep(0);
  expect(seen).toEqual([0, 1]);
  gates[1]!.resolve();
  gates[2]!.resolve();
  expect(await Promise.all(jobs)).toEqual([0, 1, 2]);
});

test("the clean matrix can overlap cheap loads, but a heavy application cannot fan out on stale samples", async () => {
  const queues = browserQueues({ cpu: 18, mounts: true, independent: true, usesLocators: true, loadLimit: 500 });
  const peak = async () => {
    let active = 0;
    let max = 0;
    const gate = Promise.withResolvers<void>();
    const jobs = Array.from({ length: 6 }, () => queues.forPage("clean").navigate(async () => {
      max = Math.max(max, ++active);
      await gate.promise;
      active--;
    }));
    await Bun.sleep(0);
    gate.resolve();
    await Promise.all(jobs);
    return max;
  };
  expect(await peak()).toBe(1);
  for (let i = 0; i < 3; i++) queues.forPage("clean").observeLoad(240);
  expect(await peak()).toBe(2);
  for (let i = 0; i < 10; i++) queues.forPage("clean").observeLoad(240);
  expect(await peak()).toBe(2);
  for (let i = 0; i < 6; i++) queues.forPage("clean").observeLoad(115);
  expect(await peak()).toBe(4);
  queues.forPage("clean").observeLoad(405);
  expect(await peak()).toBe(1);
});

test("only independent fixtures with sustained load headroom can expand the page pool", async () => {
  const options = { cpu: 18, mounts: true, independent: true, usesLocators: true, loadLimit: 500 };
  const queues = browserQueues({ ...options, usesLocators: false });
  const ordered = browserQueues({ ...options, independent: false });
  const page = queues.forPage("clean");
  const lane = ordered.forPage("clean");
  const peak = async (schedule: typeof page.measure) => {
    const gate = Promise.withResolvers<void>();
    let admitted = 0;
    const jobs = Array.from({ length: 26 }, () => schedule(async () => { admitted++; await gate.promise; }));
    await Bun.sleep(0);
    const count = admitted;
    gate.resolve();
    await Promise.all(jobs);
    return count;
  };
  expect(await peak(page.measure)).toBe(6);
  for (let i = 0; i < 10; i++) {
    queues.forPage("clean").observeLoad(135);
    ordered.forPage("clean").observeLoad(135);
  }
  expect(await peak(page.measure)).toBeGreaterThan(6);
  expect(await peak(queues.schedule)).toBeLessThanOrEqual(24);
  expect(await peak(queues.baseline)).toBeGreaterThan(4);
  expect(await peak(lane.measure)).toBe(6);
  expect(await peak(lane.navigate)).toBe(1);
  queues.forPage("clean").observeLoad(400);
  expect(await peak(page.measure)).toBe(6);
  expect(await peak(queues.baseline)).toBe(4);
});

test("costly application edits stay within measurement capacity until cold loads earn more slots", async () => {
  const options = { cpu: 18, mounts: true, independent: true, loadLimit: 500 };
  for (const usesLocators of [false, true]) {
    const queues = browserQueues({ ...options, usesLocators });
    const observe = (ms: number) => queues.forPage("isolated-edit").observeLoad(ms);
    const peak = async () => {
      const gate = Promise.withResolvers<void>();
      let started = 0;
      const jobs = Array.from({ length: 12 }, (_, i) => queues.schedule(async () => {
        started++;
        await gate.promise;
        return i;
      }));
      await Bun.sleep(0);
      const active = started;
      gate.resolve();
      expect(await Promise.all(jobs)).toEqual(jobs.map((_, i) => i));
      return active;
    };
    expect(await peak()).toBe(6);
    for (let i = 0; i < 3; i++) observe(240);
    expect(await peak()).toBe(6);
    for (let i = 0; i < 3; i++) observe(140);
    expect(await peak()).toBeGreaterThan(6);
    observe(350);
    expect(await peak()).toBe(6);
  }
});

test("warm layout resets cannot raise cold admission, but a slow reset still reduces it", async () => {
  const queues = browserQueues({ cpu: 18, mounts: true, independent: true, usesLocators: true, loadLimit: 500 });
  const overlap = async (mode: "clean" | "ordered-edit" | "isolated-edit") => {
    const gate = Promise.withResolvers<void>();
    let active = 0;
    const jobs = Array.from({ length: 3 }, () => queues.forPage(mode).navigate(async () => {
      active++;
      await gate.promise;
    }));
    await Bun.sleep(0);
    const count = active;
    gate.resolve();
    await Promise.all(jobs);
    return count;
  };
  const block = queues.forPage("clean");
  block.observeLoad(390);
  for (let i = 0; i < 4; i++) block.observeLoad(100);
  expect(await overlap("clean")).toBe(1);
  for (let i = 0; i < 3; i++) queues.forPage("ordered-edit").observeLoad(100);
  expect(await overlap("clean")).toBe(1);
  for (let i = 0; i < 3; i++) queues.forPage("clean").observeLoad(100);
  expect(await overlap("clean")).toBe(2);
  expect(await overlap("isolated-edit")).toBe(2);
  expect(await overlap("ordered-edit")).toBe(1);
  block.observeLoad(410);
  expect(await overlap("clean")).toBe(1);
});

test("slow hydration bounds live edit contexts even when navigations are already serial", async () => {
  for (const independent of [false, true]) {
    const queues = browserQueues({ cpu: 18, mounts: true, independent, usesLocators: true, loadLimit: 500 });
    const peak = async (schedule = queues.schedule) => {
      const gate = Promise.withResolvers<void>();
      let active = 0;
      const jobs = Array.from({ length: 8 }, () => schedule(async () => { active++; await gate.promise; }));
      await Bun.sleep(0);
      const count = active;
      gate.resolve();
      await Promise.all(jobs);
      return count;
    };
    expect(await peak(queues.baseline)).toBe(2);
    for (let i = 0; i < 6; i++) queues.forPage("clean").observeLoad(110);
    expect(await peak(queues.baseline)).toBe(independent ? 4 : 2);
    queues.forPage("clean").observeLoad(433);
    expect(await peak(queues.baseline)).toBe(2);
    expect(await peak()).toBe(independent ? 4 : 3);
    queues.forPage("ordered-edit").observeLoad(463);
    expect(await peak()).toBe(3);
    for (let i = 0; i < 8; i++) queues.forPage("isolated-edit").observeLoad(305);
    expect(await peak()).toBe(independent ? 5 : 3);
  }
});

test("two staggered navigations can overlap when contexts are capped and hydration has headroom", async () => {
  const queues = browserQueues({ cpu: 18, mounts: true, independent: true, usesLocators: true, loadLimit: 500 });
  queues.forPage("clean").observeLoad(435);
  for (let i = 0; i < 5; i++) queues.forPage("isolated-edit").observeLoad(299);
  const gate = Promise.withResolvers<void>();
  let admitted = 0;
  const jobs = Array.from({ length: 4 }, () => queues.forPage("isolated-edit").navigate(async () => { admitted++; await gate.promise; }));
  await Bun.sleep(0);
  const count = admitted;
  gate.resolve();
  await Promise.all(jobs);
  expect(count).toBe(2);
});

test("a stream of independent 375 ms starts can overlap transfer without opening a third slot", async () => {
  const queues = browserQueues({ cpu: 18, mounts: true, independent: true, usesLocators: true, loadLimit: 500 });
  const page = () => queues.forPage("isolated-edit");
  for (let i = 0; i < 6; i++) page().observeLoad(375);
  const gate = Promise.withResolvers<void>();
  let admitted = 0;
  const jobs = Array.from({ length: 4 }, () => page().navigate(async () => { admitted++; await gate.promise; }));
  await Bun.sleep(0);
  const count = admitted;
  gate.resolve();
  await Promise.all(jobs);
  expect(count).toBe(2);
});

test("isolated edits recover the original tab limit after contention without expanding hydration", async () => {
  const queues = browserQueues({ cpu: 18, mounts: true, independent: true, usesLocators: true, loadLimit: 500 });
  const peak = async () => {
    const gate = Promise.withResolvers<void>();
    let started = 0;
    const jobs = Array.from({ length: 12 }, () => queues.schedule(async () => { started++; await gate.promise; }));
    await Bun.sleep(0);
    const count = started;
    gate.resolve();
    await Promise.all(jobs);
    return count;
  };
  const sample = (ms: number) => queues.forPage("isolated-edit").observeLoad(ms);
  sample(461);
  expect(await peak()).toBe(3);
  const warm = queues.forPage("isolated-edit");
  for (let i = 0; i < 20; i++) warm.observeLoad(150);
  expect(await peak()).toBe(3);
  for (let i = 0; i < 12; i++) sample(290);
  expect(await peak()).toBe(6);
  for (let i = 0; i < 8; i++) sample(290);
  expect(await peak()).toBe(8);
  warm.observeLoad(410);
  expect(await peak()).toBe(6);
});

test("a clean first navigation on ordered pages can restore slots, warm resets cannot", async () => {
  const queues = browserQueues({ cpu: 18, mounts: true, independent: false, usesLocators: true, loadLimit: 500 });
  const peak = async (schedule = queues.schedule) => {
    const gate = Promise.withResolvers<void>();
    let started = 0;
    const jobs = Array.from({ length: 8 }, () => schedule(async () => { started++; await gate.promise; }));
    await Bun.sleep(0);
    const count = started;
    gate.resolve();
    await Promise.all(jobs);
    return count;
  };
  const page = () => queues.forPage("ordered-edit");
  const warm = page();
  warm.observeLoad(320);
  for (let i = 0; i < 8; i++) warm.observeLoad(120);
  expect(await peak()).toBe(3);
  for (let i = 0; i < 4; i++) page().observeLoad(120);
  expect(await peak()).toBe(4);
  for (let i = 0; i < 12; i++) page().observeLoad(120);
  expect(await peak()).toBe(7);
  expect(await peak(page().navigate)).toBe(1);
  warm.observeLoad(300);
  expect(await peak()).toBe(3);
});
