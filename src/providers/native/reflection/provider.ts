import { performance } from "node:perf_hooks";
import { isAbsolute } from "node:path";
import type {
  ExtensionDiagnostic,
  ProviderDeclarationMaterialization,
} from "@tsonic/tsts";
import type { NativeNominalHoldingOf, NativeResultLocationOf } from "@tsonic/host";
import type {
  TargetBindingFact,
} from "../../../target-model/types/model.js";
import type {
  DotnetModuleModel,
} from "../model/index.js";
import {
  dotnetModuleSpecifierPolicy,
  normalizeDotnetAssemblySourcePackages,
  parseDotnetModuleSpecifier,
} from "../modules/specifier.js";
import type {
  DotnetAssemblySourcePackage,
  DotnetModuleSpecifierPolicy,
} from "../modules/specifier.js";
import type {
  DotnetProviderIdentity,
} from "../model/index.js";
import {
  validateDotnetModuleModelContract,
} from "../model/contract.js";
import {
  augmentDotnetModuleWithNativeArray,
} from "../modules/native-array.js";
import type {
  DotnetProviderDeclarationContext,
  DotnetProviderDiagnostic,
  DotnetProviderModuleResult,
  DotnetProviderOwnership,
  DotnetTypeDataProvider,
} from "../provider.js";
import {
  emptyIncrementalDotnetProviderMaterialization,
  resolveDotnetProviderDeclarationProjection,
} from "../provider.js";
import {
  createDotnetProviderCache,
} from "./cache.js";
import type {
  DotnetProviderCacheRequest,
} from "./cache.js";
import type {
  DotnetReflectionProviderBroker,
} from "./broker.js";
import {
  dotnetModuleSpecifierForMetadataName,
  dotnetModuleSpecifierForTargetId,
} from "../modules/lookup.js";
import { dotnetProviderModuleRequest } from "../modules/request.js";
import {
  dotnetProviderGlobalTelemetry,
} from "./telemetry.js";
import type {
  DotnetProviderTelemetry,
  DotnetProviderTelemetrySnapshot,
} from "./telemetry.js";
import {
  createDotnetProviderToolRunner,
} from "./tool.js";
import {
  countProviderVirtualDeclarations,
} from "./declaration-count.js";
import {
  diagnostic,
  isDotnetProviderDiagnostic,
} from "./diagnostics.js";
import {
  dotnetProviderDiagnosticToExtensionDiagnostic,
} from "../diagnostics.js";
import {
  defaultToolProjectPath,
} from "./paths.js";
import {
  validateModuleSatisfiesRequest,
} from "./module-request-validation.js";
import {
  missingDotnetSameModuleProviderRefExports,
} from "../modules/slices.js";
import {
  createDotnetTargetBindingIndex,
} from "./target-binding-index.js";
import {
  dotnetProviderTargetRelationTemplates,
} from "../relations/target-relations.js";
import type {
  DotnetTargetMemberProjection,
  DotnetTargetFunctionProjection,
  DotnetProviderTargetRelationTemplate,
} from "../relations/target-relations.js";
import {
  createDotnetReflectionCacheRequest,
  moduleMemoryCacheKey,
  pushDotnetReflectionReferenceArgs,
  validateDotnetReflectionTargetFramework,
} from "./cache-request.js";
import {
  dotnetReflectionProviderIdentity,
} from "./provider-identity.js";
import { defaultCsharpTargetFramework } from "../../../target-model/configuration/framework.js";
import type { DotnetProviderToolchain } from "./tool/toolchain.js";
import {
  createDotnetReferenceSnapshot,
} from "./reference-snapshot.js";

export interface DotnetReflectionProviderStorage {
  readonly toolBuildRoot: string;
  readonly cacheRoot: string;
}

export interface DotnetReflectionTypeDataProviderOptions {
  readonly storage: DotnetReflectionProviderStorage;
  readonly providerIdentity?: DotnetProviderIdentity;
  readonly moduleSpecifierPolicy?: DotnetModuleSpecifierPolicy;
  readonly assemblySourcePackages?: readonly DotnetAssemblySourcePackage[];
  readonly toolProjectPath?: string;
  readonly referenceDirectory?: string;
  readonly references?: readonly string[];
  readonly targetFramework?: string;
  readonly disablePersistentCache?: boolean;
  readonly providerBroker?: DotnetReflectionProviderBroker;
  readonly telemetry?: DotnetProviderTelemetry;
  readonly projectDirectory?: string;
  readonly toolchain?: DotnetProviderToolchain;
}

