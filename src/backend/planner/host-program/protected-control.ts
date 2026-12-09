import type { HostProgram } from "@tsonic/host";
import type { CsharpBlock, CsharpCatchClause, CsharpStatement } from "../../target-ast/roslyn/index.js";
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

export interface NativeProtection {
  readonly root: readonly Position[];
  readonly next: (block: BlockId) => BlockId | undefined;
  readonly regionAt: (entry: BlockId) => NativeRegion | undefined;
  readonly branchLabel: (from: Block | null, target: BlockId) => string;
  readonly unwinds: (block: Block, unwind: Unwind) => boolean;
  readonly rethrows: (block: Block, operand: ThrowOperand) => boolean;
  readonly assemble: (statements: StatementsOf, targets: Set<string>, exceptionUsed: (local: LocalId) => boolean) =>
    ReadonlyMap<BlockId, CsharpStatement>;
}

export const blockLabel = (block: BlockId): string => `block${block}`;
const regionLabel = (block: BlockId): string => `protectedRegion${block}`;
export const cleanupLabel = (region: BlockId): string => `cleanupEnd${region}`;
export const jumpTo = (label: string): CsharpStatement => ({ kind: "GotoStatement", label });
const labelAt = (name: string): CsharpStatement => ({ kind: "LabeledStatement", name, statement: { kind: "EmptyStatement" } });

export function* assembleNativeBlocks(positions: Iterable<Position>, entryLabel: string, statements: StatementsOf, targets: Set<string>,
  regions: ReadonlyMap<BlockId, CsharpStatement> | undefined): Generator<CsharpStatement> {
  let entered = false;
  for (const position of positions) {
    const rows = typeof position === "number" ? statements(position) : undefined;
    const region = typeof position !== "number" ? regions?.get(position.region) : undefined;
    if (rows === undefined && region === undefined) continue;
    const label = typeof position === "number" ? blockLabel(position) : regionLabel(position.region);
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

export function nativeProtectionOf(body: Body, localName: (local: LocalId) => string): NativeProtection {
  const root: Position[] = [];
  const regions = new Map<BlockId, NativeRegion>();
  const flattened = new Map<BlockId, Part | null>();
  const next = new Map<BlockId, BlockId>();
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
  function branchLabel(from: Block | null, target: BlockId): string {
    const part = from === null ? null : nativePart(from.tryPart);
    return regions.has(target) && !(part?.region === target && part.kind === "try") ? regionLabel(target) : blockLabel(target);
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
  function assemble(statements: StatementsOf, targets: Set<string>, exceptionUsed: (local: LocalId) => boolean):
    ReadonlyMap<BlockId, CsharpStatement> {
    const native = new Map<BlockId, CsharpStatement>();
    for (const region of [...regions.values()].reverse()) {
      const { parts, entry, handler, cleanup } = region;
      if (statements(entry) === undefined) continue;
      const render = (kind: Part["kind"], start: BlockId) => [...assembleNativeBlocks(parts[kind], blockLabel(start), statements, targets, native)];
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
        const end = cleanupLabel(entry);
        if (targets.has(end)) rows.push(labelAt(end));
        finallyBody = blockOf(rows);
      }
      native.set(entry, { kind: "TryStatement", tryBody,
        ...(catchClause === undefined ? {} : { catchClause }), ...(finallyBody === undefined ? {} : { finallyBody }) });
    }
    return native;
  }
  return { root, next: block => next.get(block), regionAt: entry => regions.get(entry), branchLabel, unwinds, rethrows, assemble };
}
