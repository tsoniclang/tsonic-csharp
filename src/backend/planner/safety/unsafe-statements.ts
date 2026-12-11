import type {
  CsharpBlock,
  CsharpCatchClause,
  CsharpForInitializer,
  CsharpStatement,
  CsharpSwitchLabel,
  CsharpSwitchSection,
} from "../../target-ast/roslyn/index.js";
import {
  csharpTypeRequiresUnsafe,
} from "../types/target-type-unsafe.js";
import {
  expressionRequiresUnsafe,
  optionalExpressionRequiresUnsafe,
} from "./unsafe-expressions.js";
import {
  optionalTypeRequiresUnsafe,
} from "./unsafe-type-members.js";

export function optionalBlockRequiresUnsafe(block: CsharpBlock | undefined): boolean {
  return block !== undefined && blockRequiresUnsafe(block);
}

export function blockRequiresUnsafe(block: CsharpBlock): boolean {
  return block.statements.some((statement) =>
    statementRequiresUnsafe(statement)
  );
}

function statementRequiresUnsafe(
  statement: CsharpStatement,
): boolean {
  switch (statement.kind) {
    case "ReturnStatement":
      return optionalExpressionContainsUnsafe(statement.expression);
    case "YieldReturnStatement":
      return expressionContainsUnsafe(statement.expression);
    case "YieldBreakStatement":
      return false;
    case "ExpressionStatement":
      return expressionContainsUnsafe(statement.expression);
    case "LocalDeclarationStatement":
      return csharpTypeRequiresUnsafe(statement.type) ||
        optionalExpressionContainsUnsafe(statement.initializer);
    case "Block":
      return blockRequiresUnsafe(statement.body);
    case "UnsafeStatement":
      return false;
    case "ThrowStatement":
      return optionalExpressionContainsUnsafe(statement.expression);
    case "LabeledStatement":
      return statementRequiresUnsafe(statement.statement);
    case "SwitchStatement":
      return expressionContainsUnsafe(statement.expression) ||
        statement.sections.some((section) =>
          switchSectionContainsUnsafe(section)
        );
    case "TryStatement":
      return blockRequiresUnsafe(statement.tryBody) ||
        optionalCatchContainsUnsafe(statement.catchClause) ||
        optionalBlockRequiresUnsafe(statement.finallyBody);
    case "ForEachStatement":
      return csharpTypeRequiresUnsafe(statement.itemType) || expressionContainsUnsafe(statement.collection) ||
        blockRequiresUnsafe(statement.body);
    case "LocalFunctionStatement":
      return csharpTypeRequiresUnsafe(statement.returnType) ||
        statement.parameters.some(parameter => csharpTypeRequiresUnsafe(parameter.type)) || blockRequiresUnsafe(statement.body);
    case "IfStatement":
      return expressionContainsUnsafe(statement.condition) ||
        blockRequiresUnsafe(statement.thenBody) ||
        optionalBlockRequiresUnsafe(statement.elseBody);
    case "WhileStatement":
      return expressionContainsUnsafe(statement.condition) ||
        blockRequiresUnsafe(statement.body);
    case "DoStatement":
      return blockRequiresUnsafe(statement.body) ||
        expressionContainsUnsafe(statement.condition);
    case "ForStatement":
      return optionalForInitializerContainsUnsafe(statement.initializer) ||
        optionalExpressionContainsUnsafe(statement.condition) ||
        (statement.incrementors ?? []).some(expression => expressionContainsUnsafe(expression)) ||
        blockRequiresUnsafe(statement.body);
    case "GotoSwitchStatement":
      return switchLabelContainsUnsafe(statement.label);
    case "BreakStatement":
    case "ContinueStatement":
    case "GotoStatement":
    case "EmptyStatement":
      return false;
  }
}

function expressionContainsUnsafe(
  expression: Parameters<typeof expressionRequiresUnsafe>[0],
): boolean {
  return expressionRequiresUnsafe(expression, blockRequiresUnsafe);
}

function optionalExpressionContainsUnsafe(
  expression: Parameters<typeof optionalExpressionRequiresUnsafe>[0],
): boolean {
  return optionalExpressionRequiresUnsafe(expression, blockRequiresUnsafe);
}

function switchSectionContainsUnsafe(
  section: CsharpSwitchSection,
): boolean {
  return switchLabelContainsUnsafe(section.label) ||
    section.statements.some((statement) =>
      statementRequiresUnsafe(statement)
    );
}

function switchLabelContainsUnsafe(
  label: CsharpSwitchLabel,
): boolean {
  return label.kind === "CaseSwitchLabel" &&
    expressionContainsUnsafe(label.expression);
}

function optionalCatchContainsUnsafe(
  catchClause: CsharpCatchClause | undefined,
): boolean {
  return catchClause !== undefined &&
    (optionalTypeRequiresUnsafe(catchClause.variableType) || blockRequiresUnsafe(catchClause.body));
}

function optionalForInitializerContainsUnsafe(
  initializer: CsharpForInitializer | undefined,
): boolean {
  if (initializer === undefined) {
    return false;
  }
  return initializer.kind === "Expression"
    ? expressionContainsUnsafe(initializer.expression)
    : initializer.locals.some((local) =>
      csharpTypeRequiresUnsafe(local.type) ||
        optionalExpressionContainsUnsafe(local.initializer)
    );
}
