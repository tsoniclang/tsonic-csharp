import { resolve } from "node:path";
import type { Node, SourceFile } from "@tsonic/tsts";
import type { TargetSourceProgram } from "@tsonic/target-api/source";
import {
  AsExpressionStatement,
  AsVariableDeclaration,
  AsVariableStatement,
  KindClassDeclaration,
  KindEmptyStatement,
  KindEnumDeclaration,
  KindExportDeclaration,
  KindFunctionDeclaration,
  KindImportDeclaration,
  KindInterfaceDeclaration,
  KindTypeAliasDeclaration,
  KindVariableStatement,
  SourceFile_FileName,
  sourceMayReadBeforeInitialization,
} from "@tsonic/target-api/source";
import type {
  CsharpAttributeApplicationIndex,
} from "../attributes/model.js";
import type {
  CsharpSafetyApplicationFactIndex,
} from "../safety/application-index.js";
import type {
  CsharpModuleInitializationIndex,
} from "./model.js";

interface CsharpModuleInitializationAnalysisInput {
  readonly sourceEvidence: import("../source-evidence/model.js").CsharpSourceEvidenceIndex;
  readonly source: TargetSourceProgram;
  readonly sourceFiles: readonly SourceFile[];
  readonly projectRoot: string;
  readonly entryPoint: string;
  readonly attributeApplications: CsharpAttributeApplicationIndex;
  readonly safetyApplications: CsharpSafetyApplicationFactIndex;
}

interface ModuleInitializationEntry {
  readonly sourceFile: SourceFile;
  readonly dependencies: readonly SourceFile[];
  readonly directRuntimeEffects: boolean;
}

export function analyzeCsharpModuleInitialization(
  input: CsharpModuleInitializationAnalysisInput,
): CsharpModuleInitializationIndex {
  const entries = new Map<string, ModuleInitializationEntry>();
  const directCallables = new WeakMap<Node, "public" | "internal">();
  for (const sourceFile of input.sourceFiles) {
    for (const statement of input.source.ast.statements(sourceFile)) {
      const declarations = AsVariableStatement(input.source.ast, statement)?.DeclarationList;
      if (declarations === undefined || input.source.ast.variableDeclarationKind(declarations) !== "const") continue;
      for (const declaration of input.source.ast.children(declarations)) {
        if (declaration === undefined || !input.source.ast.is.IsVariableDeclaration(declaration)) continue;
        const initializer = AsVariableDeclaration(input.source.ast, declaration)?.Initializer;
        if (initializer === undefined || !input.source.ast.is.IsArrowFunction(initializer)) continue;
        const summary = input.source.navigation.declarationUseSummary(declaration);
        if (summary.bindingWritten || summary.memberWritten ||
          summary.uses.some(use => use.role !== "call-target" && use.kind !== "type-only" && use.kind !== "source-linkage") ||
          sourceMayReadBeforeInitialization(declaration, input.source.ast, input.source.navigation)) continue;
        directCallables.set(declaration, summary.exported ? "public" : "internal");
      }
    }
    entries.set(normalizedFileName(input, sourceFile), Object.freeze({
      sourceFile,
      dependencies: Object.freeze(input.source.navigation
        .moduleDependencies(sourceFile)
        .map((dependency) => dependency.sourceFile)),
      directRuntimeEffects: sourceFileHasDirectRuntimeEffects(sourceFile, input),
    }));
  }
  const requiredByFile = new Map<string, boolean>();
  const asyncByFile = new Map<string, boolean>();
  for (const fileName of entries.keys()) {
    moduleRequiresInitialization(fileName, input, entries, requiredByFile, new Set());
    moduleRequiresAsyncInitialization(fileName, input, entries, asyncByFile, new Set());
  }
  const dependenciesByFile = new Map<string, readonly SourceFile[]>();
  for (const [fileName, entry] of entries) {
    dependenciesByFile.set(fileName, Object.freeze(entry.dependencies.filter(
      (dependency) => requiredByFile.get(normalizedFileName(input, dependency)) === true,
    )));
  }
  const entrypointFileName = normalizedPath(resolve(
    input.projectRoot,
    input.entryPoint,
  ));
  const index: CsharpModuleInitializationIndex = Object.freeze({
    dependenciesFor(sourceFile: SourceFile) {
      return dependenciesByFile.get(normalizedFileName(input, sourceFile)) ?? emptySourceFiles;
    },
    requiresInitializer(sourceFile: SourceFile) {
      return requiredByFile.get(normalizedFileName(input, sourceFile)) === true;
    },
    isAsync(sourceFile: SourceFile) {
      return asyncByFile.get(normalizedFileName(input, sourceFile)) === true;
    },
    entrypointInitializer() {
      return entries.get(entrypointFileName)?.sourceFile;
    },
    directCallableVisibility(declaration: Node) {
      return directCallables.get(declaration);
    },
  });
  return index;
}

