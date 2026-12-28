// Test-only entry point for consumers checking a corpus against Caliper's
// decoders. Consumers own file discovery, snapshots and test runner selection.
export { compileFixture, prepareFixture } from "../src/core/test-binding";
export {
  ANSWER_TEXT, controlsBinding, controlsObligations, SAMPLE_REV, obligationsFor,
  one, profileV1, TOY_STEP, TOY_SUBJECT_FIELDS,
} from "../src/core/test-support";
export { bindingValidatorWith } from "../src/core/validate/binding-validate";
export { Arr, decodeWith, NonEmptyString } from "../src/core/schema/decode";
export { ObligationListSchema, ObligationSchema } from "../src/core/schema/obligations-schema";
export { caseBindings } from "./test-dvl-corpus";
