import type { HostProgram, MirOperand } from "@tsonic/host";
import { fixedFormalCount, visitNativeSum, nativeStringUnionBaseOf, optionalValueDomainOf } from "@tsonic/host";
import { parseFiniteNumberLiteral } from "../../../target-model/syntax/literal-values.js";
import { csharpSourcePrimitiveCsharpRender } from "../../../target-model/types/scalar-representation.js";
import { csharpBigIntegerTargetType, csharpNeverTargetType } from "../../../target-model/types/scalar-types.js";
import { csharpArgumentPassing } from "../../../target-model/types/argument-passing.js";
import { csharpManagedDelegateName } from "../../../target-model/types/delegates.js";
import { assign as assignment, identifier as name, nullForgiving } from "../expressions/csharp-expression-builders.js";
import type { NativeStorageNames } from "./native-choices.js";
import { compareChoices, isManagedReferenceStorage, referenceIdentity, transferChoice } from "./native-choices.js";
import { qualifiedCsharpType, systemType } from "../types/csharp-type-primitives.js";
import { csharpTupleExpression, csharpTupleType } from "../types/csharp-tuples.js";
import { csharpQualifiedStaticOwner, csharpTypeFromTargetTypeRef } from "../types/target-type-rendering.js";
import { csharpTypeRequiresUnsafe } from "../types/target-type-unsafe.js";
import { selectedMemberExpression } from "../types/native-forwarding.js";
import { objectShapeMemberTargetName } from "../../../policy/types/objects/object-shape-policy/construction.js";
import { assembleNativeBlocks, blockLabel, cleanupLabel, jumpTo, nativeProtectionOf } from "./protected-control.js";
import type { LocalAccess, NativeProtection } from "./protected-control.js";
import { emitInterpolation } from "./interpolation.js";
import { nativeTaskType } from "./native-task.js";
import type { NativeInterpolation } from "./interpolation.js";
import type {
  CsharpArgument, CsharpLambdaParameter, CsharpSwitchExpressionArm, CsharpBinaryOperatorToken, CsharpBlock, CsharpExpression, CsharpParameter, CsharpStatement, CsharpTypeNode, CsharpTypeParameter,
} from "../../target-ast/roslyn/index.js";

type PublishedBody = HostProgram["modules"][number]["bodies"][number];
type MirBody = Extract<PublishedBody, { readonly kind: "selected" }>["mir"];
type MirBlock = MirBody["blocks"][number];
type MirLocal = MirBody["locals"][number];
type Entry = MirBody["entries"][number];
type Terminator = MirBlock["terminator"];
type Call = Extract<Terminator, { readonly kind: "call" }>;
type MirConstant = MirBody["constants"][number];
type MirPlace = MirBody["places"][number];
type MirStatement = MirBlock["statements"][number];
type UnaryValue = Extract<Extract<MirStatement, { kind: "assign" }>["value"], { kind: "unary" }>;
type Type = MirBody["result"];
type Types = HostProgram["index"]["types"];
type Signature = Types["signatures"][number];
type Origin = MirBlock["origin"];
type DeclaredType = Extract<Types["terms"][number], { readonly kind: "declared" }>;
export type PropertyShape = Extract<Types["terms"][number], { readonly kind: "shape" }>;
export interface PropertyApplication {
  readonly kind: "property-contract";
  readonly elements: readonly { readonly kind: "required" | "optional"; readonly type: Type }[];
  readonly apply: (arguments_: readonly CsharpTypeNode[]) => CsharpTypeNode;
}
type DeclaredSyntaxOf = (type: DeclaredType) => CsharpTypeNode | null;
type ShapeOf = (shape: PropertyShape) => PropertyApplication | null;
type TypeSyntaxByBinder = ReadonlyMap<DeclaredType["definition"], CsharpTypeNode>;
type PlaceProjection = Extract<MirPlace["base"], { readonly kind: "place" }>["projection"];
type FormalField = Extract<PlaceProjection, { readonly kind: "initialization-field" }>;

export interface ScalarClassAllocation {
  readonly type: CsharpTypeNode;
  readonly arguments: readonly MirOperand[];
  readonly next: MirBlock["id"];
}

interface ScalarObjectAllocation {
  readonly type: CsharpTypeNode;
  readonly fields: ReadonlyMap<DeclaredType["definition"], string> | null;
}

export interface ScalarBodyNames extends NativeStorageNames {
  readonly formals: ReadonlyMap<number, string>;
  readonly methodParameters: readonly CsharpTypeParameter[];
  readonly classTest: (owner: DeclaredType["definition"]) => CsharpTypeNode | null;
  readonly readonlyView: (from: PropertyShape, to: PropertyShape) => boolean;
  readonly objectAllocation: (storage: Type, keys: readonly string[] | null, at: MirBlock["terminator"]["tir"]) => ScalarObjectAllocation | null;
  readonly propertyKeyMethod: (shape: PropertyShape) => string | undefined;
  readonly hasKeyDemand: boolean;
  readonly receiver: Type | null;
  readonly addressWidth: 32 | 64 | null;
  readonly layoutValue: (constant: MirConstant["id"]) => bigint | undefined;
  readonly taskCompletion: (type: Type) => Type | undefined;
  readonly field: (projection: Extract<Extract<MirPlace["base"], { readonly kind: "place" }>["projection"],
    { readonly kind: "field" }>, receiver: Type, storage: Type) => string | null;
  readonly formalField: (projection: FormalField, receiver: Type, storage: Type) => string | null;
  readonly classAllocation: (block: MirBlock) => ScalarClassAllocation | null;
  readonly staticField: (definition: Extract<MirPlace["base"], { readonly kind: "static" }>["definition"]) => CsharpExpression | null;
  readonly callee: (call: Call, provided: number) => ScalarCallTarget | null;
  readonly delegateEntry: (instance: Extract<PublishedBody, { readonly kind: "selected" }>["instance"], provided: number,
    receiver: CsharpExpression | null, inputs: readonly Type[]) => {
      readonly callee: CsharpExpression;
      readonly captures: Extract<PublishedBody, { readonly kind: "selected" }>["tir"]["captures"];
    } | null;
}

type ScalarAccess = ScalarBodyNames & {
  readonly allocateObject: (local: MirLocal, storage: Type, receiver: MirPlace["id"], at: MirBlock["terminator"]["tir"]) => CsharpTypeNode | null;
  readonly initializationField: (receiver: MirPlace["id"], declaration: DeclaredType["definition"]) => string | null;
  readonly generated: (stem: string) => string;
  readonly labelOf: (name: string) => string;
  readonly placementPrefix: (block: MirBlock["id"]) => string;
  readonly local: (local: MirLocal["id"], access: LocalAccess) => CsharpExpression | null;
  readonly localName: (local: MirLocal["id"]) => string;
};

export interface NativeArrayInputView {
  readonly position: number;
  readonly type: CsharpTypeNode;
}

export type ScalarCallTarget = (
  | { readonly kind: "invoke"; readonly member: CsharpExpression; readonly returnsLocation: boolean; readonly defaults?: readonly CsharpArgument[];
      readonly argumentNames?: readonly string[] }
  | { readonly kind: "joined-initializer"; readonly render: (scope: NativeJoinedPlacement) => ScalarBodyPlan }
  | { readonly kind: "construct"; readonly type: CsharpTypeNode; readonly defaults?: readonly CsharpArgument[] }
  | { readonly kind: "base-invoke"; readonly name: string; readonly typeArguments: readonly CsharpTypeNode[] }
  | { readonly kind: "pre-base-default"; readonly member: CsharpExpression }
  | { readonly kind: "receiver-invoke"; readonly name: string; readonly typeArguments: readonly CsharpTypeNode[]; readonly returnsLocation: boolean;
      readonly declaringReceiver?: CsharpTypeNode; readonly defaults?: readonly CsharpArgument[] }
  | { readonly kind: "member"; readonly receiver: CsharpTypeNode | null; readonly name: string; readonly declaringReceiver?: CsharpTypeNode;
      readonly invocation: { readonly operation: "property-get" } |
        { readonly operation: "property-set" | "event-add" | "event-remove"; readonly valueParameterIndex: 0 };
      readonly discarded: CsharpTypeNode | null }
) & { readonly arrayInputViews?: readonly NativeArrayInputView[] };

type Refused = { readonly kind: "unsupported"; readonly origin: Origin; readonly operation: string };

interface IndexedAccess {
  readonly place: MirPlace["id"];
  readonly location: Extract<CsharpExpression, { readonly kind: "ElementAccessExpression" }>;
  readonly writable: boolean;
}

export type ScalarBodyPlan =
  | { readonly kind: "complete"; readonly parameters: readonly CsharpParameter[]; readonly returnType: CsharpTypeNode;
      readonly typeParameters: ScalarBodyNames["methodParameters"];
      readonly block: CsharpBlock; readonly unsafe: boolean; readonly async: "none" | "with-await" | "without-await";
      readonly initializer: { readonly kind: "base"; readonly arguments: readonly CsharpArgument[]; readonly beforeFields: readonly CsharpTypeNode[] | null }
        | { readonly kind: "this"; readonly arguments: readonly CsharpArgument[]; readonly next: Entry } | null }
  | Refused;

export interface NativeJoinedPlacement {
  readonly kind: "joined-initializer";
  readonly prefix: string;
  readonly captures: readonly CsharpArgument[];
  readonly receiver: CsharpExpression | null;
  readonly destination: CsharpExpression;
}

interface PlacedResult {
  readonly destination: CsharpExpression;
  readonly done: string;
}

const number = (value: number): CsharpExpression => ({ kind: "NumericLiteralExpression", value });
const plus = (left: CsharpExpression, right: CsharpExpression): CsharpExpression =>
  ({ kind: "BinaryExpression", left, right, operatorToken: { kind: "PlusToken" } });
const lengthOf = (receiver: CsharpExpression): CsharpExpression => ({ kind: "SimpleMemberAccessExpression", receiver, name: "Length" });
const lessThan = (left: CsharpExpression, right: CsharpExpression): CsharpExpression =>
  ({ kind: "BinaryExpression", left, right, operatorToken: { kind: "LessThanToken" } });
const localName = (local: MirBody["locals"][number]["id"]): string => `local${local}`;
const rangeLengthName = (start: MirBlock["id"]): string => `arrayRangeLength${start}`;
const content = (statements: readonly CsharpStatement[]): CsharpBlock => ({ kind: "Block", statements });

function absenceGuard(operand: CsharpExpression, throws: boolean): CsharpStatement {
  const failed: CsharpStatement = throws
    ? { kind: "ThrowStatement", expression: { kind: "ObjectCreationExpression",
      type: systemType("NullReferenceException"), arguments: [] } }
    : { kind: "ExpressionStatement", expression: { kind: "InvocationExpression",
      callee: { kind: "SimpleMemberAccessExpression", receiver: systemType("Environment"), name: "FailFast" },
      arguments: [{ kind: "Argument", expression: { kind: "LiteralExpression", value: "An absent native value was used." } }] } };
  return { kind: "IfStatement", condition: { kind: "BinaryExpression", left: operand, operatorToken: { kind: "EqualsEqualsToken" },
    right: { kind: "LiteralExpression", value: null } }, thenBody: content([failed]) };
}
const refuse = (origin: Origin, operation: string): Refused => ({ kind: "unsupported", origin, operation });
function* physicalBlocks(body: MirBody): Iterable<MirBlock["id"]> {
  for (const block of body.blocks) yield block.id;
}
const bigIntegerType = csharpQualifiedStaticOwner(csharpBigIntegerTargetType()) ?? null;

function bigIntegerStorage(types: Types, type: Type): boolean {
  const term = types.terms[type];
  const base = term?.kind === "literal" && term.value.kind === "bigint" ? types.terms[term.base] : term;
  return base?.kind === "intrinsic" && base.intrinsic === "bigint";
}

function scalarTypeSpelling(types: Types, type: Type): string | null {
  let term = types.terms[type];
  if (term?.kind === "intrinsic" && term.intrinsic === "void") return "void";
  if (term?.kind === "literal") {
    const base = types.terms[term.base];
    if (term.value.kind === "string" && base?.kind === "string") return "string";
    if (base?.kind !== "primitive" || !(term.value.kind === "boolean" && base.primitive === "bool"
      || term.value.kind === "number" && base.primitive === "float64")) return null;
    term = base;
  }
  if (term?.kind === "string") return "string";
  if (term?.kind === "union" && typeof nativeStringUnionBaseOf(term, null, id => types.terms[id], () => true) === "number") return "string";
  if (term?.kind !== "primitive") return null;
  const render = csharpSourcePrimitiveCsharpRender(term.primitive);
  return render.kind === "predefined" ? render.name : null;
}

function optionalScalar(types: Types, type: Type, refined: Type | null = null): Type | null {
  const term = types.terms[type];
  if (term?.kind !== "optional") return null;
  const value = types.terms[term.value];
  if (value?.kind === "array" || value?.kind === "primitive") return term.value;
  const selected = optionalValueDomainOf(term, id => types.terms[id] ?? null, () => true);
  if (selected.kind !== "optional-value" || (selected.payload !== "boolean" && selected.payload !== "pointer"
    && selected.payload !== "string" && selected.payload !== "callable")) return null;
  return selected.payload === "string" && selected.storage === refined ? refined : selected.present;
}

function optionalPayload(types: Types, type: Type, refined: Type | null = null): Type | null {
  const term = types.terms[type];
  const payload = term?.kind === "optional" ? types.terms[term.value] : undefined;
  return term?.kind === "optional" && (payload?.kind === "declared" || payload?.kind === "shape"
    || payload?.kind === "union" && term.value === refined)
    ? term.value : optionalScalar(types, type, refined);
}

function nullPattern(subject: CsharpExpression, union: boolean, negated: boolean): CsharpExpression {
  return { kind: "NullPatternExpression", negated, expression: union
    ? { kind: "SimpleMemberAccessExpression", receiver: subject, name: "Value" } : subject };
}

function absenceType(types: Types, type: Type): boolean {
  const term = types.terms[type];
  return term?.kind === "intrinsic" && term.intrinsic === "absence";
}

type UnionSyntaxOf = (term: Type) => CsharpTypeNode | null;

export function scalarType(types: Types, type: Type, nominal: DeclaredSyntaxOf, shapeOf: ShapeOf, unionOf: UnionSyntaxOf, parameters?: TypeSyntaxByBinder): CsharpTypeNode | null {
  return storageType(types, type, nominal, shapeOf, unionOf, true, parameters);
}

type StorageLevel = "pointer" | "array" | "nullable";
type TupleTerm = Extract<Types["terms"][number], { readonly kind: "tuple" }>;

function wrappedStorage(syntax: CsharpTypeNode, levels: StorageLevel[] | null): CsharpTypeNode {
  for (let level = levels?.pop(); level !== undefined; level = levels?.pop()) {
    syntax = level === "pointer" ? { kind: "PointerType", pointee: syntax } : level === "array"
      ? { kind: "ArrayType", elementType: syntax } : { kind: "NullableType", inner: syntax };
  }
  return syntax;
}

