import type { HostProgram, MirOperand } from "@tsonic/host";
import type { AuthoredClass, ClassEntry } from "./authored-class.js";
import type { NativeBasePlacement, ScalarBodyPlan, ScalarClassAllocation } from "./scalar-body.js";

type Body = Extract<HostProgram["modules"][number]["bodies"][number], { readonly kind: "selected" }>;
type MirBlock = Body["mir"]["blocks"][number];
type Refused = Extract<ScalarBodyPlan, { readonly kind: "unsupported" }>;

export function authoredConstruction(classes: ReadonlyMap<Body["tir"]["owner"], AuthoredClass | null>,
  classOf: (storage: Body["mir"]["result"]) => AuthoredClass | null,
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
      current = classes.get(current.base) ?? null;
    }
    return null;
  };

  function base(owner: AuthoredClass, body: Body, entry: Body["mir"]["entries"][number]): NativeBasePlacement | Refused {
    let prefix = body.mir.blocks[entry.block];
    const expected = owner.base === null ? null : classes.get(owner.base);
    if (expected == null || prefix === undefined)
      return { kind: "unsupported", operation: "authored base constructor placement", origin: owner.origin };
    const argumentCalls: MirBlock[] = [];
    let current: AuthoredClass | null | undefined = owner;
    for (let depth = 0; current != null; ++depth) {
      if (depth > classes.size) return { kind: "unsupported", operation: "acyclic base placement", origin: owner.origin };
      if (current !== owner && current.explicitConstructor || [...current.fields.values()].some(field => field.initializer !== null)) break;
      if (current.base === null) return { call: null, next: entry.block, argumentCalls, argumentTail: entry.block, beforeFields: false };
      current = classes.get(current.base);
    }
    while (prefix.terminator.kind === "call" && prefix.terminator.callee.kind === "direct" && prefix.terminator.receiver === null
      && prefix.terminator.destination !== null && prefix.terminator.unwind.kind === "escape" && prefix.tryPart === null) {
      const next: MirBlock | undefined = body.mir.blocks[prefix.terminator.next];
      if (argumentCalls.length >= body.mir.blocks.length || next === undefined)
        return { kind: "unsupported", operation: "ordered base argument evaluation", origin: prefix.origin };
      argumentCalls.push(prefix);
      prefix = next;
    }
    const first = prefix.terminator;
    const cursor = { block: prefix.id, position: 0 };
    const receiver = first.kind === "call" && first.receiver?.kind === "place" ? body.mir.places[first.receiver.place] : undefined;
    const local = receiver?.base.kind === "local" ? body.mir.locals[receiver.base.local] : undefined;
    const receiverPlace = receiver !== undefined && local?.role.kind === "receiver" && receiver.storage === body.tir.classReceiver?.storage ? receiver.id : null;
    if (!fieldPlacements(body, owner, cursor, first.tir, receiverPlace, prefix.id))
      return { kind: "unsupported", operation: "ordered pre-base field initialization", origin: first.origin };
    const beforeFields = argumentCalls.length !== 0 && cursor.position !== 0;
    const implementation = placedConstructor(expected, body, cursor, first.tir, receiverPlace, prefix.id);
    if (implementation === null)
      return { kind: "unsupported", operation: "ordered base construction", origin: first.origin };
    if (!implementation.explicitConstructor) {
      if (argumentCalls.length !== 0 || cursor.block !== entry.block && body.mir.blocks[entry.block]?.statements.length !== 0)
        return { kind: "unsupported", operation: "implicit base construction prefix", origin: first.origin };
      return { call: null, next: cursor.block, argumentCalls, argumentTail: prefix.id, beforeFields };
    } else {
      const block = body.mir.blocks[cursor.block];
      const call = block?.terminator;
      const use = call?.kind === "call" && call.callee.kind === "construction" ? call.callee : null;
      const selected = use === null ? undefined : placementOf(use.execution.instance, use.execution.provided);
      if (block?.tryPart !== null || call?.kind !== "call" || use?.placement !== cursor.position
        || cursor.position > 0 && block.statements.length !== 0 || call.receiver?.kind !== "place" || call.receiver.place !== receiverPlace
        || call.tir.body !== first.tir.body || call.tir.node !== first.tir.node
        || selected?.owner !== implementation || selected.member.kind !== "constructor" || call.destination !== null || call.unwind.kind !== "escape"
        || call.arguments.length !== use.execution.provided)
        return { kind: "unsupported", operation: "authored base constructor placement", origin: owner.origin };
      return { call, next: call.next, argumentCalls, argumentTail: prefix.id, beforeFields };
    }
  }

  function allocation(body: Body, block: MirBlock): ScalarClassAllocation | null {
    const allocation = block.terminator;
    if (allocation.kind !== "class-allocate" || allocation.unwind.kind !== "escape" || block.tryPart !== null) return null;
    const location = body.mir.places[allocation.destination];
    const owner = location === undefined ? null : classOf(location.storage);
    if (owner === null || location?.base.kind !== "local") return null;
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
      return written === undefined && body.mir.blocks[next] !== undefined ? { type: owner.type, arguments: [], next } : null;
    if (written == null || written.call.destination !== null) return null;
    const { call: place, execution } = written;
    const selected = placementOf(execution.instance, execution.provided);
    if (selected?.owner !== implementation || selected.member.kind !== "constructor") return null;
    const arguments_: MirOperand[] = [];
    for (const operand of place.arguments) {
      if (operand.kind !== "value" || operand.passing !== "by-value"
        || operand.operand.kind === "place" && body.mir.places[operand.operand.place]?.base.kind !== "local") return null;
      arguments_.push(operand.operand);
    }
    return arguments_.length === execution.provided ? { type: owner.type, arguments: arguments_, next: place.next } : null;
  }
  return { allocation, base };
}
