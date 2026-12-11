import type { Node, SourceFile } from "@tsonic/tsts";

export interface CsharpModuleInitializationIndex {
  dependenciesFor(sourceFile: SourceFile): readonly SourceFile[];
  requiresInitializer(sourceFile: SourceFile): boolean;
  isAsync(sourceFile: SourceFile): boolean;
  entrypointInitializer(): SourceFile | undefined;
  directCallableVisibility(declaration: Node): "public" | "internal" | undefined;
}
