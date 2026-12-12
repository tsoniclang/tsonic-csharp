import type {
  CsharpTargetBindingFact,
  TargetBindingFact,
} from "../../../target-model/types/model.js";
import type {
  DotnetModuleModel,
} from "../model/index.js";
import type { ProviderDeclarationModel } from "@tsonic/tsts";
import type { DotnetInheritedSignature } from "../declarations/context.js";
import {
  dotnetExportToTargetBinding,
} from "../model/index.js";
import type {
  DotnetTargetBindingFact,
} from "../projection/index.js";
import {
  dotnetTypeTargetMemberProjections,
  providerSignatureProjectionKey,
} from "../relations/target-relations.js";
import {
  dotnetFunctionToTargetMemberRecords,
} from "../projection/members.js";
import type {
  DotnetTargetMemberProjection,
  DotnetTargetFunctionProjection,
  DotnetTargetRelationLookup,
} from "../relations/target-relations.js";
import type {
  DotnetProviderCacheRequest,
} from "./cache.js";

export interface DotnetTargetBindingIndex extends DotnetTargetRelationLookup {
  readonly rememberModule: (module: DotnetModuleModel, request: DotnetProviderCacheRequest) => void;
  readonly rememberInheritedSignatures: (model: ProviderDeclarationModel, inherited: readonly DotnetInheritedSignature[]) => void;
  readonly getQualifiedNominal: (moduleSpecifier: string, exportId: string) => TargetBindingFact | undefined;
  readonly getByTargetId: (targetId: string) => TargetBindingFact | undefined;
  readonly getUniqueByMetadataName: (metadataName: string) => TargetBindingFact | undefined;
  readonly getQualifiedMemberSignatures: (moduleSpecifier: string, exportId: string, memberId: string,
    signatureId: string) => readonly DotnetTargetMemberProjection[];
}

