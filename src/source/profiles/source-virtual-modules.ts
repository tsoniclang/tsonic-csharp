import { TstsSourceProviderContractVersion } from "@tsonic/tsts";
import type {
  ExtensionDiagnostic,
  ProviderDeclarationModel,
  ProviderImportDeclaration,
  SourceDeclarationProvider,
} from "@tsonic/tsts";
import {
  csharpLangModule,
  csharpProviderVersion,
  csharpSourceVirtualModulesProviderId,
} from "../../target-model/identities/source.js";
import { csharpSourceSemanticsModules } from "./source-modules.js";
import {
  attributeBuilderModule, attributeBuilderName, attributeMemberBuilderName, csharpAliasDeclaration,
  csharpPointerDeclaration, csharpSafetyDeclarations,
} from "./language-declarations.js";
import { csharpRankedArrayDescriptors } from "./ranked-arrays.js";

const virtualFileName = (specifier: string): string => `tsts-provider://csharp-source/${encodeURIComponent(specifier)}.d.ts`;
const declarationEvidence = Object.freeze({ message: "C# target supplies source alias semantics as a complete virtual module." });

function declarationError(extensionCode: string, numericCode: number, message: string): ExtensionDiagnostic {
  return { extensionId: csharpSourceVirtualModulesProviderId, extensionCode, numericCode, message, category: "error" };
}

export function createCsharpSourceVirtualModulesProvider(): SourceDeclarationProvider {
  const modules = new Map(csharpSourceSemanticsModules().map(module => [module.moduleSpecifier, module]));
  return {
    identity: { id: csharpSourceVirtualModulesProviderId, version: csharpProviderVersion,
      extensionContractVersion: TstsSourceProviderContractVersion, displayName: "Tsonic C# source alias modules" },
    declarationMaterialization: "complete",
    ownsModule(specifier) {
      return modules.has(specifier) ? { kind: "owned" } : { kind: "unowned" };
    },
    resolveModule(specifier) {
      const module = modules.get(specifier);
      if (module === undefined) return declarationError("CSHARP_SOURCE_MODULE_UNOWNED", 9100001,
        `Source-semantics provider '${csharpSourceVirtualModulesProviderId}' does not own '${specifier}'.`);
      return { kind: "virtual", moduleSpecifier: specifier, providerModuleId: specifier, virtualFileName: virtualFileName(specifier),
        ...(module.packageName === undefined ? {} : { packageName: module.packageName }),
        ...(module.packageVersion === undefined ? {} : { packageVersion: module.packageVersion }), evidence: [declarationEvidence] };
    },
    getDeclarationModel(resolution) {
      const { moduleSpecifier, providerModuleId } = resolution;
      const module = modules.get(moduleSpecifier);
      if (module === undefined || providerModuleId !== moduleSpecifier || resolution.virtualFileName !== virtualFileName(moduleSpecifier))
        return declarationError("CSHARP_SOURCE_MODULE_DECLARATION_MISSING", 9100002,
          `Source-semantics provider '${csharpSourceVirtualModulesProviderId}' has no declaration model for '${moduleSpecifier}'.`);
      return { moduleSpecifier, providerModuleId, ...(moduleSpecifier === csharpLangModule ? { imports: csharpLangProviderImports() } : {}),
        exports: csharpProviderExportsForModule(module), evidence: [declarationEvidence] };
    },
  };
}

export function csharpProviderExportsForModule(
  module: ReturnType<typeof csharpSourceSemanticsModules>[number],
): ProviderDeclarationModel["exports"] {
  const semantics = module.exports.map(csharpAliasDeclaration);
  return module.moduleSpecifier !== csharpLangModule
    ? semantics
    : [
        ...semantics,
        csharpPointerDeclaration(),
        ...csharpRankedArrayProviderDeclarations(),
        ...csharpSafetyDeclarations(),
      ];
}

function csharpRankedArrayProviderDeclarations(): ProviderDeclarationModel["exports"] {
  return csharpRankedArrayDescriptors.map((descriptor) => {
    const typeParameter = { kind: "type-parameter" as const, name: "T" };
    const int32Type = { kind: "source-primitive" as const, name: "int32" as const };
    const indexParameters = descriptor.indexParameterNames.map((name) => ({
      name,
      type: int32Type,
    }));
    return {
      id: descriptor.exportName,
      name: descriptor.exportName,
      kind: "interface" as const,
      typeParameters: [{ name: "T" }],
      members: [
        {
          id: descriptor.markerMemberId,
          name: "__tsonicRankedArray",
          kind: "property" as const,
          readonly: true,
          type: {
            kind: "function" as const,
            id: descriptor.markerMemberId,
            parameters: [{ name: "value", type: typeParameter }],
            returnType: { kind: "literal" as const, value: descriptor.rank },
          },
        },
        {
          id: descriptor.getMemberId,
          name: "get",
          kind: "method" as const,
          signatures: [{
            id: descriptor.getSignatureId,
            parameters: indexParameters,
            returnType: typeParameter,
          }],
        },
        {
          id: descriptor.setMemberId,
          name: "set",
          kind: "method" as const,
          signatures: [{
            id: descriptor.setSignatureId,
            parameters: [
              ...indexParameters,
              { name: "value", type: typeParameter },
            ],
            returnType: { kind: "void" as const },
          }],
        },
      ],
    };
  });
}

function csharpLangProviderImports(): readonly ProviderImportDeclaration[] {
  return [{
    moduleSpecifier: attributeBuilderModule,
    typeOnly: true,
    namedImports: [
      {
        exportedName: attributeBuilderName,
        kind: "type",
      },
      {
        exportedName: attributeMemberBuilderName,
        kind: "type",
      },
    ],
  }];
}
