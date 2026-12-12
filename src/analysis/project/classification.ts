import type {
  CsharpTargetConfiguration,
} from "../../target-model/configuration/model.js";
import {
  tryCsharpNamespace,
} from "../../target-model/names/identifiers.js";
import { csharpAssemblyName, csharpProjectProperties } from "../../target-model/project/settings.js";
import type {
  CsharpProjectReference,
} from "../../target-model/project/references.js";
import type {
  CsharpProjectClassifications,
} from "./model.js";
import type { CsharpRuntimeReference, CsharpRuntimeSourceProject } from "../../target-model/project/runtime.js";
import { classifyCsharpRuntimeSource, validateCsharpRuntimeSources } from "./runtime-sources.js";

interface CsharpProjectIssue {
  readonly code: string;
  readonly category: "error";
  readonly source: "tsonic-csharp";
  readonly message: string;
  readonly evidence: readonly string[];
}

type CsharpProjectResult =
  | { readonly kind: "resolved"; readonly value: CsharpProjectClassifications }
  | { readonly kind: "rejected"; readonly diagnostics: readonly [CsharpProjectIssue, ...CsharpProjectIssue[]] };

export function analyzeCsharpProject(
  configuration: CsharpTargetConfiguration,
  runtimeReferences: readonly CsharpRuntimeReference[],
): CsharpProjectResult {
  const diagnostics: CsharpProjectIssue[] = [];
  const requestedAssembly = configuration.assemblyName ?? "TsonicGenerated";
  const assemblyName = csharpAssemblyName(requestedAssembly);
  if (assemblyName === undefined) diagnostics.push(projectDiagnostic(
    "CSHARP_PROJECT_ASSEMBLY_NAME_INVALID",
    "C# target assemblyName must be a file-safe .NET assembly name.",
    [`target.project.assemblyName=${requestedAssembly}`],
  ));
  const namespace = csharpNamespace(
    configuration.namespace ?? "Tsonic.Generated",
    diagnostics,
  );
  const runtimeProjectReferences: CsharpProjectReference[] = [];
  let runtimeSources: readonly CsharpRuntimeSourceProject[] = [];
  const collectedRuntimeSources: CsharpRuntimeSourceProject[] = [];
  for (let index = 0; index < runtimeReferences.length; index += 1) {
    if (!(index in runtimeReferences)) {
      diagnostics.push(projectDiagnostic(
        "CSHARP_RUNTIME_REFERENCE_INVALID",
        `The C# target rejected sparse runtime reference slot ${index}.`,
        [`runtime.reference.index=${index}`],
      ));
      continue;
    }
    const runtimeReference = runtimeReferences[index];
    if (runtimeReference?.kind === "csharp-source-project") {
      try {
        collectedRuntimeSources.push(classifyCsharpRuntimeSource(runtimeReference));
      } catch (error) {
        diagnostics.push(projectDiagnostic("CSHARP_RUNTIME_REFERENCE_INVALID", String(error), [`runtime.reference.index=${index}`]));
      }
      continue;
    }
    const result = csharpRuntimeProjectReference(runtimeReference, index);
    if (result.kind === "rejected") {
      diagnostics.push(result.diagnostic);
      continue;
    }
    runtimeProjectReferences.push(result.reference);
  }
  try {
    runtimeSources = validateCsharpRuntimeSources(collectedRuntimeSources);
  } catch (error) {
    diagnostics.push(projectDiagnostic("CSHARP_RUNTIME_REFERENCE_INVALID", String(error), []));
  }
  const references = canonicalProjectReferences(
    [...configuration.references, ...runtimeProjectReferences],
    diagnostics,
  );
  const properties = csharpProjectProperties(configuration, name => diagnostics.push(projectDiagnostic(
    "CSHARP_PROJECT_PROPERTY_OWNERSHIP_INVALID",
    `C# target property '${name}' is target-owned and must use its dedicated target option.`,
    [`target.project.property=${name}`],
  )));
  const [first, ...rest] = diagnostics;
  if (first !== undefined) return { kind: "rejected", diagnostics: [first, ...rest] };
  if (assemblyName === undefined || namespace === undefined) throw new Error("An invalid C# project name requires a diagnostic.");
  return { kind: "resolved", value: Object.freeze({
    assemblyName,
    namespace,
    project: configuration.project,
    properties,
    references,
    runtimeSources,
  }) };
}

function csharpNamespace(
  value: string,
  diagnostics: CsharpProjectIssue[],
): string | undefined {
  const name = tryCsharpNamespace(value);
  if (name === undefined) {
    diagnostics.push(projectDiagnostic(
      "CSHARP_PROJECT_NAMESPACE_INVALID",
      "C# target namespace must be a dot-separated C# identifier path.",
      [`target.project.namespace=${value}`],
    ));
    return undefined;
  }
  return name;
}

type RuntimeReferenceResult =
  | { readonly kind: "resolved"; readonly reference: CsharpProjectReference }
  | { readonly kind: "rejected"; readonly diagnostic: CsharpProjectIssue };

