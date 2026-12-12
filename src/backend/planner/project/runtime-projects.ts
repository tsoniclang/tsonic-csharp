import { createHash } from "node:crypto";
import { basename, posix } from "node:path";
import type { CsharpRuntimeSourceProject } from "../../../target-model/project/runtime.js";
import type { CsharpRuntimeProjectInstance } from "../../artifact-model/project/runtime.js";

export function planCsharpRuntimeProjects(runtimeSources: readonly CsharpRuntimeSourceProject[], framework: string): readonly CsharpRuntimeProjectInstance[] {
  const sources = new Map(runtimeSources.map(source => [source.projectPath, source]));
  const planned = new Map<string, CsharpRuntimeProjectInstance>();
  const visit = (sourcePath: string): CsharpRuntimeProjectInstance => {
    const cached = planned.get(sourcePath);
    if (cached !== undefined) return cached;
    const source = sources.get(sourcePath);
    if (source === undefined) throw new Error(`Missing classified runtime project '${sourcePath}'.`);
    const dependencies = Object.freeze(Object.fromEntries(Object.entries(source.dependencies).map(([name, path]) => [name, visit(path).path])));
    const identity = createHash("sha256").update(JSON.stringify([source.projectPath, source.propertiesPath, framework, dependencies])).digest("hex");
    const project = Object.freeze({
      path: posix.join(".tsonic", "runtime", framework, identity, basename(source.projectPath)),
      sourceProject: source.projectPath,
      sourceProperties: source.propertiesPath,
      framework,
      dependencies,
    });
    planned.set(sourcePath, project);
    return project;
  };
  for (const path of sources.keys()) visit(path);
  return Object.freeze([...planned.values()]);
}
