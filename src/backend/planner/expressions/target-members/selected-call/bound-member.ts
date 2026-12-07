import { csharpRenderShapeForTargetNamedType } from "../../../../../target-model/types/render-shapes.js";
import { selectedMemberExpression } from "./helpers.js";
import type { Node } from "@tsonic/tsts";
import type { TargetDiagnostic } from "@tsonic/target-api/artifacts";
import type { CsharpSelectedTargetCall } from "../../../../../analysis/operations/index.js";
import type { CsharpTargetParameter, TargetConstraint, TargetTypeRef } from "../../../../../target-model/types/model.js";
import { isCsharpVoidTargetType } from "../../../../../target-model/types/identity.js";
import type { CsharpArgument, CsharpExpression, CsharpGenericConstraint, CsharpParameter, CsharpTypeNode, CsharpTypeParameter } from "../../../../target-ast/roslyn/index.js";
import type { CsharpPlanningContext } from "../../../context.js";
import { unsupportedNodeDiagnostic } from "../../../diagnostics.js";
import { csharpTypeFromTargetTypeRef, csharpTypeRequiresUnsafe } from "../../../types/target-types.js";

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

export function requiresBoundMember(call: CsharpSelectedTargetCall): boolean {
  const member = call.targetMember;
  const invocation = member.csharpInvocation;
  return call.origin === "provider" && (invocation === undefined || invocation.kind === "static-member") &&
    (invocation?.receiver.kind === "invocation-type-argument" || member.typeParameters?.some(parameter => parameter.constraints?.length) === true);
}

