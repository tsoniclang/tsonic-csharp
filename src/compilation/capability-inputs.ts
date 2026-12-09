import { hostDiagnosticCode, loadPackagePlugin } from "@tsonic/host";
import type { PackagePluginInstance, PluginLoadRequest, PreparedAnalysisSnapshot, Result, SelectedTarget, TargetArtifacts } from "@tsonic/host";
import type { SourceDeclarationProvider } from "@tsonic/tsts";
import { isContributionRecord } from "../providers/model/contribution-values.js";
import type { createCsharpProviderPackage } from "../providers/packages/package.js";
import type { CsharpRuntimeReference } from "../target-model/project/runtime.js";

type ProviderPackage = ReturnType<typeof createCsharpProviderPackage>;
type Reference = PackagePluginInstance["reference"];
export interface SelectedProviderPackage {
  readonly reference: Reference;
  readonly plugin: ProviderPackage;
}

export interface CapabilityDeclaration {
  readonly reference: Reference;
  readonly provider: SourceDeclarationProvider;
}

interface CapabilityInputs {
  readonly declarations: readonly CapabilityDeclaration[];
  readonly requiredProviderModules: PreparedAnalysisSnapshot["contributions"]["requiredProviderModules"];
  readonly references: readonly CsharpRuntimeReference[];
  readonly artifacts: TargetArtifacts["artifacts"];
}

function invalid(message: string): Extract<Result<never>, { kind: "refused" }> {
  const rendered = "CSHARP_CAPABILITY_INPUT_INVALID";
  return { kind: "refused", diagnostics: [{ code: { kind: "host", name: hostDiagnosticCode(rendered), rendered },
    severity: "error", site: { kind: "none" }, source: "tsonic-csharp", message, arguments: [], related: [], evidence: [], fix: null }] };
}

function isProviderPackage(plugin: unknown): plugin is ProviderPackage {
  return isContributionRecord(plugin) && plugin.kind === "target-capability" && plugin.targetId === "csharp"
    && typeof plugin.id === "string" && plugin.id.length > 0 && Array.isArray(plugin.moduleOwnership)
    && plugin.moduleOwnership.every(row => isContributionRecord(row) && typeof row.specifierPrefix === "string"
      && row.specifierPrefix.length > 0 && (row.message === undefined || typeof row.message === "string"))
    && typeof plugin.sourceCompilerContributions === "function" && typeof plugin.createTargetContributions === "function"
    && typeof plugin.runtimeContributions === "function";
}

export async function loadCsharpProviderPackages(requests: readonly PluginLoadRequest[]): Promise<Result<readonly SelectedProviderPackage[]>> {
  const packages: SelectedProviderPackage[] = [];
  const selected = new Set<string>();
  for (const request of requests) {
    const opened = await loadPackagePlugin(request);
    if (opened.kind === "refused") return opened;
    const { reference, plugin } = opened.value;
    if (!isProviderPackage(plugin)) return invalid(`Package '${request.packageName}' did not supply a C# source provider capability.`);
    if (selected.has(plugin.id)) return invalid(`Multiple installed packages supply C# capability '${plugin.id}'.`);
    selected.add(plugin.id);
    packages.push({ reference, plugin });
  }
  return { kind: "ok", diagnostics: [], value: packages };
}

export function selectedProviderInputs(packages: readonly SelectedProviderPackage[], selection: SelectedTarget, generated: boolean): Result<CapabilityInputs> {
  if (packages.length !== selection.capabilityIds.length
      || packages.some(({ plugin }, position) => plugin.id !== selection.capabilityIds[position]))
    return invalid("The opened C# capability packages do not match the selected capability IDs.");
  const declarations: CapabilityDeclaration[] = [];
  const requiredProviderModules = [];
  const references = [];
  const artifacts = [];
  try {
    for (const { reference, plugin } of packages) {
      const inputs = plugin.sourceCompilerContributions({ selectedSurfaceIds: selection.surfaceIds });
      if (Object.keys(inputs).some(key => key !== "declarationProviders"))
        return invalid(`Capability '${plugin.id}' supplied source inputs other than its direct declaration provider.`);
      const [provider] = inputs.declarationProviders;
      if (inputs.declarationProviders.length !== 1 || provider === undefined)
        return invalid(`Capability '${plugin.id}' did not supply its package declaration provider.`);
      declarations.push({ provider, reference });
      for (const { specifierPrefix, message } of plugin.moduleOwnership)
        requiredProviderModules.push({ specifierPrefix, providerId: provider.identity.id,
          message: message ?? `The '${plugin.id}' capability requires its selected source provider.` });
      if (generated) {
        const runtime = plugin.runtimeContributions();
        for (const item of runtime.references ?? []) references.push(item);
        for (const item of runtime.artifacts ?? []) artifacts.push(item);
      }
    }
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return invalid(error.message);
  }
  return { kind: "ok", diagnostics: [], value: { declarations, requiredProviderModules, references, artifacts } };
}
