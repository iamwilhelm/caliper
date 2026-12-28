import { expect, test } from "bun:test";
import { createVerifierContext, createVerifierPage, launchVerifierBrowser, closeVerifierBrowser, closeVerifierContext } from "../cli/browser-launch";
import { controlsBinding, manifestRef } from "../core/test-support";
import { decodeSnapshot } from "../core/schema/snapshot-schema";
import { capabilityEnvelope } from "./capability-envelope";
import { observeInPage } from "./page-script";
import { collectSnapshot } from "./snapshot";

test("published evidence bounds activation and text to what the browser measured", () => {
  const facts = capabilityEnvelope.declared_facts;
  expect(facts.find(f => f.startsWith("activation:"))).toContain("center");
  expect(facts.find(f => f.startsWith("visible_sequence:"))).toContain("DOM");
  expect(capabilityEnvelope.unsupported.join(" ")).toContain("click handler");
});

test("browser evidence filters hidden text nodes and distinguishes disabled, covered and offscreen controls", async () => {
  const browser = await launchVerifierBrowser();
  try {
    const context = await createVerifierContext(browser);
    try {
      const page = await createVerifierPage(context, browser);
      await page.setContent(`<main>
        <div id="note"><span>no longer</span> readable<span>·</span>6 MB copy · <b>Clear</b></div>
        <div id="hidden"><span style="opacity:0"><b>no longer readable</b></span>·6 MB copy · Clear</div>
        <div id="clipped"><span style="display:inline-block;width:0;overflow:hidden">no longer readable</span>·6 MB copy · Clear</div>
        <div id="gone"><i style="visibility:hidden">x</i><i hidden>y</i><i style="font-size:0">z</i>ok</div>
        <div id="span">re<span style="display:contents">ad</span>able</div>
        <button id="live"><span>Clear</span></button>
        <fieldset disabled><button id="disabled">Clear</button></fieldset>
        <div aria-disabled="true"><button id="aria">Clear</button></div>
        <div inert><button id="inert">Clear</button></div>
        <button id="blocked" style="pointer-events:none">Clear</button>
        <div style="position:relative"><button id="covered">Clear</button><div style="position:absolute;inset:0"></div></div>
        <button id="off" style="position:absolute;top:3000px">Clear</button>
      </main>`);
      // Unprojected observations are a superset of the requested fields.
      await page.evaluate(() => {
        const original = document.elementFromPoint.bind(document);
        const check = Element.prototype.checkVisibility;
        const reads = { samples: 0, visibility: 0 };
        Object.assign(window, { reads });
        document.elementFromPoint = (x, y) => { reads.samples++; return original(x, y); };
        Element.prototype.checkVisibility = function (options) {
          if (this.id === "span") reads.visibility++;
          return check.call(this, options);
        };
      });
      const full = await page.evaluate(observeInPage, {
        inventory: null, selectors: [{ semantic_id: "span", locator: "#span" }],
      });
      if (typeof full === "string") throw Error(full);
      expect(full.subjects[0]?.elements[0]).toMatchObject({
        text: { visible_sequence: "readable" }, activation: { disabled: false },
      });
      expect(await page.evaluate(() => Reflect.get(window, "reads"))).toEqual({ samples: 1, visibility: 1 });
      const labels = ["note", "hidden", "clipped", "gone"];
      const controls = ["live", "disabled", "aria", "inert", "blocked", "covered", "off"];
      const base = controlsBinding();
      const subjects = [...labels, ...controls].map(semantic_id => ({
        semantic_id, locator: "#" + semantic_id, expected_cardinality: base.subjects[0]!.expected_cardinality,
      }));
      const result = await collectSnapshot(page, {
        binding: { ...base, subjects: [...base.subjects, ...subjects] }, state_id: "default", manifest_ref: manifestRef(),
        readiness: { timeout_ms: 3000 },
        fields: Object.fromEntries(subjects.map(({ semantic_id: id }) => [id, ["css_visible", labels.includes(id) ? "visible_sequence" : "activation"]])),
      });
      if (!result.ok) throw Error(JSON.stringify(result.error));
      const decoded = decodeSnapshot(JSON.parse(JSON.stringify(result.value)));
      if (!decoded.ok) throw Error(decoded.error.message);
      const byId = (id: string) => decoded.value.subjects.find(s => s.semantic_id === id)!.elements[0]!;
      expect(labels.map(id => byId(id).text.visible_sequence)).toEqual([
        "no longer readable·6 MB copy · Clear", "·6 MB copy · Clear", "·6 MB copy · Clear", "ok",
      ]);
      expect(byId("note").activation).toBeUndefined();
      expect(byId("live").text).toEqual({});
      expect(byId("live").activation).toEqual({ center_hit: true, disabled: false, inert: false, aria_disabled: false });
      expect(byId("disabled").activation?.disabled).toBe(true);
      expect(byId("aria").activation?.aria_disabled).toBe(true);
      expect(byId("inert").activation?.inert).toBe(true);
      for (const id of ["blocked", "covered", "off"]) expect(byId(id).activation?.center_hit).toBe(false);
    } finally {
      await closeVerifierContext(context, browser);
    }
  } finally {
    await closeVerifierBrowser(browser);
  }
}, 10000);
