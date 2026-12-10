import { hostDiagnosticCode } from "@tsonic/host";
import type { PluginLoadRequest, PreparedTargetPack, PreparedTargetSession, Result, SelectedTarget, TargetHandoff } from "@tsonic/host";
import type { ExtensionDiagnostic } from "@tsonic/tsts";
import { loadCsharpProviderPackages, selectedProviderInputs } from "../compilation/capability-inputs.js";
import type { SelectedProviderPackage } from "../compilation/capability-inputs.js";
import { resolve } from "node:path";
import { openCsharpReflectionInputs, selectedReflectionOf } from "../compilation/reflection-inputs.js";
import { createCapabilityDotnetProviders } from "../providers/native/contributions.js";
import type { CsharpCapabilityDotnetProvider } from "../providers/native/contributions.js";
import { csharpNativeFacts } from "../compilation/native-facts.js";
import { csharpCheckerInputs, loadCsharpSourceModules } from "../compilation/source-registrations.js";
import type { CsharpCheckerInputs, CsharpSourceModules } from "../compilation/source-registrations.js";
import { isCsharpTargetOption, selectedCsharpTargetConfiguration } from "../options/csharp-target-options.js";
import type { DotnetReflectionTypeDataProvider } from "../providers/native/reflection/provider.js";
import { DotnetRegistrationConflict } from "../providers/native/provider.js";
import { csharpSourceProfileContributions } from "../source/profiles/source-profile-declarations.js";
import { csharpSourceSafetyProviders, csharpTargetId, csharpTargetProviderId } from "../target-model/identities/source.js";
import { analyzeCsharpProject } from "../analysis/project/index.js";
import { materializeCsharpOutputPlan } from "./emission/project.js";
import { csharpCoreRuntimeSource, csharpJsRuntimeSource, csharpRuntimeSourceContributions } from "../providers/runtime/source-projects.js";
import { planCsharpProject } from "./planner/project/project-artifacts.js";
import { planScalarProgram } from "./planner/host-program/scalar-program.js";
import { csharpProjectAddressWidth } from "../target-model/project/settings.js";

type SelectedSourceOrigin = Extract<ReturnType<typeof planScalarProgram>, { readonly kind: "unsupported" }>["origin"];

const unsupported = "CSHARP_UNSUPPORTED_SELECTED_OPERATION";
const invalidNamespace = "CSHARP_PROJECT_NAMESPACE_INVALID";
const invalidOption = "CSHARP_PROJECT_OPTION_INVALID";

function csharpDiagnostic(code: string, message: string, origin: SelectedSourceOrigin,
  evidence: readonly string[] = []): Result<never>["diagnostics"][number] {
  return {
    code: { kind: "host", name: hostDiagnosticCode(code), rendered: code }, severity: "error",
    site: origin === null ? { kind: "none" } : { kind: "source", origin },
    source: "tsonic-csharp", evidence, message,
    arguments: [], related: [], fix: null,
  };
}

function refuseCsharp(code: string, message: string, origin: SelectedSourceOrigin): Extract<Result<never>, { readonly kind: "refused" }> {
  return { kind: "refused", diagnostics: [csharpDiagnostic(code, message, origin)] };
}

function providerDiagnostic(diagnostic: ExtensionDiagnostic, origin: SelectedSourceOrigin): Result<never>["diagnostics"][number] {
  return {
    code: { kind: "extension", number: diagnostic.numericCode, extensionCode: diagnostic.extensionCode,
      rendered: diagnostic.publicCode ?? `TSEXT${diagnostic.numericCode}` },
    severity: diagnostic.category, site: origin === null ? { kind: "none" } : { kind: "source", origin },
    source: diagnostic.extensionId, evidence: diagnostic.evidence?.map(entry => entry.message) ?? [], message: diagnostic.message,
    arguments: [], related: [], fix: null,
  };
}

interface CsharpSessionPaths {
  readonly projectDirectory: string;
  readonly targetOutputRoot: string;
  readonly cacheRoot: string;
}

type PrepareSelectedCsharpPack = (paths: CsharpSessionPaths) => PreparedTargetPack;

export async function loadSelectedCsharpTarget(requests: readonly PluginLoadRequest[]): Promise<Result<PrepareSelectedCsharpPack>> {
  const modules = await loadCsharpSourceModules();
  if (modules.kind === "refused") return modules;
  const capabilities = await loadCsharpProviderPackages(requests);
  if (capabilities.kind === "refused") return capabilities;
  return { kind: "ok", diagnostics: [], value: paths => ({ package: modules.value.language.package,
    get capabilityModules() { return capabilities.value.map(row => row.reference.package); },
    withSession: (selection, use) => withSelectedCsharpTarget(modules.value, capabilities.value, selection, paths, use) }) };
}

