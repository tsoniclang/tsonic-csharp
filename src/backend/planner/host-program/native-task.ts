import type { HostProgram } from "@tsonic/host";
import type { CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import { qualifiedCsharpType } from "../types/csharp-type-primitives.js";

type Body = Exclude<HostProgram["modules"][number]["bodies"][number], { readonly kind: "template" }>;
type Types = HostProgram["index"]["types"];
type Type = Body["mir"]["result"];
type Render = (type: Type) => CsharpTypeNode | null;

export function nativeTaskType(completion: CsharpTypeNode): CsharpTypeNode {
  const arguments_ = completion.kind === "PredefinedType" && completion.name === "void" ? [] : [completion];
  return { kind: "AliasQualifiedName", alias: "global", name: qualifiedCsharpType("System.Threading.Tasks", "Task", arguments_) };
}

export function selectedNativeTasks(types: Types, bodies: Iterable<Body>, scalar: Render): {
  readonly type: Render;
  readonly completion: (storage: Type) => Type | undefined;
} {
  const tasks = new Map<Type, { readonly completion: Type; readonly syntax: CsharpTypeNode }>();
  function retain(storage: Type, destination: Type | null): void {
    if (tasks.has(storage)) return;
    const term = types.terms[storage];
    if (term?.kind !== "merged-interface" && !(term?.kind === "declared" && term.facet === "instance" && term.extent === null)) return;
    const completion = term.arguments[0];
    if (completion === undefined || term.arguments.length !== 1) return;
    const result = types.terms[completion];
    const isVoid = result?.kind === "intrinsic" && result.intrinsic === "void";
    if (destination === null ? !isVoid : completion !== destination) return;
    const inner = scalar(completion);
    if (inner === null) return;
    tasks.set(storage, { completion, syntax: nativeTaskType(inner) });
  }
  for (const body of bodies) {
    if (!body.tir.asynchronous || body.tir.generator) continue;
    const signature = types.signatures[body.tir.signature];
    if (signature !== undefined) retain(signature.result, body.mir.result);
    for (const { terminator } of body.mir.blocks) {
      if (terminator.kind !== "await" || terminator.route !== "native-promise") continue;
      const { operand, destination } = terminator;
      const storage = operand.kind === "place" ? body.mir.places[operand.place]?.storage : body.mir.constants[operand.constant]?.type;
      const result = destination === null ? null : body.mir.places[destination]?.storage;
      if (storage !== undefined && result !== undefined) retain(storage, result);
    }
  }
  return { type: storage => tasks.get(storage)?.syntax ?? scalar(storage), completion: storage => tasks.get(storage)?.completion };
}
