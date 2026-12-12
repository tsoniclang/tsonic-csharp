import type { HostProgram } from "@tsonic/host";
import type { CsharpBlock, CsharpCatchClause, CsharpExpression, CsharpStatement, CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import { assign, callStatic, literalNumber } from "../expressions/csharp-expression-builders.js";
import { qualifiedCsharpType } from "../types/csharp-type-primitives.js";

type Body = Extract<HostProgram["modules"][number]["bodies"][number], { readonly kind: "selected" }>["mir"];
type Block = Body["blocks"][number];
type BlockId = Block["id"];
type LocalId = Body["locals"][number]["id"];
type Part = NonNullable<Block["tryPart"]>;
type Unwind = Extract<Block["terminator"], { readonly kind: "call" }>["unwind"];
type ThrowOperand = Extract<Block["terminator"], { readonly kind: "throw" }>["operand"];
type Position = BlockId | { readonly region: BlockId };
type StatementsOf = (block: BlockId) => readonly CsharpStatement[] | undefined;

type NativeRegion = Body["tryRegions"][number] & {
  readonly parts: Record<Part["kind"], Position[]>;
};

interface RoutedCleanup {
  readonly continuations: Set<BlockId>;
  resumes: boolean;
}

interface RoutedTransfer {
  readonly statements: readonly CsharpStatement[];
  readonly successors: readonly BlockId[];
}

interface RoutedStorage {
  readonly note: (block: Block, local: LocalId, access: LocalAccess) => void;
  readonly crossingNames: () => ReadonlySet<string>;
  readonly discardedNames: () => ReadonlySet<string>;
}

export type LocalAccess = "read" | "location" | "write";

export interface NativeProtection {
  readonly root: readonly Position[];
  readonly next: (block: BlockId) => BlockId | undefined;
  readonly regionAt: (entry: BlockId) => NativeRegion | undefined;
  readonly branchLabel: (from: Block | null, target: BlockId) => string;
  readonly unwinds: (block: Block, unwind: Unwind) => boolean;
  readonly rethrows: (block: Block, operand: ThrowOperand) => boolean;
  readonly routed: (cleanup: BlockId) => boolean;
  readonly depart: (cleanup: BlockId, continuation: BlockId) => RoutedTransfer | null;
  readonly resume: (block: Block, cleanup: BlockId) => RoutedTransfer | null;
  readonly storage: RoutedStorage | null;
  readonly assemble: (statements: StatementsOf, targets: Set<string>, exceptionUsed: (local: LocalId) => boolean) =>
    ReadonlyMap<BlockId, CsharpStatement>;
}

export const blockLabel = (block: BlockId): string => `block${block}`;
const regionLabel = (block: BlockId): string => `protectedRegion${block}`;
export const cleanupLabel = (region: BlockId): string => `cleanupEnd${region}`;
export const jumpTo = (label: string): CsharpStatement => ({ kind: "GotoStatement", label });
const labelAt = (name: string): CsharpStatement => ({ kind: "LabeledStatement", name, statement: { kind: "EmptyStatement" } });
const variable = (name: string): CsharpExpression => ({ kind: "IdentifierName", name });
const exceptionType: CsharpTypeNode = { kind: "AliasQualifiedName", alias: "global", name: qualifiedCsharpType("System", "Exception") };
const dispatchType: CsharpTypeNode = { kind: "AliasQualifiedName", alias: "global",
  name: qualifiedCsharpType("System.Runtime.ExceptionServices", "ExceptionDispatchInfo") };

function throwPending(expression: CsharpExpression): CsharpStatement {
  return { kind: "ExpressionStatement", expression: callStatic(dispatchType, "Throw", [expression]) };
}

export function* assembleNativeBlocks(positions: Iterable<Position>, entryLabel: string, statements: StatementsOf, targets: Set<string>,
  regions: ReadonlyMap<BlockId, CsharpStatement> | undefined, labelOf: (name: string) => string): Generator<CsharpStatement> {
  let entered = false;
  for (const position of positions) {
    const rows = typeof position === "number" ? statements(position) : undefined;
    const region = typeof position !== "number" ? regions?.get(position.region) : undefined;
    if (rows === undefined && region === undefined) continue;
    const label = labelOf(typeof position === "number" ? blockLabel(position) : regionLabel(position.region));
    if (!entered) {
      entered = true;
      if (entryLabel !== label) {
        targets.add(entryLabel);
        yield jumpTo(entryLabel);
      }
    }
    if (targets.has(label)) yield labelAt(label);
    if (rows !== undefined) yield* rows;
    if (region !== undefined) yield region;
  }
}

function blockOf(statements: readonly CsharpStatement[]): CsharpBlock {
  return { kind: "Block", statements };
}

export function nativeProtectionOf(body: Body, localName: (local: LocalId) => string, generated: (stem: string) => string,
  labelOf: (name: string) => string): NativeProtection {
  const pendingException = (cleanup: BlockId): string => generated(`pendingException${cleanup}`);
  const pendingTarget = (cleanup: BlockId): string => generated(`pendingTarget${cleanup}`);
  const root: Position[] = [];
  const regions = new Map<BlockId, NativeRegion>();
  const flattened = new Map<BlockId, Part | null>();
  const next = new Map<BlockId, BlockId>();
  const routed = new Map<BlockId, RoutedCleanup>();
  for (const block of body.blocks) {
    const end = block.terminator;
    if (end.kind === "cleanup-discard" && block.tryPart !== null && !routed.has(end.entry))
      routed.set(end.entry, { continuations: new Set(), resumes: false });
  }
  if (routed.size !== 0) for (const block of body.blocks) {
    const end = block.terminator;
    if (end.kind === "cleanup-resume") {
      const route = routed.get(end.entry);
      if (route !== undefined) route.resumes = true;
    } else if (end.kind === "cleanup-enter" && end.transfer === "control")
      routed.get(end.entry)?.continuations.add(end.continuation);
  }
  const nativePart = (part: Part | null): Part | null => part !== null && flattened.has(part.region)
    ? flattened.get(part.region) ?? null : part;
  for (const region of body.tryRegions) {
    const enclosing = nativePart(region.enclosing);
    if (region.cleanup === null && region.handler === null) flattened.set(region.entry, enclosing);
    else regions.set(region.entry, { ...region, enclosing, parts: { try: [], catch: [], finally: [] } });
  }
  function add(part: Part | null, position: Position): void {
    const group = part === null ? root : regions.get(part.region)?.parts[part.kind];
    if (group === undefined) throw new Error("A protected block must retain its owning native part.");
    const prior = group[group.length - 1];
    if (typeof prior === "number") next.set(prior, typeof position === "number" ? position : position.region);
    group.push(position);
  }
  for (const block of body.blocks) {
    const region = regions.get(block.id);
    if (region !== undefined) add(region.enclosing, { region: block.id });
    add(nativePart(block.tryPart), block.id);
  }
  function routedStorage(): RoutedStorage {
    const slots = new Map<LocalId, { readonly locations: Set<BlockId>; readonly reads: Set<Part | null> }>();
    const inside = new Map<Part, ReadonlySet<BlockId>>();
    function enclosing(part: Part | null): ReadonlySet<BlockId> | null {
      if (part === null) return null;
      const known = inside.get(part);
      if (known !== undefined) return known;
      const protectedBy = new Set<BlockId>();
      for (let current: Part | null = part; current !== null; current = regions.get(current.region)?.enclosing ?? null) {
        const cleanup = regions.get(current.region)?.cleanup;
        if (current.kind !== "finally" && cleanup != null && routed.has(cleanup)) protectedBy.add(cleanup);
      }
      inside.set(part, protectedBy);
      return protectedBy;
    }
    return {
      note(block, local, access) {
        const part = nativePart(block.tryPart);
        const locations = access === "read" ? null : enclosing(part);
        if (access === "write" && (locations === null || locations.size === 0)) return;
        let slot = slots.get(local);
        if (slot === undefined) {
          slot = { locations: new Set(), reads: new Set() };
          slots.set(local, slot);
        }
        if (access !== "write") slot.reads.add(part);
        if (locations !== null) for (const region of locations) slot.locations.add(region);
      },
      crossingNames() {
        const names = new Set<string>();
        for (const [local, slot] of slots) {
          const name = localName(local);
          for (const part of slot.reads) {
            const surrounded = enclosing(part);
            for (const cleanup of slot.locations) {
              if (surrounded?.has(cleanup) === true) continue;
              names.add(name);
              break;
            }
            if (names.has(name)) break;
          }
        }
        return names;
      },
      discardedNames() {
        const names = new Set<string>();
        for (const { resumes, continuations } of routed.values()) {
          if (resumes) continue;
          for (const continuation of continuations) {
            const end = body.blocks[continuation]?.terminator;
            if (end?.kind !== "return" || end.value?.kind !== "place") continue;
            const written = body.places[end.value.place]?.base;
            if (written?.kind !== "local") continue;
            const local = body.locals[written.local];
            if (local?.role.kind === "temporary" && local.mode === "local" && slots.get(local.id)?.reads.size === 0)
              names.add(localName(local.id));
          }
        }
        return names;
      },
    };
  }
  function branchLabel(from: Block | null, target: BlockId): string {
    const part = from === null ? null : nativePart(from.tryPart);
    return labelOf(regions.has(target) && !(part?.region === target && part.kind === "try") ? regionLabel(target) : blockLabel(target));
  }
  function unwinds(block: Block, unwind: Unwind): boolean {
    if (unwind.kind === "escape") return true;
    if (unwind.kind === "carry") return unwind.route === "lexical" && nativePart(block.tryPart) !== null;
    if (unwind.kind !== "handler") return false;
    for (let part = nativePart(block.tryPart); part !== null; part = regions.get(part.region)?.enclosing ?? null) {
      const handler = regions.get(part.region)?.handler;
      if (part.kind !== "try" || handler == null) continue;
      const target = body.blocks[handler]?.tryPart;
      if (target?.kind !== "catch" || target.exception !== unwind.exception) return false;
      if (handler === unwind.target) return true;
      const landing = body.blocks[unwind.target];
      return landing?.tryPart === null && landing.terminator.kind === "goto" && landing.terminator.target === handler;
    }
    return false;
  }
  function rethrows(block: Block, operand: ThrowOperand): boolean {
    if (operand.kind !== "place") return false;
    for (let part = nativePart(block.tryPart); part !== null; part = regions.get(part.region)?.enclosing ?? null) {
      if (part.kind === "catch") return part.exception !== null && part.original && part.exception === operand.place;
    }
    return false;
  }
  function depart(cleanup: BlockId, continuation: BlockId): RoutedTransfer | null {
    const route = routed.get(cleanup);
    if (route === undefined) return null;
    return { statements: [
      ...(route.resumes && route.continuations.size > 1 ? [assign(variable(pendingTarget(cleanup)), literalNumber(continuation))] : []),
      jumpTo(labelOf(blockLabel(cleanup))),
    ], successors: [] };
  }
  function resume(block: Block, cleanup: BlockId): RoutedTransfer | null {
    const route = routed.get(cleanup);
    if (route === undefined) return null;
    const destinations = [...route.continuations];
    const first = destinations[0];
    const exception = pendingException(cleanup);
    if (first === undefined) {
      const failure = variable(exception);
      return { statements: [throwPending(failure), { kind: "ThrowStatement", expression: failure }], successors: [] };
    }
    const caught = generated(`resumingException${cleanup}`);
    const statements: CsharpStatement[] = [{
      kind: "IfStatement", condition: { kind: "IsPatternExpression", expression: variable(exception), type: exceptionType, designation: caught },
      thenBody: blockOf([throwPending(variable(caught))]),
    }];
    if (destinations.length === 1) statements.push(jumpTo(branchLabel(block, first)));
    else statements.push({ kind: "SwitchStatement", expression: variable(pendingTarget(cleanup)), sections: destinations.map((target, index) => ({
      kind: "SwitchSection", label: index === 0 ? { kind: "DefaultSwitchLabel" }
        : { kind: "CaseSwitchLabel", expression: literalNumber(target) },
      statements: [jumpTo(branchLabel(block, target))],
    })) });
    return { statements, successors: destinations };
  }
  function assemble(statements: StatementsOf, targets: Set<string>, exceptionUsed: (local: LocalId) => boolean):
    ReadonlyMap<BlockId, CsharpStatement> {
    const native = new Map<BlockId, CsharpStatement>();
    for (const region of [...regions.values()].reverse()) {
      const { parts, entry, handler, cleanup } = region;
      if (statements(entry) === undefined) continue;
      const render = (kind: Part["kind"], start: BlockId) =>
        [...assembleNativeBlocks(parts[kind], labelOf(blockLabel(start)), statements, targets, native, labelOf)];
      const tryBody = blockOf(render("try", entry));
      let catchClause: CsharpCatchClause | undefined;
      if (handler !== null) {
        const catchBody = blockOf(render("catch", handler));
        const part = body.blocks[handler]?.tryPart;
        if (part?.kind !== "catch") throw new Error("A catch must retain its selected physical entry.");
        const base = part.exception === null ? null : body.places[part.exception]?.base;
        if (base !== null && base?.kind !== "local") throw new Error("A catch must retain its incoming exception cell.");
        catchClause = base === null || !exceptionUsed(base.local) ? { kind: "CatchClause", body: catchBody }
          : { kind: "CatchClause", variableName: localName(base.local),
            variableType: { kind: "AliasQualifiedName", alias: "global", name: qualifiedCsharpType("System", "Exception") },
            body: catchBody };
      }
      let finallyBody: CsharpBlock | undefined;
      if (cleanup !== null) {
        const rows = render("finally", cleanup);
        const route = routed.get(cleanup);
        if (route !== undefined) {
          const outside: CsharpStatement[] = [];
          const exception = pendingException(cleanup);
          const caught = generated(`caughtException${cleanup}`);
          if (route.resumes) outside.push({ kind: "LocalDeclarationStatement", name: exception, type: exceptionType,
            initializer: { kind: "DefaultExpression", type: exceptionType, nullForgiving: true } });
          if (route.resumes && route.continuations.size > 1)
            outside.push({ kind: "LocalDeclarationStatement", name: pendingTarget(cleanup), type: { kind: "PredefinedType", name: "int" },
              initializer: literalNumber(0) });
          outside.push({ kind: "TryStatement", tryBody: catchClause === undefined ? tryBody
            : blockOf([{ kind: "TryStatement", tryBody, catchClause }]),
            catchClause: route.resumes ? { kind: "CatchClause", variableName: caught, variableType: exceptionType,
              body: blockOf([assign(variable(exception), variable(caught))]) } : { kind: "CatchClause", body: blockOf([]) } });
          outside.push(...rows);
          native.set(entry, { kind: "Block", body: blockOf(outside) });
          continue;
        }
        const end = labelOf(cleanupLabel(entry));
        if (targets.has(end)) rows.push(labelAt(end));
        finallyBody = blockOf(rows);
      }
      native.set(entry, { kind: "TryStatement", tryBody,
        ...(catchClause === undefined ? {} : { catchClause }), ...(finallyBody === undefined ? {} : { finallyBody }) });
    }
    return native;
  }
  return { root, next: block => next.get(block), regionAt: entry => regions.get(entry), branchLabel, unwinds, rethrows,
    routed: cleanup => routed.has(cleanup), depart, resume, storage: routed.size === 0 ? null : routedStorage(), assemble };
}