export function createDotnetTargetBindingIndex(): DotnetTargetBindingIndex {
  const targetBindingsByTargetId = new Map<string, TargetBindingFact>();
  const sourceNominalsByModule = new Map<string, Set<string>>();
  const completeTargetIds = new Set<string>();
  const targetBindingsByMetadataName = new Map<string, TargetBindingFact | "ambiguous">();
  const memberProjectionsByProviderId = new Map<string, DotnetTargetMemberProjection[]>();
  const signatureProjectionsByProviderId = new Map<string, DotnetTargetMemberProjection[]>();
  const sourceSignaturesByModule = new Map<string, Map<string, DotnetTargetMemberProjection[]>>();
  const canonicalSignatureProjectionsByProviderId = new Map<
    string,
    DotnetTargetMemberProjection[]
  >();
  const functionProjectionsBySource = new Map<string, DotnetTargetFunctionProjection[]>();

  function rememberModule(module: DotnetModuleModel, request: DotnetProviderCacheRequest): void {
    const targetOnlyDeclarations = new Set(module.targetOnlyTypes ?? []);
    const sourceSignatures = sourceSignaturesByModule.get(request.moduleSpecifier) ?? new Map<string, DotnetTargetMemberProjection[]>();
    for (const declaration of [...module.exports, ...targetOnlyDeclarations]) {
      if (declaration.kind !== "type") {
        continue;
      }
      const binding = dotnetExportToTargetBinding(declaration);
      if (binding === undefined) {
        continue;
      }
      const mergedTargetBinding = rememberTargetBindingByTargetId(binding);
      if (!targetOnlyDeclarations.has(declaration) && (binding.kind === "class" || binding.kind === "struct" || binding.kind === "interface")) {
        let exported = sourceNominalsByModule.get(request.moduleSpecifier);
        if (exported === undefined) {
          exported = new Set();
          sourceNominalsByModule.set(request.moduleSpecifier, exported);
        }
        exported.add(declaration.targetId);
      }
      if (targetOnlyDeclarations.has(declaration) || sourceDeclarationIsComplete(declaration, request)) {
        completeTargetIds.add(binding.id);
      }
      const existing = targetBindingsByMetadataName.get(declaration.metadataName);
      targetBindingsByMetadataName.set(
        declaration.metadataName,
        existing === undefined || (existing !== "ambiguous" && existing.id === binding.id)
          ? mergeTargetBindingFacts(existing, mergedTargetBinding)
          : "ambiguous",
      );
      const projections = dotnetTypeTargetMemberProjections(declaration);
      for (const [memberId, candidates] of projections.memberProjections) {
        for (const candidate of candidates) {
          rememberProjection(memberProjectionsByProviderId, memberId, candidate);
        }
      }
      for (const [signatureId, candidates] of projections.signatureProjections) {
        for (const candidate of candidates) {
          rememberProjection(signatureProjectionsByProviderId, signatureId, candidate);
          if (!targetOnlyDeclarations.has(declaration))
            rememberProjection(sourceSignatures, providerSignatureProjectionKey(candidate.targetBinding.id, signatureId), candidate);
        }
      }
      for (
        const [signatureId, candidates] of
          projections.canonicalSignatureProjections
      ) {
        for (const candidate of candidates) {
          rememberProjection(
            canonicalSignatureProjectionsByProviderId,
            signatureId,
            candidate,
          );
        }
      }
    }
    if (sourceSignatures.size > 0) sourceSignaturesByModule.set(request.moduleSpecifier, sourceSignatures);
    for (const declaration of module.exports) {
      if (declaration.kind !== "function") {
        continue;
      }
      const targetBinding = targetBindingsByTargetId.get(
        declaration.targetBindingId,
      ) as CsharpTargetBindingFact | undefined;
      if (targetBinding === undefined) {
        continue;
      }
      const signaturesBySourceId = new Map(
        declaration.signatures.map((signature) => [signature.sourceId, signature]),
      );
      for (const record of dotnetFunctionToTargetMemberRecords(declaration)) {
        if (record.kind !== "signature") {
          continue;
        }
        const signature = signaturesBySourceId.get(record.sourceSignatureId);
        const roles = signature?.sourceTypeParameterRoles;
        const sourceTypeParameterCount =
          (signature?.sourceTypeParameters ?? signature?.typeParameters)?.length ?? 0;
        if (signature === undefined || roles === undefined) {
          continue;
        }
        rememberProjection(
          functionProjectionsBySource,
          functionSignatureKey(request.moduleSpecifier, declaration.targetId, signature.sourceId),
          {
            targetBinding,
            targetMember: record.targetMember,
            bindingTypeParameters: typeParameterRelations(roles.binding),
            methodTypeParameters: typeParameterRelations(roles.method),
            invocationTypeParameters: typeParameterRelations(roles.invocation),
            selectedTypeParameterCount: sourceTypeParameterCount,
          },
        );
      }
    }
  }

  function rememberTargetBindingByTargetId(binding: TargetBindingFact): TargetBindingFact {
    const merged = mergeTargetBindingFacts(targetBindingsByTargetId.get(binding.id), binding);
    targetBindingsByTargetId.set(binding.id, merged);
    return merged;
  }

  function rememberInheritedSignatures(model: ProviderDeclarationModel, inherited: readonly DotnetInheritedSignature[]): void {
    if (inherited.length === 0) return;
    const qualified = sourceSignaturesByModule.get(model.providerModuleId) ?? new Map<string, DotnetTargetMemberProjection[]>();
    const exposed = new Map(model.exports.map(declaration => [declaration.id, declaration]));
    for (const row of inherited) {
      const member = exposed.get(row.exportId)?.members?.find(member => member.id === row.memberId);
      if (member?.kind !== "method" || member.static === true || member.signatures?.some(signature => signature.id === row.signatureId) !== true) continue;
      const declaring = signatureProjectionsByProviderId.get(providerSignatureProjectionKey(row.declaringMemberId, row.signatureId));
      const exact = declaring?.filter(candidate => candidate.targetBinding.id === row.declaringExportId
        && candidate.targetMember.static !== true && candidate.sourceReceiverParameterIndex === undefined);
      const projection = exact?.[0];
      if (exact?.length !== 1 || projection === undefined) continue;
      const key = providerSignatureProjectionKey(row.exportId, providerSignatureProjectionKey(row.memberId, row.signatureId));
      rememberProjection(qualified, key, { ...projection, inheritedReceiver: row.exportId });
    }
    if (qualified.size > 0) sourceSignaturesByModule.set(model.providerModuleId, qualified);
  }

  return {
    rememberModule,
    rememberInheritedSignatures,
    getQualifiedNominal(moduleSpecifier, exportId) {
      return sourceNominalsByModule.get(moduleSpecifier)?.has(exportId) === true ? targetBindingsByTargetId.get(exportId) : undefined;
    },
    getByTargetId(targetId: string): TargetBindingFact | undefined {
      return completeTargetIds.has(targetId)
        ? targetBindingsByTargetId.get(targetId)
        : undefined;
    },
    getTargetBinding(exportId: string): CsharpTargetBindingFact | undefined {
      return targetBindingsByTargetId.get(exportId) as CsharpTargetBindingFact | undefined;
    },
    getUniqueByMetadataName(metadataName: string): TargetBindingFact | undefined {
      const existing = targetBindingsByMetadataName.get(metadataName);
      return existing === "ambiguous" || existing === undefined || !completeTargetIds.has(existing.id)
        ? undefined
        : existing;
    },
    getTargetMembersForProviderMember(memberId: string): readonly DotnetTargetMemberProjection[] {
      return memberProjectionsByProviderId.get(memberId) ?? [];
    },
    getQualifiedMemberSignatures(moduleSpecifier, exportId, memberId, signatureId) {
      const memberSignature = providerSignatureProjectionKey(memberId, signatureId);
      return sourceSignaturesByModule.get(moduleSpecifier)?.get(providerSignatureProjectionKey(exportId, memberSignature)) ?? [];
    },
    getTargetMembersForProviderSignature(
      memberId: string,
      signatureId: string,
    ): readonly DotnetTargetMemberProjection[] {
      const direct = signatureProjectionsByProviderId.get(
        providerSignatureProjectionKey(memberId, signatureId),
      );
      return direct !== undefined && direct.length > 0
        ? direct
        : canonicalSignatureProjectionsByProviderId.get(signatureId) ?? [];
    },
    getTargetFunctionsForProviderSignature(
      providerModuleId: string,
      exportId: string,
      signatureId: string,
    ): readonly DotnetTargetFunctionProjection[] {
      return functionProjectionsBySource.get(functionSignatureKey(providerModuleId, exportId, signatureId)) ?? [];
    },
  };
}

