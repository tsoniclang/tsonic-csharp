import type { CsharpExpression, CsharpStatement, CsharpTypeNode } from "../../target-ast/roslyn/index.js";

export function binaryExecutionDriverStatement(declaringType: CsharpTypeNode, methodName: string,
  entryTask?: CsharpExpression): CsharpStatement {
  return {
    kind: "ExpressionStatement",
    expression: {
      kind: "InvocationExpression",
      callee: {
        kind: "SimpleMemberAccessExpression",
        receiver: declaringType,
        name: methodName,
      },
      arguments: entryTask === undefined ? [] : [{ kind: "Argument", expression: entryTask }],
    },
  };
}
