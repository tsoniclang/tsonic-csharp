import type { CsharpTargetInvocation, CsharpTargetParameter, TargetConstraint, TargetTypeParameter } from "../../../target-model/types/model.js";
import { csharpRenderShapeForTargetNamedType } from "../../../target-model/types/render-shapes.js";
import type {
  CsharpArgument, CsharpExpression, CsharpGenericConstraint, CsharpMethodDeclaration, CsharpParameter, CsharpTypeNode, CsharpTypeParameter,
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
  returnType: CsharpTypeNode, returnRef: CsharpMethodDeclaration["returnRef"], invocation: CsharpExpression, access: "private" | "internal",
): CsharpMethodDeclaration {
  const needsUnsafe = parameters.some(parameter => csharpTypeRequiresUnsafe(parameter.type)) || csharpTypeRequiresUnsafe(returnType);
  return {
    kind: "MethodDeclaration", name, modifiers: needsUnsafe ? [access, "static", "unsafe"] : [access, "static"],
    typeParameters, parameters, returnType, ...(returnRef === undefined ? {} : { returnRef }),
    body: { kind: "Block", statements: [returnType.kind === "PredefinedType" && returnType.name === "void"
      ? { kind: "ExpressionStatement", expression: invocation }
      : { kind: "ReturnStatement", expression: invocation, ...(returnRef === undefined ? {} : { byRef: true }) }] },
  };
}

export function selectedMemberExpression(
  receiver: CsharpExpression, name: string, typeArguments: readonly CsharpTypeNode[],
  args: readonly CsharpArgument[], invocation: Pick<Extract<CsharpTargetInvocation, { readonly kind: "static-member" }>,
    "operation" | "valueParameterIndex"> | undefined,
): CsharpExpression | undefined {
  const access: CsharpExpression = { kind: "SimpleMemberAccessExpression", receiver, name,
    ...(typeArguments.length === 0 ? {} : { typeArguments }) };
  if (invocation === undefined || invocation.operation === "call") return { kind: "InvocationExpression", callee: access, arguments: args };
  if (invocation.operation === "property-get") return args.length === 0 && invocation.valueParameterIndex === undefined ? access : undefined;
  const [value] = args;
  if (invocation.valueParameterIndex !== 0 || args.length !== 1 || value === undefined || value.passing !== undefined) return undefined;
  return { kind: "AssignmentExpression", left: access, right: value.expression, operatorToken: {
    kind: invocation.operation === "event-add" ? "PlusEqualsToken" : invocation.operation === "event-remove" ? "MinusEqualsToken" : "EqualsToken",
  } };
}

export function nativeDefaultExpression(parameter: CsharpTargetParameter, type: CsharpTypeNode): CsharpExpression | undefined {
  const fact = parameter.defaultValue;
  if (parameter.optional !== true || fact === undefined || parameter.unsupportedDefaultValue !== undefined ||
    parameter.unsupportedAttributes?.length || parameter.attributes?.some(attribute => {
      const owner = attribute.attributeType;
      const shape = owner.kind === "target-named" ? csharpRenderShapeForTargetNamedType(owner) : undefined;
      return shape?.kind !== "named" || shape.namespace?.join(".") === "System.Runtime.CompilerServices" &&
        ["CallerMemberNameAttribute", "CallerFilePathAttribute", "CallerLineNumberAttribute", "CallerArgumentExpressionAttribute"].includes(shape.name);
    })) return undefined;
  if (fact.kind === "null") return { kind: "DefaultExpression", type };
  let value: CsharpExpression;
  if (fact.kind === "string" || typeof fact.value === "boolean") value = { kind: "LiteralExpression", value: fact.value };
  else if (fact.kind === "source-primitive" && fact.name === "char") value = { kind: "CharacterLiteralExpression", value: fact.value };
  else {
    const suffix = fact.kind === "enum" ? undefined : fact.name === "decimal" ? "M" :
      fact.name === "float64" ? "D" : fact.name === "float32" || fact.name === "float16" ? "F" : undefined;
    const negative = fact.value.startsWith("-");
    const digits = negative ? fact.value.slice(1) : fact.value;
    if ((digits === "NaN" || digits === "Infinity") && (suffix === "F" || suffix === "D")) {
      value = { kind: "SimpleMemberAccessExpression", receiver: { kind: "PredefinedType", name: suffix === "F" ? "float" : "double" },
        name: digits === "NaN" ? "NaN" : negative ? "NegativeInfinity" : "PositiveInfinity" };
    } else {
      if (!/^(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(digits)) return undefined;
      value = { kind: "NumericLiteralExpression", value: digits, ...(suffix === undefined ? {} : { suffix }) };
      if (negative) value = { kind: "PrefixUnaryExpression", operatorToken: { kind: "MinusToken" }, operand: value };
    }
  }
  return { kind: "CastExpression", type, expression: value };
}
