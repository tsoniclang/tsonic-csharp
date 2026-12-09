import { hostDiagnosticCode, loadPackagePlugin } from "@tsonic/host";
import type { PackagePluginInstance, PluginLoadRequest, PreparedAnalysisSnapshot, Result, SelectedTarget, TargetArtifacts } from "@tsonic/host";
import { isContributionRecord } from "../providers/model/contribution-values.js";
import { collectCsharpCapabilityContributions } from "../providers/native/contributions.js";
import type { CollectedCsharpCapabilityContributions } from "../providers/native/contributions.js";
import type { createCsharpProviderPackage } from "../providers/packages/package.js";
import type { CsharpRuntimeReference } from "../target-model/project/runtime.js";
import type { SourceDeclarationProvider } from "@tsonic/tsts";
import { bindDirectSignaturePolicy } from "../providers/relations/selected-signatures.js";
import type { SelectedSignaturePolicyOf } from "../providers/relations/selected-signatures.js";

type DirectPackage = ReturnType<typeof createCsharpProviderPackage>;
interface ProviderPackage {
  readonly id: string;
  readonly moduleOwnership: DirectPackage["moduleOwnership"];
  readonly createTargetContributions: (context: { readonly selectedSurfaceIds: readonly string[] }) => readonly unknown[];
  readonly sourceCompilerContributions?: DirectPackage["sourceCompilerContributions"];
  readonly runtimeContributions?: DirectPackage["runtimeContributions"];
}
type Reference = PackagePluginInstance["reference"];
export interface SelectedProviderPackage {
  readonly reference: Reference;
  readonly plugin: ProviderPackage;
}

export interface CapabilityDeclaration {
  readonly reference: Reference;
  readonly capabilityId: string;
  readonly provider: SourceDeclarationProvider | null;
}

interface CapabilityInputs {
  readonly declarations: readonly CapabilityDeclaration[];
  readonly target: CollectedCsharpCapabilityContributions;
  readonly requiredProviderModules: PreparedAnalysisSnapshot["contributions"]["requiredProviderModules"];
  readonly references: readonly CsharpRuntimeReference[];
  readonly artifacts: TargetArtifacts["artifacts"];
  readonly directSignatureOf: SelectedSignaturePolicyOf;
}

function invalid(message: string): Extract<Result<never>, { kind: "refused" }> {
  const rendered = "CSHARP_CAPABILITY_INPUT_INVALID";
  return { kind: "refused", diagnostics: [{ code: { kind: "host", name: hostDiagnosticCode(rendered), rendered },
    severity: "error", site: { kind: "none" }, source: "tsonic-csharp", message, arguments: [], related: [], evidence: [], fix: null }] };
}

type ProviderMethods = Omit<ProviderPackage, "id" | "moduleOwnership">;

function providerMethods(methods: Readonly<Record<keyof ProviderMethods, unknown>>): methods is typeof methods & ProviderMethods {
  return typeof methods.createTargetContributions === "function"
    && (methods.sourceCompilerContributions === undefined || typeof methods.sourceCompilerContributions === "function")
    && (methods.runtimeContributions === undefined || typeof methods.runtimeContributions === "function");
}

function captureProviderPackage(plugin: unknown): ProviderPackage | null {
  if (!isContributionRecord(plugin) || plugin.kind !== "target-capability" || plugin.targetId !== "csharp") return null;
  const { id, moduleOwnership, createTargetContributions, sourceCompilerContributions, runtimeContributions } = plugin;
  if (typeof id !== "string" || id.length === 0 || !Array.isArray(moduleOwnership)) return null;
  const ownership: { specifierPrefix: string; message?: string }[] = [];
  for (const row of moduleOwnership) {
    if (!isContributionRecord(row)) return null;
    const { specifierPrefix, message } = row;
    if (typeof specifierPrefix !== "string" || !specifierPrefix || (message !== undefined && typeof message !== "string")) return null;
    ownership.push(message === undefined ? { specifierPrefix } : { specifierPrefix, message });
  }
  const methods = { createTargetContributions, sourceCompilerContributions, runtimeContributions };
  if (!providerMethods(methods)) return null;
  return { id, moduleOwnership: ownership, createTargetContributions: methods.createTargetContributions.bind(plugin),
    ...(methods.sourceCompilerContributions === undefined ? {} : { sourceCompilerContributions: methods.sourceCompilerContributions.bind(plugin) }),
    ...(methods.runtimeContributions === undefined ? {} : { runtimeContributions: methods.runtimeContributions.bind(plugin) }) };
}