function storageType(types: Types, type: Type, nominal: DeclaredSyntaxOf, shapeOf: ShapeOf, unionOf: UnionSyntaxOf, delegate: boolean, parameters?: TypeSyntaxByBinder): CsharpTypeNode | null {
  let current = type;
  let levels: StorageLevel[] | null = null;
  let parents: { readonly type: Type; readonly term: TupleTerm | PropertyApplication; readonly elements: CsharpTypeNode[]; readonly levels: StorageLevel[] | null }[] | null = null;
  let open: Set<Type> | null = null;
  for (;;) {
    const present = optionalPayload(types, current);
    if (present !== null && types.terms[present]?.kind !== "pointer") {
      if (levels?.length === types.terms.length || levels?.[levels.length - 1] === "pointer") return null;
      (levels ??= []).push("nullable");
      current = present;
      continue;
    }
    const term = types.terms[present ?? current];
    if (term?.kind === "pointer" || term?.kind === "array") {
      if (levels?.length === types.terms.length || term.kind === "array" && levels?.[levels.length - 1] === "pointer") return null;
      (levels ??= []).push(term.kind);
      current = term.kind === "pointer" ? term.pointee : term.element;
      continue;
    }
    let syntax: CsharpTypeNode | null;
    if (term?.kind === "tuple" || term?.kind === "shape") {
      if (open?.has(current) === true) return null;
      const container = term.kind === "tuple" ? term : levels?.includes("pointer") ? null : shapeOf(term);
      if (container === null) return null;
      const first = container.elements[0];
      if (first !== undefined) {
        if (first.kind !== "required" && first.kind !== "optional") return null;
        (parents ??= []).push({ type: current, term: container, elements: [], levels });
        (open ??= new Set()).add(current);
        levels = null;
        current = first.type;
        continue;
      }
      syntax = container.kind === "tuple" ? csharpTupleType([]) : container.apply([]);
    } else if (term?.kind === "union" || term?.kind === "optional" && types.terms[term.value]?.kind === "union") {
      if (levels?.includes("pointer")) return null;
      const payload = term.kind === "union" ? current : term.value;
      syntax = scalarTypeSpelling(types, payload) === "string" ? { kind: "PredefinedType", name: "string" } : unionOf(payload);
    } else if (term?.kind === "intrinsic" && term.intrinsic === "never" && levels?.[levels.length - 1] === "array") {
      syntax = csharpTypeFromTargetTypeRef(csharpNeverTargetType(), undefined) ?? null;
    } else if (bigIntegerStorage(types, current)) {
      syntax = bigIntegerType;
    } else if (term?.kind === "primitive") {
      const render = csharpSourcePrimitiveCsharpRender(term.primitive);
      syntax = render.kind === "predefined" ? { kind: "PredefinedType", name: render.name }
        : { kind: "AliasQualifiedName", alias: "global", name: qualifiedCsharpType(render.usingNamespace, render.name) };
    } else {
      const spelling = scalarTypeSpelling(types, current);
      if (spelling === "void" && levels?.[levels.length - 1] === "array") return null;
      syntax = spelling === null
        ? levels?.includes("pointer") ? null : term?.kind === "declared" ? nominal(term)
          : term?.kind === "param" ? parameters?.get(term.parameter) ?? null
          : delegate ? managedDelegateType(types, current, nominal, shapeOf, unionOf, parameters) : null
        : { kind: "PredefinedType", name: spelling };
    }
    if (syntax === null) return null;
    syntax = wrappedStorage(syntax, levels);
    for (;;) {
      const parent = parents === null ? undefined : parents[parents.length - 1];
      if (parent === undefined) return syntax;
      const slot = parent.term.elements[parent.elements.length];
      if (slot === undefined || syntax.kind === "PredefinedType" && syntax.name === "void") return null;
      if (slot.kind === "optional" && syntax.kind !== "NullableType") return null;
      parent.elements.push(syntax);
      const next = parent.term.elements[parent.elements.length];
      if (next !== undefined) {
        if (next.kind !== "required" && next.kind !== "optional") return null;
        levels = null;
        current = next.type;
        break;
      }
      syntax = wrappedStorage(parent.term.kind === "tuple" ? csharpTupleType(parent.elements) : parent.term.apply(parent.elements), parent.levels);
      open?.delete(parent.type);
      parents?.pop();
    }
  }
}

function managedDelegateType(types: Types, type: Type, nominal: DeclaredSyntaxOf, shapeOf: ShapeOf, unionOf: UnionSyntaxOf, parameters?: TypeSyntaxByBinder): CsharpTypeNode | null {
  const callable = types.terms[type];
  if (callable?.kind !== "callable" || callable.calls.length !== 1 || callable.constructs.length !== 0) return null;
  const [endpoint] = callable.calls;
  const signature = endpoint === undefined ? undefined : types.signatures[endpoint];
  if (signature?.kind !== "call" || signature.receiver !== null || signature.typeParameters.length !== 0
    || signature.composition !== null || signature.parameters.length > 16) return null;
  const arguments_: CsharpTypeNode[] = [];
  for (const formal of signature.parameters) {
    if ((formal.kind !== "required" && formal.kind !== "optional") || formal.passing !== "by-value" || formal.initializer !== null
      || (formal.kind === "required" && formal.acceptsOmission)) return null;
    const type = storageType(types, formal.type, nominal, shapeOf, unionOf, false, parameters);
    if (type === null || type.kind === "PredefinedType" && type.name === "void" || csharpTypeRequiresUnsafe(type)) return null;
    if (formal.kind === "optional" && type.kind !== "NullableType") return null;
    arguments_.push(type);
  }
  const result = storageType(types, signature.result, nominal, shapeOf, unionOf, false, parameters);
  if (result === null || csharpTypeRequiresUnsafe(result)) return null;
  const returnsVoid = result.kind === "PredefinedType" && result.name === "void";
  if (!returnsVoid) arguments_.push(result);
  const syntax = qualifiedCsharpType("System", csharpManagedDelegateName(returnsVoid ? "System.Action" : "System.Func"), arguments_);
  return { kind: "AliasQualifiedName", alias: "global", name: syntax };
}

function signedIntegerLiteral(carrier: "int" | "long", integer: bigint): CsharpExpression {
  const negative = integer < 0n;
  const magnitude = (negative ? -integer : integer).toString();
  const expression: CsharpExpression = carrier === "int"
    ? { kind: "NumericLiteralExpression", value: magnitude }
    : { kind: "IntegerLiteralExpression", digits: magnitude, suffix: "L" };
  return negative ? { kind: "PrefixUnaryExpression", operatorToken: { kind: "MinusToken" }, operand: expression } : expression;
}

function unsignedIntegerLiteral(integer: bigint, suffix: "U" | "UL"): CsharpExpression {
  return { kind: "IntegerLiteralExpression", digits: integer.toString(), suffix };
}

function integerLiteral(carrier: string | null, integer: bigint, addressWidth: ScalarBodyNames["addressWidth"]): CsharpExpression | null {
  if (carrier === "int" || carrier === "long") return signedIntegerLiteral(carrier, integer);
  if (carrier === "uint" || carrier === "ulong") return integer < 0n ? null
    : unsignedIntegerLiteral(integer, carrier === "uint" ? "U" : "UL");
  if (carrier === "sbyte" || carrier === "byte" || carrier === "short" || carrier === "ushort")
    return { kind: "CastExpression", type: { kind: "PredefinedType", name: carrier }, expression: signedIntegerLiteral("int", integer) };
  if (carrier !== "nint" && carrier !== "nuint") return null;
  const unsigned = carrier === "nuint";
  const wide = unsigned ? integer > 0xffff_ffffn : integer < -0x8000_0000n || integer > 0x7fff_ffffn;
  const minimum = unsigned ? 0n : -0x8000_0000_0000_0000n;
  const maximum = unsigned ? 0xffff_ffff_ffff_ffffn : 0x7fff_ffff_ffff_ffffn;
  if (integer < minimum || integer > maximum || wide && addressWidth !== 64) return null;
  const expression: CsharpExpression = { kind: "CastExpression", type: { kind: "PredefinedType", name: carrier },
    expression: unsigned ? unsignedIntegerLiteral(integer, "UL")
      : signedIntegerLiteral("long", integer) };
  return wide ? { kind: "UncheckedExpression", expression } : expression;
}

function bigIntegerLiteral(integer: bigint): CsharpExpression | null {
  if (bigIntegerType === null) return null;
  const args: CsharpArgument[] = [];
  if (integer >= -(1n << 63n) && integer < (1n << 64n)) {
    args.push({ kind: "Argument", expression: integer < (1n << 63n)
      ? signedIntegerLiteral("long", integer) : unsignedIntegerLiteral(integer, "UL") });
  } else {
    const unsigned = integer > 0n;
    const width = unsigned ? 0 : Math.ceil(((~integer).toString(2).length + 1) / 8) * 8;
    const digits = (unsigned ? integer : BigInt.asUintN(width, integer)).toString(16);
    const bytes: Extract<CsharpExpression, { kind: "CollectionExpression" }>["elements"][number][] = [];
    for (let end = digits.length; end > 0; end -= 2) {
      const value = Number.parseInt(digits.slice(Math.max(end - 2, 0), end), 16);
      bytes.push({ kind: "ExpressionElement", expression: { kind: "LiteralExpression", value } });
    }
    args.push({ kind: "Argument", expression: { kind: "CollectionExpression", elements: bytes } },
      { kind: "Argument", expression: { kind: "LiteralExpression", value: unsigned } },
      { kind: "Argument", expression: { kind: "LiteralExpression", value: false } });
  }
  return { kind: "ObjectCreationExpression", type: bigIntegerType, arguments: args };
}

function renderLiteral(types: Types, storage: Type, value: Extract<MirConstant["value"], { kind: "literal" }>["value"],
  addressWidth: ScalarBodyNames["addressWidth"]): CsharpExpression | null {
  if (value.kind === "absence") return optionalPayload(types, storage) !== null || absenceType(types, storage)
    ? { kind: "LiteralExpression", value: null } : null;
  const carrier = scalarTypeSpelling(types, storage);
  if (value.kind === "boolean" && carrier === "bool") return { kind: "LiteralExpression", value: value.value };
  if (value.kind === "string" && carrier === "string") return { kind: "LiteralExpression", value: value.value };
  if (value.kind === "number" && carrier === "double") {
    const parsed = value.value.negativeZero ? -0 : parseFiniteNumberLiteral(value.token);
    return parsed === undefined ? null : { kind: "NumericLiteralExpression", value: parsed, suffix: "D" };
  }
  const integer = value.kind === "bigint" ? value.value
    : value.kind === "number" && value.value.denominator === 1n ? value.value.numerator : null;
  if (integer === null) return null;
  const term = types.terms[storage];
  if (value.kind === "bigint" && bigIntegerStorage(types, storage)) return bigIntegerLiteral(integer);
  if (term?.kind === "primitive" && (term.primitive === "int128" || term.primitive === "uint128")) {
    const word = (value: bigint): CsharpArgument => ({
      kind: "Argument", expression: unsignedIntegerLiteral(BigInt.asUintN(64, value), "UL"),
    });
    return { kind: "ObjectCreationExpression", type: systemType(csharpSourcePrimitiveCsharpRender(term.primitive).name),
      arguments: [word(integer >> 64n), word(integer)] };
  }
  return integerLiteral(carrier, integer, addressWidth);
}

function usesNativeLength(value: UnaryValue, types: Types): boolean {
  const { operation, operands, result } = value.operation.decision;
  const receiver = operands[0];
  const length = types.terms[result];
  return operation.kind === "string-extent" || operation.kind === "array-extent" && operation.holding === "by-reference"
    && receiver !== undefined && types.terms[receiver]?.kind === "array" && length?.kind === "primitive" && length.primitive === "int32";
}

function operationChecksPresence(body: MirBody, types: Types, block: MirBlock, check: Extract<Terminator, { kind: "check" }>): boolean {
  const next = body.blocks[check.next];
  if (next === undefined || next.tryPart?.region !== block.tryPart?.region || next.tryPart?.kind !== block.tryPart?.kind) return false;
  for (const statement of next.statements) {
    if (statement.kind === "storage-live" || statement.kind === "storage-dead") continue;
    return statement.kind === "assign" && body.places[statement.place]?.base.kind === "local"
      && statement.tir.body === check.tir.body && statement.tir.node === check.tir.node
      && statement.value.kind === "unary" && statement.value.operand.kind === "place"
      && statement.value.operand.place === check.place && usesNativeLength(statement.value, types);
  }
  const call = next.terminator;
  if (call.kind !== "call" || call.callee.kind !== "indirect" || call.callee.resolution.presence?.failure !== "unwind"
    || call.callee.operand.kind !== "place" || call.callee.operand.place !== check.place
    || call.tir.body !== check.tir.body || call.tir.node !== check.tir.node
    || !call.arguments.every(argument => argument.kind === "value" && (argument.operand.kind === "constant"
      || body.places[argument.operand.place]?.base.kind === "local"))) return false;
  const unwind = call.unwind;
  switch (check.unwind.kind) {
    case "escape": return unwind.kind === "escape";
    case "handler": return unwind.kind === "handler" && unwind.target === check.unwind.target && unwind.exception === check.unwind.exception;
    case "carry": return unwind.kind === "carry" && unwind.target === check.unwind.target && unwind.route === check.unwind.route;
    default: return false;
  }
}

function checkedOptionalSource(body: MirBody, types: Types, names: ScalarAccess, id: MirPlace["id"]): CsharpExpression | null {
  const place = body.places[id];
  if (place === undefined) return null;
  const view = place.base;
  if (view.kind !== "checked" || view.projection.kind !== "refined" || view.place >= id) return null;
  const parent = body.places[view.place];
  return parent?.base.kind === "local" && optionalPayload(types, parent.storage, place.storage) === place.storage
    ? names.local(parent.base.local, "read") : null;
}

