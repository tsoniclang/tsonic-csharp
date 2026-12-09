import type { CsharpTargetBinaryExecutionDriver } from "../../../target-model/types/model.js";
import type { CsharpExpression, CsharpStatement, CsharpTypeNode } from "../../target-ast/roslyn/index.js";

export function binaryExecutionDriverStatement(driver: Pick<CsharpTargetBinaryExecutionDriver, "runMethodName" | "runWithEntrypointMethodName">,
  declaringType: CsharpTypeNode, entryTask?: CsharpExpression): CsharpStatement {
  return {
    kind: "ExpressionStatement",
    expression: {
      kind: "InvocationExpression",
      callee: {
        kind: "SimpleMemberAccessExpression",
        receiver: declaringType,
        name: entryTask === undefined ? driver.runMethodName : driver.runWithEntrypointMethodName,
      },
      arguments: entryTask === undefined ? [] : [{ kind: "Argument", expression: entryTask }],
    },
  };
}