export interface DotnetReflectionTypeDataProvider extends DotnetTypeDataProvider {
  readonly nominalHoldingOf: NativeNominalHoldingOf;
  readonly resultLocationOf: NativeResultLocationOf;
  qualifiedNominalBinding(declaration: Parameters<NativeNominalHoldingOf>[0]): TargetBindingFact | undefined;
  qualifiedMember(declaration: Parameters<NativeResultLocationOf>[0]): readonly DotnetTargetMemberProjection[];
  qualifiedMemberSignatures(moduleSpecifier: string, providerModuleId: string, exportId: string, memberId: string,
    signatureId: string): readonly DotnetTargetMemberProjection[];
  qualifiedFunctionSignatures(moduleSpecifier: string, providerModuleId: string, exportId: string,
    signatureId: string): readonly DotnetTargetFunctionProjection[];
  validateReferences(): ExtensionDiagnostic | undefined;
  findTargetBindingByTargetId(targetId: string): TargetBindingFact | undefined;
  findTargetBindingByMetadataName(metadataName: string): TargetBindingFact | undefined;
  resolveTargetRelations(
    request: DotnetProviderTargetRelationRequest,
  ): readonly DotnetProviderTargetRelationTemplate[] | ExtensionDiagnostic;
  getTelemetrySnapshot(): DotnetProviderTelemetrySnapshot;
}

export interface DotnetProviderTargetRelationRequest {
  readonly moduleSpecifier: string;
  readonly providerModuleId: string;
  readonly artifactFileName: string;
  readonly exportName: string;
  readonly exportId: string;
}

