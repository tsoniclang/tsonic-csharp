import type { CsharpExpression, CsharpStatement, CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import { assign } from "../expressions/csharp-expression-builders.js";
import { qualifiedCsharpType } from "../types/csharp-type-primitives.js";

interface Position<Block> {
  readonly next: Block;
  readonly emitted: CsharpStatement[];
  readonly position: number;
  readonly literal: string;
}

export interface InterpolationPart<Block> extends Position<Block> {
  readonly value: CsharpExpression;
  readonly destination: CsharpExpression | null;
  readonly textType: CsharpTypeNode | null;
}

export interface NativeInterpolation<Block> {
  readonly start: Position<Block>;
  readonly parts: Map<Block, InterpolationPart<Block>>;
}

type StringPart = Extract<CsharpExpression, { readonly kind: "InterpolatedStringExpression" }>["parts"][number];

function nativeText(head: string, holes: readonly { readonly value: CsharpExpression; readonly literal: string }[]): CsharpExpression {
  const parts: StringPart[] = [];
  if (head !== "") parts.push({ kind: "InterpolatedStringText", text: head });
  for (const hole of holes) {
    parts.push({ kind: "Interpolation", expression: hole.value });
    if (hole.literal !== "") parts.push({ kind: "InterpolatedStringText", text: hole.literal });
  }
  return { kind: "InterpolatedStringExpression", parts };
}

export function emitInterpolation<Block>(group: NativeInterpolation<Block>, localName: (suffix: string) => string, variables: CsharpStatement[],
  survivesAwait: () => boolean): void {
  const { start, parts } = group;
  const ordered: InterpolationPart<Block>[] = [];
  for (let part = parts.get(start.next); part !== undefined && part.position === 0 && ordered.length < parts.size; part = parts.get(part.next)) {
    ordered.push(part);
    if (part.destination !== null) {
      part.emitted.splice(part.position, 0, assign(part.destination, nativeText(start.literal, ordered)));
      return;
    }
  }
  const text = [...parts.values()];
  if (text.length !== 0 && text.every((part): part is InterpolationPart<Block> & { readonly textType: CsharpTypeNode } => part.textType !== null)) {
    const holes: { readonly value: CsharpExpression; readonly literal: string }[] = [];
    for (const part of text) {
      if (part.destination !== null) {
        holes.push(part);
        part.emitted.splice(part.position, 0, assign(part.destination, nativeText(start.literal, holes)));
        return;
      }
      const name = localName(`Part${holes.length}`);
      const saved: CsharpExpression = { kind: "IdentifierName", name };
      variables.push({ kind: "LocalDeclarationStatement", type: part.textType, name });
      part.emitted.splice(part.position, 0, assign(saved, part.value));
      holes.push({ value: saved, literal: part.literal });
    }
    return;
  }

  const heap = survivesAwait();
  const type: CsharpTypeNode = { kind: "AliasQualifiedName", alias: "global", name: heap
    ? qualifiedCsharpType("System.Text", "StringBuilder")
    : qualifiedCsharpType("System.Runtime.CompilerServices", "DefaultInterpolatedStringHandler") };
  const name = localName("");
  const receiver: CsharpExpression = { kind: "IdentifierName", name };
  const call = (member: string, argument?: CsharpExpression): CsharpExpression => ({
    kind: "InvocationExpression", callee: { kind: "SimpleMemberAccessExpression", receiver, name: member },
    arguments: argument === undefined ? [] : [{ kind: "Argument", expression: argument }],
  });
  const literal = (value: string): CsharpStatement => ({ kind: "ExpressionStatement",
    expression: call(heap ? "Append" : "AppendLiteral", { kind: "LiteralExpression", value }) });
  let length = start.literal.length;
  for (const part of parts.values()) length += part.literal.length;
  variables.push({ kind: "LocalDeclarationStatement", type, name });
  const initialize = assign(receiver, { kind: "ObjectCreationExpression", type, arguments: (heap ? [length] : [length, parts.size]).map(value =>
    ({ kind: "Argument", expression: { kind: "NumericLiteralExpression", value } })) });
  start.emitted.splice(start.position, 0, initialize, ...(start.literal === "" ? [] : [literal(start.literal)]));
  for (const part of parts.values()) {
    const append: CsharpStatement = { kind: "ExpressionStatement", expression: heap
      ? call("Append", { kind: "InterpolatedStringExpression", parts: [{ kind: "Interpolation", expression: part.value }] })
      : call("AppendFormatted", part.value) };
    part.emitted.splice(part.position, 0, append, ...(part.literal === "" ? [] : [literal(part.literal)]),
      ...(part.destination === null ? [] : [assign(part.destination, call(heap ? "ToString" : "ToStringAndClear"))]));
  }
}