function sourceFileHasDirectRuntimeEffects(
  sourceFile: SourceFile,
  input: CsharpModuleInitializationAnalysisInput,
): boolean {
  for (const statement of input.source.ast.statements(sourceFile)) {
    if (statement === undefined) {
      return true;
    }
    if (isErasedCompileTimeStatement(statement, input)) {
      continue;
    }
    switch (input.source.ast.kindName(statement)) {
      case KindImportDeclaration:
      case KindTypeAliasDeclaration:
      case KindExportDeclaration:
      case KindInterfaceDeclaration:
      case KindEnumDeclaration:
      case KindFunctionDeclaration:
      case KindClassDeclaration:
      case KindEmptyStatement:
        continue;
      case KindVariableStatement:
        if (variableStatementHasInitializer(statement, input)) {
          return true;
        }
        continue;
      default:
        return true;
    }
  }
  return false;
}

function isErasedCompileTimeStatement(
  statement: Node,
  input: CsharpModuleInitializationAnalysisInput,
): boolean {
  const expression = AsExpressionStatement(input.source.ast, statement)?.Expression;
  if (expression === undefined) {
    return false;
  }
  if (input.sourceEvidence.isCompileTimeMetadata(expression)) return true;
  if (input.attributeApplications.isErasedSubject(expression)) {
    return true;
  }
  const safety = input.safetyApplications.operationForSubject(expression);
  return safety?.kind === "safety-builder" ||
    safety?.kind === "unsafe-context" && safety.fact.kind === "remaining-block";
}

function variableStatementHasInitializer(
  statement: Node,
  input: CsharpModuleInitializationAnalysisInput,
): boolean {
  const declarationList = AsVariableStatement(
    input.source.ast,
    statement,
  )?.DeclarationList;
  if (declarationList === undefined) {
    return true;
  }
  return input.source.ast.children(declarationList).some((node) =>
    node !== undefined &&
    input.source.ast.is.IsVariableDeclaration(node) &&
    !input.sourceEvidence.isCompileTimeMetadata(node) &&
    AsVariableDeclaration(input.source.ast, node)?.Initializer !== undefined);
}

function moduleRequiresInitialization(
  fileName: string,
  input: CsharpModuleInitializationAnalysisInput,
  entries: ReadonlyMap<string, ModuleInitializationEntry>,
  cache: Map<string, boolean>,
  visiting: Set<string>,
): boolean {
  const cached = cache.get(fileName);
  if (cached !== undefined) {
    return cached;
  }
  const entry = entries.get(fileName);
  if (entry === undefined || visiting.has(fileName)) {
    return false;
  }
  visiting.add(fileName);
  const required = entry.directRuntimeEffects || entry.dependencies.some(
    (dependency) => moduleRequiresInitialization(
      normalizedFileName(input, dependency),
      input,
      entries,
      cache,
      visiting,
    ),
  );
  visiting.delete(fileName);
  cache.set(fileName, required);
  return required;
}

function moduleRequiresAsyncInitialization(
  fileName: string,
  input: CsharpModuleInitializationAnalysisInput,
  entries: ReadonlyMap<string, ModuleInitializationEntry>,
  cache: Map<string, boolean>,
  visiting: Set<string>,
): boolean {
  const cached = cache.get(fileName);
  if (cached !== undefined) {
    return cached;
  }
  const entry = entries.get(fileName);
  if (entry === undefined || visiting.has(fileName)) {
    return false;
  }
  visiting.add(fileName);
  const async = input.source.navigation.moduleHasTopLevelAwait(entry.sourceFile) ||
    entry.dependencies.some((dependency) => moduleRequiresAsyncInitialization(
      normalizedFileName(input, dependency),
      input,
      entries,
      cache,
      visiting,
    ));
  visiting.delete(fileName);
  cache.set(fileName, async);
  return async;
}

function normalizedFileName(
  input: CsharpModuleInitializationAnalysisInput,
  sourceFile: SourceFile,
): string {
  return normalizedPath(SourceFile_FileName(input.source.ast, sourceFile));
}

function normalizedPath(path: string): string {
  return path.split("\\").join("/");
}

const emptySourceFiles: readonly SourceFile[] = Object.freeze([]);
