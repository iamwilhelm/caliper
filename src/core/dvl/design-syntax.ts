import type { Line } from "./style";

export type DesignDiagnostic = {
  line: number;
  column: number;
  path?: string;
  message: string;
  suggestion: string;
};

export function diagnostic(at: Line, message: string, suggestion: string): DesignDiagnostic {
  return { line: at.number, column: at.column ?? 1, ...(at.path && { path: at.path }), message, suggestion };
}

export function formatDiagnostic(d: DesignDiagnostic) {
  return (d.path ? d.path + ": " : "") + "line " + d.line + ", column " + d.column + ": " + d.message + ". " + d.suggestion;
}
