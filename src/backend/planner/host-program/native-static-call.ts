import type { HostProgram } from "@tsonic/host";
import type { ExtensionDiagnostic } from "@tsonic/tsts";
import type { DotnetReflectionTypeDataProvider } from "../../../providers/native/reflection/provider.js";
import { tryCsharpIdentifier } from "../../../target-model/names/identifiers.js";
import type { TargetTypeRef } from "../../../target-model/types/model.js";
import type { CsharpExpression } from "../../target-ast/roslyn/index.js";
import { csharpQualifiedStaticOwner, csharpTypeFromTargetTypeRef } from "../types/target-type-rendering.js";
import { scalarType } from "./scalar-body.js";

type Index = HostProgram["index"];
type Body = Extract<HostProgram["modules"][number]["bodies"][number], { readonly kind: "selected" }>["mir"];
type Call = Extract<Body["blocks"][number]["terminator"], { readonly kind: "call" }>;
type Decision = Extract<Call["callee"], { readonly kind: "direct" }>["resolution"]["decision"];
type Candidate = Extract<Index["signatures"][number], { readonly kind: "api-signature" }>;
type Type = Body["result"];
type NativeCallees = {
  readonly callee: (body: Body, call: Call, decision: Decision) => CsharpExpression | null;
  readonly referenceFailure: () => ExtensionDiagnostic | undefined;
};

function emptyBindings(bindings: Decision["bindings"]): boolean {
  return bindings.classBindings.length === 0 && bindings.methodBindings.length === 0
    && bindings.capturedBindings.length === 0 && bindings.selfBindings.length === 0;
}

function sameScalar(index: Index, source: Type, native: TargetTypeRef): boolean {
  const emitted = scalarType(index.types, source);
  const required = csharpTypeFromTargetTypeRef(native, undefined);
  return emitted?.kind === "PredefinedType" && required?.kind === "PredefinedType" && emitted.name === required.name;
}

export function selectedNativeStaticCalls(index: Index, reflection: DotnetReflectionTypeDataProvider): NativeCallees {
  const byDeclaration = new Map<Candidate["definition"], Map<Candidate["signature"], Candidate>>();
  for (const record of index.signatures) {
    if (record.kind !== "api-signature" || record.provider === null
      || (record.bindings.kind === "instantiated" && !emptyBindings(record.bindings.bindings))) continue;
    const signatures = byDeclaration.get(record.definition);
    if (signatures === undefined) byDeclaration.set(record.definition, new Map([[record.signature, record]]));
    else signatures.set(record.signature, record);
  }
  let checked = false;
  let failure: ExtensionDiagnostic | undefined;
  return {
    referenceFailure: () => failure,
    callee(body, call, decision) {
      const record = byDeclaration.get(decision.api.declaration)?.get(decision.api.signature);
      if (record?.provider == null) return null;
      const selected = selectedNativeStaticCallee(index, body, call, decision, record.provider, reflection);
      if (selected !== null && !checked) {
        failure = reflection.validateReferences();
        checked = true;
      }
      return failure === undefined ? selected : null;
    },
  };
}

function selectedNativeStaticCallee(index: Index, body: Body, call: Call, decision: Decision,
  identity: NonNullable<Candidate["provider"]>, reflection: DotnetReflectionTypeDataProvider): CsharpExpression | null {
  const { api } = decision;
  if (api.role !== "api-signature" || api.body !== null || !emptyBindings(decision.bindings)
    || !emptyBindings(decision.implementationBindings)) return null;
  const { module, exportId, memberId, signatureId } = identity;
  if (module.providerId !== reflection.identity.id || module.providerVersion !== reflection.identity.version
    || memberId === null || signatureId === null) return null;
  const projection = reflection.selectedMemberSignature(module.moduleSpecifier, module.providerModuleId, exportId, memberId, signatureId);
  if (projection === null || projection.sourceReceiverParameterIndex !== undefined) return null;
  const { targetMember } = projection;
  if (targetMember.kind !== "method" || targetMember.static !== true || targetMember.declaringType === undefined
    || targetMember.returnType === undefined || targetMember.csharpReturnPassing !== undefined
    || targetMember.csharpInvocation !== undefined || targetMember.receiverPassing !== undefined
    || (targetMember.typeParameters?.length ?? 0) !== 0
    || (targetMember.csharpArtifactRequirements?.length ?? 0) !== 0
    || targetMember.csharpBinaryExecutionDriver !== undefined) return null;
  const signature = index.types.signatures[api.signature];
  if (signature === undefined || !sameScalar(index, signature.result, targetMember.returnType)
    || targetMember.parameters.length !== signature.parameters.length
    || call.arguments.length !== signature.parameters.length) return null;
  for (const [position, target] of targetMember.parameters.entries()) {
    const formal = signature.parameters[position];
    const argument = call.arguments[position];
    if (formal === undefined || argument?.kind !== "value" || argument.passing !== "by-value"
      || target.passingMode !== "by-value" || target.paramsArray === true || !sameScalar(index, formal.type, target.type)) return null;
    const actual = argument.operand.kind === "place" ? body.places[argument.operand.place]?.storage
      : body.constants[argument.operand.constant]?.type;
    if (actual !== formal.type) return null;
  }
  const receiver = csharpQualifiedStaticOwner(targetMember.declaringType);
  const name = tryCsharpIdentifier(targetMember.targetName);
  return receiver === undefined || name === undefined ? null : { kind: "SimpleMemberAccessExpression", receiver, name };
}