export async function loadCsharpProviderPackages(requests: readonly PluginLoadRequest[]): Promise<Result<readonly SelectedProviderPackage[]>> {
  const packages: SelectedProviderPackage[] = [];
  const selected = new Set<string>();
  for (const request of requests) {
    const opened = await loadPackagePlugin(request);
    if (opened.kind === "refused") return opened;
    const { reference } = opened.value;
    const plugin = captureProviderPackage(opened.value.plugin);
    if (plugin === null) return invalid(`Package '${request.packageName}' did not supply a C# target capability.`);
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
  const signaturePolicies = new Map<string, SelectedSignaturePolicyOf>();
  try {
    const providerContext = () => ({ selectedSurfaceIds: [...selection.surfaceIds] });
    function* targetContributions() {
      for (const { plugin } of packages) yield {
        capabilityId: plugin.id, moduleOwnership: plugin.moduleOwnership, contributions: plugin.createTargetContributions(providerContext()),
      };
    }
    const target = collectCsharpCapabilityContributions(targetContributions());
    for (const { reference, plugin } of packages) {
      const inputs = plugin.sourceCompilerContributions?.(providerContext());
      if (inputs !== undefined && Object.keys(inputs).some(key => key !== "declarationProviders"))
        return invalid(`Capability '${plugin.id}' supplied source inputs other than its direct declaration provider.`);
      const providers = inputs?.declarationProviders;
      let provider = providers?.[0];
      if (inputs !== undefined && (providers?.length !== 1 || provider === undefined))
        return invalid(`Capability '${plugin.id}' did not supply its package declaration provider.`);
      if (provider !== undefined) {
        const { id, version } = provider.identity;
        const policies = target.providerPolicies.filter(row => row.capabilityId === plugin.id
          && row.policy.providerId === id && row.policy.providerVersion === version
          && (row.policy.relations.some(relation => relation.kind === "signature" && relation.source.memberStatic !== false)
            || row.policy.rejections.some(rejection => rejection.source.kind === "signature" && rejection.source.memberStatic !== false)));
        if (policies.length !== 0) {
          const selected = bindDirectSignaturePolicy(provider, policies.map(row => row.policy));
          provider = selected.provider;
          signaturePolicies.set(JSON.stringify([id, version]), selected.signatureOf);
        }
      }
      declarations.push({ provider: provider ?? null, reference, capabilityId: plugin.id });
      for (const { specifierPrefix, message } of plugin.moduleOwnership) {
        const native = target.dotnetProviders.find(row => row.capabilityId === plugin.id && row.contribution.moduleSpecifierPolicy.modulePrefix === specifierPrefix);
        requiredProviderModules.push({ specifierPrefix, providerId: native?.contribution.providerIdentity.id ?? provider?.identity.id ?? null,
          message: message ?? `The '${plugin.id}' capability requires its selected source provider.` });
      }
      if (generated && plugin.runtimeContributions !== undefined) {
        const runtime = plugin.runtimeContributions();
        for (const item of runtime.references ?? []) references.push(item);
        for (const item of runtime.artifacts ?? []) artifacts.push(item);
      }
    }
    return { kind: "ok", diagnostics: [], value: { declarations, requiredProviderModules, references, artifacts, target,
      directSignatureOf: identity => signaturePolicies.get(JSON.stringify([identity.module.providerId, identity.module.providerVersion]))?.(identity) } };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return invalid(error.message);
  }
}
