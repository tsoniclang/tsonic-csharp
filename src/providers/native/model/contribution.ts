import type { DotnetAssemblySourcePackage, DotnetModuleSpecifierPolicy } from "../modules/specifier.js";
import type { DotnetProviderIdentity } from "./types.js";

export const csharpDotnetProviderContributionKind = "csharp-dotnet-provider";

export interface CsharpDotnetProviderContribution {
  readonly kind: typeof csharpDotnetProviderContributionKind;
  readonly providerIdentity: DotnetProviderIdentity;
  readonly moduleSpecifierPolicy: DotnetModuleSpecifierPolicy;
  readonly referenceDirectoryUrl: string;
  readonly assemblySourcePackages: readonly DotnetAssemblySourcePackage[];
  readonly targetFramework?: string;
}