function withSelectedCsharpTarget<Value>(modules: CsharpSourceModules, packages: readonly SelectedProviderPackage[], selection: SelectedTarget,
  paths: CsharpSessionPaths, use: (target: PreparedTargetSession) => Result<Value>): Result<Value> {
  const { target } = selection;
  if (target.id !== csharpTargetId)
    return refuseCsharp(invalidOption, "The selected target is not C#.", null);
  if (selection.providerId !== csharpTargetProviderId)
    return refuseCsharp(invalidOption, "The selected provider does not belong to the C# target.", null);
  const { options } = target;
  for (const [key, value] of options.fields) {
    if (!isCsharpTargetOption(key))
      return refuseCsharp(unsupported, `C# selected emission cannot bind target option '${key}'.`, null);
    if (key === "namespace" && (typeof value !== "string" || value.length === 0))
      return refuseCsharp(invalidNamespace, "C# target namespace must be a dot-separated C# identifier path.", null);
  }
  let projectDirectory: string;
  let configuration;
  try {
    projectDirectory = resolve(paths.projectDirectory);
    configuration = selectedCsharpTargetConfiguration(options, projectDirectory, paths.targetOutputRoot);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return refuseCsharp(invalidOption, error.message, null);
  }
  const inputs = selectedProviderInputs(packages, selection, configuration.project.kind === "generated");
  if (inputs.kind === "refused") return inputs;
  let runtimeReferences;
  try {
    runtimeReferences = configuration.project.kind === "user-owned" ? []
      : [...csharpRuntimeSourceContributions(selection.surfaceIds.includes("js") ? csharpJsRuntimeSource : csharpCoreRuntimeSource).references,
        ...inputs.value.references];
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return refuseCsharp("CSHARP_RUNTIME_REFERENCE_INVALID", error.message, null);
  }
  const classified = analyzeCsharpProject({ ...configuration, references: configuration.references.map(reference =>
    reference.kind === "project" ? { ...reference, include: resolve(projectDirectory, reference.include) }
      : reference.kind === "assembly" && reference.hintPath !== undefined
        ? { ...reference, hintPath: resolve(projectDirectory, reference.hintPath) } : reference) }, runtimeReferences);
  if (classified.kind === "rejected") {
    const [first, ...rest] = classified.diagnostics;
    return { kind: "refused", diagnostics: [csharpDiagnostic(first.code, first.message, null, first.evidence),
      ...rest.map(issue => csharpDiagnostic(issue.code, issue.message, null, issue.evidence))] };
  }
  const namespace = configuration.namespace === undefined ? null : classified.value.namespace;
  let reflection: DotnetReflectionTypeDataProvider;
  let external: readonly CsharpCapabilityDotnetProvider[];
  try {
    const opened = openCsharpReflectionInputs(configuration, projectDirectory, paths.cacheRoot);
    reflection = opened.reflection;
    external = createCapabilityDotnetProviders(inputs.value.target, opened.storage, opened.toolchain);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return refuseCsharp("CSHARP_REFLECTION_INPUT_INVALID", error.message, null);
  }
  let checker: Result<CsharpCheckerInputs>;
  try {
    checker = csharpCheckerInputs(modules, reflection, configuration.targetFramework, inputs.value.declarations, external, inputs.value.requiredProviderModules);
  } catch (error) {
    if (!(error instanceof DotnetRegistrationConflict)) throw error;
    return refuseCsharp("CSHARP_CAPABILITY_INPUT_INVALID", error.message, null);
  }
  if (checker.kind === "refused") return checker;
  const { extensions, declarationProviders, semanticModules, requiredProviderModules } = checker.value;
  const providers = [reflection, ...external.map(row => row.provider)];
  const reflectionOf = selectedReflectionOf(providers);
  function changedReferences(): Extract<Result<never>, { readonly kind: "refused" }> | undefined {
    for (const provider of providers) {
      const diagnostic = provider.validateReferences();
      if (diagnostic !== undefined) return { kind: "refused", diagnostics: [providerDiagnostic(diagnostic, null)] };
    }
    return undefined;
  }
  const addressWidth = configuration.project.kind === "generated" ? csharpProjectAddressWidth(classified.value.properties) : null;
  let closed = false;
  const handoff: TargetHandoff = (program, configured) => {
    if (closed) return refuseCsharp(invalidOption, "The C# session is closed.", null);
    if (configured !== options) return refuseCsharp(invalidOption, "The handoff options do not belong to this C# session.", null);
    const changed = changedReferences();
    if (changed !== undefined) return changed;
    const plan = planScalarProgram(program, reflectionOf, inputs.value.directSignatureOf, namespace, addressWidth,
      configuration.project.kind === "user-owned" ? { kind: "user-owned" } : configuration.outputType === "Exe"
        ? { kind: "generated-executable", driver: inputs.value.target.binaryExecutionDriver } : { kind: "generated-library" });
    if (plan.kind === "unsupported") return refuseCsharp(unsupported, `C# scalar emission does not support ${plan.operation}.`, plan.origin);
    if (plan.kind === "provider-refused") return { kind: "refused", diagnostics: [providerDiagnostic(plan.diagnostic, plan.origin)] };
    const startupObject = plan.startupType === null ? null : configuration.namespace === undefined
      ? plan.startupType : `${configuration.namespace}.${plan.startupType}`;
    const sources = [{ path: "Module.cs", unit: plan.syntax }];
    const project = planCsharpProject({ configuration, project: classified.value }, startupObject === null ? {} : { startupObject });
    const value = materializeCsharpOutputPlan({ sources, project, runtimeArtifacts: inputs.value.artifacts });
    return changedReferences() ?? { kind: "ok", value, diagnostics: [] };
  };
  try {
    return use({ handoff, supplySource: () => closed ? refuseCsharp(invalidOption, "The C# session is closed.", null)
      : { kind: "ok", diagnostics: [], value: {
        declarations: csharpSourceProfileContributions(selection.surfaceIds).declarations, nativeFacts: csharpNativeFacts(addressWidth), extensions,
        contributions: { declarationProviders, semanticModules, requiredProviderModules,
          compilerExtensions: [], safetyProviders: csharpSourceSafetyProviders, dataLayouts: [] },
      } } });
  } finally {
    closed = true;
  }
}
