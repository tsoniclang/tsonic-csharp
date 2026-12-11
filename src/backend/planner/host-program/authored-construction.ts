import type { HostProgram, MirOperand } from "@tsonic/host";
import { fixedFormalCount } from "@tsonic/host";
import type { CsharpParameter, CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import type { AuthoredClass, ClassEntry, NominalApplication } from "./authored-class.js";
import { isBaseArgumentStep } from "./scalar-body.js";
import type { BaseArgumentStep, NativeBasePlacement, ScalarBodyPlan, ScalarClassAllocation } from "./scalar-body.js";

type Body = Exclude<HostProgram["modules"][number]["bodies"][number], { readonly kind: "template" }>;
type MirBlock = Body["mir"]["blocks"][number];
type Refused = Extract<ScalarBodyPlan, { readonly kind: "unsupported" }>;
type ConstructionCall = Extract<MirBlock["terminator"], { readonly kind: "call" }>;
type Types = HostProgram["index"]["types"];

export function constructorSignatureFailure(body: Body, signature: Types["signatures"][number], types: Types,
  open: NominalApplication<AuthoredClass> | null): string | null {
  const receiver = body.tir.receiver;
  if (signature.kind !== "construct" || body.tir.asynchronous || receiver === undefined || receiver.role === "object-method") return "authored constructor signature";
  if (open === null) return signature.typeParameters.length === 0 && receiver.storage === signature.result ? null : "applied constructor result";
  const self = types.terms[receiver.storage];
  const result = types.terms[signature.result];
  if (self?.kind !== "self" || self.owner !== receiver.declaration.owner || result?.kind !== "declared" || result.facet !== "instance"
    || result.extent !== null || result.definition !== self.owner || result.arguments.length !== open.arguments.size
    || signature.typeParameters.length !== result.arguments.length) return "declaring class constructor result";
  let position = 0;
  for (const parameter of open.arguments.keys()) {
    const storage = result.arguments[position];
    const argument = storage === undefined ? undefined : types.terms[storage];
    if (argument?.kind !== "param" || argument.parameter !== parameter || signature.typeParameters[position]?.declaration !== parameter)
      return "declaring class constructor parameter";
    position++;
  }
  return null;
}

export function inheritedConstructorParameters(parameters: readonly CsharpParameter[], open: Body, types: Types,
  render: (storage: Body["mir"]["result"]) => CsharpTypeNode | null): readonly CsharpParameter[] | null {
  const signature = types.signatures[open.tir.signature];
  if (signature === undefined || open.tir.captures.length !== 0) return null;
  const forwarded: CsharpParameter[] = [];
  for (const parameter of parameters) {
    const position = parameter.isParams === true ? fixedFormalCount(signature) : forwarded.length;
    const source = signature.parameters[position];
    const type = source === undefined ? null : render(source.type);
    if (type === null) return null;
    forwarded.push({ ...parameter, type });
  }
  return forwarded;
}

function providedOperands(call: ConstructionCall, provided: number): readonly MirOperand[] | null {
  const operands: MirOperand[] = [];
  for (const [index, argument] of call.arguments.entries()) {
    if (index < provided) {
      if (argument.kind !== "value" || argument.passing !== "by-value") return null;
      operands.push(argument.operand);
    } else if (argument.kind !== "omitted") return null;
  }
  return operands.length === provided ? operands : null;
}

export function authoredConstruction(classes: ReadonlyMap<Body["tir"]["owner"], AuthoredClass | null>,
  classOf: (storage: Body["mir"]["result"]) => NominalApplication<AuthoredClass> | null,
  placementOf: (instance: Body["instance"], provided: number) => ClassEntry | null | undefined) {
  function fieldPlacements(body: Body, owner: AuthoredClass, cursor: { block: MirBlock["id"]; position: number }, site: MirBlock["terminator"]["tir"],
    receiver: Body["mir"]["places"][number]["id"] | null, prefix: MirBlock["id"] | null): boolean {
    for (const [definition, field] of owner.fields) {
      if (field.initializer === null) continue;
      if (receiver === null) return false;
      const block = body.mir.blocks[cursor.block];
      const call = block?.terminator;
      if (block?.tryPart !== null || block.id !== prefix && block.statements.length !== 0 || call?.kind !== "call" || call.callee.kind !== "construction"
        || call.callee.placement !== cursor.position || call.tir.body !== site.body || call.tir.node !== site.node || call.unwind.kind !== "escape"
        || call.destination === null || call.arguments.length !== 0 || call.callee.execution.provided !== 0
        || call.receiver?.kind !== "place" || call.receiver.place !== receiver) return false;
      const destination = body.mir.places[call.destination];
      const base = destination?.base;
      const initializer = placementOf(call.callee.execution.instance, 0);
      if (!(base?.kind === "place" && base.place === receiver && base.projection.kind === "initialization-field"
      && base.projection.placement === cursor.position && base.projection.field.owner === definition && base.projection.field.node === field.node
      && destination?.storage === field.storage && initializer?.owner === owner && initializer.member.kind === "initializer"
      && initializer.member.field === field)) return false;
      cursor.block = call.next;
      cursor.position += 1;
    }
    return true;
  }

  const placedConstructor = (owner: AuthoredClass, body: Body, cursor: { block: MirBlock["id"]; position: number },
    site: MirBlock["terminator"]["tir"], receiver: Body["mir"]["places"][number]["id"] | null, prefix: MirBlock["id"] | null): AuthoredClass | null => {
    let current: AuthoredClass | null = owner;
    let remaining = classes.size;
    while (current !== null && remaining-- > 0) {
      if ((current.base === null || !current.explicitConstructor) && !fieldPlacements(body, current, cursor, site, receiver, prefix)) return null;
      if (current.explicitConstructor || current.base === null) return current;
      current = classes.get(current.base.definition) ?? null;
    }
    return null;
  };

  function base(owner: AuthoredClass, body: Body, entry: Body["mir"]["entries"][number]): NativeBasePlacement | Refused {
    let prefix = body.mir.blocks[entry.block];
    const expected = owner.base === null ? null : classes.get(owner.base.definition);
    if (expected == null || prefix === undefined)
      return { kind: "unsupported", operation: "authored base constructor placement", origin: owner.origin };
    const argumentSteps: BaseArgumentStep[] = [];
    let current: AuthoredClass | null | undefined = owner;
    for (let depth = 0; current != null; ++depth) {
      if (depth > classes.size) return { kind: "unsupported", operation: "acyclic base placement", origin: owner.origin };
      if (current !== owner && current.explicitConstructor || [...current.fields.values()].some(field => field.initializer !== null)) break;
      if (current.base === null) return { operands: null, next: entry.block, argumentSteps, argumentTail: entry.block, beforeFields: false };
      current = classes.get(current.base.definition);
    }
    while (isBaseArgumentStep(prefix)) {
      const next: MirBlock | undefined = body.mir.blocks[prefix.terminator.next];
      if (argumentSteps.length >= body.mir.blocks.length || next === undefined)
        return { kind: "unsupported", operation: "ordered base argument evaluation", origin: prefix.origin };
      argumentSteps.push(prefix);
      prefix = next;
    }
    const first = prefix.terminator;
    const cursor = { block: prefix.id, position: 0 };
    const receiver = first.kind === "call" && first.receiver?.kind === "place" ? body.mir.places[first.receiver.place] : undefined;
    const local = receiver?.base.kind === "local" ? body.mir.locals[receiver.base.local] : undefined;
    const receiverPlace = receiver !== undefined && local?.role.kind === "receiver" && receiver.storage === body.tir.receiver?.storage ? receiver.id : null;
    if (!fieldPlacements(body, owner, cursor, first.tir, receiverPlace, prefix.id))
      return { kind: "unsupported", operation: "ordered pre-base field initialization", origin: first.origin };
    const beforeFields = argumentSteps.length !== 0 && cursor.position !== 0;
    const implementation = placedConstructor(expected, body, cursor, first.tir, receiverPlace, prefix.id);
    if (implementation === null)
      return { kind: "unsupported", operation: "ordered base construction", origin: first.origin };
    if (!implementation.explicitConstructor) {
      if (argumentSteps.length !== 0 || cursor.block !== entry.block && body.mir.blocks[entry.block]?.statements.length !== 0)
        return { kind: "unsupported", operation: "implicit base construction prefix", origin: first.origin };
      return { operands: null, next: cursor.block, argumentSteps, argumentTail: prefix.id, beforeFields };
    } else {
      const block = body.mir.blocks[cursor.block];
      const call = block?.terminator;
      const use = call?.kind === "call" && call.callee.kind === "construction" ? call.callee : null;
      const selected = use === null ? undefined : placementOf(use.execution.instance, use.execution.provided);
      if (block?.tryPart !== null || call?.kind !== "call" || use?.placement !== cursor.position
        || cursor.position > 0 && block.statements.length !== 0 || call.receiver?.kind !== "place" || call.receiver.place !== receiverPlace
        || call.tir.body !== first.tir.body || call.tir.node !== first.tir.node
        || selected?.owner !== implementation || selected.member.kind !== "constructor" || call.destination !== null || call.unwind.kind !== "escape")
        return { kind: "unsupported", operation: "authored base constructor placement", origin: owner.origin };
      const operands = providedOperands(call, use.execution.provided);
      if (operands === null) return { kind: "unsupported", operation: "authored base constructor argument transport", origin: call.origin };
      return { operands, next: call.next, argumentSteps, argumentTail: prefix.id, beforeFields };
    }
  }

  function allocation(body: Body, block: MirBlock): ScalarClassAllocation | null {
    const allocation = block.terminator;
    if (allocation.kind !== "allocate-reference" || allocation.formation !== "class" || allocation.unwind.kind !== "escape" || block.tryPart !== null) return null;
    const location = body.mir.places[allocation.destination];
    const selectedClass = location === undefined ? null : classOf(location.storage);
    if (selectedClass === null || location?.base.kind !== "local") return null;
    const owner = selectedClass.owner;
    const cursor = { block: allocation.next, position: 0 };
    const implementation = placedConstructor(owner, body, cursor, allocation.tir, allocation.destination, null);
    if (implementation === null) return null;
    const { block: next, position } = cursor;
    const placement = () => {
      const block = body.mir.blocks[next];
      const call = block?.terminator;
      if (call?.kind !== "call" || call.callee.kind !== "construction" || call.tir.body !== allocation.tir.body
        || call.tir.node !== allocation.tir.node) return undefined;
      if (block?.tryPart !== null || block.statements.length !== 0 || call.unwind.kind !== "escape"
        || call.receiver?.kind !== "place" || call.receiver.place !== allocation.destination || call.callee.placement !== position) return null;
      return { call, execution: call.callee.execution };
    };
    const written = placement();
    if (!implementation.explicitConstructor)
      return written === undefined && body.mir.blocks[next] !== undefined ? { type: selectedClass.type, arguments: [], next } : null;
    if (written == null || written.call.destination !== null) return null;
    const { call: place, execution } = written;
    const selected = placementOf(execution.instance, execution.provided);
    if (selected?.owner !== implementation || selected.member.kind !== "constructor") return null;
    const operands = providedOperands(place, execution.provided);
    return operands === null || operands.some(operand => operand.kind === "place" && body.mir.places[operand.place]?.base.kind !== "local")
      ? null : { type: selectedClass.type, arguments: operands, next: place.next };
  }
  return { allocation, base };
}
