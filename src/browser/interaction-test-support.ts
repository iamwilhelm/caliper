// NOTE served test fixtures retain actual app handlers, browser frames and trusted input.
// Their delays are induced browser behavior, not host sleeps or a timestamp oracle.
import { ActionKind, type Binding } from "../core/schema/binding-schema";
import { controlsBinding, one } from "../core/test-support";

export type TimingFixture = {
  responseDelay?: number;
  readyDelay?: number;
  neverReady?: boolean;
  hidden?: boolean;
  preexisting?: boolean;
  async?: boolean;
  noPending?: boolean;
  disabled?: boolean;
  animated?: boolean;
  tickingResponse?: boolean;
  preClickFeedback?: boolean;
  preClickFeedbackDelay?: number;
  preClickFeedbackFrame?: boolean;
  hoverCssDelay?: number;
  absentClickResponse?: boolean;
  hoverCss?: boolean;
  persistentAnimation?: boolean;
};
export const visibleDone = { subject: "answer", observation: { kind: "text", equals: "Done" } } as const;
export const visiblePending = { subject: "answer", observation: { kind: "text", equals: "Pending" } } as const;
export function timingBinding(kind = ActionKind.Click): Binding {
  const base = controlsBinding();
  return {
    ...base,
    subjects: [
      { semantic_id: "control", locator: "#control", expected_cardinality: one },
      { semantic_id: "answer", locator: "#answer", expected_cardinality: one },
      { semantic_id: "body", locator: "body", expected_cardinality: one },
      ...base.subjects.filter((subject) => subject.semantic_id.startsWith("sequence-row-")),
    ],
    states: base.states.map((state) => ({ ...state, setup: [], confirmation: state.state_id === "default"
      ? { subject: "control", count: 1 }
      : { subject: "body", attribute: "class", equals: "advanced" } })),
    scenario_readiness: { confirmation: { subject: "body", attribute: "data-app-ready", equals: "yes" }, timeout_ms: 1000 },
    actions: [{ action_id: "advance", action: kind === ActionKind.Keys
      ? { kind: ActionKind.Keys, keys: "Enter" }
      : { kind, subject: "control" }, expected_after_state: "advanced", response: { kind: "immediate", visible: visibleDone } }],
  };
}
export function timingHtml(options: TimingFixture = {}): string {
  const config = JSON.stringify(options);
  return `<!doctype html><html><head><style>
    #control { width: 160px; height: 48px; margin: 30px; }
    #answer { display: block; width: 180px; height: 48px; background: rgb(255, 255, 255); }
    ${options.hoverCss ? `#control { background-color: rgb(255, 255, 255); transition: background-color ${options.hoverCssDelay ?? 0}ms linear; } #control:hover { background-color: rgb(0, 128, 0); }` : ""}
    ${options.persistentAnimation ? "@keyframes drift { from { transform: translateX(0px); } to { transform: translateX(24px); } } #answer { animation: drift 700ms linear infinite alternate; }" : ""}
    ${options.hidden ? "#answer { visibility: hidden; }" : ""}
    ${options.animated ? "#answer { transition: background-color 320ms linear; } body.advanced #answer { background-color: rgb(0, 128, 0); }" : ""}
  </style></head><body><main><button id="control" ${options.disabled ? "disabled" : ""}><span>Activate</span></button>
  <output id="answer">${options.preexisting ? "Done" : "Idle"}</output><div>${[0, 1, 2, 3].map((i) => `<div data-subject="sequence-row-${i}" style="height:44px">Row ${i}</div>`).join("")}</div></main><script>
    const config = ${config};
    const control = document.querySelector('#control');
    const answer = document.querySelector('#answer');
    window.fixtureEvidence = { inputs: [], activations: 0, ready_at: null, mutations: [], frame_after_mutation: null };
    for (const type of ['pointerdown', 'pointerover', 'pointermove', 'keydown']) {
      document.addEventListener(type, event => {
        if (event.composedPath().includes(control)) window.fixtureEvidence.inputs.push({
          type, trusted: event.isTrusted, at: event.timeStamp, delivered_at: performance.now(), ready: document.body.dataset.appReady === 'yes'
        });
      }, true);
    }
    function finish() {
      document.body.classList.add('advanced');
      answer.textContent = 'Done';
      window.fixtureEvidence.mutations.push(performance.now());
      requestAnimationFrame(() => { window.fixtureEvidence.frame_after_mutation = performance.now(); });
    }
    function activate() {
      window.fixtureEvidence.activations++;
      if (config.persistentAnimation) {
        const style = getComputedStyle(answer);
        const authored = style.animationName !== 'none' && style.animationDuration !== '0s' && style.animationPlayState !== 'paused';
        document.body.dataset.authoredAtInput = String(authored);
        if (!authored) { answer.textContent = 'Frozen during input'; return; }
      }
      if (config.absentClickResponse) return;
      if (config.async && !config.noPending) answer.textContent = 'Pending';
      if (config.responseDelay) setTimeout(finish, config.responseDelay); else finish();
    }
    function hydrate() {
      control.addEventListener('click', activate);
      control.addEventListener('pointerenter', event => { if (config.preClickFeedback) { const feedback = () => { answer.textContent = 'Done'; }; if (config.preClickFeedbackDelay) setTimeout(feedback, config.preClickFeedbackDelay); else if (config.preClickFeedbackFrame) requestAnimationFrame(feedback); else feedback(); } if (window.location.search.includes('hover') && !config.hoverCss) activate(); });
      control.addEventListener('keydown', event => { if (window.location.search.includes('keys') && event.key === 'Enter') { event.preventDefault(); activate(); } });
      if (config.tickingResponse) { let tick = 0; function update() { answer.textContent = 'Tick ' + (++tick); requestAnimationFrame(update); } requestAnimationFrame(update); }
      document.body.dataset.appReady = 'yes';
      window.fixtureEvidence.ready_at = performance.now();
    }
    if (!config.neverReady) { if (config.readyDelay) setTimeout(hydrate, config.readyDelay); else hydrate(); }
  </script></body></html>`;
}
export function serveTimingFixture(defaultOptions: TimingFixture = {}) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const url = new URL(request.url);
    const options = { ...defaultOptions, ...JSON.parse(url.searchParams.get("options") ?? "{}") } as TimingFixture;
    const html = timingHtml(options);
    if (url.pathname.startsWith("/api/design/fixtures/")) {
      // The static fixture has no file manifest. Use the documented pinned initial-document fallback.
      return new Response("No fixture file manifest", { status: 404 });
    }
    return new Response(html, { headers: { "content-type": "text/html" } });
  } });
  return { stop: () => server.stop(true), url: (options: TimingFixture = {}, input = "click") =>
    `http://127.0.0.1:${server.port}/?input=${input}&options=${encodeURIComponent(JSON.stringify(options))}` };
}
