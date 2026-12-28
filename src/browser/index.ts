// NOTE ADR-0094 D1 — the browser entry point. It may import the core; the core
// never imports it. Playwright is imported as TYPES only here so that consumers
// who only need the core never load the browser library at runtime; the concrete
// `chromium` launcher lives in the CLI (a caller), not in the collector.
export { capabilityEnvelope } from "./capability-envelope";
export { confirmEnvironment } from "./environment";
export { awaitReadiness, READINESS_POLICY_ID } from "./readiness";
export { collectSnapshot, COLLECTOR_VERSION, type CollectFailure, type CollectOptions } from "./snapshot";
export { captureTransition, observeConfirmation, awaitConfirmation, type CaptureOptions } from "./transition";
export { observeServedAssets, type ServedAssetObserver } from "./assets";
export { installFaultTrigger, faultStubScript, type InstalledFaultTrigger } from "./fault";
export { awaitScenarioReadiness, performMeasuredAction, type InteractionOptions, type InteractionReceipt, type InputReceipt } from "./interaction";
