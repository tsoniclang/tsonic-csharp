import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import type { TargetRuntimeContributions, TargetRuntimeReference } from "@tsonic/target-api/artifacts";
import type { CsharpRuntimeProjectSource } from "../../target-model/project/runtime.js";

function runtimeSource(project: string, properties: string,
  dependencies: CsharpRuntimeProjectSource["dependencies"] = undefined): CsharpRuntimeProjectSource {
  let projectPath: string | undefined;
  let propertiesPath: string | undefined;
  return Object.freeze({
    get projectPath() { return projectPath ??= fileURLToPath(import.meta.resolve(project)); },
    get propertiesPath() { return propertiesPath ??= fileURLToPath(import.meta.resolve(properties)); },
    ...(dependencies === undefined ? {} : { dependencies }),
  });
}

export const csharpCoreRuntimeSource = runtimeSource(
  "@tsonic/csharp-runtime/runtime.csproj", "@tsonic/csharp-runtime/runtime.props");

export const csharpJsRuntimeSource = runtimeSource(
  "@tsonic/csharp-js/runtime.csproj", "@tsonic/csharp-js/runtime.props",
  Object.freeze({ TsonicCsharpRuntimeProject: csharpCoreRuntimeSource }));

export function csharpRuntimeSourceContributions(source: CsharpRuntimeProjectSource): TargetRuntimeContributions {
  const active = new Set<CsharpRuntimeProjectSource>();
  const visited = new Set<CsharpRuntimeProjectSource>();
  const references: TargetRuntimeReference[] = [];
  const visit = (entry: CsharpRuntimeProjectSource): void => {
    if (visited.has(entry)) return;
    if (active.has(entry)) throw new Error("C# runtime source project dependencies contain a cycle.");
    const { projectPath, propertiesPath } = entry;
    validatePath(projectPath, ".csproj");
    validatePath(propertiesPath, ".props");
    active.add(entry);
    const attributes: Record<string, string> = { DirectoryBuildPropsPath: propertiesPath };
    for (const [name, dependency] of Object.entries(entry.dependencies ?? {}).sort(([left], [right]) => left.localeCompare(right))) {
      if (!/^Tsonic[A-Za-z0-9_]+Project$/u.test(name)) throw new Error(`Invalid C# runtime dependency property '${name}'.`);
      visit(dependency);
      attributes[name] = dependency.projectPath;
    }
    references.push(Object.freeze({ kind: "csharp-source-project", include: projectPath, attributes: Object.freeze(attributes) }));
    active.delete(entry);
    visited.add(entry);
  };
  visit(source);
  return Object.freeze({ references: Object.freeze(references) });
}

function validatePath(path: string, extension: string): void {
  if (!isAbsolute(path) || !path.endsWith(extension) || /[\r\n\0]/u.test(path)) {
    throw new Error(`C# runtime source must be an absolute '${extension}' path: '${path}'.`);
  }
}
