import type { CsharpOutputSourceFile } from "../artifact-model/output.js";
import type { CsharpProjectFile } from "../artifact-model/project/model.js";
import type { CsharpRuntimeProjectInstance } from "../artifact-model/project/runtime.js";
import { printCsharpCompilationUnit } from "../../print/source/index.js";
import { printCsharpProjectFile } from "../../print/project/csharp-project.js";
import { printCsharpRuntimeProject } from "../../print/project/csharp-runtime-project.js";

export function renderCsharpSource(unit: CsharpOutputSourceFile["unit"]): string {
  return "#nullable enable annotations\n" + printCsharpCompilationUnit(unit);
}

export function renderCsharpProject(project: CsharpProjectFile): string {
  return printCsharpProjectFile(project);
}

export function renderCsharpRuntimeProject(project: CsharpRuntimeProjectInstance): string {
  return printCsharpRuntimeProject(project);
}