function functionSignatureKey(providerModuleId: string, exportId: string, signatureId: string): string {
  return JSON.stringify([providerModuleId, exportId, signatureId]);
}

function typeParameterRelations(
  sourceIndexes: readonly number[],
): readonly { readonly sourceTypeParameterIndex: number; readonly targetTypeParameterIndex: number }[] {
  return Object.freeze(sourceIndexes.map((sourceTypeParameterIndex, targetTypeParameterIndex) => ({
    sourceTypeParameterIndex,
    targetTypeParameterIndex,
  })));
}

function sourceDeclarationIsComplete(
  declaration: Extract<DotnetModuleModel["exports"][number], { readonly kind: "type" }>,
  request: DotnetProviderCacheRequest,
): boolean {
  if (request.materialization.kind === "complete") {
    return true;
  }
  return request.materialization.completeExports.some((materialized) =>
    materialized.exportId === undefined
      ? declaration.sourceName === materialized.exportName ||
        declaration.sourceTypeFamily?.exportName === materialized.exportName
      : declaration.targetId === materialized.exportId
  );
}

function rememberProjection<TProjection extends DotnetTargetMemberProjection>(
  index: Map<string, TProjection[]>,
  key: string,
  projection: TProjection,
): void {
  const existing = index.get(key) ?? [];
  if (!existing.some((candidate) =>
    candidate.targetBinding.id === projection.targetBinding.id &&
    candidate.targetMember.id === projection.targetMember.id)) {
    existing.push(projection);
    index.set(key, existing);
  }
}

