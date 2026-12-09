import { csharpArgumentPassing } from "../../../../../target-model/types/argument-passing.js";
import type { Node } from "@tsonic/tsts";
import type { TargetDiagnostic } from "@tsonic/target-api/artifacts";
import type { CsharpSelectedTargetCall } from "../../../../../analysis/operations/index.js";
import type { TargetTypeRef } from "../../../../../target-model/types/model.js";
import type { CsharpArgument, CsharpExpression, CsharpParameter, CsharpTypeNode } from "../../../../target-ast/roslyn/index.js";
import type { CsharpPlanningContext } from "../../../context.js";
import { unsupportedNodeDiagnostic } from "../../../diagnostics.js";
import { csharpTypeFromTargetTypeRef } from "../../../types/target-types.js";
import { declaresNativeConstraints, nativeDefaultExpression, nativeForwardingMethod, nativeForwardingParameters, selectedMemberExpression } from "../../../types/native-forwarding.js";

export function requiresBoundMember(call: CsharpSelectedTargetCall): boolean {
  const member = call.targetMember;
  const invocation = member.csharpInvocation;
  return call.origin === "provider" && (invocation === undefined || invocation.kind === "static-member") &&
    (invocation?.receiver.kind === "invocation-type-argument" || declaresNativeConstraints(member.typeParameters ?? []));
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
  const typeArguments: CsharpTypeNode[] = [];
  for (const argument of selection.targetBindingArguments) {
    const type = csharpTypeFromTargetTypeRef(argument.targetType, input.scope.typeParameterNames);
    if (type === undefined) return reject("the selected declaring type argument has no native spelling");
    typeArguments.push(type);
  }
  typeArguments.push(...methodArguments);
  const typeParameters = nativeForwardingParameters(declared, names);
  if (typeParameters === undefined) return reject("a selected constraint has no native spelling");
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
    const passing = csharpArgumentPassing(param.passingMode);
    if (passing === null) return reject("a parameter has no native passing mode");
    if (index >= actualArguments.length && !param.paramsArray) {
      const expression = nativeDefaultExpression(param, type);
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
  const returnRef = member.csharpReturnPassing === undefined ? undefined
    : member.csharpReturnPassing === "byref-readonly" ? "ref readonly" : "ref";
  methods.set(node, nativeForwardingMethod(name, typeParameters, parameters, returnType, returnRef, expression, "private"));
  args.push(...actualArguments);
  return { kind: "InvocationExpression", callee: { kind: "IdentifierName", name, typeArguments }, arguments: args };
}
