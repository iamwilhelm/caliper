// NOTE AC20 / R43 — harmless refactors of the faithful calibration page. Each keeps
// the declared subjects and the rendered geometry/style and changes only what an
// engineer changes during ordinary maintenance: class names (`class-rename`) or
// the layout mechanism (`flex-to-grid`). The same contract + binding must pass
// them with at most a locator edit — a verifier that keys on class strings or on
// `display` would reject these for the wrong reason.
import { calibrationFixture } from "./calibration";

export function classRename(): string {
  // Rename every calibration class; keep every rule's declaration identical.
  return calibrationFixture("faithful")
    .replace(/\.sequence-row\{/g, ".step-line{")
    .replace(/class="sequence-row"/g, 'class="step-line"')
    .replace(/\.scroll\{/g, ".hscroll{")
    .replace(/class="scroll"/g, 'class="hscroll"')
    .replace("<title>SIS-1340 controlled fixture</title>", "<title>class-rename refactor</title>");
}

export function flexToGrid(): string {
  // Wrap the faithful page's main content in an explicit single-column grid instead of block flow;
  // block children of a one-column grid keep their block geometry, so rects are unchanged.
  return calibrationFixture("faithful")
    .replace("<main>", '<main style="display:grid;grid-template-columns:1fr;grid-auto-rows:max-content;align-items:start;justify-items:start">')
    .replace("<title>SIS-1340 controlled fixture</title>", "<title>flex-to-grid refactor</title>");
}
