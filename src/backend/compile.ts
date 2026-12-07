import { hostDiagnosticCode } from "@tsonic/host";
import type { TargetHandoff } from "@tsonic/host";
import {
  rejectedTargetStage,
  runTargetCompilationStages,
} from "@tsonic/target-api/artifacts";
import type { TargetCompileResult } from "@tsonic/target-api/artifacts";
import {
  analyzeCsharpTargetProgram,
} from "../analysis/program/index.js";
import type {
  CsharpTargetAnalysisRequest,
} from "../analysis/program/index.js";
import { planCsharpOutput } from "./planner/program/planning.js";
import { createCsharpPlanningContext } from "./planner/context.js";
import { materializeCsharpOutputPlan } from "./emission/materialize.js";
import { selectedPolicyDiagnostic } from "./planner/diagnostics.js";
import { planScalarProgram } from "./planner/host-program/scalar-program.js";
import { materializeSelectedSource } from "./emission/scalar-target.js";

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

export function compileCsharpTarget(
  request: CsharpTargetAnalysisRequest,
): TargetCompileResult {
  const before = request.providers.validateReferences();
  if (before.length !== 0) {
    return rejectedTargetStage(before.map(diagnostic => selectedPolicyDiagnostic(undefined, diagnostic)));
  }
  const result = runTargetCompilationStages({
    analyze: () => analyzeCsharpTargetProgram(request),
    plan: (program) => planCsharpOutput(createCsharpPlanningContext(program)),
    materialize: materializeCsharpOutputPlan,
  });
  const after = request.providers.validateReferences();
  return after.length === 0 ? result : rejectedTargetStage([
    ...result.diagnostics,
    ...after.map(diagnostic => selectedPolicyDiagnostic(undefined, diagnostic)),
  ]);
}
