import { snapshot, subject, element, controlsBinding } from "../core/test-support";
import { expect, test } from "bun:test";
import { chromium } from "playwright";
import { inspectTree, observedInventory } from "./fixture-inventory";

test("a long code listing cannot hide later siblings in the bounded advisory tree", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<section><pre>' + '<span>private</span>'.repeat(500) +
      '</pre><aside data-design-subject="note" id="private">private</aside><input value="private"></section>');
    const result = await inspectTree(page, "section");
    expect(result.truncated).toBe(true);
    expect(result.nodes.length).toBe(96);
    expect(JSON.stringify(result)).not.toContain("private");
    expect(result.nodes[2]).toEqual({ parent: 0, tag: "aside", hook: "note" });
  } finally {
    await browser.close();
  }
});

test("record positions use the fixture key, including reordered and missing data, without exposing values", () => {
  const row = (id: string) => element({ attributes: { "data-design-key": id } });
  const snap = snapshot({ subjects: [
    subject("control", [row("private-2"), row("private-1"), row("missing")]),
    { ...subject("answer", []), resolved_count: 4 },
  ] });
  const binding = controlsBinding();
  const keyed = { ...binding, subjects: binding.subjects.map(s => s.semantic_id === "control"
    ? { ...s, key: { table: "rows", field: ["id"] } } : s) };
  const result = observedInventory([snap], keyed, {
    [snap.manifest_ref.fixture_id]: { rows: [{ id: "private-1" }, { id: "private-2" }] },
  });
  expect(result[0]!.subjects[0]).toMatchObject({ keyed: 3, records: [2, 1, "missing"] });
  expect(result[0]!.subjects[1]).not.toHaveProperty("keyed");
  expect(JSON.stringify(result)).not.toContain("private-");
});
