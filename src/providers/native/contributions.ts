import { fileURLToPath } from "node:url";
import type {
  DotnetAssemblySourcePackage,
  DotnetModuleSpecifierPolicy,
} from "./modules/specifier.js";
import {
  createDotnetModuleSpecifierPolicy,
  normalizeDotnetAssemblySourcePackages,
} from "./modules/specifier.js";
import type { DotnetProviderIdentity } from "./model/index.js";
import { csharpDotnetProviderContributionKind } from "./model/contribution.js";
import type { CsharpDotnetProviderContribution } from "./model/contribution.js";
import {
  createDotnetReflectionTypeDataProvider,
} from "./reflection/provider.js";
import type {
  DotnetReflectionTypeDataProvider,
} from "./reflection/provider.js";
import {
  csharpProviderPolicyContributionKind,
  composeCsharpBinaryExecutionDriver,
  validateCsharpProviderPolicyContribution,
} from "../model/provider-policy-contribution.js";
import type {
  CsharpProviderBinaryExecutionDriver,
  CsharpProviderPolicyContribution,
} from "../model/provider-policy-contribution.js";
import {
  hasExactContributionFields,
  isContributionRecord,
  nonEmptyContributionString,
} from "../model/contribution-values.js";

export interface SelectedCsharpContributions {
  readonly capabilityId: string;
  readonly moduleOwnership: readonly { readonly specifierPrefix: string }[];
  readonly contributions: readonly unknown[];
}

interface OwnedDotnetContribution {
  readonly capabilityId: string;
  readonly contribution: CsharpDotnetProviderContribution;
}

export interface CollectedCsharpCapabilityContributions {
  readonly dotnetProviders: readonly OwnedDotnetContribution[];
  readonly providerPolicies: readonly { readonly capabilityId: string; readonly policy: CsharpProviderPolicyContribution }[];
  readonly binaryExecutionDriver?: CsharpProviderBinaryExecutionDriver;
}

export interface CsharpCapabilityDotnetProvider {
  readonly capabilityId: string;
  readonly provider: DotnetReflectionTypeDataProvider;
  readonly moduleSpecifierPolicy: DotnetModuleSpecifierPolicy;
  readonly targetFramework?: string;
}

interface CsharpDotnetProviderStorage {
  readonly toolBuildRoot: string;
  readonly cacheRoot: string;
}

export function collectCsharpCapabilityContributions(
  capabilities: Iterable<SelectedCsharpContributions>,
): CollectedCsharpCapabilityContributions {
  const dotnetProviders: OwnedDotnetContribution[] = [];
  const providerPolicies: { readonly capabilityId: string; readonly policy: CsharpProviderPolicyContribution }[] = [];
  const binaryExecutionDrivers: CsharpProviderBinaryExecutionDriver[] = [];
  for (const capability of capabilities) {
    for (const contribution of capability.contributions) {
      const kind = isContributionRecord(contribution) ? contribution.kind : undefined;
      if (!isContributionRecord(contribution) || typeof kind !== "string")
        throw new Error(`C# target capability '${capability.capabilityId}' supplied an invalid target contribution.`);
      if (kind === csharpDotnetProviderContributionKind) {
        dotnetProviders.push({ capabilityId: capability.capabilityId, contribution: validateCsharpDotnetProviderContribution(
          capability.capabilityId,
          capability.moduleOwnership,
          contribution,
        ) });
      } else if (kind === csharpProviderPolicyContributionKind) {
        const policy = validateCsharpProviderPolicyContribution(
          capability.capabilityId,
          capability.moduleOwnership,
          contribution,
        );
        providerPolicies.push({ capabilityId: capability.capabilityId, policy });
        if (policy.binaryExecutionDriver !== undefined) {
          binaryExecutionDrivers.push(policy.binaryExecutionDriver);
        }
      } else {
        throw new Error(
          `C# target capability '${capability.capabilityId}' supplied unsupported target contribution kind '${kind}'.`,
        );
      }
    }
  }
  const binaryExecutionDriver =
    composeCsharpBinaryExecutionDriver(...binaryExecutionDrivers);
  return Object.freeze({
    dotnetProviders: Object.freeze(dotnetProviders),
    providerPolicies: Object.freeze(providerPolicies),
    ...(binaryExecutionDriver === undefined
      ? {}
      : { binaryExecutionDriver }),
  });
}

