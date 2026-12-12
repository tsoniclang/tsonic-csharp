import type { CsharpProjectClassifications } from "../../../analysis/project/model.js";
import type { CsharpProjectFile, CsharpProjectPlan } from "../../artifact-model/project/model.js";
import { planCsharpRuntimeProjects } from "./runtime-projects.js";

export type {
  CsharpProjectFile,
  CsharpProjectPlan,
  CsharpProjectProperty,
  CsharpProjectReference,
} from "../../artifact-model/project/model.js";
export function readNamespace(input: { readonly program: { readonly project: { readonly namespace: string } } }): string {
  return input.program.project.namespace;
}

interface ProjectInput {
  readonly project: CsharpProjectClassifications;
  readonly configuration: { readonly targetFramework: string };
}

interface ProjectOptions {
  readonly allowUnsafeBlocks?: boolean;
  readonly startupObject?: string;
}

export function planCsharpProject(
  input: ProjectInput,
  options: ProjectOptions = {},
): CsharpProjectPlan {
  const project = input.project.project;
  if (project.kind === "user-owned") {
    return Object.freeze({ kind: "user-owned", projectFile: project.projectFile });
  }
  return Object.freeze({
    kind: "generated",
    project: planCsharpProjectFile(input, options),
  });
}

export function planCsharpProjectFile(
  input: ProjectInput,
  options: ProjectOptions = {},
): CsharpProjectFile {
  const { assemblyName, references, runtimeSources } = input.project;
  const runtimeProjects = planCsharpRuntimeProjects(runtimeSources, input.configuration.targetFramework);
  const properties = [...input.project.properties];
  if (options.allowUnsafeBlocks === true) properties.push({ name: "AllowUnsafeBlocks", value: "true" });
  if (options.startupObject !== undefined) properties.push({ name: "StartupObject", value: options.startupObject });
  return Object.freeze({
    sdk: "Microsoft.NET.Sdk",
    path: `${assemblyName}.csproj`,
    properties: Object.freeze(properties.map(property => Object.freeze(property))),
    references: Object.freeze(
      [...references, ...runtimeProjects.map((project) => ({ kind: "project" as const, include: project.path }))]
        .map((reference) => Object.freeze(reference)),
    ),
    runtimeProjects,
  });
}