export function createDotnetReflectionTypeDataProvider(
  options: DotnetReflectionTypeDataProviderOptions,
): DotnetReflectionTypeDataProvider {
  const storage = validateProviderStorage(options?.storage);
  const providerIdentity = options.providerIdentity ?? dotnetReflectionProviderIdentity;
  const moduleSpecifierPolicy = options.moduleSpecifierPolicy ?? dotnetModuleSpecifierPolicy;
  const assemblySourcePackages = normalizeDotnetAssemblySourcePackages(options.assemblySourcePackages);
  const reflectionOptions = {
    ...options,
    providerIdentity,
    moduleSpecifierPolicy,
    assemblySourcePackages,
    targetFramework: options.targetFramework ?? defaultCsharpTargetFramework,
  };
  const modules = new Map<string, DotnetModuleModel>();
  const diagnostics = new Map<string, DotnetProviderDiagnostic>();
  const targetRelationProjections = new Map<
    string,
    readonly DotnetProviderTargetRelationTemplate[] | ExtensionDiagnostic
  >();
  const targetBindingIndex = createDotnetTargetBindingIndex();
  const toolProjectPath = options.toolProjectPath ?? defaultToolProjectPath();
  const telemetry = options.telemetry ?? dotnetProviderGlobalTelemetry;
  telemetry.providerInstance();
  const toolRunner = createDotnetProviderToolRunner({
    toolProjectPath,
    toolBuildRoot: storage.toolBuildRoot,
    telemetry,
    targetFramework: reflectionOptions.targetFramework,
    ...(options.projectDirectory === undefined ? {} : { projectDirectory: options.projectDirectory }),
    ...(options.toolchain === undefined ? {} : { toolchain: options.toolchain }),
  });
  const providerBroker = options.providerBroker;
  const persistentCache = options.disablePersistentCache === true
    ? undefined
    : createDotnetProviderCache(storage.cacheRoot, telemetry);
  const referenceSnapshot = createDotnetReferenceSnapshot({
    platformDirectory: toolRunner.identity.platformDirectory,
    referenceDirectory: options.referenceDirectory,
    references: options.references ?? [],
    telemetry,
  });

  function loadModule(specifier: string, context: DotnetProviderDeclarationContext): DotnetProviderModuleResult {
    telemetry.request("module");
    telemetry.moduleRequest(context);
    const frameworkDiagnostic = validateDotnetReflectionTargetFramework(context, reflectionOptions);
    if (frameworkDiagnostic !== undefined) return frameworkDiagnostic;
    const parsed = parseDotnetModuleSpecifier(specifier, moduleSpecifierPolicy);
    if (parsed === undefined) {
      return diagnostic("DOTNET_REFLECTION_SPECIFIER_INVALID", `.NET reflection provider does not own '${specifier}'.`, { specifier });
    }
    const effectiveContext = contextWithParsedExternAlias(context, parsed.externAlias);
    if (isProviderContextDiagnostic(effectiveContext)) {
      return effectiveContext;
    }
    const referenceDiagnostic = validateReferenceSnapshot();
    if (referenceDiagnostic !== undefined) {
      return referenceDiagnostic;
    }
    const cacheRequest = createCacheRequest(specifier, parsed.namespaceName, effectiveContext);
    const memoryKey = moduleMemoryCacheKey(cacheRequest);
    const existing = modules.get(memoryKey);
    if (existing !== undefined) {
      telemetry.memoryCacheHit();
      return completeSameModuleProviderRefClosure(specifier, effectiveContext, existing);
    }
    const brokerModule = providerBroker?.readModule(cacheRequest);
    if (brokerModule !== undefined) {
      const brokerDiagnostic = validateModuleSatisfiesRequest(brokerModule, cacheRequest);
      if (brokerDiagnostic !== undefined) {
        diagnostics.set(memoryKey, brokerDiagnostic);
        providerBroker?.writeDiagnostic(cacheRequest, brokerDiagnostic);
        telemetry.memoryCacheHit();
        return brokerDiagnostic;
      }
      const contractDiagnostic = validateLoadedModuleContract(memoryKey, cacheRequest, brokerModule);
      if (contractDiagnostic !== undefined) {
        telemetry.memoryCacheHit();
        return contractDiagnostic;
      }
      rememberModule(memoryKey, brokerModule, cacheRequest);
      telemetry.memoryCacheHit();
      return completeSameModuleProviderRefClosure(specifier, effectiveContext, brokerModule);
    }
    const existingDiagnostic = diagnostics.get(memoryKey);
    if (existingDiagnostic !== undefined) {
      telemetry.memoryCacheHit();
      return existingDiagnostic;
    }
    const brokerDiagnostic = providerBroker?.readDiagnostic(cacheRequest);
    if (brokerDiagnostic !== undefined) {
      diagnostics.set(memoryKey, brokerDiagnostic);
      telemetry.memoryCacheHit();
      return brokerDiagnostic;
    }
    telemetry.memoryCacheMiss();
    return completeSameModuleProviderRefClosure(specifier, effectiveContext, loadSingleModule(cacheRequest, effectiveContext));
  }

  function completeSameModuleProviderRefClosure(
    specifier: string,
    moduleContext: DotnetProviderDeclarationContext,
    moduleResult: DotnetProviderModuleResult,
  ): DotnetProviderModuleResult {
    if (isDotnetProviderDiagnostic(moduleResult) || moduleContext.broadImport === true || moduleContext.requestedExports === undefined) {
      return moduleResult;
    }
    const currentRequestedExports = moduleContext.requestedExports;
    const missingExports = missingDotnetSameModuleProviderRefExports(moduleResult, currentRequestedExports);
    if (missingExports.length === 0) {
      return moduleResult;
    }
    const requestedExports = sortedUnique([
      ...currentRequestedExports,
      ...missingExports,
    ]);
    if (missingExports.every((exportName) => currentRequestedExports.includes(exportName))) {
      return diagnostic("DOTNET_REFLECTION_PROVIDER_REF_CLOSURE_MISSING", ".NET reflection provider emitted same-module provider references that it could not prove as source exports.", {
        specifier,
        missingExports,
      });
    }
    return loadModule(specifier, { ...moduleContext, requestedExports });
  }

  function loadSingleModule(
    cacheRequest: DotnetProviderCacheRequest,
    context: DotnetProviderDeclarationContext,
  ): DotnetProviderModuleResult {
    const targetFrameworkDiagnostic = validateDotnetReflectionTargetFramework(context, reflectionOptions);
    if (targetFrameworkDiagnostic !== undefined) {
      return targetFrameworkDiagnostic;
    }
    const memoryKey = moduleMemoryCacheKey(cacheRequest);
    const cached = persistentCache?.readModule(cacheRequest);
    if (cached !== undefined) {
      const module = augmentDotnetModuleWithNativeArray(cached, context);
      const cachedDiagnostic = validateModuleSatisfiesRequest(module, cacheRequest);
      const contractDiagnostic = validateDotnetModuleModelContract(module);
      if (
        cachedDiagnostic === undefined &&
        contractDiagnostic === undefined
      ) {
        rememberModule(memoryKey, module, cacheRequest);
        providerBroker?.writeModule(cacheRequest, module);
        telemetry.modelBytes(JSON.stringify(cached).length);
        return module;
      }
      persistentCache?.discardModule(cacheRequest);
    }
    const args = [
      "--namespace",
      cacheRequest.namespaceName,
      "--module-specifier",
      cacheRequest.moduleSpecifier,
    ];
    if (context.broadImport !== true) {
      for (const exportName of context.requestedExports ?? []) {
        args.push("--export", exportName);
      }
      for (const targetId of context.requestedTargetIds ?? []) {
        args.push("--target-id", targetId);
      }
      for (const metadataName of context.requestedMetadataNames ?? []) {
        args.push("--metadata-name", metadataName);
      }
    }
    if (cacheRequest.materialization.kind === "complete") {
      args.push("--complete-all-exports");
    } else {
      for (const request of cacheRequest.materialization.completeExports) {
        if (request.exportId === undefined) {
          args.push("--complete-export", request.exportName);
        } else {
          args.push("--complete-export-id", request.exportId);
        }
      }
    }
    pushDotnetReflectionReferenceArgs(args, context, reflectionOptions, referenceSnapshot);
    const result = toolRunner.run(args);
    const referenceDiagnostic = validateReferenceSnapshot();
    if (referenceDiagnostic !== undefined) {
      return referenceDiagnostic;
    }
    if (result.status !== 0) {
      const error = diagnostic("DOTNET_REFLECTION_PROVIDER_FAILED", ".NET reflection provider tool failed.", {
        specifier: cacheRequest.moduleSpecifier,
        status: result.status,
        stderr: result.stderr,
      });
      diagnostics.set(memoryKey, error);
      providerBroker?.writeDiagnostic(cacheRequest, error);
      return error;
    }
    try {
      const rawModule = JSON.parse(result.stdout) as DotnetModuleModel;
      telemetry.modelBytes(result.stdout.length);
      const module = augmentDotnetModuleWithNativeArray(rawModule, context);
      const moduleDiagnostic = validateModuleSatisfiesRequest(module, cacheRequest);
      if (moduleDiagnostic !== undefined) {
        diagnostics.set(memoryKey, moduleDiagnostic);
        providerBroker?.writeDiagnostic(cacheRequest, moduleDiagnostic);
        return moduleDiagnostic;
      }
      const contractDiagnostic = validateLoadedModuleContract(memoryKey, cacheRequest, module);
      if (contractDiagnostic !== undefined) {
        return contractDiagnostic;
      }
      persistentCache?.writeModule(cacheRequest, rawModule);
      rememberModule(memoryKey, module, cacheRequest);
      providerBroker?.writeModule(cacheRequest, module);
      return module;
    } catch (error) {
      const parseError = diagnostic("DOTNET_REFLECTION_PROVIDER_INVALID_JSON", ".NET reflection provider emitted invalid JSON.", {
        specifier: cacheRequest.moduleSpecifier,
        error: error instanceof Error ? error.message : String(error),
      });
      diagnostics.set(memoryKey, parseError);
      providerBroker?.writeDiagnostic(cacheRequest, parseError);
      return parseError;
    }
  }

  function createCacheRequest(
    specifier: string,
    namespaceName: string,
    context: DotnetProviderDeclarationContext,
  ): DotnetProviderCacheRequest {
    return createDotnetReflectionCacheRequest({
      specifier,
      namespaceName,
      context,
      options: reflectionOptions,
      toolIdentity: toolRunner.identity,
      referenceSnapshot,
    });
  }

  function validateReferenceSnapshot(): DotnetProviderDiagnostic | undefined {
    const mutation = referenceSnapshot.verify();
    if (mutation === undefined) {
      return undefined;
    }
    return diagnostic(
      "DOTNET_REFLECTION_REFERENCES_MUTATED",
      ".NET reference assemblies changed while the compilation was running; provider results would not be trustworthy.",
      {
        path: mutation.path,
        reason: mutation.reason,
      },
    );
  }

  function sortedUnique(values: readonly string[]): readonly string[] {
    return [...new Set(values)].sort();
  }

  function qualifiedNominalBinding(declaration: Parameters<NativeNominalHoldingOf>[0]): TargetBindingFact | undefined {
    if (declaration.providerId !== providerIdentity.id || declaration.providerVersion !== providerIdentity.version
      || dotnetProviderModuleRequest(declaration.moduleSpecifier, moduleSpecifierPolicy)?.moduleSpecifier !== declaration.providerModuleId)
      return undefined;
    return targetBindingIndex.getQualifiedNominal(declaration.providerModuleId, declaration.exportId);
  }

  const typeDataProvider: DotnetReflectionTypeDataProvider = {
    identity: providerIdentity,
    qualifiedNominalBinding,
    qualifiedMember(declaration) {
      if (declaration.memberId === null || declaration.signatureId !== null
        || qualifiedNominalBinding({ ...declaration.module, exportId: declaration.exportId }) === undefined) return [];
      return targetBindingIndex.getTargetMembersForProviderMember(declaration.memberId)
        .filter(candidate => candidate.targetBinding.id === declaration.exportId);
    },
    nominalHoldingOf(declaration) {
      const binding = qualifiedNominalBinding(declaration);
      return binding?.kind === "class" || binding?.kind === "interface" ? "by-reference" : binding?.kind === "struct" ? "in-place" : null;
    },
    resultLocationOf(signature) {
      const { module, exportId, memberId, signatureId } = signature;
      if (signatureId === null || module.providerId !== providerIdentity.id || module.providerVersion !== providerIdentity.version) return null;
      const candidates = memberId === null
        ? typeDataProvider.qualifiedFunctionSignatures(module.moduleSpecifier, module.providerModuleId, exportId, signatureId)
        : typeDataProvider.qualifiedMemberSignatures(module.moduleSpecifier, module.providerModuleId, exportId, memberId, signatureId);
      return candidates.length === 1 ? candidates[0]?.targetMember.csharpReturnPassing ?? null : null;
    },
    qualifiedMemberSignatures(moduleSpecifier, providerModuleId, exportId, memberId, signatureId) {
      if (dotnetProviderModuleRequest(moduleSpecifier, moduleSpecifierPolicy)?.moduleSpecifier !== providerModuleId) return [];
      return targetBindingIndex.getQualifiedMemberSignatures(moduleSpecifier, exportId, memberId, signatureId);
    },
    qualifiedFunctionSignatures(moduleSpecifier, providerModuleId, exportId, signatureId) {
      if (dotnetProviderModuleRequest(moduleSpecifier, moduleSpecifierPolicy)?.moduleSpecifier !== providerModuleId) return [];
      return targetBindingIndex.getTargetFunctionsForProviderSignature(providerModuleId, exportId, signatureId);
    },
    validateReferences(): ExtensionDiagnostic | undefined {
      const result = validateReferenceSnapshot();
      return result === undefined ? undefined : dotnetProviderDiagnosticToExtensionDiagnostic(providerIdentity.id, result);
    },
    ownsModule(specifier: string): DotnetProviderOwnership {
      return parseDotnetModuleSpecifier(specifier, moduleSpecifierPolicy) === undefined ? { kind: "unowned" } : { kind: "owned" };
    },
    getModule(specifier: string, context: DotnetProviderDeclarationContext): DotnetProviderModuleResult {
      return loadModule(specifier, context);
    },
    recordVirtualDeclarationModel(model, inherited, elapsedMs): void {
      targetBindingIndex.rememberInheritedSignatures(model, inherited);
      const startedAt = performance.now();
      const declarationCount = countProviderVirtualDeclarations(model);
      const declarationBytes = JSON.stringify(model).length;
      const instrumentationElapsedMs = performance.now() - startedAt;
      telemetry.virtualDeclarations(
        declarationCount,
        declarationBytes,
        elapsedMs + instrumentationElapsedMs,
      );
    },
    findTargetBindingByTargetId(targetId: string): TargetBindingFact | undefined {
      telemetry.request("targetBindingByTargetId");
      const existing = targetBindingIndex.getByTargetId(targetId);
      if (existing !== undefined) {
        return existing;
      }
      const moduleSpecifier = dotnetModuleSpecifierForTargetId(targetId, moduleSpecifierPolicy);
      if (moduleSpecifier === undefined) {
        return undefined;
      }
      const request = { requestedTargetIds: [targetId] } as const;
      const header = loadModule(moduleSpecifier, {
        ...request,
        materialization: emptyIncrementalDotnetProviderMaterialization,
      });
      if (isDotnetProviderDiagnostic(header)) {
        return undefined;
      }
      const headerBinding = targetBindingIndex.getByTargetId(targetId);
      if (headerBinding !== undefined) {
        return headerBinding;
      }
      const materialization = exactSourceTypeMaterialization(
        header,
        (declaration) => declaration.targetId === targetId,
      );
      if (materialization === undefined) {
        return undefined;
      }
      const loaded = loadModule(moduleSpecifier, { ...request, materialization });
      if (isDotnetProviderDiagnostic(loaded)) {
        return undefined;
      }
      return targetBindingIndex.getByTargetId(targetId);
    },
    findTargetBindingByMetadataName(metadataName: string): TargetBindingFact | undefined {
      telemetry.request("targetBindingByMetadataName");
      const existing = targetBindingIndex.getUniqueByMetadataName(metadataName);
      if (existing !== undefined) {
        return existing;
      }
      const moduleSpecifier = dotnetModuleSpecifierForMetadataName(metadataName, moduleSpecifierPolicy);
      if (moduleSpecifier === undefined) {
        return undefined;
      }
      const request = { requestedMetadataNames: [metadataName] } as const;
      const header = loadModule(moduleSpecifier, {
        ...request,
        materialization: emptyIncrementalDotnetProviderMaterialization,
      });
      if (isDotnetProviderDiagnostic(header)) {
        return undefined;
      }
      const headerBinding = targetBindingIndex.getUniqueByMetadataName(metadataName);
      if (headerBinding !== undefined) {
        return headerBinding;
      }
      const materialization = exactSourceTypeMaterialization(
        header,
        (declaration) => declaration.metadataName === metadataName,
      );
      if (materialization === undefined) {
        return undefined;
      }
      const loaded = loadModule(moduleSpecifier, { ...request, materialization });
      if (isDotnetProviderDiagnostic(loaded)) {
        return undefined;
      }
      return targetBindingIndex.getUniqueByMetadataName(metadataName);
    },
    resolveTargetRelations(
      request: DotnetProviderTargetRelationRequest,
    ): readonly DotnetProviderTargetRelationTemplate[] | ExtensionDiagnostic {
      const projectionKey = targetRelationProjectionKey(request);
      const existing = targetRelationProjections.get(projectionKey);
      if (existing !== undefined) {
        const referenceDiagnostic = validateReferenceSnapshot();
        return referenceDiagnostic === undefined
          ? existing
          : dotnetProviderDiagnosticToExtensionDiagnostic(
              providerIdentity.id,
              referenceDiagnostic,
            );
      }
      const model = resolveDotnetProviderDeclarationProjection(
        {
          provider: typeDataProvider,
          moduleSpecifierPolicy,
          targetFramework: options.targetFramework,
        },
        providerIdentity.id,
        {
          kind: "virtual",
          moduleSpecifier: request.moduleSpecifier,
          virtualFileName: request.artifactFileName,
          providerModuleId: request.providerModuleId,
        },
        { requestedExports: [request.exportName] },
        exactProviderExportMaterialization(request.exportName, request.exportId),
        moduleSpecifierPolicy,
      );
      if ("extensionId" in model) {
        targetRelationProjections.set(projectionKey, model);
        return model;
      }
      const relations = dotnetProviderTargetRelationTemplates(
        model,
        targetBindingIndex,
      );
      targetRelationProjections.set(projectionKey, relations);
      return relations;
    },
    getTelemetrySnapshot(): DotnetProviderTelemetrySnapshot {
      return telemetry.snapshot();
    },
  };
  return typeDataProvider;

  function rememberModule(
    memoryKey: string,
    module: DotnetModuleModel,
    request: DotnetProviderCacheRequest,
  ): void {
    modules.set(memoryKey, module);
    targetBindingIndex.rememberModule(module, request);
  }

  function validateLoadedModuleContract(
    memoryKey: string,
    cacheRequest: DotnetProviderCacheRequest,
    module: DotnetModuleModel,
  ): DotnetProviderDiagnostic | undefined {
    const contractDiagnostic = validateDotnetModuleModelContract(module);
    if (contractDiagnostic === undefined) {
      return undefined;
    }
    diagnostics.set(memoryKey, contractDiagnostic);
    providerBroker?.writeDiagnostic(cacheRequest, contractDiagnostic);
    return contractDiagnostic;
  }

  function contextWithParsedExternAlias(
    context: DotnetProviderDeclarationContext,
    externAlias: NonNullable<ReturnType<typeof parseDotnetModuleSpecifier>>["externAlias"],
  ): DotnetProviderDeclarationContext | DotnetProviderDiagnostic {
    if (externAlias === undefined) {
      return context;
    }
    if (context.assemblyName !== undefined && context.assemblyName !== externAlias.assemblyName) {
      return diagnostic("DOTNET_REFLECTION_ALIAS_CONTEXT_CONFLICT", ".NET reflection provider alias module context conflicts with the alias module specifier.", {
        moduleAssemblyName: externAlias.assemblyName,
        contextAssemblyName: context.assemblyName,
      });
    }
    if (context.externAlias !== undefined && context.externAlias !== externAlias.alias) {
      return diagnostic("DOTNET_REFLECTION_ALIAS_CONTEXT_CONFLICT", ".NET reflection provider alias module context conflicts with the alias module specifier.", {
        moduleAlias: externAlias.alias,
        contextAlias: context.externAlias,
      });
    }
    return {
      ...context,
      assemblyName: externAlias.assemblyName,
      externAlias: externAlias.alias,
    };
  }

  function isProviderContextDiagnostic(
    value: DotnetProviderDeclarationContext | DotnetProviderDiagnostic,
  ): value is DotnetProviderDiagnostic {
    return "code" in value && "message" in value;
  }
}

