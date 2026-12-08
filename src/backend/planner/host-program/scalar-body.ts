import type { HostProgram, MirOperand } from "@tsonic/host";
import { optionalValueDomainOf } from "@tsonic/host";
import { csharpSourcePrimitiveCsharpRender } from "../../../target-model/types/scalar-representation.js";
import { qualifiedCsharpType } from "../types/csharp-type-primitives.js";
import type {
  CsharpBinaryOperatorToken, CsharpBlock, CsharpExpression, CsharpParameter, CsharpStatement, CsharpTypeNode,
} from "../../target-ast/roslyn/index.js";

type PublishedBody = HostProgram["modules"][number]["bodies"][number];
type MirBody = Extract<PublishedBody, { readonly kind: "selected" }>["mir"];
type MirBlock = MirBody["blocks"][number];
type Terminator = MirBlock["terminator"];
type Call = Extract<Terminator, { readonly kind: "call" }>;
type MirConstant = MirBody["constants"][number];
type MirPlace = MirBody["places"][number];
type MirStatement = MirBlock["statements"][number];
type Type = MirBody["result"];
type Types = HostProgram["index"]["types"];
type Signature = Types["signatures"][number];
type Origin = MirBlock["origin"];

export interface ScalarBodyNames {
  readonly staticField: (definition: Extract<MirPlace["base"], { readonly kind: "static" }>["definition"]) => CsharpExpression | null;
  readonly callee: (call: Call) => CsharpExpression | null;
}

type Refused = { readonly kind: "unsupported"; readonly origin: Origin; readonly operation: string };

export type ScalarBodyPlan =
  | { readonly kind: "complete"; readonly parameters: readonly CsharpParameter[]; readonly returnType: CsharpTypeNode;
      readonly block: CsharpBlock; readonly unsafe: boolean }
  | Refused;

const name = (value: string): CsharpExpression => ({ kind: "IdentifierName", name: value });
const localName = (local: MirBody["locals"][number]["id"]): string => `local${local}`;
const label = (target: MirBlock["id"]): string => `block${target}`;
const jump = (target: MirBlock["id"]): CsharpStatement => ({ kind: "GotoStatement", label: label(target) });
const content = (statements: readonly CsharpStatement[]): CsharpBlock => ({ kind: "Block", statements });
const refuse = (origin: Origin, operation: string): Refused => ({ kind: "unsupported", origin, operation });
const systemType = (type: string): CsharpTypeNode => ({
  kind: "AliasQualifiedName", alias: "global", name: qualifiedCsharpType("System", type),
});

function scalarTypeSpelling(types: Types, type: Type): string | null {
  const term = types.terms[type];
  if (term?.kind === "intrinsic" && term.intrinsic === "void") return "void";
  if (term?.kind !== "primitive") return null;
  const render = csharpSourcePrimitiveCsharpRender(term.primitive);
  return render.kind === "predefined" ? render.name : null;
}

function optionalScalar(types: Types, type: Type): Type | null {
  const term = types.terms[type];
  if (term?.kind !== "optional") return null;
  const value = types.terms[term.value];
  if (value?.kind === "primitive") return scalarTypeSpelling(types, term.value) === null ? null : term.value;
  const selected = optionalValueDomainOf(term, id => types.terms[id] ?? null);
  return selected.kind === "optional-value" && (selected.payload === "boolean" || selected.payload === "pointer") ? selected.present : null;
}

function absenceType(types: Types, type: Type): boolean {
  const term = types.terms[type];
  return term?.kind === "intrinsic" && term.intrinsic === "absence";
}

export function scalarType(types: Types, type: Type): CsharpTypeNode | null {
  let current = type;
  let levels = 0;
  let nullable = false;
  for (;;) {
    const present = optionalScalar(types, current);
    if (present !== null && types.terms[present]?.kind !== "pointer") {
      if (levels !== 0) return null;
      current = present;
      nullable = true;
      break;
    }
    const term = types.terms[present ?? current];
    if (term?.kind !== "pointer") break;
    if (levels === types.terms.length) return null;
    levels += 1;
    current = term.pointee;
  }
  const spelling = scalarTypeSpelling(types, current);
  if (spelling === null) return null;
  let syntax: CsharpTypeNode = { kind: "PredefinedType", name: spelling };
  for (; levels > 0; levels -= 1) syntax = { kind: "PointerType", pointee: syntax };
  return nullable ? { kind: "NullableType", inner: syntax } : syntax;
}

