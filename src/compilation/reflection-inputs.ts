import { resolve } from "node:path";
import { createDotnetReflectionTypeDataProvider } from "../providers/native/reflection/provider.js";
import type { DotnetReflectionTypeDataProvider } from "../providers/native/reflection/provider.js";
import { resolveDotnetProviderToolchain } from "../providers/native/reflection/tool/toolchain.js";
import type { CsharpTargetConfiguration } from "../target-model/configuration/model.js";

export type ReflectionOf = (module: { readonly providerId: string; readonly providerVersion: string }) => DotnetReflectionTypeDataProvider | undefined;

export function selectedReflectionOf(providers: readonly DotnetReflectionTypeDataProvider[]): ReflectionOf {
  const owners = new Map(providers.map(provider => [JSON.stringify([provider.identity.id, provider.identity.version]), provider]));
  return module => owners.get(JSON.stringify([module.providerId, module.providerVersion]));
}

export function openCsharpReflectionInputs(configuration: CsharpTargetConfiguration, projectDirectory: string, cacheRoot: string) {
  const toolchain = resolveDotnetProviderToolchain(projectDirectory, configuration.targetFramework);
  const storage = Object.freeze({
    toolBuildRoot: resolve(cacheRoot, "csharp/dotnet-type-provider-tool"),
    cacheRoot: resolve(cacheRoot, "csharp/dotnet-reflection"),
  });
  const reflection = createDotnetReflectionTypeDataProvider({
    references: configuration.reflectionReferencePaths, targetFramework: configuration.targetFramework, toolchain, storage,
  });
  return { toolchain, storage, reflection };
}