export function createCapabilityDotnetProviders(
  contributions: CollectedCsharpCapabilityContributions,
  storage: CsharpDotnetProviderStorage,
  toolchain: import("./reflection/tool/toolchain.js").DotnetProviderToolchain,
): readonly CsharpCapabilityDotnetProvider[] {
  const providers: CsharpCapabilityDotnetProvider[] = [];
  for (const { capabilityId, contribution } of contributions.dotnetProviders) {
    if (contribution.targetFramework !== undefined && contribution.targetFramework !== toolchain.targetFramework) {
      throw new Error(`C# provider '${contribution.providerIdentity.id}' requires '${contribution.targetFramework}', not the selected '${toolchain.targetFramework}'.`);
    }
    providers.push(Object.freeze({
      capabilityId,
      provider: createDotnetReflectionTypeDataProvider({
        toolchain,
        targetFramework: toolchain.targetFramework,
        providerIdentity: contribution.providerIdentity,
        moduleSpecifierPolicy: contribution.moduleSpecifierPolicy,
        referenceDirectory: fileURLToPath(contribution.referenceDirectoryUrl),
        assemblySourcePackages: contribution.assemblySourcePackages,
        storage,
      }),
      moduleSpecifierPolicy: contribution.moduleSpecifierPolicy,
      ...(contribution.targetFramework === undefined
        ? {}
        : { targetFramework: contribution.targetFramework }),
    }));
  }
  return Object.freeze(providers);
}

function validateCsharpDotnetProviderContribution(
  capabilityId: string,
  moduleOwnership: readonly { readonly specifierPrefix: string }[],
  contribution: Readonly<Record<string, unknown>>,
): CsharpDotnetProviderContribution {
  const invalid = () => new Error(`C# target capability '${capabilityId}' supplied an invalid '${csharpDotnetProviderContributionKind}' contribution.`);
  if (!hasExactContributionFields(contribution, [
      "kind",
      "providerIdentity",
      "moduleSpecifierPolicy",
      "referenceDirectoryUrl",
      "assemblySourcePackages",
      "targetFramework",
    ])) throw invalid();
  const { providerIdentity, moduleSpecifierPolicy, referenceDirectoryUrl, targetFramework, assemblySourcePackages: offeredPackages } = contribution;
  const identity = captureDotnetProviderIdentity(providerIdentity);
  if (identity === null || !isContributionRecord(moduleSpecifierPolicy) || !isFileDirectoryUrl(referenceDirectoryUrl)
      || !Array.isArray(offeredPackages)
      || ((targetFramework !== undefined || Object.prototype.hasOwnProperty.call(contribution, "targetFramework")) && typeof targetFramework !== "string")) throw invalid();
  const { packageName, modulePrefix } = moduleSpecifierPolicy;
  if (!nonEmptyContributionString(packageName)) throw invalid();
  const policy = createDotnetModuleSpecifierPolicy(packageName);
  if (
    modulePrefix !== policy.modulePrefix ||
    !moduleOwnership.some((ownership) => ownership.specifierPrefix === policy.modulePrefix)
  ) {
    throw new Error(
      `C# target capability '${capabilityId}' .NET provider source package '${policy.packageName}' is not owned by the capability module contract.`,
    );
  }
  const mappings: DotnetAssemblySourcePackage[] = [];
  for (const offered of offeredPackages) {
    if (!isContributionRecord(offered)) throw invalid();
    const { assemblyName, packageName: sourcePackage } = offered;
    if (!nonEmptyContributionString(assemblyName) || !nonEmptyContributionString(sourcePackage)) throw invalid();
    mappings.push({ assemblyName, packageName: sourcePackage });
  }
  const assemblySourcePackages = normalizeDotnetAssemblySourcePackages(mappings);
  if (!assemblySourcePackages.some((entry) => entry.packageName === policy.packageName)) {
    throw new Error(
      `C# target capability '${capabilityId}' .NET provider contribution does not map an assembly to '${policy.packageName}'.`,
    );
  }
  return Object.freeze({
    kind: csharpDotnetProviderContributionKind,
    providerIdentity: identity,
    moduleSpecifierPolicy: policy,
    referenceDirectoryUrl: new URL(referenceDirectoryUrl).href,
    assemblySourcePackages,
    ...(targetFramework === undefined ? {} : { targetFramework }),
  });
}

function captureDotnetProviderIdentity(value: unknown): DotnetProviderIdentity | null {
  if (!isContributionRecord(value) || !hasExactContributionFields(value, ["id", "version", "target", "displayName"])) return null;
  const { id, version, target, displayName } = value;
  return nonEmptyContributionString(id) && nonEmptyContributionString(version) && target === "csharp" && nonEmptyContributionString(displayName)
    ? Object.freeze({ id, version, target, displayName }) : null;
}

function isFileDirectoryUrl(value: unknown): value is string {
  if (typeof value !== "string" || !URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  return url.protocol === "file:" && url.pathname.endsWith("/");
}