function constant(types: Types, row: MirConstant): CsharpExpression | null {
  if (row.value.kind !== "literal") return null;
  const value = row.value.value;
  if (value.kind === "absence") return optionalScalar(types, row.type) !== null || absenceType(types, row.type)
    ? { kind: "LiteralExpression", value: null } : null;
  const carrier = scalarTypeSpelling(types, row.type);
  const term = types.terms[row.type];
  if (value.kind === "boolean" && (carrier === "bool" || term?.kind === "literal" && term.value.kind === "boolean"
    && scalarTypeSpelling(types, term.base) === "bool")) return { kind: "LiteralExpression", value: value.value };
  if (value.kind !== "number" || value.value.denominator !== 1n ||
    (carrier !== "int" && carrier !== "long")) return null;
  const integer = value.value.numerator;
  const negative = integer < 0n;
  const magnitude = (negative ? -integer : integer).toString();
  const expression: CsharpExpression = carrier === "int"
    ? { kind: "NumericLiteralExpression", value: magnitude }
    : { kind: "IntegerLiteralExpression", digits: magnitude, suffix: "L" };
  return negative ? { kind: "PrefixUnaryExpression", operatorToken: { kind: "MinusToken" }, operand: expression } : expression;
}

function checkedOptionalSource(body: MirBody, types: Types, id: MirPlace["id"]): CsharpExpression | null {
  const place = body.places[id];
  if (place === undefined) return null;
  const view = place.base;
  if (view.kind !== "checked" || view.projection.kind !== "refined" || view.place >= id) return null;
  const parent = body.places[view.place];
  return parent?.base.kind === "local" && optionalScalar(types, parent.storage) === place.storage
    ? name(localName(parent.base.local)) : null;
}

function placeOf(body: MirBody, types: Types, names: ScalarBodyNames, id: MirPlace["id"], access: "read" | "location"): CsharpExpression | null {
  const place = body.places[id];
  if (place === undefined) return null;
  const { base } = place;
  if (base.kind === "local") return name(localName(base.local));
  if (base.kind === "static") return names.staticField(base.definition);
  const selected = checkedOptionalSource(body, types, id);
  if (selected === null || types.terms[place.storage]?.kind === "pointer") return selected;
  return access === "location" ? null : { kind: "InvocationExpression", arguments: [],
    callee: { kind: "SimpleMemberAccessExpression", receiver: selected, name: "GetValueOrDefault" } };
}

function operandOf(body: MirBody, types: Types, names: ScalarBodyNames, operand: MirOperand): CsharpExpression | null {
  if (operand.kind === "place") return placeOf(body, types, names, operand.place, "read");
  const row = body.constants[operand.constant];
  return row === undefined ? null : constant(types, row);
}

function assignment(destination: CsharpExpression, value: CsharpExpression): CsharpStatement {
  return { kind: "ExpressionStatement", expression: {
    kind: "AssignmentExpression", operatorToken: { kind: "EqualsToken" }, left: destination, right: value,
  } };
}

function signedComparisonToken(operator: string): CsharpBinaryOperatorToken | null {
  switch (operator) {
    case "==": case "===": return { kind: "EqualsEqualsToken" };
    case "!=": case "!==": return { kind: "ExclamationEqualsToken" };
    case "<": return { kind: "LessThanToken" };
    case "<=": return { kind: "LessThanEqualsToken" };
    case ">": return { kind: "GreaterThanToken" };
    case ">=": return { kind: "GreaterThanEqualsToken" };
    default: return null;
  }
}

