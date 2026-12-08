import { bindingVectorKey } from "@tsonic/host";
import type { HostProgram } from "@tsonic/host";
import type { DotnetReflectionTypeDataProvider } from "../../../providers/native/reflection/provider.js";
import type { DotnetTargetMemberProjection } from "../../../providers/native/relations/target-relations.js";
import { tryCsharpIdentifier } from "../../../target-model/names/identifiers.js";
import { csharpArgumentPassing } from "../../../target-model/types/argument-passing.js";
import { csharpManagedDelegateName } from "../../../target-model/types/delegates.js";
import type { TargetTypeRef } from "../../../target-model/types/model.js";
import { getCsharpNullableElementTargetType } from "../../../target-model/types/nullable.js";
import type { CsharpArgument, CsharpExpression, CsharpMethodDeclaration, CsharpParameter, CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import { csharpQualifiedStaticOwner, csharpTypeFromTargetTypeRef } from "../types/target-type-rendering.js";
import { declaresNativeConstraints, nativeForwardingMethod, nativeForwardingParameters } from "../types/native-forwarding.js";
import type { SelectedNominal, SelectedNominalOf } from "./native-nominal.js";
import { matchesNominalReference } from "./native-nominal.js";
import { scalarType } from "./scalar-body.js";
import type { ScalarCallTarget } from "./scalar-body.js";

type Index = HostProgram["index"];
type Body = Extract<HostProgram["modules"][number]["bodies"][number], { readonly kind: "selected" }>["mir"];
type Call = Extract<Body["blocks"][number]["terminator"], { readonly kind: "call" }>;
type Decision = Extract<Call["callee"], { readonly kind: "direct" }>["resolution"]["decision"];
type Candidate = Extract<Index["signatures"][number], { readonly kind: "api-signature" }>;
type Type = Body["result"];
type Signature = Index["types"]["signatures"][number];
type NativeMember = DotnetTargetMemberProjection["targetMember"];
type NativeCallees = {
  readonly callee: (body: Body, call: Call, decision: Decision) => ScalarCallTarget | null;
  readonly forwarders: () => Iterable<CsharpMethodDeclaration>;
};
type ForwardingScope = {
  readonly newName: () => string;
  readonly qualify: (name: string) => Extract<CsharpExpression, { readonly kind: "SimpleMemberAccessExpression" }>;
};

function nativeBindings(bindings: Decision["bindings"], receiver: Type | null): boolean {
  if (bindings.classBindings.length !== 0 || bindings.capturedBindings.length !== 0) return false;
  if (receiver === null) return bindings.selfBindings.length === 0;
  const [self] = bindings.selfBindings;
  return bindings.selfBindings.length === 1 && self?.kind === "bound" && self.type === receiver;
}

type MethodArgument = { readonly type: Type; readonly syntax: CsharpTypeNode };

function methodArguments(index: Index, decision: Decision, nominal: SelectedNominalOf): readonly MethodArgument[] | null {
  const binders = index.types.signatures[decision.api.signature]?.typeParameters;
  const bindings = decision.bindings.methodBindings;
  if (binders === undefined || binders.length !== bindings.length) return null;
  const actual = new Map(bindings.map(row => [row.parameter, row]));
  const result: MethodArgument[] = [];
  for (const binder of binders) {
    const binding = actual.get(binder.declaration);
    if (binding?.kind !== "bound") return null;
    const syntax = scalarType(index.types, binding.type, nominal);
    if (syntax === null) return null;
    result.push({ type: binding.type, syntax });
  }
  return result;
}

function sameScalar(index: Index, source: Type, native: TargetTypeRef, nominal: SelectedNominalOf): boolean {
  const term = index.types.terms[source];
  if (term?.kind === "declared") return matchesNominalReference(nominal(term), native);
  let emitted = scalarType(index.types, source, nominal);
  let required = csharpTypeFromTargetTypeRef(native, undefined);
  if (emitted?.kind === "NullableType" && required?.kind === "NullableType") {
    emitted = emitted.inner;
    required = required.inner;
  }
  return emitted?.kind === "PredefinedType" && required?.kind === "PredefinedType" && emitted.name === required.name;
}

function matchesNativeValue(index: Index, source: Type, native: TargetTypeRef, reflection: DotnetReflectionTypeDataProvider,
  nominalOf: SelectedNominalOf): boolean {
  const offered = index.types.terms[source];
  const callable = offered?.kind === "optional" ? index.types.terms[offered.value] : offered;
  if (callable?.kind !== "callable") return sameScalar(index, source, native, nominalOf);
  const element = getCsharpNullableElementTargetType(native);
  const nominal = element ?? native;
  if ((offered?.kind === "optional") !== (element !== undefined) || nominal.kind !== "target-named"
    || callable.calls.length !== 1 || callable.constructs.length !== 0 || scalarType(index.types, source, nominalOf) === null) return false;
  const [endpoint] = callable.calls;
  const signature = endpoint === undefined ? undefined : index.types.signatures[endpoint];
  if (signature?.kind !== "call") return false;
  const result = index.types.terms[signature.result];
  const returnsVoid = result?.kind === "intrinsic" && result.intrinsic === "void";
  const arguments_ = nominal.typeArguments ?? [];
  const arity = signature.parameters.length + (returnsVoid ? 0 : 1);
  if (arguments_.length !== arity) return false;
  const definition = `System.${csharpManagedDelegateName(returnsVoid ? "System.Action" : "System.Func")}${arity === 0 ? "" : `\`${arity}`}`;
  const bound = reflection.findTargetBindingByMetadataName(definition);
  if (bound?.kind !== "delegate" || bound.id !== nominal.id) return false;
  for (const [position, formal] of signature.parameters.entries()) {
    const type = arguments_[position];
    if (type === undefined || !sameScalar(index, formal.type, type, nominalOf)) return false;
  }
  const returned = arguments_[signature.parameters.length];
  return returnsVoid || returned !== undefined && sameScalar(index, signature.result, returned, nominalOf);
}

export function selectedNativeCalls(index: Index, reflection: DotnetReflectionTypeDataProvider, nominal: SelectedNominalOf,
  scope: ForwardingScope, admitReferences: () => boolean): NativeCallees {
  const byDeclaration = new Map<Candidate["definition"], Map<string, Candidate | null>>();
  for (const record of index.signatures) {
    if (record.kind !== "api-signature" || record.provider === null || record.bindings.kind !== "instantiated") continue;
    const key = `${record.signature}:${bindingVectorKey(record.bindings.bindings)}`;
    const signatures = byDeclaration.get(record.definition);
    if (signatures === undefined) byDeclaration.set(record.definition, new Map([[key, record]]));
    else signatures.set(key, signatures.has(key) ? null : record);
  }
  const methods = new Map<string, CsharpMethodDeclaration>();
  return {
    forwarders: () => methods.values(),
    callee(body, call, decision) {
      const signatures = byDeclaration.get(decision.api.declaration);
      if (signatures === undefined) return null;
      const storage = call.receiver?.kind === "place" ? body.places[call.receiver.place]?.storage : undefined;
      if (call.receiver !== null && storage === undefined) return null;
      if (!nativeBindings(decision.bindings, storage ?? null) || !nativeBindings(decision.implementationBindings, storage ?? null)) return null;
      const term = storage === undefined ? undefined : index.types.terms[storage];
      const receiver = term?.kind === "declared" ? nominal(term) : null;
      if (call.receiver !== null && receiver === null) return null;
      const binding = bindingVectorKey(decision.implementationBindings);
      if (binding !== bindingVectorKey(decision.bindings)) return null;
      const record = signatures.get(`${decision.completion.signature}:${binding}`);
      if (record?.provider == null) return null;
      const selected = selectedNativeCallee(index, body, call, decision, record.provider, reflection, nominal, receiver,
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
      return selected !== null && admitReferences() ? selected : null;
    },
  };
}

function selectedNativeCallee(index: Index, body: Body, call: Call, decision: Decision,
  identity: NonNullable<Candidate["provider"]>, reflection: DotnetReflectionTypeDataProvider, nominal: SelectedNominalOf,
  instance: SelectedNominal | null,
  forward: (identity: NonNullable<Candidate["provider"]>, member: NativeMember, receiver: CsharpTypeNode, name: string,
    argumentTypes: readonly CsharpTypeNode[]) => CsharpExpression | null): ScalarCallTarget | null {
  const { api } = decision;
  if (api.role !== "api-signature" || api.body !== null) return null;
  const { module, exportId, memberId, signatureId } = identity;
  if (module.providerId !== reflection.identity.id || module.providerVersion !== reflection.identity.version
    || memberId === null || signatureId === null) return null;
  const signature = index.types.signatures[decision.completion.signature];
  if (signature === undefined || call.arguments.length !== signature.parameters.length) return null;
  const arguments_ = methodArguments(index, decision, nominal);
  if (arguments_ === null) return null;
  const projections = reflection.qualifiedMemberSignatures(module.moduleSpecifier, module.providerModuleId, exportId, memberId, signatureId);
  let match: DotnetTargetMemberProjection | null = null;
  for (const projection of projections) {
    const { targetMember } = projection;
    if ((targetMember.static === true) !== (instance === null)) continue;
    if (instance !== null && (targetMember.declaringType === undefined || !matchesNominalReference(instance, targetMember.declaringType))) continue;
    if (!matchesScalarAbi(index, body, call, signature, projection, arguments_, reflection, nominal)) continue;
    if (match !== null) return null;
    match = projection;
  }
  if (match === null) return null;
  const { targetMember } = match;
  if (match.sourceReceiverParameterIndex !== undefined || targetMember.kind !== "method"
    || targetMember.declaringType === undefined
    || targetMember.csharpReturnPassing !== undefined
    || targetMember.receiverPassing !== undefined || (targetMember.csharpMethodTypeArgumentProjections?.length ?? 0) !== 0
    || (targetMember.csharpArtifactRequirements?.length ?? 0) !== 0
    || targetMember.csharpBinaryExecutionDriver !== undefined) return null;
  const name = tryCsharpIdentifier(targetMember.targetName);
  if (name === undefined) return null;
  const invocation = targetMember.csharpInvocation;
  if (instance !== null) return invocation !== undefined || declaresNativeConstraints(targetMember.typeParameters ?? [])
    ? null : { kind: "receiver-invoke", name, typeArguments: arguments_.map(argument => argument.syntax) };
  const receiver = csharpQualifiedStaticOwner(targetMember.declaringType);
  if (receiver === undefined) return null;
  if (invocation !== undefined) {
    if (invocation.kind !== "native-event-add" && invocation.kind !== "native-event-remove" || invocation.handlerParameterIndex !== 0
      || signature.parameters.length !== 1 || arguments_.length !== 0 || call.destination !== null) return null;
    return { kind: "event", action: invocation.kind === "native-event-add" ? "add" : "remove",
      member: { kind: "SimpleMemberAccessExpression", receiver, name } };
  }
  const typeArguments = arguments_.map(argument => argument.syntax);
  const member = declaresNativeConstraints(targetMember.typeParameters ?? [])
    ? forward(identity, targetMember, receiver, name, typeArguments)
    : { kind: "SimpleMemberAccessExpression", receiver, name, ...(typeArguments.length === 0 ? {} : { typeArguments }) } satisfies CsharpExpression;
  return member === null ? null : { kind: "invoke", member };
}

function forwardStaticMember(member: NativeMember, receiver: CsharpTypeNode, nativeName: string,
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
  projection: DotnetTargetMemberProjection, arguments_: readonly MethodArgument[], reflection: DotnetReflectionTypeDataProvider,
  nominal: SelectedNominalOf): boolean {
  const { targetMember } = projection;
  const binders = targetMember.typeParameters ?? [];
  if (binders.length !== arguments_.length) return false;
  const matches = (source: Type, native: TargetTypeRef): boolean => native.kind === "type-parameter"
    ? native.csharpProjection === undefined && arguments_[binders.findIndex(binder => binder.identity === native.identity)]?.type === source
    : matchesNativeValue(index, source, native, reflection, nominal);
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