function validateProviderStorage(
  storage: DotnetReflectionProviderStorage | undefined,
): DotnetReflectionProviderStorage {
  if (storage === undefined) {
    throw new Error(
      ".NET reflection provider requires explicit caller-owned storage.",
    );
  }
  return Object.freeze({
    toolBuildRoot: requireAbsoluteStoragePath(
      "storage.toolBuildRoot",
      storage.toolBuildRoot,
    ),
    cacheRoot: requireAbsoluteStoragePath(
      "storage.cacheRoot",
      storage.cacheRoot,
    ),
  });
}

function requireAbsoluteStoragePath(name: string, value: string): string {
  if (typeof value !== "string" || !isAbsolute(value)) {
    throw new Error(
      `.NET reflection provider ${name} must be an absolute path.`,
    );
  }
  return value;
}

function targetRelationProjectionKey(
  request: DotnetProviderTargetRelationRequest,
): string {
  return JSON.stringify([
    request.moduleSpecifier,
    request.providerModuleId,
    request.exportName,
    request.exportId,
  ]);
}

function exactSourceTypeMaterialization(
  module: DotnetModuleModel,
  matches: (declaration: Extract<DotnetModuleModel["exports"][number], { readonly kind: "type" }>) => boolean,
): ProviderDeclarationMaterialization | undefined {
  const declarations = module.exports.filter((declaration): declaration is Extract<
    DotnetModuleModel["exports"][number],
    { readonly kind: "type" }
  > => declaration.kind === "type" && matches(declaration));
  return declarations.length === 1
    ? exactProviderExportMaterialization(
        declarations[0]!.sourceTypeFamily?.exportName ?? declarations[0]!.sourceName,
        declarations[0]!.targetId,
      )
    : undefined;
}

function exactProviderExportMaterialization(
  exportName: string,
  exportId: string,
): ProviderDeclarationMaterialization {
  return Object.freeze({
    kind: "incremental",
    completeExports: Object.freeze([Object.freeze({ exportName, exportId })]),
  });
}