function placeOf(body: MirBody, types: Types, names: ScalarAccess, id: MirPlace["id"], access: LocalAccess): CsharpExpression | null {
  const place = body.places[id];
  if (place === undefined) return null;
  const { base } = place;
  if (base.kind === "local") return names.local(base.local, access);
  if (base.kind === "static") return names.staticField(base.definition);
  if (base.kind === "place" && base.place < id) {
    const parent = body.places[base.place];
    if (parent === undefined) return null;
    const field = base.projection.kind === "field" ? names.field(base.projection, parent.storage, place.storage)
      : base.projection.kind === "initialization-field" ? names.formalField(base.projection, parent.storage, place.storage)
      : base.projection.kind === "element" && types.terms[parent.storage]?.kind === "tuple" ? `Item${base.projection.index + 1}` : null;
    if (field === null) return null;
    const receiver = placeOf(body, types, names, base.place, access === "write" ? "location" : access);
    return receiver === null ? null : { kind: "SimpleMemberAccessExpression", receiver, name: field };
  }
  const selected = checkedOptionalSource(body, types, names, id);
  const carrier = types.terms[place.storage];
  if (selected === null || carrier?.kind === "pointer") return selected;
  if (access !== "read") return null;
  if (scalarTypeSpelling(types, place.storage) === "string" || carrier?.kind === "callable" || carrier?.kind === "array" || carrier?.kind === "shape")
    return nullForgiving(selected);
  if (carrier?.kind === "union") return names.unionCases(place.storage) === null ? null : selected;
  if (carrier?.kind === "declared") {
    const holding = names.nominalHolding(carrier);
    if (holding === null) return null;
    if (holding === "by-reference") return nullForgiving(selected);
  }
  return { kind: "InvocationExpression", arguments: [],
    callee: { kind: "SimpleMemberAccessExpression", receiver: selected, name: "GetValueOrDefault" } };
}

type ReturnedLocationLocal = MirLocal & { readonly mode: "byref-readonly" | "byref-readwrite" };

function isReturnedLocationLocal(local: MirLocal | undefined): local is ReturnedLocationLocal {
  return local?.role.kind === "returned-location" && local.source === null && (local.mode === "byref-readonly" || local.mode === "byref-readwrite");
}

export function returnedLocationLocal(body: MirBody, destination: Call["destination"]): ReturnedLocationLocal | null {
  if (destination === null) return null;
  const place = body.places[destination];
  const local = place?.base.kind === "local" ? body.locals[place.base.local] : undefined;
  return isReturnedLocationLocal(local) ? local : null;
}

function operandOf(body: MirBody, types: Types, names: ScalarAccess, operand: MirOperand): CsharpExpression | null {
  if (operand.kind === "place") return placeOf(body, types, names, operand.place, "read");
  const row = body.constants[operand.constant];
  if (row === undefined) return null;
  if (row.value.kind === "number-constant") {
    if (scalarTypeSpelling(types, row.type) !== "double") return null;
    const name = row.value.constant;
    return { kind: "SimpleMemberAccessExpression", receiver: { kind: "PredefinedType", name: "double" },
      name: name === "NaN" ? "NaN" : name === "POSITIVE_INFINITY" ? "PositiveInfinity"
        : name === "NEGATIVE_INFINITY" ? "NegativeInfinity" : name === "MAX_VALUE" ? "MaxValue" : "Epsilon" };
  }
  if (row.value.kind === "native-default") {
    const type = names.type(row.type);
    if (type === null) return null;
    const annotated = type.kind === "IdentifierName" || type.kind === "QualifiedName" || type.kind === "AliasQualifiedName"
      || type.kind === "ArrayType" || type.kind === "PredefinedType" && (type.name === "string" || type.name === "object");
    return { kind: "DefaultExpression", type, ...(annotated ? { nullForgiving: true } : {}) };
  }
  if (row.value.kind !== "observation") return row.value.kind === "literal"
    ? renderLiteral(types, row.type, row.value.value, names.addressWidth) : null;
  const selected = names.layoutValue(row.id);
  if (selected === undefined) return null;
  const carrier = scalarTypeSpelling(types, row.type);
  return carrier === "double" ? { kind: "NumericLiteralExpression", value: selected.toString(), suffix: "D" }
    : integerLiteral(carrier, selected, names.addressWidth);
}

function savedIterationOperand(body: MirBody, operand: MirOperand, type: Type): boolean {
  if (operand.kind !== "place") return false;
  const place = body.places[operand.place];
  const local = place?.base.kind === "local" ? body.locals[place.base.local] : undefined;
  return local?.role.kind === "temporary" && local.mode === "local" && place?.storage === type;
}

function isInt32(types: Types, type: Type): boolean {
  const row = types.terms[type];
  return row?.kind === "primitive" && row.primitive === "int32";
}

function stringSearchPosition(body: MirBody, types: Types, names: ScalarAccess, receiver: CsharpExpression,
  operand: MirOperand, type: Type): CsharpExpression | null {
  const storage = types.terms[type];
  if (storage?.kind === "intrinsic" && storage.intrinsic === "absence") return number(0);
  const present = storage?.kind === "optional" ? storage.value : type;
  const term = types.terms[present];
  const base = term?.kind === "literal" ? types.terms[term.base] : term;
  const supplied = operandOf(body, types, names, operand);
  if (base?.kind !== "primitive" || supplied === null) return null;
  const position: CsharpExpression = storage?.kind === "optional" ? { kind: "InvocationExpression",
    callee: { kind: "SimpleMemberAccessExpression", receiver: supplied, name: "GetValueOrDefault" }, arguments: [] } : supplied;
  const cast = (native: CsharpTypeNode, expression: CsharpExpression): CsharpExpression => ({ kind: "CastExpression", type: native, expression });
  const floating = base.primitive === "float16" || base.primitive === "float32" || base.primitive === "float64";
  const value = floating && base.primitive !== "float64" ? cast({ kind: "PredefinedType", name: "double" }, position) : position;
  const length = lengthOf(receiver);
  const widerUnsigned = base.primitive === "uint32" || base.primitive === "uint64" || base.primitive === "uint128" || base.primitive === "native-uint";
  const native = widerUnsigned ? names.type(present) : null;
  if (widerUnsigned && native === null) return null;
  const upper = native === null ? length : cast(native, length);
  return { kind: "ConditionalExpression", condition: lessThan(number(0), value), whenFalse: number(0),
    whenTrue: { kind: "ConditionalExpression", condition: lessThan(value, upper), whenFalse: length,
      whenTrue: cast({ kind: "PredefinedType", name: "int" }, value) } };
}

function codePointWidth(receiver: CsharpExpression, cursor: CsharpExpression): CsharpExpression {
  const following = plus(cursor, number(1));
  const surrogate = (method: "IsHighSurrogate" | "IsLowSurrogate", index: CsharpExpression): CsharpExpression => ({
    kind: "InvocationExpression", callee: { kind: "SimpleMemberAccessExpression", receiver: systemType("Char"), name: method },
    arguments: [{ kind: "Argument", expression: { kind: "ElementAccessExpression", receiver, arguments: [index] } }],
  });
  const and = (left: CsharpExpression, right: CsharpExpression): CsharpExpression =>
    ({ kind: "BinaryExpression", left, right, operatorToken: { kind: "AmpersandAmpersandToken" } });
  return { kind: "ConditionalExpression",
    condition: and(and(surrogate("IsHighSurrogate", cursor), lessThan(following, lengthOf(receiver))), surrogate("IsLowSurrogate", following)),
    whenTrue: number(2), whenFalse: number(1) };
}

function indexedAccess(body: MirBody, types: Types, names: ScalarAccess, selected: MirPlace["id"], readOnly: boolean): IndexedAccess | null {
  const place = body.places[selected];
  if (place === undefined) return null;
  const base = place.base;
  if (base.kind !== "checked" || base.projection.kind !== "index") return null;
  const parent = body.places[base.place];
  if (parent?.base.kind !== "local") return null;
  const carrier = types.terms[parent.storage];
  if (carrier?.kind !== "array" || carrier.element !== place.storage) return null;
  const index = operandOf(body, types, names, base.projection.operand);
  const receiver = names.local(parent.base.local, "read");
  if (index === null || receiver === null) return null;
  return { place: selected, writable: !readOnly && !carrier.readonly, location: {
    kind: "ElementAccessExpression", receiver, arguments: [index],
  } };
}

function equalityToken(operator: string): CsharpBinaryOperatorToken | null {
  switch (operator) {
    case "==": case "===": return { kind: "EqualsEqualsToken" };
    case "!=": case "!==": return { kind: "ExclamationEqualsToken" };
    default: return null;
  }
}

function numericComparisonToken(operator: string): CsharpBinaryOperatorToken | null {
  switch (operator) {
    case "<": return { kind: "LessThanToken" };
    case "<=": return { kind: "LessThanEqualsToken" };
    case ">": return { kind: "GreaterThanToken" };
    case ">=": return { kind: "GreaterThanEqualsToken" };
    default: return equalityToken(operator);
  }
}

function signedInteger(carrier: string): boolean {
  return carrier === "int32" || carrier === "int64";
}

function arithmeticToken(operator: string): CsharpBinaryOperatorToken | null {
  switch (operator) {
    case "+": return { kind: "PlusToken" };
    case "-": return { kind: "MinusToken" };
    case "*": return { kind: "AsteriskToken" };
    default: return null;
  }
}

function floatingArithmeticToken(operator: string): CsharpBinaryOperatorToken | null {
  if (operator === "/") return { kind: "SlashToken" };
  if (operator === "%") return { kind: "PercentToken" };
  return arithmeticToken(operator);
}

function integerBitwiseToken(operator: string): CsharpBinaryOperatorToken | null {
  switch (operator) {
    case "&": return { kind: "AmpersandToken" };
    case "|": return { kind: "BarToken" };
    case "^": return { kind: "CaretToken" };
    case "<<": return { kind: "LessThanLessThanToken" };
    case ">>": return { kind: "GreaterThanGreaterThanToken" };
    case ">>>": return { kind: "GreaterThanGreaterThanGreaterThanToken" };
    default: return null;
  }
}

