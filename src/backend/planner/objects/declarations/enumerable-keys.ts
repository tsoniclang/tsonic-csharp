import type { CsharpTypeNode } from "../../../target-ast/roslyn/index.js";

export const csharpEnumerableKeysMethodName = "__tsonicObjectEnumerableKeys";
const stringType: CsharpTypeNode = { kind: "PredefinedType", name: "string" };
export const csharpEnumerableKeysType: CsharpTypeNode = {
  kind: "QualifiedName", left: { kind: "IdentifierName", name: "System" },
  name: "ReadOnlySpan", typeArguments: [stringType],
};
