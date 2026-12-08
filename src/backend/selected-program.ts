import { hostDiagnosticCode } from "@tsonic/host";
import type { TargetHandoff } from "@tsonic/host";
import type { DotnetReflectionTypeDataProvider } from "../providers/native/reflection/provider.js";
import { tryCsharpNamespace } from "../target-model/names/identifiers.js";
import { materializeSelectedSource } from "./emission/materialize.js";
import { planScalarProgram } from "./planner/host-program/scalar-program.js";

type SelectedSourceOrigin = Extract<ReturnType<typeof planScalarProgram>, { readonly kind: "unsupported" }>["origin"];

const unsupported = "CSHARP_UNSUPPORTED_SELECTED_OPERATION";
const invalidNamespace = "CSHARP_PROJECT_NAMESPACE_INVALID";

function refuseCsharp(code: string, message: string, origin: SelectedSourceOrigin): ReturnType<TargetHandoff> {
  return { kind: "refused", diagnostics: [{
    code: { kind: "host", name: hostDiagnosticCode(code), rendered: code }, severity: "error",
    site: origin === null ? { kind: "none" } : { kind: "source", origin },
    source: "tsonic-csharp", evidence: [], message,
    arguments: [], related: [], fix: null,
  }] };
}

export function createSelectedCsharpReceiver(reflection: DotnetReflectionTypeDataProvider | null): TargetHandoff {
  return (program, options) => {
    let namespace: string | null = null;
    for (const [key, value] of options.fields) {
      if (key !== "namespace") return refuseCsharp(unsupported, `C# scalar emission does not support target option '${key}'.`, null);
      const name = typeof value === "string" ? tryCsharpNamespace(value) : undefined;
      if (name === undefined) return refuseCsharp(invalidNamespace, "C# target namespace must be a dot-separated C# identifier path.", null);
      namespace = name;
    }
    const plan = planScalarProgram(program, reflection, namespace);
    if (plan.kind === "unsupported") return refuseCsharp(unsupported, `C# scalar emission does not support ${plan.operation}.`, plan.origin);
    if (plan.kind === "provider-refused") {
      const { diagnostic, origin } = plan;
      return { kind: "refused", diagnostics: [{
        code: { kind: "extension", number: diagnostic.numericCode, extensionCode: diagnostic.extensionCode,
          rendered: diagnostic.publicCode ?? `TSEXT${diagnostic.numericCode}` },
        severity: diagnostic.category, site: { kind: "source", origin }, source: diagnostic.extensionId,
        evidence: diagnostic.evidence?.map(entry => entry.message) ?? [], message: diagnostic.message,
        arguments: [], related: [], fix: null,
      }] };
    }
    return { kind: "ok", value: materializeSelectedSource({ path: "Module.cs", unit: plan.syntax }), diagnostics: [] };
  };
}