function scalarStatement(statement: MirStatement, body: MirBody, types: Types, names: ScalarBodyNames): CsharpStatement | Refused | null {
  if (statement.kind === "storage-live" || statement.kind === "storage-dead") return null;
  if (statement.kind !== "assign") return refuse(statement.origin, statement.kind);
  const destination = placeOf(body, types, names, statement.place, "location");
  if (destination === null) return refuse(statement.origin, "assignment location");
  const value = statement.value;
  if (value.kind === "use") {
    const selected = operandOf(body, types, names, value.operand);
    return selected === null ? refuse(statement.origin, "assignment operand") : assignment(destination, selected);
  }
  if (value.kind === "address-of") {
    const operand = placeOf(body, types, names, value.place, "location");
    return operand === null ? refuse(statement.origin, "native address location") : assignment(destination,
      { kind: "PrefixUnaryExpression", operatorToken: { kind: "AmpersandToken" }, operand });
  }
  if (value.kind === "convert") {
    const { operation, execution } = value.operation.decision;
    if (operation.kind !== "conversion" || operation.to !== value.to || execution.kind !== "pure" ||
      operation.embedding.kind !== "conversion" || operation.embedding.check.kind !== "none")
      return refuse(statement.origin, value.kind);
    const { from, to, embedding } = operation;
    const source = types.terms[from];
    const target = optionalScalar(types, to);
    const sameCarrier = embedding.conversion === "literal-fit" && source?.kind === "literal" &&
      source.value.kind === "boolean" && source.base === to && scalarTypeSpelling(types, to) === "bool"
      || target !== null && (embedding.conversion === "absence" && absenceType(types, from)
        || embedding.conversion === "union-injection" && from === target);
    const expression = sameCarrier ? operandOf(body, types, names, value.operand) : null;
    return expression === null ? refuse(statement.origin, value.kind) : assignment(destination, expression);
  }
  if (value.kind !== "binary") return refuse(statement.origin, value.kind);
  const decision = value.operation.decision;
  const operation = decision.operation;
  if (decision.execution.kind !== "pure") return refuse(statement.origin, "binary operation");
  const signedScalar = (carrier: string): boolean => carrier === "int32" || carrier === "int64";
  const wrappingAdd = operation.kind === "native-operator" && signedScalar(operation.carrier) && operation.operator === "+";
  const comparison = operation.kind === "native-operator" && signedScalar(operation.carrier) ||
    operation.kind === "mixed-integer-comparison" && signedScalar(operation.left) && signedScalar(operation.right)
    ? signedComparisonToken(operation.operator) : null;
  const [firstType, secondType] = decision.operands;
  const presence = operation.kind === "absence-test" && firstType !== undefined && secondType !== undefined &&
    (optionalScalar(types, firstType) !== null && absenceType(types, secondType) ||
      optionalScalar(types, secondType) !== null && absenceType(types, firstType));
  const operatorToken: CsharpBinaryOperatorToken | null = wrappingAdd ? { kind: "PlusToken" }
    : presence ? { kind: operation.negated ? "ExclamationEqualsToken" : "EqualsEqualsToken" } : comparison;
  if (operatorToken === null) return refuse(statement.origin, "binary operation");
  const left = operandOf(body, types, names, value.left);
  const right = operandOf(body, types, names, value.right);
  if (left === null || right === null) return refuse(statement.origin, "binary operands");
  const expression: CsharpExpression = { kind: "BinaryExpression", left, right, operatorToken };
  return assignment(destination, wrappingAdd ? { kind: "UncheckedExpression", expression } : expression);
}