function scalarStatement(statement: MirStatement, body: MirBody, types: Types, names: ScalarAccess,
  indexed: IndexedAccess | null): CsharpStatement | Refused | null {
  if (statement.kind === "storage-live" || statement.kind === "storage-dead" || statement.kind === "array-finish") return null;
  if (statement.kind === "initialize-property") {
    const receiver = placeOf(body, types, names, statement.receiver, "read");
    const value = operandOf(body, types, names, statement.operand);
    const storage = body.places[statement.receiver]?.storage;
    if (receiver === null || value === null || storage === undefined)
      return refuse(statement.origin, "the selected native object initializer slot");
    const name = statement.slot.kind === "field" ? names.initializationField(statement.receiver, statement.slot.declaration)
      : objectShapeMemberTargetName(statement.slot.name);
    return name === null ? refuse(statement.origin, "the selected native object initializer slot")
      : assignment({ kind: "SimpleMemberAccessExpression", receiver, name }, value);
  }
  if (statement.kind === "array-element" || statement.kind === "array-range") {
    if (indexed !== null) return refuse(statement.origin, "managed array check without an immediate element access");
    const start = body.blocks[statement.start]?.terminator;
    if (start?.kind !== "array-start") return refuse(statement.origin, "array construction start");
    const backing = placeOf(body, types, names, start.place, "location");
    if (backing === null) return refuse(statement.origin, "array construction backing");
    const length = name(names.generated(rangeLengthName(statement.start)));
    if (statement.kind === "array-element") {
      const value = operandOf(body, types, names, statement.operand);
      if (value === null) return refuse(statement.origin, "array element operand");
      const part = statement.part;
      const index: CsharpExpression = start.range === null || part < start.range.part ? number(part)
        : part === 1 ? length : { kind: "UncheckedExpression", expression: plus(length, number(part - 1)) };
      return assignment({ kind: "ElementAccessExpression", receiver: backing, arguments: [index] }, value);
    }
    const range = start.range === null ? null : operandOf(body, types, names, start.range.operand);
    if (range === null) return refuse(statement.origin, "array spread range");
    return { kind: "ExpressionStatement", expression: { kind: "InvocationExpression",
      callee: { kind: "SimpleMemberAccessExpression", receiver: systemType("Array"), name: "Copy" },
      arguments: [range, number(0), backing, number(statement.part), length].map(expression => ({ kind: "Argument", expression })),
    } };
  }
  const value = statement.value;
  const indexedWrite = indexed !== null && value.kind === "use" && statement.place === indexed.place && indexed.writable;
  const indexedRead = indexed !== null && (value.kind === "use" || value.kind === "convert")
    && value.operand.kind === "place" && value.operand.place === indexed.place;
  if (indexed !== null && indexedRead === indexedWrite)
    return refuse(statement.origin, "managed array check without an immediate element access");
  const destination = indexedWrite ? indexed.location : placeOf(body, types, names, statement.place, "write");
  if (destination === null) return refuse(statement.origin, "assignment location");
  if (value.kind === "aggregate" && value.aggregate.kind === "tuple") {
    const type = names.type(value.type);
    if (type === null) return refuse(statement.origin, "tuple storage");
    const elements: CsharpExpression[] = [];
    for (const operand of value.aggregate.elements) {
      const selected = operandOf(body, types, names, operand);
      if (selected === null) return refuse(statement.origin, "tuple element");
      elements.push(selected);
    }
    return assignment(destination, csharpTupleExpression(elements, type));
  }
  if (value.kind === "use") {
    const selected = indexedRead ? indexed.location : operandOf(body, types, names, value.operand);
    return selected === null ? refuse(statement.origin, "assignment operand") : assignment(destination, selected);
  }
  if (value.kind === "address-of") {
    const operand = placeOf(body, types, names, value.place, "location");
    return operand === null ? refuse(statement.origin, "native address location") : assignment(destination,
      { kind: "PrefixUnaryExpression", operatorToken: { kind: "AmpersandToken" }, operand });
  }
  if (value.kind === "convert") {
    const { operation, execution } = value.operation.decision;
    if (execution.kind !== "pure") return refuse(statement.origin, value.kind);
    if ((operation.kind !== "conversion" && operation.kind !== "native-sum-projection") || operation.to !== value.to)
      return refuse(statement.origin, value.kind);
    if (operation.kind === "native-sum-projection" || operation.embedding.kind === "conversion"
      && operation.embedding.conversion === "native-sum-transfer" && operation.embedding.check.kind === "none") {
      const operand = indexedRead ? indexed.location : operandOf(body, types, names, value.operand);
      const result = operand === null ? null : transferChoice(types, names, operand, operation.from, operation.to, operation.kind === "native-sum-projection");
      return result === null ? refuse(statement.origin, "native union transfer") : assignment(destination, result);
    }
    if (operation.embedding.kind === "native-sum") {
      const injection = operation.embedding.injection;
      const constant = value.operand.kind === "constant" ? body.constants[value.operand.constant] : undefined;
      const expression = injection.fit === "literal-fit" && constant?.value.kind === "literal"
        ? renderLiteral(types, injection.alternative, constant.value.value, names.addressWidth)
        : indexedRead ? indexed.location : operandOf(body, types, names, value.operand);
      return expression === null ? refuse(statement.origin, value.kind) : assignment(destination, expression);
    }
    if (operation.embedding.kind !== "conversion" || operation.embedding.check.kind !== "none")
      return refuse(statement.origin, value.kind);
    const { from, to, embedding } = operation;
    const source = types.terms[from];
    if (embedding.conversion === "readonly") {
      const target = types.terms[to];
      if (source?.kind !== "shape" || target?.kind !== "shape" || !names.readonlyView(source, target))
        return refuse(statement.origin, "readonly property view");
      const operand = indexedRead ? indexed.location : operandOf(body, types, names, value.operand);
      return operand === null ? refuse(statement.origin, value.kind) : assignment(destination, operand);
    }
    if (embedding.conversion === "optional-reference-view") {
      const operand = indexedRead ? indexed.location : operandOf(body, types, names, value.operand);
      const type = types.terms[to];
      const optional = source?.kind === "optional" && source.value === to;
      if (operand === null || !(optional || source?.kind === "intrinsic" && source.intrinsic === "absence") ||
        type?.kind !== "string" && type?.kind !== "pointer" && type?.kind !== "callable" && type?.kind !== "array"
        && !(optional && (type?.kind === "shape" || type?.kind === "declared"
          || (type?.kind === "literal" || type?.kind === "union") && scalarTypeSpelling(types, to) === "string")))
        return refuse(statement.origin, value.kind);
      return assignment(destination, type.kind === "pointer" ? operand : nullForgiving(operand));
    }
    if (embedding.conversion === "numeric" || embedding.conversion === "integer-to-float" || embedding.conversion === "exact-integer-to-float") {
      const syntax = names.type(to);
      const target = types.terms[to];
      const optionalTarget = embedding.conversion === "numeric" && target?.kind === "optional"
        && (source?.kind === "primitive" || source?.kind === "optional");
      if (syntax === null || !optionalTarget && (source?.kind !== "primitive" || target?.kind !== "primitive"))
        return refuse(statement.origin, value.kind);
      const operand = indexedRead ? indexed.location : operandOf(body, types, names, value.operand);
      if (operand === null) return refuse(statement.origin, value.kind);
      const conversion: CsharpExpression = { kind: "CastExpression", type: syntax, expression: operand };
      return assignment(destination, embedding.conversion === "numeric" ? { kind: "UncheckedExpression", expression: conversion } : conversion);
    }
    const target = optionalPayload(types, to);
    const destinationType = types.terms[to];
    if (target === null && destinationType?.kind === "optional" && types.terms[destinationType.value]?.kind === "union") {
      if (embedding.conversion === "absence" && absenceType(types, from)) {
        const type = names.type(to);
        return type === null ? refuse(statement.origin, value.kind) : assignment(destination, { kind: "DefaultExpression", type });
      }
      if (embedding.conversion === "optional-injection" && from === destinationType.value) {
        const operand = operandOf(body, types, names, value.operand);
        return operand === null ? refuse(statement.origin, value.kind) : assignment(destination, operand);
      }
    }
    if (embedding.conversion === "literal-fit" && value.operand.kind === "constant") {
      const row = body.constants[value.operand.constant];
      const expression = row?.type === from && row.value.kind === "literal"
        ? renderLiteral(types, to, row.value.value, names.addressWidth) : null;
      return expression === null ? refuse(statement.origin, value.kind) : assignment(destination, expression);
    }
    if (embedding.conversion === "optional-integer-literal" && target !== null && value.operand.kind === "constant") {
      const row = body.constants[value.operand.constant];
      const literal = row?.type === from && row.value.kind === "literal" ? row.value.value : null;
      const integer = literal?.kind === "bigint" ? literal.value
        : literal?.kind === "number" && literal.value.denominator === 1n ? literal.value.numerator : null;
      const expression = integer === null ? null : integerLiteral(scalarTypeSpelling(types, target), integer, names.addressWidth);
      return expression === null ? refuse(statement.origin, value.kind) : assignment(destination, expression);
    }
    const literalFitsCarrier = (carrier: Type): boolean => source?.kind === "literal" && source.base === carrier &&
      (source.value.kind === "boolean" && scalarTypeSpelling(types, carrier) === "bool"
        || source.value.kind === "bigint" && bigIntegerStorage(types, carrier)
        || source.value.kind === "string" && types.terms[carrier]?.kind === "string"
        || source.value.kind === "number" && scalarTypeSpelling(types, carrier) === "double");
    const targetType = target === null ? undefined : types.terms[target];
    const sameCarrier = embedding.conversion === "literal-fit" && literalFitsCarrier(to)
      || embedding.conversion === "string-reference-view" || embedding.conversion === "nominal-reference-view"
      || embedding.conversion === "callable" && source?.kind === "callable" && types.terms[target ?? to]?.kind === "callable"
      || target !== null && (embedding.conversion === "absence" && absenceType(types, from)
        || embedding.conversion === "optional-injection" && (from === target || literalFitsCarrier(target)
          || source?.kind === "literal" && source.value.kind === "string" && targetType?.kind === "union"
            && nativeStringUnionBaseOf(targetType, null, id => types.terms[id], () => true) === source.base));
    const expression = sameCarrier ? indexedRead ? indexed.location : operandOf(body, types, names, value.operand) : null;
    return expression === null ? refuse(statement.origin, value.kind) : assignment(destination, expression);
  }
  if (value.kind === "unary") {
    const { operation, result, execution } = value.operation.decision;
    if (execution.kind !== "pure") return refuse(statement.origin, value.kind);
    const operand = operandOf(body, types, names, value.operand);
    if (operand === null) return refuse(statement.origin, value.kind);
    const resultType = types.terms[result];
    if (usesNativeLength(value, types)) return assignment(destination, lengthOf(operand));
    if (operation.kind === "runtime-category" && resultType?.kind === "string") {
      const source = value.operation.decision.operands[0];
      const term = source === undefined ? undefined : types.terms[source];
      const payload = term?.kind === "optional" ? types.terms[term.value] : term;
      if (operation.present !== "union") return refuse(statement.origin, value.kind);
      const arms: CsharpSwitchExpressionArm[] = [];
      const label = (value: string): CsharpExpression => ({ kind: "LiteralExpression", value });
      let delegate = false;
      const selected = visitNativeSum(payload, id => types.terms[id], () => true, (member, alternative, family) => {
        const category = family !== "numeric" ? family : alternative.kind !== "primitive" ? undefined
          : operation.numericBases.find(row => row.primitive === alternative.primitive)?.base;
        if (category === undefined) return "unavailable";
        if (category === "object" || category === "function" && delegate) return "continue";
        const type = category === "function" ? systemType("Delegate") : names.type(member);
        if (type === null) return "unavailable";
        delegate ||= category === "function";
        arms.push({ pattern: { kind: "DeclarationPattern", type, designation: "_" }, expression: label(category) });
        return "continue";
      });
      if (selected === "unavailable" || selected === "resource-stop") return refuse(statement.origin, value.kind);
      const first = arms[0];
      if (arms.length === 1 && first?.pattern.kind === "DeclarationPattern")
        return assignment(destination, { kind: "ConditionalExpression",
          condition: { kind: "IsPatternExpression", expression: operand, type: first.pattern.type },
          whenTrue: first.expression, whenFalse: label("object") });
      arms.push({ pattern: { kind: "DiscardPattern" }, expression: label("object") });
      return assignment(destination, { kind: "SwitchExpression", expression: operand, arms });
    }
    if (operation.kind === "class-test") {
      if (resultType?.kind !== "primitive" || resultType.primitive !== "bool") return refuse(statement.origin, "native class predicate");
      const type = names.classTest(operation.target.owner);
      return type === null ? refuse(statement.origin, "native class predicate")
        : assignment(destination, { kind: "IsPatternExpression", expression: operand, type });
    }
    if (operation.kind === "property-key-view") {
      const receiver = value.operation.decision.operands[0];
      const shape = receiver === undefined ? undefined : types.terms[receiver];
      const selected = shape?.kind === "shape" ? names.propertyKeyMethod(shape) : undefined;
      if (selected === undefined || resultType?.kind !== "array" || !resultType.readonly || types.terms[resultType.element]?.kind !== "string")
        return refuse(statement.origin, "property-key view");
      return assignment(destination, { kind: "InvocationExpression",
        callee: { kind: "SimpleMemberAccessExpression", receiver: operand, name: selected }, arguments: [] });
    }
    if (operation.kind !== "native-operator") return refuse(statement.origin, value.kind);
    const { operator, carrier } = operation;
    if (resultType?.kind !== "primitive" || resultType.primitive !== carrier) return refuse(statement.origin, value.kind);
    if (operator === "!" && carrier === "bool")
      return assignment(destination, { kind: "PrefixUnaryExpression", operatorToken: { kind: "ExclamationToken" }, operand });
    if (operator === "~" && signedInteger(carrier))
      return assignment(destination, { kind: "PrefixUnaryExpression", operatorToken: { kind: "TildeToken" }, operand });
    if ((operator === "++" || operator === "--") && signedInteger(carrier)) {
      const expression: CsharpExpression = { kind: "BinaryExpression", left: operand, right: number(1),
        operatorToken: { kind: operator === "++" ? "PlusToken" : "MinusToken" } };
      return assignment(destination, { kind: "UncheckedExpression", expression });
    }
    if (operator !== "+" && operator !== "-") return refuse(statement.origin, value.kind);
    const wrapping = operator === "-" && (signedInteger(carrier) || carrier === "native-int");
    if (carrier !== "float64" && !wrapping) return refuse(statement.origin, value.kind);
    const expression: CsharpExpression = {
      kind: "PrefixUnaryExpression", operatorToken: { kind: operator === "+" ? "PlusToken" : "MinusToken" }, operand,
    };
    return assignment(destination, wrapping ? { kind: "UncheckedExpression", expression } : expression);
  }
  if (value.kind !== "binary") return refuse(statement.origin, value.kind);
  const decision = value.operation.decision;
  const operation = decision.operation;
  if (decision.execution.kind !== "pure") return refuse(statement.origin, "binary operation");
  if (operation.kind === "utf16-string-iteration") {
    const [receiverType, cursorType] = decision.operands;
    const expected = operation.step === "test" ? "bool" : "int";
    if (operation.step === "value" || decision.operands.length !== 2 || receiverType === undefined || cursorType === undefined
      || scalarTypeSpelling(types, receiverType) !== "string" || !isInt32(types, cursorType)
      || scalarTypeSpelling(types, decision.result) !== expected
      || !savedIterationOperand(body, value.left, receiverType) || !savedIterationOperand(body, value.right, cursorType))
      return refuse(statement.origin, "native UTF-16 cursor test or width");
    const receiver = operandOf(body, types, names, value.left);
    const cursor = operandOf(body, types, names, value.right);
    if (receiver === null || cursor === null) return refuse(statement.origin, "native UTF-16 cursor operands");
    return assignment(destination, operation.step === "test" ? lessThan(cursor, lengthOf(receiver)) : codePointWidth(receiver, cursor));
  }
  const result = types.terms[decision.result];
  if (operation.kind === "native-sum-equality") {
    const [first, second] = decision.operands;
    const left = operandOf(body, types, names, value.left);
    const right = operandOf(body, types, names, value.right);
    if (first === undefined || second === undefined || left === null || right === null || result?.kind !== "primitive" || result.primitive !== "bool")
      return refuse(statement.origin, "native union comparison operands");
    const comparison = compareChoices(types, names, first, second, left, right, operation.alternative, operation.negated);
    return comparison === null ? refuse(statement.origin, "native union equality") : assignment(destination, comparison);
  }
  if (operation.kind === "reference-identity") {
    const [first, second] = decision.operands;
    const reference = (storage: Type) => {
      const term = types.terms[storage];
      return term?.kind === "callable" || term?.kind === "declared" && term.facet === "instance" && term.extent === null
        && names.nominalHolding(term) === "by-reference";
    };
    if (decision.operands.length !== 2 || first === undefined || second === undefined
      || !reference(first) || !reference(second)
      || result?.kind !== "primitive" || result.primitive !== "bool") return refuse(statement.origin, "reference identity");
    const left = operandOf(body, types, names, value.left);
    const right = operandOf(body, types, names, value.right);
    if (left === null || right === null) return refuse(statement.origin, "reference identity operands");
    return assignment(destination, referenceIdentity(left, right, operation.negated));
  }
  const integer = operation.kind === "native-operator" && (signedInteger(operation.carrier) || operation.carrier === "uint32" || operation.carrier === "uint64"
    || operation.carrier === "native-int" || operation.carrier === "native-uint")
    && result?.kind === "primitive" && result.primitive === operation.carrier ? operation : null;
  const wrapping = integer === null ? null : arithmeticToken(integer.operator);
  const floating = operation.kind === "floating-arithmetic" && operation.carrier === "float64" && operation.law === "target-runtime"
    && result?.kind === "primitive" && result.primitive === "float64" ? floatingArithmeticToken(operation.operator) : null;
  const shift = operation.kind === "integer-shift" ? operation : null;
  if (shift !== null) {
    const { carrier, count } = shift;
    if (!signedInteger(carrier) || result?.kind !== "primitive" || result.primitive !== carrier || count.kind !== "mask"
      || count.mask !== (carrier === "int32" ? 31n : 63n) || shift.operator === "<<" && shift.overflow !== "wrap")
      return refuse(statement.origin, "the selected integer shift law");
  }
  const bitwise = shift !== null ? integerBitwiseToken(shift.operator)
    : integer !== null && signedInteger(integer.carrier) ? integerBitwiseToken(integer.operator) : null;
  const comparison = operation.kind === "boolean-operator"
    ? equalityToken(operation.operator)
    : operation.kind === "string-operator" || operation.kind === "native-operator" || operation.kind === "bigint-operator" ||
      operation.kind === "mixed-integer-comparison" && signedInteger(operation.left) && signedInteger(operation.right)
      ? numericComparisonToken(operation.operator) : null;
  const [firstType, secondType] = decision.operands;
  if (operation.kind === "absence-test" && firstType !== undefined && secondType !== undefined) {
    const leftAbsent = absenceType(types, firstType);
    const storage = leftAbsent ? secondType : firstType;
    if ((leftAbsent || absenceType(types, secondType)) && types.terms[storage]?.kind === "optional" && names.unionCases(storage) !== null) {
      const subject = operandOf(body, types, names, leftAbsent ? value.right : value.left);
      return subject === null ? refuse(statement.origin, "native absence test") : assignment(destination, nullPattern(subject, true, operation.negated));
    }
  }
  const presence = operation.kind === "absence-test" && firstType !== undefined && secondType !== undefined &&
    (optionalScalar(types, firstType) !== null && absenceType(types, secondType) ||
      optionalScalar(types, secondType) !== null && absenceType(types, firstType));
  const operatorToken: CsharpBinaryOperatorToken | null = wrapping ?? floating ?? bitwise
    ?? (presence || operation.kind === "optional-scalar-equality"
      ? { kind: operation.negated ? "ExclamationEqualsToken" : "EqualsEqualsToken" } : comparison);
  if (operatorToken === null) return refuse(statement.origin, "binary operation");
  const left = operandOf(body, types, names, value.left);
  const right = operandOf(body, types, names, value.right);
  if (left === null || right === null) return refuse(statement.origin, "binary operands");
  if (operation.kind === "string-operator" && operatorToken.kind !== "EqualsEqualsToken" && operatorToken.kind !== "ExclamationEqualsToken")
    return assignment(destination, { kind: "BinaryExpression", operatorToken,
      left: { kind: "InvocationExpression",
        callee: { kind: "SimpleMemberAccessExpression", receiver: systemType("String"), name: "CompareOrdinal" },
        arguments: [{ kind: "Argument", expression: left }, { kind: "Argument", expression: right }] },
      right: { kind: "LiteralExpression", value: 0 } });
  if ((comparison !== null || operation.kind === "optional-scalar-equality") && firstType !== undefined && firstType === secondType
    && value.left.kind === "place" && value.right.kind === "place" && value.left.place === value.right.place) {
    const type = names.type(firstType);
    if (type === null) return refuse(statement.origin, "the selected scalar comparison type");
    const saved = names.generated("comparisonLeft");
    return { kind: "Block", body: content([
      { kind: "LocalDeclarationStatement", name: saved, type, initializer: left },
      assignment(destination, { kind: "BinaryExpression", left: name(saved), operatorToken, right }),
    ]) };
  }
  const wideShift = shift?.carrier === "int64";
  const expression: CsharpExpression = { kind: "BinaryExpression", left, operatorToken,
    right: wideShift ? { kind: "UncheckedExpression", expression: { kind: "CastExpression", type: { kind: "PredefinedType", name: "int" },
      expression: right } } : right };
  return assignment(destination, wrapping !== null ? { kind: "UncheckedExpression", expression } : expression);
}

