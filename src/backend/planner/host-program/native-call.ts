import { bindingVectorKey } from "@tsonic/host";
import type { HostProgram } from "@tsonic/host";
import type { ExtensionDiagnostic } from "@tsonic/tsts";
import type { ReflectionOf } from "../../../compilation/reflection-inputs.js";
import type { SelectedSignaturePolicyOf } from "../../../providers/relations/selected-signatures.js";
import type { DotnetReflectionTypeDataProvider } from "../../../providers/native/reflection/provider.js";
import type { DotnetTargetFunctionProjection, DotnetTargetMemberProjection } from "../../../providers/native/relations/target-relations.js";
import { tryCsharpIdentifier } from "../../../target-model/names/identifiers.js";
import { csharpArgumentPassing } from "../../../target-model/types/argument-passing.js";
import { getCsharpImplicitArrayInputElementTargetType } from "../../../target-model/types/collections.js";
import { csharpManagedDelegateName } from "../../../target-model/types/delegates.js";
import { targetTypeRefEquals } from "../../../target-model/types/equality.js";
import type { TargetTypeParameter, TargetTypeRef } from "../../../target-model/types/model.js";
import { csharpTargetBindingFact } from "../../../target-model/types/model.js";
import { getCsharpNullableElementTargetType } from "../../../target-model/types/nullable.js";
import type { CsharpArgument, CsharpExpression, CsharpMethodDeclaration, CsharpParameter, CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import { csharpQualifiedStaticOwner, csharpTypeFromTargetTypeRef } from "../types/target-type-rendering.js";
import { declaresNativeConstraints, nativeDefaultExpression, nativeForwardingMethod, nativeForwardingParameters, selectedMemberExpression } from "../types/native-forwarding.js";
import type { SelectedNominal, SelectedNominalOf } from "./native-nominal.js";
import { matchesNativeNominal } from "./native-nominal.js";
import { returnedLocationLocal, scalarType } from "./scalar-body.js";
import type { NativeArrayInputView, ScalarCallTarget } from "./scalar-body.js";

type Index = HostProgram["index"];
type Body = Extract<HostProgram["modules"][number]["bodies"][number], { readonly kind: "selected" }>["mir"];
type Call = Extract<Body["blocks"][number]["terminator"], { readonly kind: "call" }>;
type Decision = Extract<Call["callee"], { readonly kind: "direct" }>["resolution"]["decision"];
type Candidate = Extract<Index["signatures"][number], { readonly kind: "api-signature" }>;
type Type = Body["result"];
type Signature = Index["types"]["signatures"][number];
type Field = Extract<Extract<Body["places"][number]["base"], { readonly kind: "place" }>["projection"], { readonly kind: "field" }>;
type NativeMember = DotnetTargetMemberProjection["targetMember"];
type NativeParameter = NativeMember["parameters"][number];
type NativeCallForwarder = (member: NativeMember, arguments_: readonly CsharpTypeNode[],
  create: (name: string) => CsharpMethodDeclaration | undefined) => CsharpExpression | null;
type NativeForwardingTarget =
  | { readonly kind: "declaring-type" | "constrained-slot"; readonly declaring: TargetTypeRef;
      readonly methodStart: number; readonly name: string }
  | { readonly kind: "construction"; readonly declaring: TargetTypeRef };
type NativeMembers = {
  readonly callee: (body: Body, call: Call, decision: Decision) => ScalarCallTarget | null;
  readonly accessor: (body: Body, call: Call, callee: Extract<Call["callee"], { readonly kind: "accessor" }>) => ScalarCallTarget | null;
  readonly field: (member: Field, receiver: Type, storage: Type) => string | null;
  readonly forwarders: () => Iterable<CsharpMethodDeclaration>;
};
type ForwardingScope = {
  readonly newName: () => string;
  readonly qualify: (name: string) => Extract<CsharpExpression, { readonly kind: "SimpleMemberAccessExpression" }>;
};

function nativeStorageType(index: Index, type: Type, nominal: SelectedNominalOf): CsharpTypeNode | null {
  return scalarType(index.types, type, term => nominal(term)?.type ?? null, () => null, () => null);
}

function nativeBindings(bindings: Decision["bindings"], receiver: Type | null, instance: SelectedNominal | null): boolean {
  if (bindings.classBindings.length !== (instance?.source.arguments.length ?? 0) || bindings.capturedBindings.length !== 0) return false;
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
    const syntax = nativeStorageType(index, binding.type, nominal);
    if (syntax === null) return null;
    result.push({ type: binding.type, syntax });
  }
  return result;
}

