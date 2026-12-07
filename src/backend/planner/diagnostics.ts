import type {
  ExtensionDiagnostic,
  Node,
} from "@tsonic/tsts";
import type { TargetDiagnostic } from "@tsonic/target-api/artifacts";
import { tryCsharpIdentifier } from "../../target-model/names/identifiers.js";

export function requireCsharpIdentifier(
  value: string,
  diagnostics: TargetDiagnostic[],
  description: string,
): string {
  const identifier = tryCsharpIdentifier(value);
  if (identifier !== undefined) {
    return identifier;
  }
  diagnostics.push({
    code: "CSHARP_INVALID_IDENTIFIER",
    category: "error",
    source: "tsonic-csharp",
    message: `${description} '${value}' is not a valid C# identifier. Add an explicit target name/fact instead of relying on backend name rewriting.`,
  });
  return "__invalid";
}

export function selectedPolicyDiagnostic(
  node: Node | undefined,
  diagnostic: ExtensionDiagnostic,
): TargetDiagnostic {
  return {
    code: `TS${diagnostic.numericCode}`,
    category: diagnostic.category,
    source: diagnostic.extensionId,
    message: diagnostic.message,
    ...(node === undefined ? {} : { sourceNode: node }),
    ...(diagnostic.evidence === undefined || diagnostic.evidence.length === 0
      ? {}
      : {
          evidence: uniqueEvidence(
            diagnostic.evidence.map((entry) => entry.message),
          ),
        }),
  };
}

export function targetPolicyDiagnostic(
  node: Node,
  code: string,
  message: string,
  evidence: readonly string[] = [],
): TargetDiagnostic {
  return {
    code,
    category: "error",
    source: "tsonic-csharp",
    message,
    sourceNode: node,
    ...(evidence.length === 0 ? {} : { evidence: uniqueEvidence(evidence) }),
  };
}

export function unsupportedNodeDiagnostic(
  node: Node,
  message: string,
  evidence: readonly string[] = [],
): TargetDiagnostic {
  return {
    code: "CSHARP_UNSUPPORTED_AST",
    category: "error",
    source: "tsonic-csharp",
    message,
    sourceNode: node,
    ...(evidence.length === 0 ? {} : { evidence: uniqueEvidence(evidence) }),
  };
}

function uniqueEvidence(evidence: readonly string[]): readonly string[] {
  return Object.freeze([...new Set(evidence)]);
}