interface ScalarTransfer {
  readonly statements: readonly CsharpStatement[];
  readonly successors: readonly MirBlock["id"][];
  readonly indexed?: { readonly target: MirBlock["id"]; readonly access: IndexedAccess };
  readonly awaiting?: boolean;
  readonly unsafe?: boolean;
}

function scalarEnd(block: MirBlock, body: MirBody, types: Types, names: ScalarAccess,
  protection: NativeProtection | null, next: MirBlock["id"] | undefined, indexed: IndexedAccess | null,
  placement: PlacedResult | null): ScalarTransfer | Refused {
  const end = block.terminator;
  const jump = (target: MirBlock["id"]) => jumpTo(protection?.branchLabel(block, target) ?? names.labelOf(blockLabel(target)));
  const transfer = (target: MirBlock["id"], before: readonly CsharpStatement[] = []): ScalarTransfer => ({
    statements: target === next ? before : [...before, jump(target)], successors: [target],
  });
  const branch = (test: CsharpExpression, yes: MirBlock["id"], no: MirBlock["id"]): ScalarTransfer => {
    const condition: CsharpExpression = yes === next
      ? { kind: "PrefixUnaryExpression", operatorToken: { kind: "ExclamationToken" }, operand: test } : test;
    return { statements: [{ kind: "IfStatement", condition, thenBody: content([jump(yes === next ? no : yes)]) },
      ...yes !== next && no !== next ? [jump(no)] : []], successors: [yes, no] };
  };
  if (indexed !== null) return end.kind === "return" && end.value?.kind === "place" && end.value.place === indexed.place
    ? { statements: [{ kind: "ReturnStatement", expression: indexed.location }], successors: [] }
    : refuse(end.origin, "managed array check without an immediate element access");
  const unwinds = (unwind: Call["unwind"]): boolean => protection?.unwinds(block, unwind) ?? unwind.kind === "escape";
  switch (end.kind) {
    case "goto": return transfer(end.target);
    case "interpolate": return unwinds(end.unwind) ? transfer(end.next) : refuse(end.origin, "native interpolation failure route");
    case "allocate-reference": {
      const place = body.places[end.destination];
      if (end.formation === "literal") {
        const local = place?.base.kind === "local" ? body.locals[place.base.local] : undefined;
        if (place === undefined || local?.role.kind !== "temporary" || !unwinds(end.unwind)) return refuse(end.origin, "object literal allocation");
        const type = names.allocateObject(local, place.storage, end.destination, end.tir);
        const destination = names.local(local.id, "location");
        if (type === null || destination === null) return refuse(end.origin, "the selected object literal storage");
        return transfer(end.next, [assignment(destination, { kind: "ObjectCreationExpression", type, arguments: [] })]);
      }
      const selected = names.classAllocation(block);
      if (selected === null || !unwinds(end.unwind)) return refuse(end.origin, "authored class allocation and placements");
      const destination = placeOf(body, types, names, end.destination, "location");
      if (destination === null) return refuse(end.origin, "authored class allocation destination");
      const arguments_: CsharpArgument[] = [];
      for (const operand of selected.arguments) {
        const expression = operandOf(body, types, names, operand);
        if (expression === null) return refuse(end.origin, "authored class constructor operand");
        arguments_.push({ kind: "Argument", expression });
      }
      return transfer(selected.next, [assignment(destination, { kind: "ObjectCreationExpression", type: selected.type, arguments: arguments_ })]);
    }
    case "indexed-test": {
      const selected = body.places[end.place]?.base;
      if (selected?.kind !== "checked" || selected.projection.kind !== "index" || selected.projection.operand.kind !== "place"
        || end.next === end.done) return refuse(end.origin, "selected array iteration place");
      const cursor = body.places[selected.projection.operand.place];
      const receiver = body.places[selected.place]?.base;
      if (cursor?.base.kind !== "local" || body.locals[cursor.base.local]?.role.kind !== "temporary"
        || scalarTypeSpelling(types, cursor.storage) !== "int" || receiver?.kind !== "local"
        || body.locals[receiver.local]?.role.kind !== "temporary") return refuse(end.origin, "selected array iteration cursor or receiver");
      const access = indexedAccess(body, types, names, end.place, true);
      const index = access?.location.arguments[0];
      if (access === null || index === undefined) return refuse(end.origin, "selected array iteration element");
      const test: CsharpExpression = { kind: "BinaryExpression", left: index, operatorToken: { kind: "LessThanToken" },
        right: lengthOf(access.location.receiver) };
      return { ...branch(test, end.next, end.done), indexed: { target: end.next, access } };
    }
    case "cleanup-enter": {
      const part = block.tryPart;
      if (end.transfer !== "control" || part === null || part.kind === "finally"
        || protection?.regionAt(part.region)?.cleanup !== end.entry) return refuse(end.origin, "selected cleanup transfer");
      return protection.depart(end.entry, end.continuation) ?? transfer(end.continuation);
    }
    case "cleanup-resume": {
      const part = block.tryPart;
      if (part?.kind !== "finally" || protection?.regionAt(part.region)?.cleanup !== end.entry)
        return refuse(end.origin, "selected cleanup resumption");
      return protection.resume(block, end.entry) ?? {
        statements: next === undefined ? [] : [jumpTo(names.labelOf(cleanupLabel(part.region)))], successors: [],
      };
    }
    case "cleanup-discard": return block.tryPart !== null && protection?.routed(end.entry) === true
      ? transfer(end.target) : refuse(end.origin, end.kind);
    case "array-start": {
      if (!unwinds(end.extentFailure) || !unwinds(end.allocationFailure) || end.fixedCount > 0x7fffffff)
        return refuse(end.origin, "array construction failure transfer or extent");
      const place = body.places[end.place];
      const carrier = place === undefined ? undefined : types.terms[place.storage];
      const syntax = place !== undefined && carrier?.kind === "array" ? names.type(place.storage) : null;
      const element = syntax?.kind === "ArrayType" ? syntax.elementType : null;
      const destination = placeOf(body, types, names, end.place, "location");
      if (element === null || destination === null) return refuse(end.origin, "array construction carrier");
      const begin: CsharpStatement[] = [];
      let size = number(end.fixedCount);
      if (end.range !== null) {
        const range = operandOf(body, types, names, end.range.operand);
        if (range === null) return refuse(end.origin, "array spread range");
        const length = name(names.generated(rangeLengthName(block.id)));
        begin.push(assignment(length, lengthOf(range)));
        size = end.fixedCount === 0 ? length : { kind: "CheckedExpression", expression: plus(length, size) };
      }
      begin.push(assignment(destination, { kind: "ArrayCreationExpression", elementType: element, size, elements: [] }));
      return transfer(end.next, begin);
    }
    case "return": {
      if (end.value === null) return placement === null ? { statements: [{ kind: "ReturnStatement" }], successors: [] }
        : refuse(end.origin, "placed initializer result");
      const operand = operandOf(body, types, names, end.value);
      if (operand === null) return refuse(end.origin, "return operand");
      if (placement === null) return { statements: [{ kind: "ReturnStatement", expression: operand }], successors: [] };
      const store = assignment(placement.destination, operand);
      return { statements: next === undefined ? [store] : [store, jumpTo(placement.done)], successors: [] };
    }
    case "await": {
      if (end.route !== "native-promise" || !unwinds(end.unwind)) return refuse(end.origin, "native task await transfer");
      const storage = end.operand.kind === "place" ? body.places[end.operand.place]?.storage : body.constants[end.operand.constant]?.type;
      const completion = storage === undefined ? undefined : names.taskCompletion(storage);
      const operand = operandOf(body, types, names, end.operand);
      if (completion === undefined || operand === null) return refuse(end.origin, "native task await operand");
      const expression: CsharpExpression = { kind: "AwaitExpression", expression: operand };
      if (end.destination === null) {
        const type = types.terms[completion];
        return type?.kind === "intrinsic" && type.intrinsic === "void"
          ? transfer(end.resume, [{ kind: "ExpressionStatement", expression }]) : refuse(end.origin, "native task completion");
      }
      const destination = placeOf(body, types, names, end.destination, "location");
      return destination !== null && body.places[end.destination]?.storage === completion
        ? transfer(end.resume, [assignment(destination, expression)]) : refuse(end.origin, "native task completion storage");
    }
    case "throw": {
      if (!unwinds(end.unwind)) return refuse(end.origin, "structured throw transfer");
      if (protection?.rethrows(block, end.operand) === true)
        return { statements: [{ kind: "ThrowStatement" }], successors: [] };
      const operand = operandOf(body, types, names, end.operand);
      return operand === null ? refuse(end.origin, "throw operand")
        : { statements: [{ kind: "ThrowStatement", expression: operand }], successors: [] };
    }
    case "absence-test": {
      const subject = operandOf(body, types, names, end.operand);
      const storage = end.operand.kind === "place" ? body.places[end.operand.place]?.storage : body.constants[end.operand.constant]?.type;
      if (subject === null || storage === undefined) return refuse(end.origin, "native absence test");
      const term = types.terms[storage];
      const payload = term?.kind === "optional" ? types.terms[term.value] : term;
      return branch(payload?.kind === "pointer" ? { kind: "BinaryExpression", left: subject, operatorToken: { kind: "EqualsEqualsToken" },
        right: { kind: "LiteralExpression", value: null } } : nullPattern(subject, names.unionCases(storage) !== null, false),
        end.absent, end.present);
    }
    case "switch": {
      if (end.targets.length === 0) return transfer(end.otherwise);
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
      return branch(test, yes, no);
    }
    case "call": {
      if (!unwinds(end.unwind)) return refuse(end.origin, "scalar direct call transfer");
      const arguments_: CsharpArgument[] = [];
      if (end.callee.kind === "body") for (const capture of end.callee.captures) {
        const byReference = capture.capture === "captured-location";
        if (!byReference && capture.capture !== "captured-value") return refuse(end.origin, "scalar capture mode");
        const expression = placeOf(body, types, names, capture.place, byReference ? "location" : "read");
        if (expression === null) return refuse(end.origin, "scalar captured operand");
        arguments_.push(byReference ? { kind: "Argument", expression, passing: "ref" } : { kind: "Argument", expression });
      }
      let provided = 0;
      let omitted = false;
      const mappings = end.callee.kind === "direct" || end.callee.kind === "indirect" ? end.callee.resolution.decision.parameters
        : end.callee.kind === "virtual" ? end.callee.slot.decision.parameters : null;
      for (const [index, argument] of end.arguments.entries()) {
        const selected = mappings?.[index];
        const rest = selected?.kind === "array-rest";
        if (rest && (selected.parameter !== index || index !== end.arguments.length - 1
          || argument.kind !== "value" || argument.passing !== "by-value")) return refuse(end.origin, "scalar rest argument transport");
        if (argument.kind === "omitted") {
          if (end.callee.kind === "indirect") {
            if (selected?.kind !== "omitted" || selected.parameter !== index)
              return refuse(end.origin, "scalar indirect argument omission");
            arguments_.push({ kind: "Argument", expression: { kind: "LiteralExpression", value: null } });
          }
          omitted = true;
          continue;
        }
        const passing = csharpArgumentPassing(argument.passing);
        if (omitted && !rest || passing === null || (argument.kind === "place") !== (passing !== undefined))
          return refuse(end.origin, "scalar argument transport");
        const expression = argument.kind === "place" ? placeOf(body, types, names, argument.place, "location")
          : operandOf(body, types, names, argument.operand);
        if (expression === null) return refuse(end.origin, "scalar argument operand");
        arguments_.push(passing === undefined ? { kind: "Argument", expression } : { kind: "Argument", expression, passing });
        if (!rest) provided += 1;
      }
      let expression: CsharpExpression;
      let returnsLocation = false;
      if (end.callee.kind === "indirect") {
        if (end.receiver !== null) return refuse(end.origin, "scalar indirect receiver");
        const callee = operandOf(body, types, names, end.callee.operand);
        if (callee === null) return refuse(end.origin, "scalar indirect callee");
        expression = { kind: "InvocationExpression", callee, arguments: arguments_ };
      } else if (end.callee.kind === "structural-property") {
        const receiver = end.receiver === null ? null : operandOf(body, types, names, end.receiver);
        if (receiver === null || omitted || end.callee.role === "setter" && end.destination !== null)
          return refuse(end.origin, "structural property receiver or value");
        const getter = end.callee.role === "getter";
        const property = objectShapeMemberTargetName(end.callee.name);
        const storage = end.receiver?.kind === "place" ? body.places[end.receiver.place]?.storage
          : end.receiver?.kind === "constant" ? body.constants[end.receiver.constant]?.type : undefined;
        const cases = storage === undefined ? null : names.unionCases(storage);
        let selected: CsharpExpression | undefined;
        if (cases === null) selected = selectedMemberExpression(receiver, property, [], arguments_,
          getter ? { operation: "property-get" } : { operation: "property-set", valueParameterIndex: 0 });
        else {
          if (!getter || arguments_.length !== 0) return refuse(end.origin, "a common property read");
          const arms: CsharpSwitchExpressionArm[] = [];
          for (const type of cases) {
            const designation = names.generated(`case${block.id}_${arms.length}`);
            arms.push({ pattern: { kind: "DeclarationPattern", type, designation },
              expression: { kind: "SimpleMemberAccessExpression", receiver: name(designation), name: property } });
          }
          selected = { kind: "SwitchExpression", expression: receiver, arms };
        }
        if (selected === undefined) return refuse(end.origin, "structural property operands");
        if (getter && end.destination === null) return transfer(end.next, [{ kind: "LocalDeclarationStatement",
          name: names.generated(`ignoredProperty${block.id}`), type: { kind: "IdentifierName", name: "var" }, initializer: selected }]);
        expression = selected;
      } else {
        const target = names.callee(end, provided);
        if (target === null) return refuse(end.origin, "scalar direct callee");
        returnsLocation = (target.kind === "invoke" || target.kind === "receiver-invoke") && target.returnsLocation;
        if (target.kind === "joined-initializer") {
          const destination = end.destination === null ? null : placeOf(body, types, names, end.destination, "location");
          const receiver = end.receiver === null ? null : operandOf(body, types, names, end.receiver);
          if (destination === null || end.receiver !== null && receiver === null)
            return refuse(end.origin, "joined initializer destination or receiver");
          const placed = target.render({ kind: "joined-initializer", prefix: names.placementPrefix(block.id),
            destination, receiver, captures: arguments_ });
          if (placed.kind !== "complete") return placed;
          const continued = transfer(end.next, [{ kind: "Block", body: placed.block }]);
          return { ...continued, awaiting: placed.async === "with-await", unsafe: placed.unsafe };
        }
        if (target.arrayInputViews !== undefined) for (const view of target.arrayInputViews) {
          const argument = arguments_[view.position];
          if (argument === undefined || argument.passing !== undefined) return refuse(end.origin, "selected native array input slot");
          arguments_[view.position] = { ...argument, expression: { kind: "CastExpression", type: view.type, expression: argument.expression } };
        }
        if ("defaults" in target && target.defaults !== undefined) arguments_.push(...target.defaults);
        if (target.kind === "invoke" && target.argumentNames !== undefined) {
          if (arguments_.length !== target.argumentNames.length) return refuse(end.origin, "selected native named argument count");
          for (const [position, argument] of arguments_.entries()) {
            const name = target.argumentNames[position];
            if (name === undefined) return refuse(end.origin, "selected native named argument slot");
            arguments_[position] = { ...argument, name };
          }
        }
        if (target.kind === "receiver-invoke" || target.kind === "base-invoke") {
          const receiver = target.kind === "base-invoke" ? name("base") : end.receiver === null ? null : operandOf(body, types, names, end.receiver);
          if (receiver === null) return refuse(end.origin, "native instance receiver transport");
          expression = { kind: "InvocationExpression", arguments: arguments_, callee: {
            kind: "SimpleMemberAccessExpression", name: target.name,
            receiver: target.kind === "base-invoke" || target.declaringReceiver === undefined ? receiver
              : { kind: "ParenthesizedExpression", expression: { kind: "CastExpression", type: target.declaringReceiver, expression: receiver } },
            ...(target.typeArguments.length === 0 ? {} : { typeArguments: target.typeArguments }),
          } };
        } else if (target.kind === "member") {
          if ((end.receiver === null) !== (target.receiver !== null)) return refuse(end.origin, "native member receiver");
          const receiver = end.receiver === null ? target.receiver : operandOf(body, types, names, end.receiver);
          if (receiver === null) return refuse(end.origin, "native member receiver");
          const qualified: CsharpExpression = target.declaringReceiver === undefined ? receiver
            : { kind: "ParenthesizedExpression", expression: { kind: "CastExpression", type: target.declaringReceiver, expression: receiver } };
          const selected = selectedMemberExpression(qualified, target.name, [], arguments_, target.invocation);
          if (selected === undefined || target.invocation.operation !== "property-get" && end.destination !== null)
            return refuse(end.origin, "native member transport");
          if (target.discarded !== null) return transfer(end.next, [{ kind: "LocalDeclarationStatement",
            name: names.generated(`ignoredNative${block.id}`), type: target.discarded, initializer: selected }]);
          expression = selected;
        } else if (target.kind === "pre-base-default") {
          if (end.callee.kind !== "body" || end.receiver === null || end.arguments.length !== 0)
            return refuse(end.origin, "derived constructor default call");
          expression = { kind: "InvocationExpression", callee: target.member, arguments: arguments_ };
        } else if (end.receiver !== null) return refuse(end.origin, "scalar direct call transfer");
        else if (target.kind === "construct") expression = { kind: "ObjectCreationExpression", type: target.type, arguments: arguments_ };
        else expression = { kind: "InvocationExpression", callee: target.member, arguments: arguments_ };
      }
      const destination = end.destination === null ? null : placeOf(body, types, names, end.destination, "location");
      if (end.destination !== null && destination === null) return refuse(end.origin, "scalar result location");
      const location = returnedLocationLocal(body, end.destination);
      if (location !== null) {
        const type = names.type(location.storage);
        if (end.callee.kind !== "direct" || end.callee.resolution.activation !== null || type === null)
          return refuse(end.origin, "managed result location carrier");
        return transfer(end.next, [{ kind: "LocalDeclarationStatement", name: names.localName(location.id), type,
          initializer: expression, refKind: location.mode === "byref-readonly" ? "ref-readonly" : "ref" }]);
      }
      if (destination !== null) return transfer(end.next, [assignment(destination, expression)]);
      const selected = end.callee.kind === "direct" || end.callee.kind === "indirect" ? end.callee.resolution.decision
        : end.callee.kind === "virtual" ? end.callee.slot.decision : null;
      const result = selected === null ? undefined : types.terms[selected.result];
      if (expression.kind === "InvocationExpression" && !returnsLocation && result !== undefined
        && (result.kind !== "intrinsic" || result.intrinsic !== "void"))
        return transfer(end.next, [{ kind: "Block", body: content([{ kind: "LocalDeclarationStatement",
          name: names.generated(`ignoredCall${block.id}`), type: { kind: "IdentifierName", name: "var" }, initializer: expression }]) }]);
      return transfer(end.next, [{ kind: "ExpressionStatement", expression }]);
    }
    case "invoke": {
      const { operation, execution, result } = end.operation.decision;
      if (operation.kind === "string-search") {
        const [subject, needle, position] = end.operands;
        const [subjectType, needleType, positionType] = end.operation.decision.operands;
        if (!unwinds(end.unwind) || execution.kind !== "invocation" || execution.failure !== "unwind" || execution.writesStorage
          || !isInt32(types, result) || end.destination === null || end.operands.length < 2 || end.operands.length > 3
          || end.operands.length !== end.operation.decision.operands.length || subject === undefined || needle === undefined
          || subjectType === undefined || needleType === undefined || scalarTypeSpelling(types, subjectType) !== "string"
          || scalarTypeSpelling(types, needleType) !== "string") return refuse(end.origin, "native ordinal string search transfer");
        const destination = placeOf(body, types, names, end.destination, "location");
        const receiver = operandOf(body, types, names, subject);
        const match = operandOf(body, types, names, needle);
        if (destination === null || receiver === null || match === null) return refuse(end.origin, "native ordinal string search operands");
        const start = position === undefined || positionType === undefined ? null : stringSearchPosition(body, types, names, receiver, position, positionType);
        if (position !== undefined && start === null) return refuse(end.origin, "native ordinal string search position");
        const ordinal: CsharpExpression = { kind: "SimpleMemberAccessExpression", receiver: systemType("StringComparison"), name: "Ordinal" };
        const arguments_: CsharpArgument[] = [{ kind: "Argument", expression: match }];
        if (start !== null) arguments_.push({ kind: "Argument", expression: start });
        arguments_.push({ kind: "Argument", expression: ordinal });
        return transfer(end.next, [assignment(destination, { kind: "InvocationExpression", arguments: arguments_,
          callee: { kind: "SimpleMemberAccessExpression", receiver, name: "IndexOf" } })]);
      }
      if (operation.kind === "closure-allocate") {
        const inputs = end.operation.decision.operands;
        const bound = operation.binding === "receiver";
        if (!unwinds(end.unwind) || execution.kind !== "invocation" || execution.failure !== "unwind" || execution.writesStorage
          || end.destination === null || end.operands.length !== inputs.length || types.terms[result]?.kind !== "callable")
          return refuse(end.origin, "managed delegate formation");
        const destination = placeOf(body, types, names, end.destination, "location");
        const operand = end.operands[0];
        const receiver = bound && operand !== undefined ? operandOf(body, types, names, operand) : null;
        if (bound && receiver === null) return refuse(end.origin, "bound delegate receiver");
        const entry = names.delegateEntry(operation.instance, operation.provided, receiver, inputs);
        const type = names.type(result);
        if (destination === null || entry === null || type === null) return refuse(end.origin, "managed delegate entry or type");
        const first = bound ? 1 : 0;
        if (inputs.length === first) return transfer(end.next, [assignment(destination, { kind: "ObjectCreationExpression", type,
          arguments: [{ kind: "Argument", expression: entry.callee }] })]);
        const snapshots: CsharpStatement[] = [];
        const arguments_: CsharpArgument[] = [];
        for (let index = first; index < inputs.length; index += 1) {
          const input = end.operands[index];
          const storage = inputs[index];
          const place = input?.kind === "place" ? body.places[input.place] : undefined;
          const capture = entry.captures[index - first];
          if (place?.base.kind !== "local" || place.storage !== storage || capture === undefined || capture.capture === null)
            return refuse(end.origin, "managed capture");
          const actual = body.locals[place.base.local];
          if (actual?.source?.body !== capture.local.body || actual.source.local !== capture.local.local)
            return refuse(end.origin, "managed capture source");
          const shared = capture.capture === "captured-location";
          const initializer = names.local(place.base.local, shared ? "location" : "read");
          if (initializer === null) return refuse(end.origin, "managed capture input");
          if (shared) {
            arguments_.push({ kind: "Argument", expression: initializer, passing: "ref" });
            continue;
          }
          const captured = names.type(storage);
          if (captured === null) return refuse(end.origin, "managed value capture");
          const local = names.generated(`capture${block.id}_${index}`);
          snapshots.push({ kind: "LocalDeclarationStatement", name: local, type: captured, initializer });
          arguments_.push({ kind: "Argument", expression: name(local) });
        }
        const parameters: CsharpLambdaParameter[] = [];
        for (let index = 0; index < operation.provided; index += 1) {
          const parameter = names.generated(`argument${block.id}_${index}`);
          parameters.push({ kind: "Parameter", name: parameter });
          arguments_.push({ kind: "Argument", expression: name(parameter) });
        }
        const lambda: CsharpExpression = { kind: "LambdaExpression", parameters,
          body: { kind: "InvocationExpression", callee: entry.callee, arguments: arguments_ } };
        snapshots.push(assignment(destination, { kind: "ObjectCreationExpression", type,
          arguments: [{ kind: "Argument", expression: lambda }] }));
        return transfer(end.next, [{ kind: "Block", body: content(snapshots) }]);
      }
      if (operation.kind === "string-operator" && operation.operator === "+") {
        const [leftOperand, rightOperand] = end.operands;
        if (!unwinds(end.unwind) || execution.kind !== "invocation" || execution.failure !== "unwind"
          || execution.writesStorage || types.terms[result]?.kind !== "string" || end.destination === null
          || end.operands.length !== 2 || leftOperand === undefined || rightOperand === undefined)
          return refuse(end.origin, "native string concatenation transfer");
        const destination = placeOf(body, types, names, end.destination, "location");
        const left = operandOf(body, types, names, leftOperand);
        const right = operandOf(body, types, names, rightOperand);
        return destination === null || left === null || right === null ? refuse(end.origin, "native string concatenation operands")
          : transfer(end.next, [assignment(destination, plus(left, right))]);
      }
      if (operation.kind === "utf16-string-iteration" && operation.step === "value") {
        const [receiver, cursor, width] = end.operands;
        const [receiverType, cursorType, widthType] = end.operation.decision.operands;
        if (!unwinds(end.unwind) || execution.kind !== "invocation" || execution.failure !== "unwind" || execution.writesStorage
          || end.destination === null || end.operands.length !== 3 || end.operation.decision.operands.length !== 3
          || receiver === undefined || cursor === undefined || width === undefined || receiverType === undefined || cursorType === undefined
          || widthType !== cursorType || !isInt32(types, cursorType) || scalarTypeSpelling(types, receiverType) !== "string"
          || types.terms[result]?.kind !== "string" || !savedIterationOperand(body, receiver, receiverType)
          || !savedIterationOperand(body, cursor, cursorType) || !savedIterationOperand(body, width, widthType))
          return refuse(end.origin, "native UTF-16 element transfer");
        const destination = placeOf(body, types, names, end.destination, "location");
        const source = operandOf(body, types, names, receiver);
        const start = operandOf(body, types, names, cursor);
        const length = operandOf(body, types, names, width);
        if (destination === null || source === null || start === null || length === null) return refuse(end.origin, "native UTF-16 element operands");
        return transfer(end.next, [assignment(destination, { kind: "InvocationExpression",
          callee: { kind: "SimpleMemberAccessExpression", receiver: source, name: "Substring" },
          arguments: [{ kind: "Argument", expression: start }, { kind: "Argument", expression: length }] })]);
      }
      if (operation.kind === "integer-division") {
        const law = operation.law;
        const { carrier, operator } = law;
        const resultType = types.terms[result];
        const [dividend, divisor] = end.operands;
        if (!signedInteger(carrier) || law.zero !== "unwind" || law.signedOverflow !== "unwind"
          || (operator === "/" ? law.rounding !== "toward-zero" : law.sign !== "dividend")
          || !unwinds(end.unwind) || execution.kind !== "invocation" || execution.failure !== "unwind"
          || execution.writesStorage || resultType?.kind !== "primitive" || resultType.primitive !== carrier
          || end.destination === null || end.operands.length !== 2 || dividend === undefined || divisor === undefined)
          return refuse(end.origin, "the selected signed integer division law or transfer");
        const destination = placeOf(body, types, names, end.destination, "location");
        const left = operandOf(body, types, names, dividend);
        const right = operandOf(body, types, names, divisor);
        if (destination === null || left === null || right === null) return refuse(end.origin, "signed division operands");
        const operatorToken: CsharpBinaryOperatorToken = { kind: operator === "/" ? "SlashToken" : "PercentToken" };
        if (divisor.kind === "place")
          return transfer(end.next, [assignment(destination, { kind: "BinaryExpression", left, right, operatorToken })]);
        const runtimeDivisor = names.generated(`integerDivisor${block.id}`);
        return transfer(end.next, [{ kind: "Block", body: content([
          { kind: "LocalDeclarationStatement", name: runtimeDivisor,
            type: { kind: "PredefinedType", name: carrier === "int32" ? "int" : "long" }, initializer: right },
          assignment(destination, { kind: "BinaryExpression", left, right: name(runtimeDivisor), operatorToken }),
        ]) }]);
      }
      if ((operation.kind !== "pointer-read" && operation.kind !== "pointer-write") || execution.kind !== "invocation"
        || execution.writesStorage !== (operation.kind === "pointer-write")
        || (execution.failure === "none" ? end.unwind.kind !== "none" : execution.failure === "abort" ? end.unwind.kind !== "abort" : !unwinds(end.unwind)))
        return refuse(end.origin, "scalar invocation");
      const [address, value] = end.operands;
      let pointer = address === undefined ? null : operandOf(body, types, names, address);
      if (pointer === null) return refuse(end.origin, "pointer operand");
      const prefix: CsharpStatement[] = [];
      if (execution.failure !== "none") {
        if (pointer.kind !== "IdentifierName") {
          const storage = end.operation.decision.operands[0];
          const type = storage === undefined ? null : names.type(storage);
          if (type?.kind !== "PointerType") return refuse(end.origin, "nullable pointer operand");
          const saved = names.generated(`memoryAddress${block.id}`);
          prefix.push({ kind: "LocalDeclarationStatement", name: saved, type, initializer: pointer });
          pointer = name(saved);
        }
        prefix.push(absenceGuard(pointer, execution.failure === "unwind"));
      }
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
      prefix.push(statement);
      return transfer(end.next, prefix);
    }
    case "check": {
      const place = body.places[end.place]?.base;
      const throws = unwinds(end.unwind);
      if (place?.kind === "checked" && place.projection.kind === "index") {
        const access = throws ? indexedAccess(body, types, names, end.place, false) : null;
        return access === null ? refuse(end.origin, "managed array index check") : { ...transfer(end.next), indexed: { target: end.next, access } };
      }
      const original = checkedOptionalSource(body, types, names, end.place);
      if (original === null || !throws && end.unwind.kind !== "abort")
        return refuse(end.origin, "scalar presence check");
      if (throws && operationChecksPresence(body, types, block, end)) return transfer(end.next);
      return transfer(end.next, [absenceGuard(original, throws)]);
    }
    default: return refuse(end.origin, end.kind);
  }
}