type NativeValueMatch = (source: Type, native: TargetTypeRef) => boolean;

function sameScalar(index: Index, source: Type, native: TargetTypeRef, nominal: SelectedNominalOf, matches: NativeValueMatch): boolean {
  const term = index.types.terms[source];
  if (term?.kind === "declared") return matchesNativeNominal(nominal(term), native, matches);
  if (term?.kind === "array") return native.kind === "array" && (native.rank ?? 1) === 1 && matches(term.element, native.element);
  const payload = term?.kind === "optional" ? index.types.terms[term.value] : term;
  if (payload?.kind === "primitive") {
    const actual = term?.kind === "optional" ? getCsharpNullableElementTargetType(native) : native;
    return actual?.kind === "source-primitive" && actual.name === payload.primitive;
  }
  let emitted = nativeStorageType(index, source, nominal);
  let required = csharpTypeFromTargetTypeRef(native, undefined);
  if (emitted?.kind === "NullableType" && required?.kind === "NullableType") {
    emitted = emitted.inner;
    required = required.inner;
  }
  return emitted?.kind === "PredefinedType" && required?.kind === "PredefinedType" && emitted.name === required.name;
}

function matchesNativeValue(index: Index, source: Type, native: TargetTypeRef, reflection: DotnetReflectionTypeDataProvider | undefined,
  nominalOf: SelectedNominalOf, matches: NativeValueMatch): boolean {
  const offered = index.types.terms[source];
  const callable = offered?.kind === "optional" ? index.types.terms[offered.value] : offered;
  if (callable?.kind !== "callable") return sameScalar(index, source, native, nominalOf, matches);
  const element = getCsharpNullableElementTargetType(native);
  const nominal = element ?? native;
  if ((offered?.kind === "optional") !== (element !== undefined) || nominal.kind !== "target-named"
    || callable.calls.length !== 1 || callable.constructs.length !== 0 || nativeStorageType(index, source, nominalOf) === null) return false;
  const [endpoint] = callable.calls;
  const signature = endpoint === undefined ? undefined : index.types.signatures[endpoint];
  if (signature?.kind !== "call") return false;
  const result = index.types.terms[signature.result];
  const returnsVoid = result?.kind === "intrinsic" && result.intrinsic === "void";
  const arguments_ = nominal.typeArguments ?? [];
  const arity = signature.parameters.length + (returnsVoid ? 0 : 1);
  if (arguments_.length !== arity) return false;
  const definition = `System.${csharpManagedDelegateName(returnsVoid ? "System.Action" : "System.Func")}${arity === 0 ? "" : `\`${arity}`}`;
  const bound = reflection?.findTargetBindingByMetadataName(definition);
  if (bound?.kind !== "delegate" || bound.id !== nominal.id) return false;
  for (const [position, formal] of signature.parameters.entries()) {
    const type = arguments_[position];
    if (type === undefined || !matches(formal.type, type)) return false;
  }
  const returned = arguments_[signature.parameters.length];
  return returnsVoid || returned !== undefined && matches(signature.result, returned);
}

export function selectedNativeMembers(index: Index, reflectionOf: ReflectionOf,
  directSignatureOf: SelectedSignaturePolicyOf, nominal: SelectedNominalOf, scope: ForwardingScope,
  reject: (diagnostic: ExtensionDiagnostic) => void): NativeMembers {
  const byDeclaration = new Map<Candidate["definition"], Map<string, Candidate | null>>();
  for (const record of index.signatures) {
    if (record.kind !== "api-signature" || record.provider === null || record.bindings.kind !== "instantiated") continue;
    const key = `${record.signature}:${bindingVectorKey(record.bindings.bindings)}`;
    const signatures = byDeclaration.get(record.definition);
    if (signatures === undefined) byDeclaration.set(record.definition, new Map([[key, record]]));
    else signatures.set(key, signatures.has(key) ? null : record);
  }
  const methods = new Map<string, CsharpMethodDeclaration>();
  function selectedMember(instance: SelectedNominal | null, provider: NonNullable<Candidate["provider"]>, kind: "property" | "field",
    storage: Type, write: boolean): NativeMember | null {
    const reflection = reflectionOf(provider.module);
    if (reflection === undefined) return null;
    const projections = reflection.qualifiedMember(provider);
    const [projection] = projections;
    if (projections.length !== 1 || projection === undefined || instance !== null && projection.targetBinding.id !== instance.identity) return null;
    const member = projection.targetMember;
    if (member.kind !== kind || (member.static === true) !== (instance === null) || member.parameters.length !== 0
      || (member.typeParameters?.length ?? 0) !== 0 || member.declaringType === undefined || member.returnType === undefined
      || write && member.readonly === true || !directNativeMember(member)) return null;
    const bindings = nativeArgumentTypes(projection.targetBinding.typeParameters ?? [], instance?.source.arguments ?? []);
    if (bindings === null) return null;
    const matches = nativeValueMatch(index, reflection, nominal, bindings);
    const declaring = instance === null ? member.declaringType.kind === "target-named" && member.declaringType.id === projection.targetBinding.id
      : matchesNativeNominal(instance, member.declaringType, matches);
    return declaring && matches(storage, member.returnType) ? member : null;
  }
  return {
    forwarders: () => methods.values(),
    accessor(body, call, callee) {
      const { endpoint, application, role } = callee;
      if (endpoint.role !== "api-signature" || endpoint.body !== null || call.receiver !== null && call.receiver.kind !== "place") return null;
      const storage = call.receiver === null ? null : body.places[call.receiver.place]?.storage;
      const term = storage == null ? undefined : index.types.terms[storage];
      const instance = term?.kind === "declared" ? nominal(term) : null;
      if (storage === undefined || storage !== null && instance === null || application.bindings.methodBindings.length !== 0
        || !nativeBindings(application.bindings, storage, instance)) return null;
      const record = byDeclaration.get(endpoint.declaration)?.get(`${application.signature}:${bindingVectorKey(application.bindings)}`);
      const signature = index.types.signatures[application.signature];
      const writing = role === "setter";
      if (record?.provider == null || record.ordinal !== (writing ? 1 : 0) || signature?.declaration !== endpoint.declaration
        || signature.kind !== "call" || call.arguments.length !== (writing ? 1 : 0) || signature.parameters.length !== call.arguments.length)
        return null;
      let value = signature.result;
      if (writing) {
        const formal = signature.parameters[0];
        const argument = call.arguments[0];
        const result = index.types.terms[signature.result];
        if (formal?.declaration !== null || formal.kind !== "required" || formal.passing !== "by-value"
          || result?.kind !== "intrinsic" || result.intrinsic !== "void" || call.destination !== null
          || argument?.kind !== "value" || argument.passing !== "by-value") return null;
        value = formal.type;
        const actual = argument.operand.kind === "place" ? body.places[argument.operand.place]?.storage : body.constants[argument.operand.constant]?.type;
        if (actual !== value) return null;
      } else if (call.destination !== null && body.places[call.destination]?.storage !== value) return null;
      const member = selectedMember(instance, record.provider, "property", value, writing);
      if (member === null || member.csharpReturnPassing !== undefined) return null;
      const receiver = instance !== null ? null : member.declaringType === undefined ? undefined : csharpQualifiedStaticOwner(member.declaringType);
      const name = tryCsharpIdentifier(member.targetName);
      const discarded = !writing && call.destination === null ? nativeStorageType(index, value, nominal) : null;
      if (name === undefined || receiver === undefined || !writing && call.destination === null && discarded === null) return null;
      return { kind: "member", receiver, name, discarded, invocation: writing
        ? { operation: "property-set", valueParameterIndex: 0 } : { operation: "property-get" } };
    },
    field({ member, provider }, receiver, storage) {
      const { decision } = member;
      if (decision.location.kind !== "data" || decision.primary === null || member.getter !== null || member.setter !== null
        || decision.read !== storage && decision.write !== storage || provider === undefined) return null;
      const term = index.types.terms[receiver];
      const instance = term?.kind === "declared" ? nominal(term) : null;
      if (instance === null) return null;
      const targetMember = selectedMember(instance, provider, "field", storage, decision.write !== null);
      if (targetMember === null || decision.key.kind !== "text" || decision.key.value !== targetMember.sourceName
        || instance.holding !== decision.location.receiver) return null;
      return tryCsharpIdentifier(targetMember.targetName) ?? null;
    },
    callee(body, call, decision) {
      const signatures = byDeclaration.get(decision.api.declaration);
      if (signatures === undefined) return null;
      const signature = index.types.signatures[decision.completion.signature];
      if (signature === undefined) return null;
      const construction = signature.kind === "construct";
      if (construction && call.receiver !== null) return null;
      const storage = construction ? signature.result
        : call.receiver?.kind === "place" ? body.places[call.receiver.place]?.storage : undefined;
      if (call.receiver !== null && storage === undefined) return null;
      const term = storage === undefined ? undefined : index.types.terms[storage];
      const receiver = term?.kind === "declared" ? nominal(term) : null;
      if ((construction || call.receiver !== null) && receiver === null) return null;
      if (!nativeBindings(decision.bindings, storage ?? null, receiver) || !nativeBindings(decision.implementationBindings, storage ?? null, receiver)) return null;
      const binding = bindingVectorKey(decision.implementationBindings);
      if (binding !== bindingVectorKey(decision.bindings)) return null;
      const record = signatures.get(`${decision.completion.signature}:${binding}`);
      if (record?.provider == null) return null;
      const identity = record.provider;
      const reflection = reflectionOf(identity.module);
      const forward: NativeCallForwarder = (member, argumentTypes, create) => {
        const key = JSON.stringify([identity.module.providerId, identity.module.providerVersion, identity.module.providerModuleId,
          identity.module.moduleSpecifier, identity.exportId, identity.memberId, member.id]);
        let method = methods.get(key);
        if (method === undefined) {
          method = create(scope.newName());
          if (method === undefined) return null;
          methods.set(key, method);
        }
        return { ...scope.qualify(method.name), typeArguments: argumentTypes };
      };
      if (reflection === undefined) {
        if (construction || call.receiver !== null || decision.api.body !== null) return null;
        const policy = directSignatureOf(identity);
        if (policy === undefined) return null;
        if (policy.kind === "rejected") {
          reject(policy.diagnostic);
          return null;
        }
        const signature = index.types.signatures[decision.completion.signature];
        const arguments_ = methodArguments(index, decision, nominal);
        const [relation] = policy.relations;
        if (signature?.kind !== "call" || arguments_ === null || policy.relations.length !== 1 || relation === undefined
          || relation.receiver.kind !== "none" || relation.bindingTypeArgumentSource !== "selected-operation-type-arguments"
          || relation.parameters.length !== signature.parameters.length
          || !relation.parameters.every(parameter => parameter.argumentAdapter === undefined
            && parameter.sourcePassingMode === signature.parameters[parameter.sourceParameterIndex]?.passing
            && parameter.sourceAcceptsOmission === signature.parameters[parameter.sourceParameterIndex]?.acceptsOmission
            && parameter.targetAcceptsOmission === (relation.targetMember.parameters[parameter.targetParameterIndex]?.optional === true)
            && !parameter.sourceRest && !parameter.targetParamsArray)) return null;
        let targetSlots: number[] | undefined;
        if (relation.parameters.some(parameter => parameter.sourceParameterIndex !== parameter.targetParameterIndex)) {
          targetSlots = [];
          for (const parameter of relation.parameters) targetSlots[parameter.sourceParameterIndex] = parameter.targetParameterIndex;
        }
        const member = relation.targetMember;
        return selectedStaticAdapter(index, body, call, signature, {
          targetBinding: relation.targetBinding, targetMember: member.csharpInvocation === undefined
            ? { ...member, csharpInvocation: { kind: "static-member", operation: "call", receiver: { kind: "declaring-type" } } } : member,
          bindingTypeParameters: relation.bindingTypeParameters, methodTypeParameters: relation.methodTypeParameters,
          invocationTypeParameters: relation.invocationTypeParameters, selectedTypeParameterCount: relation.selectedTypeParameterCount,
        }, arguments_, undefined, nominal, forward, targetSlots);
      }
      return selectedNativeCallee(index, body, call, decision, identity, reflection, nominal, receiver, forward);
    },
  };
}

function selectedNativeCallee(index: Index, body: Body, call: Call, decision: Decision,
  identity: NonNullable<Candidate["provider"]>, reflection: DotnetReflectionTypeDataProvider, nominal: SelectedNominalOf,
  instance: SelectedNominal | null, forward: NativeCallForwarder): ScalarCallTarget | null {
  const { api } = decision;
  if (api.role !== "api-signature" || api.body !== null) return null;
  const { module, exportId, memberId, signatureId } = identity;
  if (module.providerId !== reflection.identity.id || module.providerVersion !== reflection.identity.version
    || signatureId === null) return null;
  const signature = index.types.signatures[decision.completion.signature];
  if (signature === undefined || call.arguments.length !== signature.parameters.length) return null;
  const construction = signature.kind === "construct";
  if (construction && decision.bindings.methodBindings.length !== 0) return null;
  const arguments_ = construction ? [] : methodArguments(index, decision, nominal);
  if (arguments_ === null) return null;
  if (memberId === null) {
    if (instance !== null) return null;
    const projections = reflection.qualifiedFunctionSignatures(module.moduleSpecifier, module.providerModuleId, exportId, signatureId);
    const [projection] = projections;
    return projections.length !== 1 || projection === undefined ? null
      : selectedStaticAdapter(index, body, call, signature, projection, arguments_, reflection, nominal, forward);
  }
  const projections = reflection.qualifiedMemberSignatures(module.moduleSpecifier, module.providerModuleId, exportId, memberId, signatureId);
  let match: DotnetTargetMemberProjection | null = null;
  let matchType: NativeValueMatch | null = null;
  let arrayInputViews: readonly NativeArrayInputView[] | undefined;
  for (const projection of projections) {
    const { targetMember, targetBinding } = projection;
    if (targetMember.kind !== (construction ? "constructor" : "method")
      || (targetMember.static === true) !== (instance === null)) continue;
    const classBinders = targetBinding.typeParameters ?? [];
    const classArguments = instance?.source.arguments ?? [];
    if (classBinders.length !== classArguments.length) continue;
    const bindings = nativeArgumentTypes([...classBinders, ...(targetMember.typeParameters ?? [])],
      [...classArguments, ...arguments_.map(argument => argument.type)]);
    if (bindings === null) continue;
    const matches = nativeValueMatch(index, reflection, nominal, bindings);
    if (instance !== null && (targetMember.declaringType === undefined
      || !matchesNativeNominal(instance, targetMember.declaringType, matches)
        && (construction || classArguments.length !== 0 || projection.inheritedReceiver !== instance.identity || targetBinding.kind !== "class"
          || targetMember.declaringType.kind !== "target-named" || targetMember.declaringType.id !== targetBinding.id))) continue;
    const inputs = selectedScalarAbi(index, body, call, signature, targetMember, matches, nominal);
    if (inputs === null) continue;
    if (match !== null) return null;
    match = projection;
    matchType = matches;
    arrayInputViews = inputs;
  }
  if (match === null) return null;
  const { targetMember } = match;
  const declaring = targetMember.declaringType;
  if (match.sourceReceiverParameterIndex !== undefined || !directNativeMember(targetMember)
    || declaring === undefined) return null;
  const defaults = nativeDefaults(index, call, signature, targetMember, nominal);
  if (defaults === null) return null;
  const arrayInputs = arrayInputViews === undefined ? {} : { arrayInputViews };
  if (construction) {
    if (instance === null || targetMember.csharpInvocation !== undefined || targetMember.csharpReturnPassing !== undefined
      || arguments_.length !== 0) return null;
    if (instance.source.arguments.length !== 0) {
      const binding = csharpTargetBindingFact(reflection.qualifiedNominalBinding({ ...module, exportId }));
      if (binding?.id !== instance.identity || binding.members === undefined || matchType === null) return null;
      const argumentMatches = matchType;
      const sameCallShape = (member: NativeMember) => member.kind === "constructor"
        && member.parameters.length === signature.parameters.length && member.parameters.every((parameter, position) => {
          const formal = signature.parameters[position];
          if (formal === undefined || parameter.passingMode !== formal.passing) return false;
          if (arrayInputViews?.some(view => view.position === position) === true) {
            const selected = targetMember.parameters[position];
            return selected !== undefined && targetTypeRefEquals(parameter.type, selected.type);
          }
          return argumentMatches(formal.type, parameter.type);
        });
      let matchingShapes = 0;
      for (const member of binding.members) {
        if (sameCallShape(member) && ++matchingShapes === 2) break;
      }
      if (matchingShapes === 0) return null;
      if (matchingShapes === 2) {
        const typeArguments: CsharpTypeNode[] = [];
        for (const argument of instance.source.arguments) {
          const syntax = nativeStorageType(index, argument, nominal);
          if (syntax === null) return null;
          typeArguments.push(syntax);
        }
        const member = forward(targetMember, typeArguments, generated => forwardNativeMember(generated,
          targetMember, binding.typeParameters ?? [], { kind: "construction", declaring }));
        return member === null ? null : { kind: "invoke", member, returnsLocation: false, ...arrayInputs, ...(defaults === undefined ? {} : { defaults }) };
      }
    }
    return { kind: "construct", type: instance.type, ...arrayInputs, ...(defaults === undefined ? {} : { defaults }) };
  }
  const name = tryCsharpIdentifier(targetMember.targetName);
  if (name === undefined) return null;
  const invocation = targetMember.csharpInvocation;
  if (instance !== null) {
    if (invocation !== undefined || declaresNativeConstraints(targetMember.typeParameters ?? [])) return null;
    const receiver = match.inheritedReceiver === undefined ? undefined : csharpQualifiedStaticOwner(declaring);
    if (match.inheritedReceiver !== undefined && receiver === undefined) return null;
    return { kind: "receiver-invoke", name, typeArguments: arguments_.map(argument => argument.syntax),
      returnsLocation: targetMember.csharpReturnPassing !== undefined, ...arrayInputs,
      ...(receiver === undefined ? {} : { declaringReceiver: receiver }), ...(defaults === undefined ? {} : { defaults }) };
  }
  const receiver = csharpQualifiedStaticOwner(declaring);
  if (receiver === undefined) return null;
  if (invocation !== undefined) {
    if (invocation.kind !== "native-event-add" && invocation.kind !== "native-event-remove" || invocation.handlerParameterIndex !== 0
      || signature.parameters.length !== 1 || arguments_.length !== 0 || call.destination !== null) return null;
    return { kind: "member", receiver, name, discarded: null, ...arrayInputs,
      invocation: { operation: invocation.kind === "native-event-add" ? "event-add" : "event-remove", valueParameterIndex: 0 } };
  }
  const typeArguments = arguments_.map(argument => argument.syntax);
  const member = declaresNativeConstraints(targetMember.typeParameters ?? [])
    ? forward(targetMember, typeArguments, generated => forwardNativeMember(generated, targetMember, targetMember.typeParameters ?? [],
      { kind: "declaring-type", declaring, methodStart: 0, name }))
    : { kind: "SimpleMemberAccessExpression", receiver, name, ...(typeArguments.length === 0 ? {} : { typeArguments }) } satisfies CsharpExpression;
  return member === null ? null : { kind: "invoke", member, returnsLocation: targetMember.csharpReturnPassing !== undefined,
    ...arrayInputs, ...(defaults === undefined ? {} : { defaults }) };
}

function directNativeMember(member: NativeMember): boolean {
  return member.receiverPassing === undefined
    && (member.csharpMethodTypeArgumentProjections?.length ?? 0) === 0
    && (member.csharpArtifactRequirements?.length ?? 0) === 0 && member.csharpBinaryExecutionDriver === undefined;
}

function selectedStaticAdapter(index: Index, body: Body, call: Call, signature: Signature,
  projection: DotnetTargetFunctionProjection, arguments_: readonly MethodArgument[], reflection: DotnetReflectionTypeDataProvider | undefined,
  nominal: SelectedNominalOf, forward: NativeCallForwarder, targetSlots?: readonly number[]): ScalarCallTarget | null {
  const { targetMember, targetBinding, bindingTypeParameters, methodTypeParameters, invocationTypeParameters } = projection;
  const invocation = targetMember.csharpInvocation;
  const declaring = targetMember.declaringType;
  const method = tryCsharpIdentifier(targetMember.targetName);
  if (!directNativeMember(targetMember) || targetMember.kind !== "method" || targetMember.static !== true
    || declaring?.kind !== "target-named" || declaring.id !== targetBinding.id || method === undefined
    || invocation?.kind !== "static-member"
    || invocation.operation !== "call" && invocation.operation !== "property-get" && invocation.operation !== "property-set"
    || projection.selectedTypeParameterCount !== arguments_.length
    || projection.sourceReceiverParameterIndex !== undefined) return null;
  const dispatch = invocation.receiver.kind === "invocation-type-argument";
  if (dispatch ? invocation.receiver.index !== 0 || invocationTypeParameters.length !== 1 || targetBinding.kind !== "interface"
    : invocation.receiver.kind !== "declaring-type" || invocationTypeParameters.length !== 0) return null;
  const declaringBinders = targetBinding.typeParameters ?? [];
  const methodBinders = targetMember.typeParameters ?? [];
  if (declaringBinders.length !== bindingTypeParameters.length || methodBinders.length !== methodTypeParameters.length) return null;
  const actual: MethodArgument[] = [];
  const used = new Set<number>();
  for (const roles of [bindingTypeParameters, methodTypeParameters, invocationTypeParameters]) {
    for (const [position, role] of roles.entries()) {
      const argument = arguments_[role.sourceTypeParameterIndex];
      if (role.targetTypeParameterIndex !== position || argument === undefined || used.has(role.sourceTypeParameterIndex)) return null;
      used.add(role.sourceTypeParameterIndex);
      actual.push(argument);
    }
  }
  if (actual.length !== arguments_.length) return null;
  const binders = [...declaringBinders, ...methodBinders];
  const bindings = nativeArgumentTypes(binders, actual.slice(0, binders.length).map(argument => argument.type));
  const parameterAt = (position: number): NativeParameter | undefined => {
    const slot = targetSlots === undefined ? position : targetSlots[position];
    return slot === undefined ? undefined : targetMember.parameters[slot];
  };
  if (bindings === null) return null;
  const arrayInputViews = selectedScalarAbi(index, body, call, signature, targetMember,
    nativeValueMatch(index, reflection, nominal, bindings), nominal, parameterAt);
  if (arrayInputViews === null) return null;
  const arrayInputs = arrayInputViews === undefined ? {} : { arrayInputViews };
  const defaults = nativeDefaults(index, call, signature, targetMember, nominal, parameterAt);
  if (defaults === null) return null;
  if (!dispatch && invocation.operation === "call" && binders.length === 0) {
    const receiver = csharpQualifiedStaticOwner(declaring);
    if (receiver === undefined) return null;
    let argumentNames: string[] | undefined;
    if (targetSlots !== undefined) {
      argumentNames = [];
      for (let position = 0; position < signature.parameters.length; position++) {
        const parameter = parameterAt(position);
        const name = parameter === undefined ? undefined : tryCsharpIdentifier(parameter.name);
        if (name === undefined) return null;
        argumentNames.push(name);
      }
    }
    return { kind: "invoke", member: { kind: "SimpleMemberAccessExpression", receiver, name: method },
      returnsLocation: targetMember.csharpReturnPassing !== undefined, ...arrayInputs,
      ...(defaults === undefined ? {} : { defaults }), ...(argumentNames === undefined ? {} : { argumentNames }) };
  }
  if (targetSlots !== undefined) return null;
  if (!dispatch && invocation.operation !== "call") {
    if (defaults !== undefined || methodBinders.length !== 0 || targetMember.csharpReturnPassing !== undefined) return null;
    const receiver = csharpQualifiedStaticOwner(declaring, actual.map(argument => argument.syntax));
    if (receiver === undefined) return null;
    if (invocation.operation === "property-set") return invocation.valueParameterIndex === 0
      ? { kind: "member", receiver, name: method, discarded: null, ...arrayInputs, invocation: { operation: "property-set", valueParameterIndex: 0 } } : null;
    const discarded = call.destination === null ? nativeStorageType(index, signature.result, nominal) : null;
    return invocation.valueParameterIndex !== undefined || call.destination === null && discarded === null ? null
      : { kind: "member", receiver, name: method, discarded, invocation: { operation: "property-get" } };
  }
  const member = forward(targetMember, actual.map(argument => argument.syntax), generated =>
    forwardNativeMember(generated, targetMember, binders,
      { kind: dispatch ? "constrained-slot" : "declaring-type", declaring, methodStart: declaringBinders.length, name: method }));
  return member === null ? null : { kind: "invoke", member, returnsLocation: targetMember.csharpReturnPassing !== undefined,
    ...arrayInputs, ...(defaults === undefined ? {} : { defaults }) };
}

function forwardNativeMember(name: string, member: NativeMember, binders: readonly TargetTypeParameter[],
  target: NativeForwardingTarget): CsharpMethodDeclaration | undefined {
  const names = new Map(binders.map((binder, position) => [binder.identity, `TNative${position}`]));
  if (names.size !== binders.length) return undefined;
  const typeParameters = nativeForwardingParameters(binders, names);
  if (typeParameters === undefined) return undefined;
  const typeArguments: CsharpTypeNode[] = typeParameters.map(({ name }) => ({ kind: "IdentifierName", name }));
  const returnType = target.kind === "construction" ? csharpQualifiedStaticOwner(target.declaring, typeArguments)
    : member.returnType === undefined ? undefined : csharpTypeFromTargetTypeRef(member.returnType, names);
  if (returnType === undefined) return undefined;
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
  if (target.kind === "construction") return nativeForwardingMethod(name, typeParameters, parameters, returnType, undefined,
    { kind: "ObjectCreationExpression", type: returnType, arguments: arguments_ }, "internal");
  let receiver: CsharpTypeNode | undefined;
  if (target.kind === "declaring-type")
    receiver = csharpQualifiedStaticOwner(target.declaring, typeArguments.slice(0, target.methodStart));
  else {
    const contract = csharpTypeFromTargetTypeRef(target.declaring, names);
    if (contract === undefined) return undefined;
    const dispatch = "TDispatch";
    typeParameters.push({ name: dispatch, constraints: [{ kind: "TypeConstraint", type: contract }] });
    receiver = { kind: "IdentifierName", name: dispatch };
  }
  if (receiver === undefined) return undefined;
  const suppliedTypes = typeArguments.slice(target.methodStart);
  const invocation = member.csharpInvocation;
  const expression = selectedMemberExpression(receiver, target.name, suppliedTypes, arguments_,
    invocation?.kind === "static-member" ? invocation : undefined);
  if (expression === undefined) return undefined;
  const returnRef = member.csharpReturnPassing === "byref-readonly" ? "ref readonly" : member.csharpReturnPassing === "byref-readwrite" ? "ref" : undefined;
  return nativeForwardingMethod(name, typeParameters, parameters, returnType, returnRef, expression, "internal");
}

function nativeArgumentTypes(binders: readonly TargetTypeParameter[], arguments_: readonly Type[]): ReadonlyMap<string, Type> | null {
  if (binders.length !== arguments_.length) return null;
  const bindings = new Map<string, Type>();
  for (const [position, binder] of binders.entries()) {
    const argument = arguments_[position];
    if (argument === undefined || bindings.has(binder.identity)) return null;
    bindings.set(binder.identity, argument);
  }
  return bindings;
}

function nativeValueMatch(index: Index, reflection: DotnetReflectionTypeDataProvider | undefined, nominal: SelectedNominalOf,
  bindings: ReadonlyMap<string, Type>): NativeValueMatch {
  const matches = (source: Type, native: TargetTypeRef): boolean => native.kind === "type-parameter"
    ? native.csharpProjection === undefined && bindings.get(native.identity) === source
    : matchesNativeValue(index, source, native, reflection, nominal, matches);
  return matches;
}

function selectedScalarAbi(index: Index, body: Body, call: Call, signature: Signature, targetMember: NativeMember, matches: NativeValueMatch,
  nominal: SelectedNominalOf, parameterAt = (position: number): NativeParameter | undefined => targetMember.parameters[position]):
  readonly NativeArrayInputView[] | undefined | null {
  const location = returnedLocationLocal(body, call.destination);
  if (location !== null && targetMember.csharpReturnPassing !== location.mode) return null;
  const returned = targetMember.kind === "constructor" ? targetMember.declaringType : targetMember.returnType;
  if (returned === undefined
    || !matches(signature.result, returned)
    || targetMember.parameters.length !== signature.parameters.length) return null;
  let views: NativeArrayInputView[] | undefined;
  for (let position = 0; position < signature.parameters.length; position++) {
    const target = parameterAt(position);
    const formal = signature.parameters[position];
    const argument = call.arguments[position];
    if (target === undefined || formal === undefined || argument === undefined
      || target.passingMode !== formal.passing || target.paramsArray === true) return null;
    const direct = matches(formal.type, target.type);
    if (argument.kind === "omitted") {
      if (!direct || formal.kind !== "optional" || !formal.acceptsOmission || formal.passing !== "by-value" || target.optional !== true) return null;
      continue;
    }
    if (argument.passing !== formal.passing) return null;
    const actual = argument.kind === "place" ? body.places[argument.place]?.storage
      : argument.operand.kind === "place" ? body.places[argument.operand.place]?.storage
        : body.constants[argument.operand.constant]?.type;
    if (actual !== formal.type) return null;
    if (direct) continue;
    const source = index.types.terms[actual];
    const expected = getCsharpImplicitArrayInputElementTargetType(target.type);
    if (argument.kind !== "value" || argument.passing !== "by-value" || source?.kind !== "array"
      || expected === undefined || !matches(source.element, expected)) return null;
    const element = nativeStorageType(index, source.element, nominal);
    const view = element === null ? undefined : csharpQualifiedStaticOwner(target.type, [element]);
    if (view === undefined) return null;
    (views ??= []).push({ position, type: view });
  }
  return views;
}

function nativeDefaults(index: Index, call: Call, signature: Signature, member: NativeMember, nominal: SelectedNominalOf,
  parameterAt = (position: number): NativeParameter | undefined => member.parameters[position]):
  readonly CsharpArgument[] | undefined | null {
  let defaults: CsharpArgument[] | undefined;
  if (call.callee.kind !== "direct") return undefined;
  for (const [position, argument] of call.arguments.entries()) {
    if (argument.kind !== "omitted") continue;
    const selected = call.callee.resolution.decision.parameters[position];
    const formal = signature.parameters[position];
    const target = parameterAt(position);
    if (selected?.kind !== "native-default" || selected.parameter !== position || formal?.type !== selected.type || target === undefined) return null;
    const type = target.type.kind === "type-parameter" ? nativeStorageType(index, formal.type, nominal)
      : csharpTypeFromTargetTypeRef(target.type, undefined);
    const expression = type == null ? undefined : nativeDefaultExpression(target, type);
    if (expression === undefined) return null;
    (defaults ??= []).push({ kind: "Argument", expression });
  }
  return defaults;
}