function scalarEnd(end: Terminator, body: MirBody, types: Types, names: ScalarBodyNames,
  next: MirBlock["id"] | undefined): readonly CsharpStatement[] | Refused {
  switch (end.kind) {
    case "goto": return end.target === next ? [] : [jump(end.target)];
    case "return": {
      if (end.value === null) return [{ kind: "ReturnStatement" }];
      const operand = operandOf(body, types, names, end.value);
      return operand === null ? refuse(end.origin, "return operand") : [{ kind: "ReturnStatement", expression: operand }];
    }
    case "switch": {
      if (end.targets.length === 0) return end.otherwise === next ? [] : [jump(end.otherwise)];
      const [target] = end.targets;
      const key = target === undefined ? undefined : body.constants[target.constant];
      const subject = operandOf(body, types, names, end.operand);
      if (end.targets.length !== 1 || target === undefined || key?.value.kind !== "literal" || subject === null)
        return refuse(end.origin, "scalar branch");
      let test = subject;
      let yes = target.target;
      let no = end.otherwise;
      if (key.value.value.kind === "boolean") {
        if (!key.value.value.value) {
          yes = end.otherwise;
          no = target.target;
        }
      } else {
        const storage = end.operand.kind === "place" ? body.places[end.operand.place]?.storage : body.constants[end.operand.constant]?.type;
        if (key.value.value.kind !== "absence" || storage === undefined || optionalScalar(types, storage) === null)
          return refuse(end.origin, "scalar branch");
        test = { kind: "BinaryExpression", left: subject, operatorToken: { kind: "EqualsEqualsToken" },
          right: { kind: "LiteralExpression", value: null } };
      }
      const condition: CsharpExpression = yes === next
        ? { kind: "PrefixUnaryExpression", operatorToken: { kind: "ExclamationToken" }, operand: test } : test;
      return [{ kind: "IfStatement", condition, thenBody: content([jump(yes === next ? no : yes)]) },
        ...yes !== next && no !== next ? [jump(no)] : []];
    }
    case "call": {
      if (end.receiver !== null || end.unwind.kind !== "escape") return refuse(end.origin, "scalar direct call transfer");
      const callee = names.callee(end);
      if (callee === null) return refuse(end.origin, "scalar direct callee");
      const arguments_: { readonly kind: "Argument"; readonly expression: CsharpExpression }[] = [];
      for (const argument of end.arguments) {
        if (argument.kind !== "value" || argument.passing !== "by-value") return refuse(end.origin, "scalar by-value argument");
        const expression = operandOf(body, types, names, argument.operand);
        if (expression === null) return refuse(end.origin, "scalar argument operand");
        arguments_.push({ kind: "Argument", expression });
      }
      const expression: CsharpExpression = { kind: "InvocationExpression", callee, arguments: arguments_ };
      const destination = end.destination === null ? null : placeOf(body, types, names, end.destination, "location");
      if (end.destination !== null && destination === null) return refuse(end.origin, "scalar result location");
      return [destination === null ? { kind: "ExpressionStatement", expression } : assignment(destination, expression),
        ...end.next === next ? [] : [jump(end.next)]];
    }
    case "invoke": {
      const { operation } = end.operation.decision;
      if ((operation.kind !== "pointer-read" && operation.kind !== "pointer-write") || end.unwind.kind !== "none")
        return refuse(end.origin, "scalar invocation");
      const [address, value] = end.operands;
      const pointer = address === undefined ? null : operandOf(body, types, names, address);
      if (pointer === null) return refuse(end.origin, "pointer operand");
      const location: CsharpExpression = { kind: "PrefixUnaryExpression", operatorToken: { kind: "AsteriskToken" }, operand: pointer };
      let statement: CsharpStatement;
      if (operation.kind === "pointer-read") {
        const destination = end.destination === null ? null : placeOf(body, types, names, end.destination, "location");
        if (destination === null) return refuse(end.origin, "pointer read result");
        statement = assignment(destination, location);
      } else {
        const supplied = value === undefined ? null : operandOf(body, types, names, value);
        if (supplied === null) return refuse(end.origin, "pointer store operand");
        statement = assignment(location, supplied);
      }
      return [statement, ...end.next === next ? [] : [jump(end.next)]];
    }
    case "check": {
      const original = checkedOptionalSource(body, types, end.place);
      if (original === null || end.unwind.kind !== "escape" && end.unwind.kind !== "abort")
        return refuse(end.origin, "scalar presence check");
      const failed: CsharpStatement = end.unwind.kind === "escape"
        ? { kind: "ThrowStatement", expression: { kind: "ObjectCreationExpression",
          type: systemType("NullReferenceException"), arguments: [] } }
        : { kind: "ExpressionStatement", expression: { kind: "InvocationExpression",
          callee: { kind: "SimpleMemberAccessExpression", receiver: systemType("Environment"), name: "FailFast" },
          arguments: [{ kind: "Argument", expression: { kind: "LiteralExpression", value: "An absent native value was used." } }] } };
      return [{ kind: "IfStatement", condition: { kind: "BinaryExpression", left: original, operatorToken: { kind: "EqualsEqualsToken" },
        right: { kind: "LiteralExpression", value: null } }, thenBody: content([failed]) }, ...end.next === next ? [] : [jump(end.next)]];
    }
    default: return refuse(end.origin, end.kind);
  }
}