export type BaseArgumentStep = MirBlock & { readonly terminator: Extract<Terminator, { readonly kind: "call" | "invoke" }>
  & { readonly destination: MirPlace["id"] } };

export function isBaseArgumentStep(block: MirBlock): block is BaseArgumentStep {
  const end = block.terminator;
  return block.tryPart === null && (end.kind === "invoke" || end.kind === "call" && end.callee.kind === "direct" && end.receiver === null
    && end.arguments.every(argument => argument.kind === "value" && argument.passing === "by-value"))
    && end.destination !== null && end.unwind.kind === "escape";
}

function expressionPrefix(body: MirBody, entry: Entry, block: MirBlock, types: Types, names: ScalarBodyNames,
  localName: ScalarAccess["localName"], generated: ScalarAccess["generated"], steps: readonly BaseArgumentStep[]) {
  const saved = new Map<MirLocal["id"], { expression: CsharpExpression; first: number; last: number }>();
  const temporaries = new Set<MirLocal["id"]>();
  let effects = 0, first = -1, last = -1;
  const include = (start: number, end: number) => {
    if (start < 0) return true;
    if (last >= 0 && last + 1 !== start) return false;
    if (first < 0) first = start;
    last = end;
    return true;
  };
  let destination: MirLocal["id"] | null = null;
  const prefix: ScalarAccess = { ...names, localName, generated, labelOf: name => name, placementPrefix: block => `joined${block}_`,
    allocateObject: () => null, initializationField: () => null, staticField: () => null, field: () => null, formalField: () => null,
    local(local, role) {
      if (role === "write" || role === "location") return local === destination ? name(localName(local)) : null;
      if (role !== "read") return null;
      const value = saved.get(local);
      if (value !== undefined) {
        saved.delete(local);
        return include(value.first, value.last) ? value.expression : null;
      }
      const formal = body.locals[local];
      return formal?.role.kind === "parameter" && formal.mode === "by-value" && formal.role.index < entry.provided
        ? name(localName(local)) : null;
    } };
  function statements(current: MirBlock): boolean {
    for (const statement of current.statements) {
      if (statement.kind === "storage-live") {
        const temporary = body.locals[statement.local];
        if (temporary?.role.kind !== "temporary" || temporary.mode !== "local" || names.type(temporary.storage) === null
          || temporaries.has(statement.local)) return false;
        temporaries.add(statement.local);
        continue;
      }
      if (statement.kind !== "assign"
        || (statement.value.kind !== "use" && statement.value.kind !== "unary"
          && statement.value.kind !== "binary" && statement.value.kind !== "convert")) return false;
      const local = body.places[statement.place]?.base;
      if (local?.kind !== "local" || !temporaries.has(local.local) || saved.has(local.local)) return false;
      destination = local.local;
      first = last = -1;
      const planned = scalarStatement(statement, body, types, prefix, null);
      if (planned?.kind !== "ExpressionStatement" || planned.expression.kind !== "AssignmentExpression") return false;
      saved.set(destination, { expression: planned.expression.right, first, last });
    }
    return true;
  }
  for (const current of steps) {
    if (!statements(current)) return null;
    const local = body.places[current.terminator.destination]?.base;
    if (local?.kind !== "local" || !temporaries.has(local.local) || saved.has(local.local)) return null;
    destination = local.local;
    first = last = -1;
    const transfer = scalarEnd(current, body, types, prefix, null, current.terminator.next, null, null);
    if ("kind" in transfer || transfer.statements.length !== 1) return null;
    const result = transfer.statements[0];
    if (result?.kind !== "ExpressionStatement" || result.expression.kind !== "AssignmentExpression" || !include(effects, effects)) return null;
    ++effects;
    saved.set(destination, { expression: result.expression.right, first, last });
  }
  if (!statements(block)) return null;
  destination = null;
  first = last = -1;
  return { access: prefix, temporaries, consumed: () => saved.size === 0 && (effects === 0 || first === 0 && last === effects - 1) };
}

