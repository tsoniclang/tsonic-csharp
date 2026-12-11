import type {
  CsharpPlanningContext,
} from "../context.js";

export function sourceFileClassName(
  input: CsharpPlanningContext,
  fileName: string,
): string {
  return input.outputIdentities.resolveRequired(fileName).className;
}