function csharpRuntimeProjectReference(
  reference: CsharpRuntimeReference | undefined,
  index: number,
): RuntimeReferenceResult {
  if (typeof reference !== "object" || reference === null || Array.isArray(reference)) {
    return rejectedRuntimeReference(
      index,
      "reference must be an object.",
      reference,
    );
  }
  if (typeof reference.include !== "string" || reference.include.length === 0) {
    return rejectedRuntimeReference(
      index,
      "include must be a non-empty string.",
      reference.include,
    );
  }
  switch (reference.kind) {
    case "project": {
      const issue = referenceShapeIssue(reference, [], false);
      return issue === undefined
        ? resolvedRuntimeReference({ kind: "project", include: reference.include })
        : rejectedRuntimeReference(index, issue, reference.include);
    }
    case "package": {
      const issue = referenceShapeIssue(
        reference,
        ["PrivateAssets", "IncludeAssets"],
        true,
      );
      if (issue !== undefined) {
        return rejectedRuntimeReference(index, issue, reference.include);
      }
      return resolvedRuntimeReference(Object.freeze({
        kind: "package",
        include: reference.include,
        ...(reference.version === undefined ? {} : { version: reference.version }),
        ...(reference.attributes?.PrivateAssets === undefined
          ? {}
          : { privateAssets: reference.attributes.PrivateAssets }),
        ...(reference.attributes?.IncludeAssets === undefined
          ? {}
          : { includeAssets: reference.attributes.IncludeAssets }),
      }));
    }
    case "framework": {
      const issue = referenceShapeIssue(reference, [], false);
      return issue === undefined
        ? resolvedRuntimeReference({ kind: "framework", include: reference.include })
        : rejectedRuntimeReference(index, issue, reference.include);
    }
    case "assembly": {
      const issue = referenceShapeIssue(reference, ["HintPath"], false);
      if (issue !== undefined) {
        return rejectedRuntimeReference(index, issue, reference.include);
      }
      return resolvedRuntimeReference(Object.freeze({
        kind: "assembly",
        include: reference.include,
        ...(reference.attributes?.HintPath === undefined
          ? {}
          : { hintPath: reference.attributes.HintPath }),
      }));
    }
    default:
      return rejectedRuntimeReference(
        index,
        `kind '${String(reference.kind)}' is not supported by the C# target.`,
        reference.include,
      );
  }
}

function referenceShapeIssue(
  reference: CsharpRuntimeReference,
  allowedAttributes: readonly string[],
  versionAllowed: boolean,
): string | undefined {
  if (!versionAllowed && reference.version !== undefined) {
    return `kind '${reference.kind}' cannot declare a version.`;
  }
  if (
    reference.version !== undefined &&
    (typeof reference.version !== "string" || reference.version.length === 0)
  ) {
    return "version must be a non-empty string when present.";
  }
  if (reference.attributes === undefined) {
    return undefined;
  }
  if (
    typeof reference.attributes !== "object" ||
    reference.attributes === null ||
    Array.isArray(reference.attributes)
  ) {
    return "attributes must be an object when present.";
  }
  for (const [name, value] of Object.entries(reference.attributes)) {
    if (!allowedAttributes.includes(name)) {
      return `kind '${reference.kind}' does not support attribute '${name}'.`;
    }
    if (typeof value !== "string") {
      return `attribute '${name}' must be a string.`;
    }
  }
  return undefined;
}

function resolvedRuntimeReference(
  reference: CsharpProjectReference,
): RuntimeReferenceResult {
  return { kind: "resolved", reference: Object.freeze(reference) };
}

function rejectedRuntimeReference(
  index: number,
  reason: string,
  include: unknown,
): RuntimeReferenceResult {
  return {
    kind: "rejected",
    diagnostic: projectDiagnostic(
      "CSHARP_RUNTIME_REFERENCE_INVALID",
      `The C# target rejected runtime reference ${index}: ${reason}`,
      [
        `runtime.reference.index=${index}`,
        `runtime.reference.include=${String(include)}`,
      ],
    ),
  };
}

function canonicalProjectReferences(
  references: readonly CsharpProjectReference[],
  diagnostics: CsharpProjectIssue[],
): readonly CsharpProjectReference[] {
  const byIdentity = new Map<string, CsharpProjectReference>();
  for (const reference of references) {
    const identity = `${reference.kind}\u0000${reference.include}`;
    const existing = byIdentity.get(identity);
    if (existing !== undefined && !projectReferencesEqual(existing, reference)) {
      diagnostics.push(projectDiagnostic(
        "CSHARP_PROJECT_REFERENCE_CONFLICT",
        `C# project reference '${reference.include}' has incompatible '${reference.kind}' contracts.`,
        [
          `target.project.reference.kind=${reference.kind}`,
          `target.project.reference.include=${reference.include}`,
        ],
      ));
      continue;
    }
    byIdentity.set(identity, Object.freeze({ ...reference } as CsharpProjectReference));
  }
  return Object.freeze([...byIdentity.entries()]
    .sort(([left], [right]) => left.localeCompare(right, "en"))
    .map(([, reference]) => reference));
}

function projectReferencesEqual(
  left: CsharpProjectReference,
  right: CsharpProjectReference,
): boolean {
  if (left.kind !== right.kind || left.include !== right.include) {
    return false;
  }
  switch (left.kind) {
    case "project":
    case "framework":
      return true;
    case "package": {
      const candidate = right as Extract<CsharpProjectReference, { readonly kind: "package" }>;
      return left.version === candidate.version &&
        left.privateAssets === candidate.privateAssets &&
        left.includeAssets === candidate.includeAssets;
    }
    case "assembly": {
      const candidate = right as Extract<CsharpProjectReference, { readonly kind: "assembly" }>;
      return left.hintPath === candidate.hintPath;
    }
  }
}

function projectDiagnostic(
  code: string,
  message: string,
  evidence: readonly string[],
): CsharpProjectIssue {
  return {
    code,
    category: "error",
    source: "tsonic-csharp",
    message,
    evidence: Object.freeze(["target.capability=csharp.project-model", ...evidence]),
  };
}
