import { createCheckerExtensions, loadPackageSourceModule } from "@tsonic/host";
import type { HostAnalysisInputs, PackageSourceModule, PreparedAnalysisSnapshot, Result } from "@tsonic/host";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createDotnetSourceDeclarationProvider } from "../public/provider-dotnet.js";
import { createCsharpLanguageSemantics, createCsharpPrimitiveSemantics, createCsharpSourceVirtualModulesProvider } from "../public/source.js";
import type { DotnetReflectionTypeDataProvider } from "../providers/native/reflection/provider.js";
import type { CapabilityDeclaration } from "./capability-inputs.js";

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
  targetFramework: string, declarations: readonly CapabilityDeclaration[],
  required: CsharpCheckerInputs["requiredProviderModules"]): Result<CsharpCheckerInputs> {
  const language = modules.language.instantiate("declaration-provider", "createCsharpSourceVirtualModulesProvider", createCsharpSourceVirtualModulesProvider);
  if (language.kind === "refused") return language;
  const dotnet = modules.dotnet.instantiate("declaration-provider", "createDotnetSourceDeclarationProvider", createDotnetSourceDeclarationProvider,
    { provider: reflection, targetFramework });
  if (dotnet.kind === "refused") return dotnet;
  const primitives = modules.language.instantiate("semantics-module", "createCsharpPrimitiveSemantics", createCsharpPrimitiveSemantics);
  if (primitives.kind === "refused") return primitives;
  const markers = modules.language.instantiate("semantics-module", "createCsharpLanguageSemantics", createCsharpLanguageSemantics);
  if (markers.kind === "refused") return markers;
  return { kind: "ok", diagnostics: [], value: {
    requiredProviderModules: [{ specifierPrefix: primitives.value.value.value.moduleSpecifier,
      providerId: language.value.value.value.identity.id, message: "C# primitive declarations require the selected C# source provider." }, ...required],
    declarationProviders: [language.value.reference, dotnet.value.reference, ...declarations.map(row => row.reference)],
    semanticModules: [primitives.value.reference, markers.value.reference],
    extensions: createCheckerExtensions([
      language.value, { ...dotnet.value, nominalHoldingOf: reflection.nominalHoldingOf, resultLocationOf: reflection.resultLocationOf },
      ...declarations.map(({ reference, provider }) => ({ reference, value: { kind: "declaration-provider" as const, value: provider } })),
      primitives.value, markers.value,
    ]),
  } };
}
