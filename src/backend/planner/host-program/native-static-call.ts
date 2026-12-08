import { bindingVectorKey } from "@tsonic/host";
import type { HostProgram } from "@tsonic/host";
import type { ExtensionDiagnostic } from "@tsonic/tsts";
import type { DotnetReflectionTypeDataProvider } from "../../../providers/native/reflection/provider.js";
import type { DotnetTargetMemberProjection } from "../../../providers/native/relations/target-relations.js";
import { tryCsharpIdentifier } from "../../../target-model/names/identifiers.js";
import { csharpArgumentPassing } from "../../../target-model/types/argument-passing.js";
import type { TargetTypeRef } from "../../../target-model/types/model.js";
import type { CsharpArgument, CsharpExpression, CsharpMethodDeclaration, CsharpParameter, CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import { csharpQualifiedStaticOwner, csharpTypeFromTargetTypeRef } from "../types/target-type-rendering.js";
import { declaresNativeConstraints, nativeForwardingMethod, nativeForwardingParameters } from "../types/native-forwarding.js";
import { scalarType } from "./scalar-body.js";

type Index = HostProgram["index"];
type Body = Extract<HostProgram["modules"][number]["bodies"][number], { readonly kind: "selected" }>["mir"];
type Call = Extract<Body["blocks"][number]["terminator"], { readonly kind: "call" }>;
type Decision = Extract<Call["callee"], { readonly kind: "direct" }>["resolution"]["decision"];
type Candidate = Extract<Index["signatures"][number], { readonly kind: "api-signature" }>;
type Type = Body["result"];
type Signature = Index["types"]["signatures"][number];
type StaticNativeMember = DotnetTargetMemberProjection["targetMember"];
type NativeCallees = {
  readonly callee: (body: Body, call: Call, decision: Decision) => CsharpExpression | null;
  readonly referenceFailure: () => ExtensionDiagnostic | undefined;
  readonly forwarders: () => Iterable<CsharpMethodDeclaration>;
};
type ForwardingScope = {
  readonly newName: () => string;
  readonly qualify: (name: string) => Extract<CsharpExpression, { readonly kind: "SimpleMemberAccessExpression" }>;
};

function staticBindings(bindings: Decision["bindings"]): boolean {
  return bindings.classBindings.length === 0 && bindings.capturedBindings.length === 0 && bindings.selfBindings.length === 0;
}

type MethodArgument = { readonly type: Type; readonly syntax: CsharpTypeNode };

function methodArguments(index: Index, decision: Decision): readonly MethodArgument[] | null {
  const binders = index.types.signatures[decision.api.signature]?.typeParameters;
  const bindings = decision.bindings.methodBindings;
  if (binders === undefined || binders.length !== bindings.length) return null;
  const actual = new Map(bindings.map(row => [row.parameter, row]));
  const result: MethodArgument[] = [];
  for (const binder of binders) {
    const binding = actual.get(binder.declaration);
    if (binding?.kind !== "bound") return null;
    const syntax = scalarType(index.types, binding.type);
    if (syntax === null) return null;
    result.push({ type: binding.type, syntax });
  }
  return result;
}

function sameScalar(index: Index, source: Type, native: TargetTypeRef): boolean {
  let emitted = scalarType(index.types, source);
  let required = csharpTypeFromTargetTypeRef(native, undefined);
  if (emitted?.kind === "NullableType" && required?.kind === "NullableType") {
    emitted = emitted.inner;
    required = required.inner;
  }
  return emitted?.kind === "PredefinedType" && required?.kind === "PredefinedType" && emitted.name === required.name;
}

export function selectedNativeStaticCalls(index: Index, reflection: DotnetReflectionTypeDataProvider, scope: ForwardingScope): NativeCallees {
  const byDeclaration = new Map<Candidate["definition"], Map<string, Candidate | null>>();
  for (const record of index.signatures) {
    if (record.kind !== "api-signature" || record.provider === null || record.bindings.kind !== "instantiated"
      || !staticBindings(record.bindings.bindings)) continue;
    const key = `${record.signature}:${bindingVectorKey(record.bindings.bindings)}`;
    const signatures = byDeclaration.get(record.definition);
    if (signatures === undefined) byDeclaration.set(record.definition, new Map([[key, record]]));
    else signatures.set(key, signatures.has(key) ? null : record);
  }
  let checked = false;
  let failure: ExtensionDiagnostic | undefined;
  const methods = new Map<string, CsharpMethodDeclaration>();
  return {
    forwarders: () => methods.values(),
    referenceFailure: () => failure,
    callee(body, call, decision) {
      const signatures = byDeclaration.get(decision.api.declaration);
      if (signatures === undefined || !staticBindings(decision.bindings) || !staticBindings(decision.implementationBindings)) return null;
      const binding = bindingVectorKey(decision.implementationBindings);
      if (binding !== bindingVectorKey(decision.bindings)) return null;
      const record = signatures.get(`${decision.completion.signature}:${binding}`);
      if (record?.provider == null) return null;
      const selected = selectedNativeStaticCallee(index, body, call, decision, record.provider, reflection,
        (identity, member, receiver, name, argumentTypes) => {
          const key = JSON.stringify([identity.module.providerModuleId, identity.module.moduleSpecifier, identity.exportId, member.id]);
          let method = methods.get(key);
          if (method === undefined) {
            method = forwardStaticMember(member, receiver, name, scope.newName);
            if (method === undefined) return null;
            methods.set(key, method);
          }
          return { ...scope.qualify(method.name), typeArguments: argumentTypes };
        });
      if (selected !== null && !checked) {
        failure = reflection.validateReferences();
        checked = true;
      }
      return failure === undefined ? selected : null;
    },
  };
}

function selectedNativeStaticCallee(index: Index, body: Body, call: Call, decision: Decision,
  identity: NonNullable<Candidate["provider"]>, reflection: DotnetReflectionTypeDataProvider,
  forward: (identity: NonNullable<Candidate["provider"]>, member: StaticNativeMember, receiver: CsharpTypeNode, name: string,
    argumentTypes: readonly CsharpTypeNode[]) => CsharpExpression | null): CsharpExpression | null {
  const { api } = decision;
  if (api.role !== "api-signature" || api.body !== null) return null;
  const { module, exportId, memberId, signatureId } = identity;
  if (module.providerId !== reflection.identity.id || module.providerVersion !== reflection.identity.version
    || memberId === null || signatureId === null) return null;
  const signature = index.types.signatures[decision.completion.signature];
  if (signature === undefined || call.arguments.length !== signature.parameters.length) return null;
  const arguments_ = methodArguments(index, decision);
  if (arguments_ === null) return null;
  const projections = reflection.qualifiedMemberSignatures(module.moduleSpecifier, module.providerModuleId, exportId, memberId, signatureId);
  let match: DotnetTargetMemberProjection | null = null;
  for (const projection of projections) {
    if (!matchesScalarAbi(index, body, call, signature, projection, arguments_)) continue;
    if (match !== null) return null;
    match = projection;
  }
  if (match === null) return null;
  const { targetMember } = match;
  if (match.sourceReceiverParameterIndex !== undefined || targetMember.kind !== "method"
    || targetMember.static !== true || targetMember.declaringType === undefined
    || targetMember.csharpReturnPassing !== undefined || targetMember.csharpInvocation !== undefined
    || targetMember.receiverPassing !== undefined || (targetMember.csharpMethodTypeArgumentProjections?.length ?? 0) !== 0
    || (targetMember.csharpArtifactRequirements?.length ?? 0) !== 0
    || targetMember.csharpBinaryExecutionDriver !== undefined) return null;
  const receiver = csharpQualifiedStaticOwner(targetMember.declaringType);
  const name = tryCsharpIdentifier(targetMember.targetName);
  if (receiver === undefined || name === undefined) return null;
  const typeArguments = arguments_.map(argument => argument.syntax);
  if (declaresNativeConstraints(targetMember.typeParameters ?? [])) return forward(identity, targetMember, receiver, name, typeArguments);
  return { kind: "SimpleMemberAccessExpression", receiver, name,
    ...(typeArguments.length === 0 ? {} : { typeArguments }) };
}

function forwardStaticMember(member: StaticNativeMember, receiver: CsharpTypeNode, nativeName: string,
  newName: () => string): CsharpMethodDeclaration | undefined {
  const binders = member.typeParameters ?? [];
  const names = new Map(binders.map((binder, position) => [binder.identity, `TNative${position}`]));
  const typeParameters = nativeForwardingParameters(binders, names);
  const returnType = member.returnType === undefined ? undefined : csharpTypeFromTargetTypeRef(member.returnType, names);
  if (typeParameters === undefined || returnType === undefined) return undefined;
  const parameters: CsharpParameter[] = [];
  const arguments_: CsharpArgument[] = [];
  for (const [position, parameter] of member.parameters.entries()) {
    const name = `argument${position}`;
    const type = csharpTypeFromTargetTypeRef(parameter.type, names);
    const passing = csharpArgumentPassing(parameter.passingMode);
    if (type === undefined || passing === null) return undefined;
    const mode = passing === undefined ? {} : { passing };
    parameters.push({ name, type, ...mode });
    arguments_.push({ kind: "Argument", expression: { kind: "IdentifierName", name }, ...mode });
  }
  return nativeForwardingMethod(newName(), typeParameters, parameters, returnType, undefined, {
    kind: "InvocationExpression", callee: { kind: "SimpleMemberAccessExpression", receiver, name: nativeName,
      typeArguments: typeParameters.map(({ name }) => ({ kind: "IdentifierName", name })) }, arguments: arguments_,
  });
}

function matchesScalarAbi(index: Index, body: Body, call: Call, signature: Signature,
  projection: DotnetTargetMemberProjection, arguments_: readonly MethodArgument[]): boolean {
  const { targetMember } = projection;
  const binders = targetMember.typeParameters ?? [];
  if (binders.length !== arguments_.length) return false;
  const matches = (source: Type, native: TargetTypeRef): boolean => native.kind === "type-parameter"
    ? native.csharpProjection === undefined && arguments_[binders.findIndex(binder => binder.identity === native.identity)]?.type === source
    : sameScalar(index, source, native);
  if (targetMember.returnType === undefined
    || !matches(signature.result, targetMember.returnType)
    || targetMember.parameters.length !== signature.parameters.length) return false;
  for (const [position, target] of targetMember.parameters.entries()) {
    const formal = signature.parameters[position];
    const argument = call.arguments[position];
    if (formal === undefined || argument === undefined || argument.kind === "omitted" || argument.passing !== formal.passing
      || target.passingMode !== formal.passing || target.paramsArray === true || !matches(formal.type, target.type)) return false;
    const actual = argument.kind === "place" ? body.places[argument.place]?.storage
      : argument.operand.kind === "place" ? body.places[argument.operand.place]?.storage
        : body.constants[argument.operand.constant]?.type;
    if (actual !== formal.type) return false;
  }
  return true;
}
