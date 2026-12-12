import { createCheckerExtensions, loadPackageSourceModule } from "@tsonic/host";
import type { HostAnalysisInputs, PackageSourceModule, PreparedAnalysisSnapshot, Result } from "@tsonic/host";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createDotnetSourceDeclarationProviderSet } from "../public/provider-dotnet.js";
import { createCsharpLanguageSemantics, createCsharpPrimitiveSemantics, createCsharpSourceVirtualModulesProvider } from "../public/source.js";
import type { DotnetReflectionTypeDataProvider } from "../providers/native/reflection/provider.js";
import type { CapabilityDeclaration } from "./capability-inputs.js";
import type { CsharpCapabilityDotnetProvider } from "../providers/native/contributions.js";

export interface CsharpSourceModules {
  readonly language: PackageSourceModule;
  readonly dotnet: PackageSourceModule;
}

export type CsharpCheckerInputs = Pick<PreparedAnalysisSnapshot["contributions"], "declarationProviders" | "semanticModules" | "requiredProviderModules">
  & Pick<HostAnalysisInputs, "extensions">;

export async function loadCsharpSourceModules(): Promise<Result<CsharpSourceModules>> {
  const root = dirname(fileURLToPath(import.meta.resolve("@tsonic/target-csharp/package.json")));
  const language = await loadPackageSourceModule(root, import.meta.resolve("@tsonic/target-csharp/source"));
  if (language.kind === "refused") return language;
  const dotnet = await loadPackageSourceModule(root, import.meta.resolve("@tsonic/target-csharp/provider/dotnet"));
  if (dotnet.kind === "refused") return dotnet;
  return { kind: "ok", diagnostics: [], value: { language: language.value, dotnet: dotnet.value } };
}

export function csharpCheckerInputs(modules: CsharpSourceModules, reflection: DotnetReflectionTypeDataProvider,
  targetFramework: string, declarations: readonly CapabilityDeclaration[], external: readonly CsharpCapabilityDotnetProvider[],
  required: CsharpCheckerInputs["requiredProviderModules"]): Result<CsharpCheckerInputs> {
  const language = modules.language.instantiate("declaration-provider", "createCsharpSourceVirtualModulesProvider", createCsharpSourceVirtualModulesProvider);
  if (language.kind === "refused") return language;
  const options = [{ provider: reflection, targetFramework }, ...external.map(row => ({
    provider: row.provider, moduleSpecifierPolicy: row.moduleSpecifierPolicy, targetFramework: row.targetFramework ?? targetFramework,
  }))];
  const dotnet = modules.dotnet.instantiate("declaration-provider", "createDotnetSourceDeclarationProviderSet", createDotnetSourceDeclarationProviderSet, options);
  if (dotnet.kind === "refused") return dotnet;
  const primitives = modules.language.instantiate("semantics-module", "createCsharpPrimitiveSemantics", createCsharpPrimitiveSemantics);
  if (primitives.kind === "refused") return primitives;
  const markers = modules.language.instantiate("semantics-module", "createCsharpLanguageSemantics", createCsharpLanguageSemantics);
  if (markers.kind === "refused") return markers;
  type Output = Parameters<typeof createCheckerExtensions>[0][number]["outputs"][number];
  const groups = new Map(declarations.map(({ reference, provider, capabilityId }) => {
    const outputs: Output[] = provider === null ? [] : [{ kind: "declaration-provider", value: provider }];
    return [capabilityId, { reference, outputs }] as const;
  }));
  const nativeOutputs: Output[] = [];
  dotnet.value.value.value.forEach((value, position) => {
    const owner = position === 0 ? null : external[position - 1];
    const provider = position === 0 ? reflection : owner?.provider;
    const outputs = position === 0 ? nativeOutputs : owner && groups.get(owner.capabilityId)?.outputs;
    if (provider === undefined || !outputs || provider.identity.id !== value.identity.id || provider.identity.version !== value.identity.version)
      throw new Error("A .NET source provider must retain its selected package and reflection owner.");
    outputs.push({ kind: "declaration-provider", value, nominalHoldingOf: provider.nominalHoldingOf, resultLocationOf: provider.resultLocationOf });
  });
  const providers = [{ reference: language.value.reference, outputs: [language.value.value] },
    { reference: dotnet.value.reference, outputs: nativeOutputs }, ...[...groups.values()].filter(row => row.outputs.length !== 0)];
  return { kind: "ok", diagnostics: [], value: {
    requiredProviderModules: [{ specifierPrefix: primitives.value.value.value.moduleSpecifier,
      providerId: language.value.value.value.identity.id, message: "C# primitive declarations require the selected C# source provider." }, ...required],
    declarationProviders: providers.map(row => row.reference),
    semanticModules: [primitives.value.reference, markers.value.reference],
    extensions: createCheckerExtensions([
      ...providers, { reference: primitives.value.reference, outputs: [primitives.value.value] },
      { reference: markers.value.reference, outputs: [markers.value.value] },
    ]),
  } };
}