function omittedValue(parameter: CsharpTargetParameter, type: CsharpTypeNode): CsharpExpression | undefined {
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

export function planBoundMemberCall(
  node: Node, selection: Extract<CsharpSelectedTargetCall, { readonly origin: "provider" }>,
  methodArguments: readonly CsharpTypeNode[], actualArguments: readonly CsharpArgument[], receiver: { readonly expression: CsharpExpression; readonly source: Node } | undefined,
  input: CsharpPlanningContext, diagnostics: TargetDiagnostic[],
): CsharpExpression | undefined {
  const member = selection.relation.targetMember;
  const invocation = member.csharpInvocation;
  const dispatch = invocation?.kind === "static-member" && invocation.receiver.kind === "invocation-type-argument";
  const reject = (reason: string): undefined => {
    diagnostics.push(unsupportedNodeDiagnostic(node, `Selected member '${member.id}': ${reason}.`));
    return undefined;
  };
  if (dispatch && (invocation.receiver.index !== 0 || selection.targetInvocationTypeArguments.length !== 1)) {
    return reject("static dispatch needs its single selected implementation type");
  }
  const methods = input.scope.generatedMethods;
  if (methods === undefined || member.declaringType === undefined || member.returnType === undefined) return reject("the exact native forwarding signature is unavailable");
  const binding = selection.relation.targetBinding;
  const declared = [...binding.typeParameters ?? [], ...member.typeParameters ?? []];
  const names = new Map(declared.map((parameter, index) => [parameter.identity, input.names.temporaryName(`TMember${index}`)]));
  const render = (type: TargetTypeRef) => csharpTypeFromTargetTypeRef(type, names);
  const declaring = render(member.declaringType);
  const returnType = render(member.returnType);
  if (declaring === undefined || returnType === undefined) return reject("the declaring or result type has no native spelling");
  const typeParameters: CsharpTypeParameter[] = [];
  const typeArguments: CsharpTypeNode[] = [];
  for (const argument of selection.targetBindingArguments) {
    const type = csharpTypeFromTargetTypeRef(argument.targetType, input.scope.typeParameterNames);
    if (type === undefined) return reject("the selected declaring type argument has no native spelling");
    typeArguments.push(type);
  }
  typeArguments.push(...methodArguments);
  for (const parameter of declared) {
    const constraints: CsharpGenericConstraint[] = [];
    const selectedConstraints = parameter.constraints ?? [];
    const valueType = selectedConstraints.some(selected => selected.kind === "value-type" || selected.kind === "unmanaged");
    const unmanaged = selectedConstraints.some(selected => selected.kind === "unmanaged");
    for (const selected of selectedConstraints) {
      if (selected.kind === "constructible" && valueType || selected.kind === "value-type" && unmanaged) continue;
      const result = clause(selected, names);
      if (result === undefined) return reject("a selected constraint has no native spelling");
      if (result.kind === "KeywordConstraint") constraints.unshift(result);
      else if (result.kind === "ConstructorConstraint") continue;
      else constraints.push(result);
    }
    if (!valueType && selectedConstraints.some(selected => selected.kind === "constructible")) constraints.push({ kind: "ConstructorConstraint" });
    typeParameters.push({ name: names.get(parameter.identity)!, constraints });
  }
  let target: CsharpExpression = declaring;
  if (dispatch) {
    const argument = selection.targetInvocationTypeArguments[0];
    const type = argument === undefined ? undefined : csharpTypeFromTargetTypeRef(argument.targetType, input.scope.typeParameterNames);
    if (type === undefined) return reject("the implementing type has no native spelling");
    typeArguments.push(type);
    const dispatchName = input.names.temporaryName("TDispatch");
    typeParameters.push({ name: dispatchName, constraints: [{ kind: "TypeConstraint", type: declaring }] });
    target = { kind: "IdentifierName", name: dispatchName };
  }
  const parameters: CsharpParameter[] = [];
  const args: CsharpArgument[] = [];
  if (receiver !== undefined) {
    let passing: "in" | "ref" | undefined;
    if (binding.kind === "struct") {
      const selected = input.program.operations.nativeRefReturn(receiver.source);
      const field = input.program.operations.property(receiver.source)?.selection;
      if (selected?.kind === "rejected") return reject(selected.reason);
      if (selected?.kind === "resolved") passing = selected.returnPassing === "byref-readwrite" ? "ref" : "in";
      else if (field?.kind === "resolved") {
        if (field.targetMember.kind === "field") passing = field.targetMember.readonly ? "in" : "ref";
      } else if (receiver.expression.kind === "IdentifierName" || receiver.expression.kind === "ElementAccessExpression") {
        passing = "ref";
      } else if (receiver.expression.kind !== "ObjectCreationExpression" && receiver.expression.kind !== "DefaultExpression" &&
        receiver.expression.kind !== "CastExpression" && receiver.expression.kind !== "InvocationExpression") {
        return reject("the selected struct receiver has no known value or storage operation");
      }
    } else if (binding.kind !== "class" && binding.kind !== "delegate" && binding.kind !== "interface") {
      return reject("the selected receiver has no native instance carrier");
    }
    parameters.push({ name: "receiver", type: declaring, ...(passing === undefined ? {} : { passing }) });
    args.push({ kind: "Argument", expression: receiver.expression, ...(passing === undefined ? {} : { passing }) });
    target = { kind: "IdentifierName", name: "receiver" };
  }
  const forwarded: CsharpArgument[] = [];
  for (const [index, param] of member.parameters.entries()) {
    const type = render(param.type);
    if (type === undefined) return reject("a parameter type has no native spelling");
    const passing = param.passingMode === "byref-readwrite" ? "ref" : param.passingMode === "byref-writeonly-must-init" ? "out"
      : param.passingMode === "byref-readonly" ? "in" : undefined;
    if (passing === undefined && param.passingMode !== "by-value") return reject("a parameter has no native passing mode");
    if (index >= actualArguments.length && !param.paramsArray) {
      const expression = omittedValue(param, type);
      if (expression === undefined || passing !== undefined) return reject("an omitted parameter needs its selected explicit default");
      forwarded.push({ kind: "Argument", expression });
      continue;
    }
    const name = `argument${index}`;
    parameters.push({ name, type, ...(passing === undefined ? {} : { passing }), ...(param.paramsArray ? { isParams: true } : {}) });
    forwarded.push({ kind: "Argument", expression: { kind: "IdentifierName", name }, ...(passing === undefined ? {} : { passing }) });
  }
  const openArgs = member.typeParameters?.map(parameter => ({ kind: "IdentifierName" as const, name: names.get(parameter.identity)! })) ?? [];
  const expression = selectedMemberExpression(target, member.targetName, openArgs, forwarded,
    invocation?.kind === "static-member" ? invocation : undefined);
  if (expression === undefined) return reject("the actual accessor arguments do not name its native operation");
  const { ast } = input.program.source;
  const name = input.names.temporaryName(`__tsonic_bound_${ast.pos(node)}_${ast.end(node)}`);
  methods.set(node, { kind: "MethodDeclaration", name, modifiers: ["private", "static",
    ...parameters.some(parameter => csharpTypeRequiresUnsafe(parameter.type)) || csharpTypeRequiresUnsafe(returnType) ? ["unsafe" as const] : []],
    typeParameters, parameters, returnType,
    ...(member.csharpReturnPassing === undefined ? {} : { returnRef: member.csharpReturnPassing === "byref-readonly" ? "ref readonly" : "ref" }),
    body: { kind: "Block", statements: [isCsharpVoidTargetType(member.returnType)
      ? { kind: "ExpressionStatement", expression } : { kind: "ReturnStatement", expression, ...(member.csharpReturnPassing === undefined ? {} : { byRef: true }) }] } });
  args.push(...actualArguments);
  return { kind: "InvocationExpression", callee: { kind: "IdentifierName", name, typeArguments }, arguments: args };
}
