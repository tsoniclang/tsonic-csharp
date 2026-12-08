import type { TargetConstraint, TargetTypeParameter } from "../../../target-model/types/model.js";
import type {
  CsharpExpression, CsharpGenericConstraint, CsharpMethodDeclaration, CsharpParameter, CsharpTypeNode, CsharpTypeParameter,
} from "../../target-ast/roslyn/index.js";
import { csharpTypeFromTargetTypeRef } from "./target-type-rendering.js";
import { csharpTypeRequiresUnsafe } from "./target-type-unsafe.js";

function clause(constraint: TargetConstraint, names: ReadonlyMap<string, string>): CsharpGenericConstraint | undefined {
  switch (constraint.kind) {
    case "implements": {
      const type = csharpTypeFromTargetTypeRef(constraint.contract, names);
      return type === undefined ? undefined : { kind: "TypeConstraint", type };
    }
    case "value-type": return { kind: "KeywordConstraint", keyword: "struct" };
    case "reference-type": return { kind: "KeywordConstraint", keyword: "class" };
    case "unmanaged": return { kind: "KeywordConstraint", keyword: "unmanaged" };
    case "constructible": return { kind: "ConstructorConstraint" };
    case "target-specific": return constraint.target === "csharp" && constraint.name === "notnull"
      ? { kind: "KeywordConstraint", keyword: "notnull" } : undefined;
    case "default": return undefined;
  }
}

export function declaresNativeConstraints(parameters: readonly TargetTypeParameter[]): boolean {
  return parameters.some(parameter => (parameter.constraints?.length ?? 0) !== 0);
}

export function nativeForwardingParameters(parameters: readonly TargetTypeParameter[],
  names: ReadonlyMap<string, string>): CsharpTypeParameter[] | undefined {
  const result: CsharpTypeParameter[] = [];
  for (const parameter of parameters) {
    const name = names.get(parameter.identity);
    if (name === undefined) return undefined;
    const constraints: CsharpGenericConstraint[] = [];
    const selected = parameter.constraints ?? [];
    const valueType = selected.some(constraint => constraint.kind === "value-type" || constraint.kind === "unmanaged");
    const unmanaged = selected.some(constraint => constraint.kind === "unmanaged");
    for (const constraint of selected) {
      if (constraint.kind === "constructible" && valueType || constraint.kind === "value-type" && unmanaged) continue;
      const syntax = clause(constraint, names);
      if (syntax === undefined) return undefined;
      if (syntax.kind === "KeywordConstraint") constraints.unshift(syntax);
      else if (syntax.kind !== "ConstructorConstraint") constraints.push(syntax);
    }
    if (!valueType && selected.some(constraint => constraint.kind === "constructible")) constraints.push({ kind: "ConstructorConstraint" });
    result.push({ name, constraints });
  }
  return result;
}

export function nativeForwardingMethod(
  name: string, typeParameters: readonly CsharpTypeParameter[], parameters: readonly CsharpParameter[],
  returnType: CsharpTypeNode, returnRef: CsharpMethodDeclaration["returnRef"], invocation: CsharpExpression,
): CsharpMethodDeclaration {
  const needsUnsafe = parameters.some(parameter => csharpTypeRequiresUnsafe(parameter.type)) || csharpTypeRequiresUnsafe(returnType);
  return {
    kind: "MethodDeclaration", name, modifiers: needsUnsafe ? ["private", "static", "unsafe"] : ["private", "static"],
    typeParameters, parameters, returnType, ...(returnRef === undefined ? {} : { returnRef }),
    body: { kind: "Block", statements: [returnType.kind === "PredefinedType" && returnType.name === "void"
      ? { kind: "ExpressionStatement", expression: invocation }
      : { kind: "ReturnStatement", expression: invocation, ...(returnRef === undefined ? {} : { byRef: true }) }] },
  };
}
