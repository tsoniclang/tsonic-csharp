import type { HostProgram } from "@tsonic/host";
import type { ReflectionOf } from "../../../compilation/reflection-inputs.js";
import type { DotnetReflectionTypeDataProvider } from "../../../providers/native/reflection/provider.js";
import type { TargetTypeRef } from "../../../target-model/types/model.js";
import { csharpTargetBindingFact } from "../../../target-model/types/model.js";
import type { CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import { csharpQualifiedStaticOwner } from "../types/target-type-rendering.js";

type Index = HostProgram["index"];
type Row = Index["nativeNominals"][number];
type Nominal = Extract<Index["types"]["terms"][number], { readonly kind: "declared" }>;
type SourceType = Nominal["arguments"][number];

export interface SelectedNominal {
  readonly identity: string;
  readonly holding: Row["holding"];
  readonly source: Nominal;
  readonly type: CsharpTypeNode;
}

export type SelectedNominalOf = (term: Nominal) => SelectedNominal | null;
type NativeArgumentMatch = (source: SourceType, native: TargetTypeRef) => boolean;

export function selectedNativeNominals(index: Index, reflectionOf: ReflectionOf,
  admitReferences: (provider: DotnetReflectionTypeDataProvider) => boolean, render: (type: SourceType, nominal: SelectedNominalOf) => CsharpTypeNode | null): SelectedNominalOf {
  if (index.nativeNominals.length === 0) return () => null;
  const declarations = new Map<Row["definition"], Row | null>();
  for (const row of index.nativeNominals) declarations.set(row.definition, declarations.has(row.definition) ? null : row);
  const prepared = new Map<Nominal, SelectedNominal | null>();
  function nominal(term: Nominal): SelectedNominal | null {
    if (term.facet !== "instance" || term.extent !== null) return null;
    const prior = prepared.get(term);
    if (prior !== undefined) return prior;
    const row = declarations.get(term.definition);
    if (row == null || row.provider.memberId !== null || row.provider.signatureId !== null) return null;
    const provider = reflectionOf(row.provider.module);
    if (provider === undefined) return null;
    const binding = csharpTargetBindingFact(provider.qualifiedNominalBinding({ ...row.provider.module, exportId: row.provider.exportId }));
    if (binding === undefined || (row.holding === "in-place" ? binding.kind !== "struct" : binding.kind !== "class" && binding.kind !== "interface")) return null;
    const physical = binding.csharpType;
    if (physical?.kind !== "target-named" || physical.id !== binding.id || (binding.typeParameters?.length ?? 0) !== term.arguments.length
      || (physical.typeArguments?.length ?? 0) !== term.arguments.length || !admitReferences(provider)) return null;
    prepared.set(term, null);
    const arguments_: CsharpTypeNode[] = [];
    for (const [position, argument] of term.arguments.entries()) {
      const parameter = physical.typeArguments?.[position];
      if (parameter?.kind !== "type-parameter" || parameter.csharpProjection !== undefined
        || parameter.identity !== binding.typeParameters?.[position]?.identity) return null;
      const syntax = render(argument, nominal);
      if (syntax === null) return null;
      arguments_.push(syntax);
    }
    const type = csharpQualifiedStaticOwner(physical, arguments_);
    if (type === undefined) return null;
    const selected = { identity: binding.id, holding: row.holding, source: term, type };
    prepared.set(term, selected);
    return selected;
  }
  return nominal;
}

export function matchesNativeNominal(binding: SelectedNominal | null, native: TargetTypeRef, matches: NativeArgumentMatch): boolean {
  if (binding === null || native.kind !== "target-named" || native.id !== binding.identity
    || (native.typeArguments?.length ?? 0) !== binding.source.arguments.length) return false;
  return binding.source.arguments.every((source, position) => {
    const target = native.typeArguments?.[position];
    return target !== undefined && matches(source, target);
  });
}
