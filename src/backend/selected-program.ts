import { hostDiagnosticCode } from "@tsonic/host";
import type { TargetHandoff } from "@tsonic/host";
import { materializeSelectedSource } from "./emission/materialize.js";
import { planScalarProgram } from "./planner/host-program/scalar-program.js";

type SelectedSourceOrigin = Extract<ReturnType<typeof planScalarProgram>, { readonly kind: "unsupported" }>["origin"];

const unsupported = "CSHARP_UNSUPPORTED_SELECTED_OPERATION";
const unsupportedCode = hostDiagnosticCode(unsupported);

function refuseSelectedScalar(operation: string, origin: SelectedSourceOrigin): ReturnType<TargetHandoff> {
  return { kind: "refused", diagnostics: [{
    code: { kind: "host", name: unsupportedCode, rendered: unsupported }, severity: "error",
    site: origin === null ? { kind: "none" } : { kind: "source", origin },
    source: "tsonic-csharp", evidence: [], message: `C# scalar emission does not support ${operation}.`,
    arguments: [], related: [], fix: null,
  }] };
}

export const emitScalarTarget: TargetHandoff = (program, options) => {
  if (options.fields.length !== 0) return refuseSelectedScalar("explicit target options", null);
  const plan = planScalarProgram(program);
  if (plan.kind === "unsupported") return refuseSelectedScalar(plan.operation, plan.origin);
  return { kind: "ok", value: materializeSelectedSource({ path: "Module.cs", unit: plan.syntax }), diagnostics: [] };
};