export function planScalarBody(body: MirBody, signature: Signature, types: Types, names: ScalarBodyNames): ScalarBodyPlan {
  const entry = body.entries[0];
  const header = body.blocks[0];
  if (entry === undefined || header === undefined) throw new Error("A selected body must carry its entry.");
  if (body.entries.length !== 1 || signature.parameters.length !== entry.provided ||
    signature.typeParameters.length !== 0 || signature.kind !== "call" || signature.receiver !== null)
    return refuse(header.origin, "scalar call signature");
  const result = scalarType(types, signature.result);
  if (result === null || signature.result !== body.result) return refuse(header.origin, "scalar return type");
  const formals = new Map<number, CsharpParameter>();
  const variables: CsharpStatement[] = [];
  let unsafe = result.kind === "PointerType";
  for (const local of body.locals) {
    const type = scalarType(types, local.storage);
    if (type === null || type.kind === "PredefinedType" && type.name === "void") return refuse(local.origin, "scalar local carrier");
    unsafe ||= type.kind === "PointerType";
    if (local.role.kind === "parameter" && local.mode === "by-value") {
      const formal = signature.parameters[local.role.index];
      if (formal?.kind !== "required" || formal.passing !== "by-value" || formal.type !== local.storage)
        return refuse(local.origin, "scalar formal storage");
      formals.set(local.role.index, { name: localName(local.id), type });
    } else if (local.mode === "local") {
      variables.push({ kind: "LocalDeclarationStatement", name: localName(local.id), type });
    } else return refuse(local.origin, "scalar local passing mode");
  }
  const parameters: CsharpParameter[] = [];
  for (const [index] of signature.parameters.entries()) {
    const parameter = formals.get(index);
    if (parameter === undefined) return refuse(header.origin, "scalar formal location");
    parameters.push(parameter);
  }
  const targets = new Set<string>();
  if (entry.block !== header.id) targets.add(label(entry.block));
  const statements = new Map<MirBlock["id"], readonly CsharpStatement[]>();
  for (const [index, block] of body.blocks.entries()) {
    const emitted: CsharpStatement[] = [];
    for (const statement of block.statements) {
      const plan = scalarStatement(statement, body, types, names);
      if (plan?.kind === "unsupported") return plan;
      if (plan !== null) emitted.push(plan);
    }
    const end = scalarEnd(block.terminator, body, types, names, body.blocks[index + 1]?.id);
    if ("kind" in end) return end;
    unsafe ||= block.terminator.kind === "invoke";
    emitted.push(...end);
    for (const row of end) {
      if (row.kind === "GotoStatement") targets.add(row.label);
      else if (row.kind === "IfStatement") for (const branch of row.thenBody.statements) {
        if (branch.kind === "GotoStatement") targets.add(branch.label);
      }
    }
    statements.set(block.id, emitted);
  }
  if (entry.block !== header.id) variables.push(jump(entry.block));
  for (const [id, rows] of statements) {
    if (!targets.has(label(id))) variables.push(...rows);
    else variables.push({ kind: "LabeledStatement", name: label(id), statement: { kind: "Block", body: content(rows) } });
  }
  return { kind: "complete", parameters, returnType: result, block: content(variables), unsafe };
}
