import { Measurement } from "../operators/numeric-range";

export const measurements = new Map<string, Measurement>([
  ["width", Measurement.RectWidth],
  ["height", Measurement.RectHeight],
  ["overflow-x", Measurement.OverflowXExcessPx],
  ["overflow-y", Measurement.OverflowYExcessPx],
  ["content-width", Measurement.ContentBoxWidth],
  ["content-height", Measurement.ContentBoxHeight],
  ["padding-width", Measurement.PaddingBoxWidth],
  ["padding-height", Measurement.PaddingBoxHeight],
  ["contrast", Measurement.ContrastRatio],
  ["drawn-marks", Measurement.DrawnMarks],
  ["count", Measurement.ResolvedCount],
]);