function mergeTargetBindingFacts(
  existing: TargetBindingFact | undefined,
  candidate: TargetBindingFact,
): TargetBindingFact {
  if (existing === undefined) {
    return candidate;
  }
  const existingDotnet = existing as DotnetTargetBindingFact;
  const candidateDotnet = candidate as DotnetTargetBindingFact;
  const members = mergeByKey(existingDotnet.members, candidateDotnet.members, (member) => member.id);
  const attributes = mergeByKey(existingDotnet.attributes, candidateDotnet.attributes, (attribute) => attribute.id);
  const unsupportedAttributes = mergeByKey(
    existingDotnet.unsupportedAttributes,
    candidateDotnet.unsupportedAttributes,
    (attribute) => attribute.id,
  );
  const typeParameters = mergeByKey(existingDotnet.typeParameters, candidateDotnet.typeParameters, (parameter) => parameter.name);
  const implementedContracts = mergeByStableShape(existingDotnet.implementedContracts, candidateDotnet.implementedContracts);
  const unsupportedImplementedContracts = mergeByKey(
    existingDotnet.unsupportedImplementedContracts,
    candidateDotnet.unsupportedImplementedContracts,
    (constraint) => constraint.targetId,
  );
  const unsupportedMembers = mergeByKey(
    existingDotnet.unsupportedMembers,
    candidateDotnet.unsupportedMembers,
    (member) => member.targetId,
  );
  const conversionOperators = mergeByKey(
    existingDotnet.conversionOperators,
    candidateDotnet.conversionOperators,
    (operator) => operator.id,
  );
  return {
    ...existingDotnet,
    ...candidateDotnet,
    ...(members !== undefined ? { members } : {}),
    ...(attributes !== undefined ? { attributes } : {}),
    ...(unsupportedAttributes !== undefined ? { unsupportedAttributes } : {}),
    ...(typeParameters !== undefined ? { typeParameters } : {}),
    ...(implementedContracts !== undefined ? { implementedContracts } : {}),
    ...(unsupportedImplementedContracts !== undefined ? { unsupportedImplementedContracts } : {}),
    ...(unsupportedMembers !== undefined ? { unsupportedMembers } : {}),
    ...(conversionOperators !== undefined ? { conversionOperators } : {}),
    ...(candidateDotnet.csharpType === undefined && existingDotnet.csharpType !== undefined ? { csharpType: existingDotnet.csharpType } : {}),
    ...(candidateDotnet.csharpBaseType === undefined && existingDotnet.csharpBaseType !== undefined ? { csharpBaseType: existingDotnet.csharpBaseType } : {}),
    ...(candidateDotnet.csharpRender === undefined && existingDotnet.csharpRender !== undefined ? { csharpRender: existingDotnet.csharpRender } : {}),
  };
}

function mergeByKey<T extends object>(
  existing: readonly T[] | undefined,
  candidate: readonly T[] | undefined,
  keyOf: (value: T) => string,
): readonly T[] | undefined {
  if ((existing === undefined || existing.length === 0) && (candidate === undefined || candidate.length === 0)) {
    return undefined;
  }
  const merged = new Map<string, T>();
  for (const value of existing ?? []) {
    merged.set(keyOf(value), value);
  }
  for (const value of candidate ?? []) {
    const previous = merged.get(keyOf(value));
    merged.set(keyOf(value), previous === undefined ? value : { ...previous, ...value });
  }
  return [...merged.values()];
}

function mergeByStableShape<T extends object>(
  existing: readonly T[] | undefined,
  candidate: readonly T[] | undefined,
): readonly T[] | undefined {
  if ((existing === undefined || existing.length === 0) && (candidate === undefined || candidate.length === 0)) {
    return undefined;
  }
  const merged = new Map<string, T>();
  for (const value of existing ?? []) {
    merged.set(JSON.stringify(value), value);
  }
  for (const value of candidate ?? []) {
    merged.set(JSON.stringify(value), value);
  }
  return [...merged.values()];
}
