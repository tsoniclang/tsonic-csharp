import type { HostProgram } from "@tsonic/host";
import type { SourceDeclarationProvider } from "@tsonic/tsts";
import type { CsharpProviderPolicyContribution } from "../model/provider-policy-contribution.js";
import {
  assertCsharpProviderPolicyIsNonContradictory,
  createCsharpProviderRejectionCatalog,
  createCsharpProviderRelationCatalog,
  providerMemberKey,
} from "./relation-model.js";
import type { CsharpProviderSignatureSourceIdentity, CsharpProviderSourceIdentityBase, CsharpProviderTargetRejectionDiagnostic, CsharpProviderTargetRelation } from "./relation-model.js";

type SignatureRecord = Extract<HostProgram["index"]["signatures"][number], { readonly kind: "api-signature" }>;
type ExportIdentity = NonNullable<SignatureRecord["provider"]>;
type SignatureRelation = Extract<CsharpProviderTargetRelation, { readonly kind: "signature" }>;

type SelectedSignaturePolicy =
  | { readonly kind: "rejected"; readonly diagnostic: CsharpProviderTargetRejectionDiagnostic }
  | { readonly kind: "related"; readonly relations: readonly SignatureRelation[] };

export type SelectedSignaturePolicyOf = (identity: ExportIdentity) => SelectedSignaturePolicy | undefined;

const moduleKey = (module: { readonly moduleSpecifier: string; readonly providerModuleId: string }): string =>
  JSON.stringify([module.moduleSpecifier, module.providerModuleId]);
const signatureKey = (exportId: string, memberId: string | null, signatureId: string): string =>
  JSON.stringify([exportId, memberId, signatureId]);

export function bindDirectSignaturePolicy(provider: SourceDeclarationProvider, policies: readonly CsharpProviderPolicyContribution[]):
  { readonly provider: SourceDeclarationProvider; readonly signatureOf: SelectedSignaturePolicyOf } {
  const identity = provider.identity;
  const relevant = policies.filter(row => row.providerId === identity.id && row.providerVersion === identity.version);
  const relations = createCsharpProviderRelationCatalog(relevant.map(row => row.relations));
  const rejections = createCsharpProviderRejectionCatalog(relevant.map(row => row.rejections));
  assertCsharpProviderPolicyIsNonContradictory(relations, rejections);
  const issued = new Map<string, ReadonlyMap<string, SelectedSignaturePolicy>>();
  return {
    provider: {
      identity, declarationMaterialization: provider.declarationMaterialization,
      ownsModule: (specifier, context) => provider.ownsModule(specifier, context),
      resolveModule: (specifier, context) => provider.resolveModule(specifier, context),
      getDeclarationModel(resolution, request) {
        const model = provider.getDeclarationModel(resolution, request);
        if ("extensionId" in model) {
          issued.delete(moduleKey(resolution));
          return model;
        }
        const selected = new Map<string, SelectedSignaturePolicy>();
        const retain = (source: CsharpProviderSignatureSourceIdentity): void => {
          const key = signatureKey(source.exportId, source.memberId ?? null, source.signatureId);
          const diagnostic = rejections.resolve(source);
          if (diagnostic !== undefined) {
            selected.set(key, { kind: "rejected", diagnostic });
            return;
          }
          const candidates = relations.resolveSignature(source).filter(row => row.kind === "signature");
          if (candidates.length !== 0) selected.set(key, { kind: "related", relations: candidates });
        };
        for (const declaration of model.exports) {
          if (declaration.kind !== "function" && declaration.kind !== "class") continue;
          const exportName = declaration.exportKind === "default" ? "default" : declaration.exportName ?? declaration.name;
          const owner: CsharpProviderSourceIdentityBase = { providerId: identity.id, providerVersion: identity.version,
            providerModuleId: model.providerModuleId, moduleSpecifier: model.moduleSpecifier, exportName, exportId: declaration.id };
          if (declaration.kind === "function") {
            for (const signature of declaration.signatures ?? []) retain({ ...owner, kind: "signature", signatureId: signature.id });
          } else {
            for (const member of declaration.members ?? []) {
              if (member.kind !== "method" || member.static !== true) continue;
              const memberKey = providerMemberKey(member.name);
              for (const signature of member.signatures ?? []) retain({ ...owner, kind: "signature",
                memberId: member.id, memberStatic: true, memberKey, signatureId: signature.id });
            }
          }
        }
        const key = moduleKey(model);
        if (selected.size === 0) issued.delete(key);
        else issued.set(key, selected);
        return model;
      },
    },
    signatureOf: selection => selection.module.providerId === identity.id && selection.module.providerVersion === identity.version
        && selection.signatureId !== null
      ? issued.get(moduleKey(selection.module))?.get(signatureKey(selection.exportId, selection.memberId, selection.signatureId)) : undefined,
  };
}
