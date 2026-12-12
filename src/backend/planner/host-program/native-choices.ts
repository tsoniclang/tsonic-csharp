import type { HostProgram } from "@tsonic/host";
import { visitNativeSum } from "@tsonic/host";
import type { CsharpExpression, CsharpSwitchExpressionArm, CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import { callStatic, identifier, nullForgiving } from "../expressions/csharp-expression-builders.js";
import { systemType } from "../types/csharp-type-primitives.js";
import { sameCsharpType } from "../types/csharp-type-equality.js";

type Types = HostProgram["index"]["types"];
type Type = Extract<HostProgram["modules"][number]["bodies"][number], { readonly kind: "selected" }>["mir"]["result"];
type DeclaredType = Extract<Types["terms"][number], { readonly kind: "declared" }>;

export interface NativeStorageNames {
  readonly type: (type: Type) => CsharpTypeNode | null;
  readonly unionCases: (type: Type) => readonly CsharpTypeNode[] | null;
  readonly nominalHolding: (type: DeclaredType) => "by-reference" | "in-place" | null;
}

type ChoiceNames = NativeStorageNames & { readonly generated: (stem: string) => string };

export function isManagedReferenceStorage(term: Types["terms"][number] | undefined, type: CsharpTypeNode,
  nominalHolding: NativeStorageNames["nominalHolding"]): boolean {
  return type.kind !== "NullableType" && (type.kind === "ArrayType" || type.kind === "PredefinedType" && type.name === "string"
    || term?.kind === "callable" || term?.kind === "declared" && nominalHolding(term) === "by-reference");
}

export function referenceIdentity(left: CsharpExpression, right: CsharpExpression, negated: boolean): CsharpExpression {
  const equals = callStatic(systemType("Object"), "ReferenceEquals", [left, right]);
  return negated ? { kind: "PrefixUnaryExpression", operatorToken: { kind: "ExclamationToken" }, operand: equals } : equals;
}

export function compareChoices(types: Types, names: ChoiceNames, first: Type, second: Type, left: CsharpExpression, right: CsharpExpression,
  selected: Type | null, negated: boolean): CsharpExpression | null {
  const leftUnion = names.unionCases(first) !== null;
  const rightUnion = names.unionCases(second) !== null;
  if (!leftUnion && !rightUnion || (selected === null) !== (leftUnion && rightUnion)) return null;
  const storage = types.terms[leftUnion ? first : second];
  const sum = storage?.kind === "optional" ? types.terms[storage.value] : storage;
  const payload = (operand: CsharpExpression, union: boolean): CsharpExpression =>
    union ? { kind: "SimpleMemberAccessExpression", receiver: operand, name: "Value" } : operand;
  const arms: CsharpSwitchExpressionArm[] = [];
  const outcome = visitNativeSum(sum, member => types.terms[member], () => true, (member, alternative, family) => {
    if (selected !== null && selected !== member) return "continue";
    const type = names.type(member);
    if (type === null) return "unavailable";
    const reference = family === "object" || family === "function";
    if (reference && !isManagedReferenceStorage(alternative, type, names.nominalHolding)) return "unavailable";
    const lhs = names.generated(`leftCase${arms.length}`);
    const rhs = names.generated(`rightCase${arms.length}`);
    arms.push({
      pattern: { kind: "TuplePattern", elements: [
        leftUnion ? { kind: "DeclarationPattern", type, designation: lhs } : { kind: "VarPattern", designation: lhs },
        rightUnion ? { kind: "DeclarationPattern", type, designation: rhs } : { kind: "VarPattern", designation: rhs },
      ] },
      expression: reference ? referenceIdentity(identifier(lhs), identifier(rhs), negated)
        : { kind: "BinaryExpression", left: identifier(lhs), right: identifier(rhs),
          operatorToken: { kind: negated ? "ExclamationEqualsToken" : "EqualsEqualsToken" } },
    });
    return "continue";
  });
  if (outcome === "resource-stop" || outcome === "unavailable" || arms.length === 0) return null;
  if (types.terms[first]?.kind === "optional" && types.terms[second]?.kind === "optional") {
    const absent: CsharpSwitchExpressionArm["pattern"] = { kind: "ConstantPattern", expression: { kind: "LiteralExpression", value: null } };
    arms.push({ pattern: { kind: "TuplePattern", elements: [absent, absent] }, expression: { kind: "LiteralExpression", value: !negated } });
  }
  arms.push({ pattern: { kind: "DiscardPattern" }, expression: { kind: "LiteralExpression", value: negated } });
  return { kind: "SwitchExpression", expression: { kind: "TupleExpression", elements: [payload(left, leftUnion), payload(right, rightUnion)] }, arms };
}

export function transferChoice(types: Types, names: ChoiceNames, operand: CsharpExpression, from: Type, to: Type,
  projection: boolean): CsharpExpression | null {
  const source = names.type(from);
  const target = names.type(to);
  if (source === null || target === null) return null;
  if (sameCsharpType(source, target)) return operand;
  const inputs = names.unionCases(from);
  const outputs = names.unionCases(to);
  if (inputs === null) {
    const sourceTerm = types.terms[from];
    if (projection || sourceTerm?.kind !== "optional" || outputs === null || types.terms[to]?.kind !== "optional") return null;
    const present = names.type(sourceTerm.value);
    if (present === null) return null;
    const designation = names.generated("present");
    return { kind: "SwitchExpression", expression: operand, arms: [
      { pattern: { kind: "ConstantPattern", expression: { kind: "LiteralExpression", value: null } },
        expression: { kind: "DefaultExpression", type: target } },
      { pattern: { kind: "DeclarationPattern", type: present, designation }, expression: identifier(designation) },
    ] };
  }
  const payload: CsharpExpression = { kind: "SimpleMemberAccessExpression", receiver: operand, name: "Value" };
  if (outputs === null) return projection ? { kind: "CastExpression", type: target, expression: nullForgiving(payload) } : null;
  const cases = projection ? outputs : inputs;
  const arms: CsharpSwitchExpressionArm[] = [
    { pattern: { kind: "ConstantPattern", expression: { kind: "LiteralExpression", value: null } },
      expression: { kind: "DefaultExpression", type: target } },
  ];
  for (const [index, type] of cases.entries()) {
    const designation = names.generated(`alternative${index}`);
    arms.push(index === cases.length - 1
      ? { pattern: { kind: "VarPattern", designation }, expression: { kind: "CastExpression", type, expression: identifier(designation) } }
      : { pattern: { kind: "DeclarationPattern", type, designation }, expression: identifier(designation) });
  }
  return { kind: "SwitchExpression", expression: payload, arms };
}