function basePrefix(body: MirBody, entry: Entry, block: MirBlock, operands: readonly MirOperand[], types: Types, names: ScalarBodyNames,
  localName: ScalarAccess["localName"], generated: ScalarAccess["generated"], placement: NativeBasePlacement) {
  const prefix = expressionPrefix(body, entry, block, types, names, localName, generated, placement.argumentSteps);
  if (prefix === null) return null;
  const arguments_: CsharpArgument[] = [];
  const beforeFields: CsharpTypeNode[] | null = placement.beforeFields ? [] : null;
  for (const operand of operands) {
    const value = operandOf(body, types, prefix.access, operand);
    if (value === null) return null;
    arguments_.push({ kind: "Argument", expression: value });
    if (beforeFields !== null) {
      const storage = operand.kind === "place" ? body.places[operand.place]?.storage : body.constants[operand.constant]?.type;
      const type = storage === undefined ? null : names.type(storage);
      if (type === null) return null;
      beforeFields.push(type);
    }
  }
  return prefix.consumed() ? { initializer: { arguments: arguments_, beforeFields }, temporaries: prefix.temporaries } : null;
}

export type NativeFieldInitializer = { readonly kind: "field-initializer"; readonly expression: CsharpExpression };

export function planNativeFieldInitializer(body: MirBody, entry: Entry, signature: Signature, types: Types, names: ScalarBodyNames):
  NativeFieldInitializer | Refused {
  const block = body.blocks[entry.block];
  if (block === undefined) throw new Error("A selected field initializer requires its entry.");
  const unsupported = () => refuse(block.origin, "native expression for a field initialized before the base constructor");
  if (entry.provided !== 0 || signature.parameters.length !== 0 || signature.result !== body.result || body.tryRegions.length !== 0) return unsupported();
  const prefix = expressionPrefix(body, entry, block, types, names, localName, stem => stem, []);
  if (prefix === null) return unsupported();
  const end = block.terminator;
  if (end.kind === "return" && end.value !== null) {
    const expression = operandOf(body, types, prefix.access, end.value);
    return expression === null || !prefix.consumed() ? unsupported() : { kind: "field-initializer", expression };
  }
  if (end.kind !== "call" || end.destination === null || end.unwind.kind !== "escape") return unsupported();
  const result = body.places[end.destination]?.base;
  const done = body.blocks[end.next];
  if (result?.kind !== "local" || !prefix.temporaries.has(result.local) || done?.statements.length !== 0
    || done.terminator.kind !== "return" || done.terminator.value?.kind !== "place" || done.terminator.value.place !== end.destination) return unsupported();
  const access: ScalarAccess = { ...prefix.access, local: (id, role) => id === result.local && role === "location"
    ? name(localName(id)) : prefix.access.local(id, role) };
  const transfer = scalarEnd(block, body, types, access, null, end.next, null, null);
  if ("kind" in transfer || transfer.statements.length !== 1 || !prefix.consumed()) return unsupported();
  const statement = transfer.statements[0];
  return statement?.kind === "ExpressionStatement" && statement.expression.kind === "AssignmentExpression"
    ? { kind: "field-initializer", expression: statement.expression.right } : unsupported();
}

export interface NativeBasePlacement {
  readonly operands: readonly MirOperand[] | null;
  readonly next: MirBlock["id"];
  readonly argumentSteps: readonly BaseArgumentStep[];
  readonly argumentTail: MirBlock["id"];
  readonly beforeFields: boolean;
}

function omissionInitializer(body: MirBody, entry: Entry, signature: Signature, types: Types, access: ScalarAccess,
  parameters: readonly CsharpParameter[]): Extract<NonNullable<Extract<ScalarBodyPlan, { kind: "complete" }>["initializer"]>, { kind: "this" }> | null {
  const block = body.blocks[entry.block];
  const formal = signature.parameters[entry.provided];
  if (block === undefined || block.tryPart !== null || !formal?.acceptsOmission) return null;
  const end = block.terminator;
  let expression: CsharpExpression;
  let destination: MirPlace["id"];
  let next: Entry["block"];
  if (end.kind === "goto") {
    const write = block.statements[0];
    if (formal.initializer !== null || block.statements.length !== 1 || write?.kind !== "assign"
      || write.value.kind !== "use" || write.value.operand.kind !== "constant") return null;
    const constant = body.constants[write.value.operand.constant];
    if (constant?.value.kind !== "literal" || constant.value.value.kind !== "absence" || constant.type !== formal.type) return null;
    expression = { kind: "LiteralExpression", value: null };
    destination = write.place;
    next = end.target;
  } else {
    if (end.kind !== "call" || end.callee.kind !== "body" || end.callee.instance.body !== formal.initializer
      || end.destination === null || block.statements.length !== 0 || end.unwind.kind !== "escape") return null;
    const tail = body.blocks[end.next];
    if (tail?.terminator.kind !== "goto" || tail.tryPart !== null || tail.statements.length !== 0) return null;
    const transfer = scalarEnd(block, body, types, access, null, end.next, null, null);
    if ("kind" in transfer || transfer.statements.length !== 1) return null;
    const write = transfer.statements[0];
    if (write?.kind !== "ExpressionStatement" || write.expression.kind !== "AssignmentExpression") return null;
    expression = write.expression.right;
    destination = end.destination;
    next = tail.terminator.target;
  }
  const place = body.places[destination];
  const local = place?.base.kind === "local" ? body.locals[place.base.local] : undefined;
  if (local?.role.kind !== "parameter" || local.role.index !== entry.provided || local.storage !== formal.type) return null;
  const arguments_: CsharpArgument[] = [{ kind: "Argument", name: access.localName(local.id), expression }];
  for (const parameter of parameters)
    arguments_.push({ kind: "Argument", name: parameter.name, expression: name(parameter.name) });
  return { kind: "this", arguments: arguments_, next: { block: next, provided: entry.provided + 1 } };
}

