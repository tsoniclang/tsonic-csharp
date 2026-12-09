import type { CsharpMethodDeclaration, CsharpStatement, CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import { qualifiedCsharpType } from "../types/csharp-type-primitives.js";

function globalType(namespace: string, name: string): CsharpTypeNode {
  return { kind: "AliasQualifiedName", alias: "global", name: qualifiedCsharpType(namespace, name) };
}

export function moduleInitializerMethod(name: string, statements: readonly CsharpStatement[]): CsharpMethodDeclaration {
  return {
    kind: "MethodDeclaration",
    name,
    modifiers: ["internal", "static"],
    attributes: [{
      type: globalType("System.Runtime.CompilerServices", "ModuleInitializerAttribute"),
    }, {
      type: globalType("System.Diagnostics.CodeAnalysis", "SuppressMessageAttribute"),
      arguments: [{
        kind: "Argument", expression: { kind: "LiteralExpression", value: "Usage" },
      }, {
        kind: "Argument", expression: { kind: "LiteralExpression", value: "CA2255" },
      }],
    }],
    returnType: { kind: "PredefinedType", name: "void" },
    parameters: [],
    body: { kind: "Block", statements },
  };
}
