import type { CsharpPlanningContext } from "../context.js";
import type { TargetDiagnostic } from "@tsonic/target-api/artifacts";
import type { CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import { unsupportedNodeDiagnostic } from "../diagnostics.js";
import { csharpTypeFromTargetTypeRef } from "../types/target-types.js";
import type { CsharpObjectShapeFact } from "../../../target-model/types/index.js";
import { isCsharpJsValueObjectShapeTargetType } from "../../../target-model/types/index.js";
import { isCsharpEmptyObjectTargetType } from "../../../target-model/types/runtime-carriers.js";

export {
  objectShapeAccessorGetterStorageMemberName,
  objectShapeAccessorSetterStorageMemberName,
  objectShapeMethodStorageTargetType,
  objectShapeStorageMemberName,
} from "./object-shape-storage.js";

export function registerSourceObjectShape(
  input: CsharpPlanningContext,
  fact: CsharpObjectShapeFact,
  diagnostics: TargetDiagnostic[],
  diagnosticSubject: Parameters<typeof unsupportedNodeDiagnostic>[0],
): boolean {
  const result = input.artifacts.registerObjectShape(fact, "source");
  if (result.kind === "accepted") {
    return true;
  }
  diagnostics.push(unsupportedNodeDiagnostic(
    diagnosticSubject,
    result.reason,
  ));
  return false;
}

export function csharpTypeFromObjectShapeFact(
  input: CsharpPlanningContext,
  fact: CsharpObjectShapeFact,
  diagnostics?: TargetDiagnostic[],
  diagnosticSubject?: Parameters<typeof unsupportedNodeDiagnostic>[0],
): CsharpTypeNode | undefined {
  const targetType = csharpTypeFromTargetTypeRef(fact.targetType, input.scope.typeParameterNames);
  if (targetType === undefined) {
    reportObjectShapeFailure(
      diagnostics,
      diagnosticSubject,
      "Object-shape fact must carry a renderable named target carrier type before C# emission.",
    );
    return undefined;
  }
  if (isCsharpJsValueObjectShapeTargetType(fact.targetType)) {
    return targetType;
  }
  if (isCsharpEmptyObjectTargetType(fact.targetType)) {
    if (fact.members.length === 0 && (fact.implements?.length ?? 0) === 0) return targetType;
    reportObjectShapeFailure(diagnostics, diagnosticSubject, "An empty-object carrier cannot contain members or implemented contracts.");
    return undefined;
  }
  if (fact.constructible === true || isSourceDeclaredNominalShape(fact)) {
    const result = input.artifacts.registerObjectShape(fact, "source");
    if (result.kind === "rejected") {
      reportObjectShapeFailure(
        diagnostics,
        diagnosticSubject,
        result.reason,
      );
      return undefined;
    }
    return targetType;
  }
  if (targetType.kind !== "IdentifierName") {
    reportObjectShapeFailure(
      diagnostics,
      diagnosticSubject,
      "Generated object-shape declarations require one exact unqualified compiler-owned target type name.",
    );
    return undefined;
  }
  const result = input.artifacts.registerObjectShape(fact, "synthetic");
  if (result.kind === "rejected") {
    reportObjectShapeFailure(
      diagnostics,
      diagnosticSubject,
      result.reason,
    );
    return undefined;
  }
  return targetType;
}

export function csharpConstructibleTypeFromObjectShapeFact(
  input: CsharpPlanningContext,
  fact: CsharpObjectShapeFact,
  diagnostics?: TargetDiagnostic[],
  diagnosticSubject?: Parameters<typeof unsupportedNodeDiagnostic>[0],
): CsharpTypeNode | undefined {
  if (fact.constructible === false) {
    reportObjectShapeFailure(
      diagnostics,
      diagnosticSubject,
      "Class object literal emission requires an exact constructible source class with a parameterless constructor.",
    );
    return undefined;
  }
  return csharpTypeFromObjectShapeFact(
    input,
    fact,
    diagnostics,
    diagnosticSubject,
  );
}

function reportObjectShapeFailure(
  diagnostics: TargetDiagnostic[] | undefined,
  diagnosticSubject: Parameters<typeof unsupportedNodeDiagnostic>[0] | undefined,
  message: string,
): void {
  if (diagnostics !== undefined && diagnosticSubject !== undefined) {
    diagnostics.push(unsupportedNodeDiagnostic(diagnosticSubject, message));
  }
}

function isSourceDeclaredNominalShape(fact: CsharpObjectShapeFact): boolean {
  return fact.targetType.kind === "target-named" &&
    (fact.targetType as {
      readonly csharpSourceDeclarationKind?: unknown;
    }).csharpSourceDeclarationKind !== undefined;
}