export function planScalarBody(selected: Exclude<PublishedBody, { readonly kind: "template" }>, entry: Entry, signature: Signature, types: Types,
  names: ScalarBodyNames, constructor: boolean, base: NativeBasePlacement | null, scope: { readonly kind: "initializer"; readonly field: string;
    readonly enclosingFormals: ReadonlySet<string> } | { readonly kind: "pre-base-default" | "constructor-omission" } | NativeJoinedPlacement | null): ScalarBodyPlan {
  const { mir: body, tir } = selected;
  const { asynchronous } = tir;
  const header = body.blocks[0];
  if (header === undefined) throw new Error("A selected body must carry its entry.");
  const fixed = fixedFormalCount(signature);
  const joined = scope?.kind === "joined-initializer" ? scope : null;
  const initializerField = scope?.kind === "initializer" ? scope.field : null;
  const reserved = new Set(names.formals.values());
  if (scope?.kind === "initializer") for (const formal of scope.enclosingFormals) reserved.add(formal);
  for (const parameter of names.methodParameters) reserved.add(parameter.name);
  const generated = (stem: string): string => {
    let candidate = joined !== null ? joined.prefix + stem : initializerField === null ? stem : `initial_${stem}`;
    while (reserved.has(candidate)) candidate += "_";
    return candidate;
  };
  const labelOf = (label: string): string => joined === null ? label : joined.prefix + label;
  const placementPrefix = (block: MirBlock["id"]): string => {
    let prefix = labelOf(`joined${block}_`);
    while ([...reserved].some(name => name.replace(/^@/u, "").startsWith(prefix))) prefix += "_";
    return prefix;
  };
  const placedResult: PlacedResult | null = joined !== null ? { destination: joined.destination, done: labelOf("initializerDone") }
    : initializerField === null ? null : {
      destination: { kind: "SimpleMemberAccessExpression", receiver: name("this"), name: initializerField }, done: "initializerDone",
    };
  const selectedLocalName = (id: MirLocal["id"]): string => {
    const role = body.locals[id]?.role;
    return (role?.kind === "parameter" ? names.formals.get(role.index) : undefined) ?? generated(localName(id));
  };
  const initial = body.blocks[base?.argumentTail ?? entry.block];
  const prefix = base != null && base.operands !== null && constructor && initial !== undefined
    ? basePrefix(body, entry, initial, base.operands, types, names, selectedLocalName, generated, base) : null;
  if (base?.operands != null && prefix === null) return refuse(header.origin, "native base constructor argument prefix");
  const first = base?.next ?? entry.block;
  if (initializerField !== null && (names.receiver === null || asynchronous || constructor || entry.provided !== 0
    || signature.parameters.length !== 0 || body.tryRegions.length !== 0))
    return refuse(header.origin, "authored field initializer entry");
  if (joined !== null && (tir.generator || constructor || base !== null || fixed !== 0 || signature.parameters.length !== 0
    || entry.provided !== 0 || joined.captures.length !== tir.captures.length || (joined.receiver === null) !== (names.receiver === null)))
    return refuse(header.origin, "joined lexical initializer entry");
  if (entry.provided > fixed || !constructor && signature.kind !== "call" || signature.receiver !== null)
    return refuse(header.origin, "scalar call signature");
  const declaredResult = constructor ? body.result : signature.result;
  const carrier = names.type(declaredResult);
  const asyncModule = asynchronous && tir.root.kind === "SourceFile";
  const placedAsync = asyncModule || joined !== null;
  if (carrier === null || (asynchronous && !placedAsync ? names.taskCompletion(declaredResult) : declaredResult) !== body.result
    || constructor && (carrier.kind !== "PredefinedType" || carrier.name !== "void"))
    return refuse(header.origin, "scalar return type");
  const nullableResult = selected.inferredResultMayBeAbsent === true
    && isManagedReferenceStorage(types.terms[declaredResult], carrier, names.nominalHolding);
  const result: CsharpTypeNode = asyncModule ? nativeTaskType(carrier) : nullableResult ? { kind: "NullableType", inner: carrier } : carrier;
  const formals = new Map<number, CsharpParameter>();
  const captures: (CsharpParameter | undefined)[] = [];
  let joinedLocations: Map<MirLocal["id"], CsharpExpression> | null = null;
  const variables: CsharpStatement[] = [];
  let unsafe = csharpTypeRequiresUnsafe(result);
  let receiver: MirLocal["id"] | null = null;
  for (const local of body.locals) {
    if (local.role.kind === "exception") continue;
    if (local.role.kind === "receiver") {
      if (receiver !== null || names.receiver !== local.storage || local.source !== null || local.mode !== "by-value")
        return refuse(local.origin, "authored class receiver");
      receiver = local.id;
      continue;
    }
    const type = names.type(local.storage);
    if (type === null || type.kind === "PredefinedType" && type.name === "void") return refuse(local.origin, "scalar local carrier");
    unsafe ||= csharpTypeRequiresUnsafe(type);
    if (prefix?.temporaries.has(local.id) === true) continue;
    if (local.role.kind === "parameter" && local.mode === "by-value") {
      const formal = signature.parameters[local.role.index];
      if (formal === undefined || formal.passing !== "by-value" || formal.type !== local.storage)
        return refuse(local.origin, "scalar formal storage");
      if (formal.kind === "rest") {
        if (local.role.index !== fixed || type.kind !== "ArrayType") return refuse(local.origin, "scalar rest formal storage");
        formals.set(fixed, { name: selectedLocalName(local.id), type, isParams: true });
      } else if (local.role.index < entry.provided) formals.set(local.role.index, { name: selectedLocalName(local.id), type });
      else if (formal.acceptsOmission) variables.push({ kind: "LocalDeclarationStatement", name: selectedLocalName(local.id), type });
      else return refuse(local.origin, "scalar omitted formal storage");
    } else if (local.role.kind === "capture" && (local.mode === "captured-value" || local.mode === "captured-location")) {
      const name = selectedLocalName(local.id);
      if (joined === null) captures[local.role.index] = local.mode === "captured-location" ? { name, type, passing: "ref" } : { name, type };
      else {
        const input = joined.captures[local.role.index];
        if (input === undefined || input.passing !== (local.mode === "captured-location" ? "ref" : undefined))
          return refuse(local.origin, "joined lexical capture");
        if (local.mode === "captured-location") (joinedLocations ??= new Map()).set(local.id, input.expression);
        else variables.push({ kind: "LocalDeclarationStatement", name, type, initializer: input.expression });
      }
    } else if (local.role.kind === "returned-location") {
      if (!isReturnedLocationLocal(local)) return refuse(local.origin, "managed result location mode");
    } else if (local.mode === "local") {
      const nullable = nullableResult && local.storage === declaredResult && (local.role.kind === "temporary" || local.role.kind === "return");
      variables.push({ kind: "LocalDeclarationStatement", name: selectedLocalName(local.id),
        type: nullable ? { kind: "NullableType", inner: type } : type });
    } else return refuse(local.origin, "scalar local passing mode");
  }
  if ((receiver === null) !== (names.receiver === null)) return refuse(header.origin, "authored class receiver");
  const parameters: CsharpParameter[] = [];
  for (const capture of captures) {
    if (capture === undefined) return refuse(header.origin, "scalar capture location");
    parameters.push(capture);
  }
  for (let index = 0; index < entry.provided; index += 1) {
    const parameter = formals.get(index);
    if (parameter === undefined) return refuse(header.origin, "scalar formal location");
    parameters.push(parameter);
  }
  if (fixed < signature.parameters.length) {
    const rest = formals.get(fixed);
    if (rest === undefined) return refuse(header.origin, "scalar rest formal location");
    parameters.push(rest);
  }
  const targets = new Set<string>();
  const protection = body.tryRegions.length === 0 ? null : nativeProtectionOf(body, selectedLocalName, generated, labelOf);
  const usedExceptions = protection === null ? null : new Set<MirLocal["id"]>();
  const storage = protection?.storage ?? null;
  let emitting = header;
  let allocatedLocals: Map<string, ScalarObjectAllocation> | null = null;
  let orderedProperties: Map<MirPlace["id"], string[] | null> | null = null;
  if (names.hasKeyDemand) for (const block of body.blocks) for (const statement of block.statements) {
    if (statement.kind !== "initialize-property" || statement.slot.kind !== "property") continue;
    const place = body.places[statement.receiver];
    const shape = place === undefined ? undefined : types.terms[place.storage];
    if (shape?.kind !== "shape" || names.propertyKeyMethod(shape) === undefined) continue;
    const orders = orderedProperties ??= new Map();
    const prior = orders.get(statement.receiver);
    const { directPart, name: key } = statement.slot;
    if (prior === null || directPart === null || prior?.[directPart] !== undefined) orders.set(statement.receiver, null);
    else if (prior === undefined) {
      const keys: string[] = [];
      keys[directPart] = key;
      orders.set(statement.receiver, keys);
    } else prior[directPart] = key;
  }
  const allocatedType = (local: string) => allocatedLocals?.get(local)?.type;
  const access: ScalarAccess = { ...names, generated, labelOf, placementPrefix, localName: selectedLocalName, allocateObject: (local, storage, receiver, at) => {
    const keys = orderedProperties?.get(receiver);
    if (keys != null) for (const key of keys) if (key === undefined) return null;
    const allocation = names.objectAllocation(storage, keys ?? null, at);
    if (allocation !== null) (allocatedLocals ??= new Map()).set(selectedLocalName(local.id), allocation);
    return allocation?.type ?? null;
  }, initializationField: (receiver, declaration) => {
    const base = body.places[receiver]?.base;
    return base?.kind === "local" ? allocatedLocals?.get(selectedLocalName(base.local))?.fields?.get(declaration) ?? null : null;
  }, local: (local, role) => {
    if (local === receiver) return scope?.kind === "pre-base-default" || scope?.kind === "constructor-omission" ? null
      : joined === null ? name("this") : joined.receiver;
    if (prefix?.temporaries.has(local) === true) return null;
    const alias = joinedLocations?.get(local);
    if (alias !== undefined) return alias;
    if (body.locals[local]?.role.kind === "exception") usedExceptions?.add(local);
    storage?.note(emitting, local, role);
    return name(selectedLocalName(local));
  } };
  if (scope?.kind === "constructor-omission") {
    const initializer = omissionInitializer(body, entry, signature, types, access, parameters);
    return initializer === null ? refuse(header.origin, "ordered derived constructor formal initialization")
      : { kind: "complete", parameters, typeParameters: names.methodParameters, returnType: result, block: content([]), unsafe, async: "none", initializer };
  }
  let awaiting = false;
  let nullableOutputs: Set<string> | null = null;
  let interpolations: Map<MirBlock["id"], NativeInterpolation<MirBlock["id"]>> | null = null;
  const statements = new Map<MirBlock["id"], { readonly incomingIndex: MirPlace["id"] | null; readonly emitted: readonly CsharpStatement[];
    readonly successors: ScalarTransfer["successors"]; readonly awaiting: boolean }>();
  const pending: { readonly id: MirBlock["id"]; readonly indexed: IndexedAccess | null }[] = [{ id: first, indexed: null }];
  for (let work = pending.pop(); work !== undefined; work = pending.pop()) {
    const { id } = work;
    const block = body.blocks[id];
    if (block === undefined) return refuse(header.origin, "scalar block destination");
    const incomingIndex = work.indexed?.place ?? null;
    const previous = statements.get(id);
    if (previous !== undefined) {
      if (previous.incomingIndex !== incomingIndex) return refuse(block.origin, "managed array check with a different incoming place");
      continue;
    }
    emitting = block;
    const emitted: CsharpStatement[] = [];
    let indexed = work.indexed;
    for (const statement of block.statements) {
      const plan = scalarStatement(statement, body, types, access, indexed);
      if (plan?.kind === "unsupported") return plan;
      if (plan !== null) {
        emitted.push(plan);
        indexed = null;
      }
    }
    const next = protection === null ? body.blocks[id + 1]?.id : protection.next(id);
    const end = scalarEnd(block, body, types, access, protection, next, indexed, placedResult);
    if ("kind" in end) return end;
    const stage = block.terminator;
    if (stage.kind === "call" && stage.callee.kind === "direct" && stage.callee.resolution.activation === null) {
      for (const argument of stage.arguments) {
        if (argument.kind !== "place" || argument.passing !== "byref-writeonly-must-init") continue;
        const base = body.places[argument.place]?.base;
        const local = base?.kind === "local" ? body.locals[base.local] : undefined;
        if (local?.mode !== "local") continue;
        const type = names.type(local.storage);
        if (type !== null && isManagedReferenceStorage(types.terms[local.storage], type, names.nominalHolding))
          (nullableOutputs ??= new Set()).add(selectedLocalName(local.id));
      }
    }
    if (stage.kind === "interpolate") {
      const fragment = body.constants[stage.stage === "start" ? stage.head : stage.tail]?.value;
      if (fragment?.kind !== "literal" || fragment.value.kind !== "string") return refuse(stage.origin, "native interpolation text");
      const position = { next: stage.next, emitted, position: emitted.length, literal: fragment.value.value };
      if (stage.stage === "start") (interpolations ??= new Map()).set(id, { start: position, parts: new Map() });
      else {
        const group = interpolations?.get(stage.start);
        const value = operandOf(body, types, access, stage.operand);
        const destination = stage.destination === null ? null : placeOf(body, types, access, stage.destination, "write");
        if (group === undefined || value === null || stage.destination !== null && destination === null)
          return refuse(stage.origin, "native interpolation operand or destination");
        const storage = stage.operand.kind === "place" ? body.places[stage.operand.place]?.storage : body.constants[stage.operand.constant]?.type;
        const textType = storage !== undefined && scalarTypeSpelling(types, optionalScalar(types, storage) ?? storage) === "string" ? names.type(storage) : null;
        group.parts.set(id, { ...position, value, destination, textType });
      }
    }
    const suspends = stage.kind === "await" || end.awaiting === true;
    awaiting ||= suspends;
    unsafe ||= end.unsafe === true;
    if (block.terminator.kind === "invoke") {
      const { kind } = block.terminator.operation.decision.operation;
      unsafe ||= kind === "pointer-read" || kind === "pointer-write";
    }
    if (block.terminator.kind === "array-start" && block.terminator.range !== null)
      variables.push({ kind: "LocalDeclarationStatement", name: generated(rangeLengthName(id)), type: { kind: "PredefinedType", name: "int" } });
    emitted.push(...end.statements);
    for (const row of end.statements) {
      if (row.kind === "GotoStatement") targets.add(row.label);
      else if (row.kind === "IfStatement") for (const branch of row.thenBody.statements) {
        if (branch.kind === "GotoStatement") targets.add(branch.label);
      }
      else if (row.kind === "SwitchStatement") for (const section of row.sections) for (const branch of section.statements) {
        if (branch.kind === "GotoStatement") targets.add(branch.label);
      }
    }
    statements.set(id, { incomingIndex, emitted, successors: end.successors, awaiting: suspends });
    for (const successor of end.successors) pending.push({ id: successor, indexed: end.indexed?.target === successor ? end.indexed.access : null });
    const region = protection?.regionAt(block.id);
    if (region?.handler != null) pending.push({ id: region.handler, indexed: null });
    if (region?.cleanup != null) pending.push({ id: region.cleanup, indexed: null });
  }
  if (awaiting && !asynchronous) return refuse(header.origin, "native await in a synchronous body");
  if (interpolations !== null) for (const [id, group] of interpolations) {
    emitInterpolation(group, suffix => generated(`interpolation${id}${suffix}`), variables, () => {
      if (!awaiting) return false;
      const pending = [group.start.next];
      const seen = new Set<MirBlock["id"]>();
      for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
        if (seen.has(current) || group.parts.get(current)?.destination != null) continue;
        if (statements.get(current)?.awaiting === true) return true;
        seen.add(current);
        for (const successor of statements.get(current)?.successors ?? []) pending.push(successor);
      }
      return false;
    });
  }
  const discarded = storage?.discardedNames();
  const statementAt = (block: MirBlock["id"]) => {
    const rows = statements.get(block)?.emitted;
    if (rows === undefined || discarded === undefined || discarded.size === 0) return rows;
    return rows.map((row): CsharpStatement => {
      if (row.kind !== "ExpressionStatement" || row.expression.kind !== "AssignmentExpression"
        || row.expression.left.kind !== "IdentifierName" || !discarded.has(row.expression.left.name)) return row;
      return reserved.has("_") ? { kind: "SwitchStatement", expression: row.expression.right, sections: [{
        kind: "SwitchSection", label: { kind: "DefaultSwitchLabel" }, statements: [{ kind: "BreakStatement" }],
      }] } : assignment(name("_"), row.expression.right);
    });
  };
  const regions = protection?.assemble(statementAt, targets, local => usedExceptions?.has(local) === true);
  const roots = protection?.root ?? physicalBlocks(body);
  const entryLabel = protection?.branchLabel(null, first) ?? labelOf(blockLabel(first));
  if (storage !== null || allocatedLocals !== null || nullableOutputs !== null) {
    const crossing = storage?.crossingNames();
    let retained = 0;
    for (let statement of variables) {
      if (statement.kind === "LocalDeclarationStatement" && discarded?.has(statement.name) === true) continue;
      if (statement.kind === "LocalDeclarationStatement") {
        const allocated = allocatedType(statement.name);
        const type = allocated ?? statement.type;
        if (nullableOutputs?.has(statement.name) === true && type.kind !== "NullableType")
          statement = { ...statement, type: { kind: "NullableType", inner: type } };
        else if (allocated !== undefined) statement = { ...statement, type: allocated };
      }
      variables[retained++] = statement.kind === "LocalDeclarationStatement" && statement.initializer === undefined && crossing?.has(statement.name)
        ? { ...statement, initializer: { kind: "DefaultExpression", type: statement.type, nullForgiving: true } } : statement;
    }
    variables.length = retained;
  }
  for (const statement of assembleNativeBlocks(roots, entryLabel, statementAt, targets, regions, labelOf)) variables.push(statement);
  if (placedResult !== null && targets.has(placedResult.done))
    variables.push({ kind: "LabeledStatement", name: placedResult.done, statement: { kind: "EmptyStatement" } });
  return { kind: "complete", parameters, typeParameters: names.methodParameters, returnType: result, block: content(variables), unsafe, initializer: prefix === null ? null : { kind: "base", ...prefix.initializer },
    async: !asynchronous ? "none" : awaiting ? "with-await" : "without-await" };
}
