import type { HostProgram } from "@tsonic/host";
import type { DotnetReflectionTypeDataProvider } from "../../../providers/native/reflection/provider.js";
import type { TargetTypeRef } from "../../../target-model/types/model.js";
import { csharpTargetBindingFact } from "../../../target-model/types/model.js";
import type { CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import { csharpQualifiedStaticOwner } from "../types/target-type-rendering.js";

type Index = HostProgram["index"];
type Row = Index["nativeNominals"][number];
type Nominal = Extract<Index["types"]["terms"][number], { readonly kind: "declared" }>;

export interface SelectedNominal {
  readonly identity: string;
  readonly type: CsharpTypeNode;
}

export type SelectedNominalOf = (term: Nominal) => SelectedNominal | null;

export function selectedNativeNominals(index: Index, reflection: DotnetReflectionTypeDataProvider | null,
  admitReferences: () => boolean): SelectedNominalOf {
  if (reflection === null || index.nativeNominals.length === 0) return () => null;
  const declarations = new Map<Row["definition"], Row | null>();
  for (const row of index.nativeNominals) declarations.set(row.definition, declarations.has(row.definition) ? null : row);
  return term => {
    if (term.facet !== "instance" || term.extent !== null || term.arguments.length !== 0) return null;
    const row = declarations.get(term.definition);
    if (row == null || row.provider.memberId !== null || row.provider.signatureId !== null) return null;
    const binding = csharpTargetBindingFact(reflection.qualifiedNominalBinding({ ...row.provider.module, exportId: row.provider.exportId }));
    if (binding === undefined || (row.holding === "in-place" ? binding.kind !== "struct" : binding.kind !== "class" && binding.kind !== "interface")) return null;
    const type = binding.csharpType === undefined ? undefined : csharpQualifiedStaticOwner(binding.csharpType);
    return type === undefined || !admitReferences() ? null : { identity: binding.id, type };
  };
}

export function matchesNativeNominal(binding: SelectedNominal | null, native: TargetTypeRef): boolean {
  return binding !== null && native.kind === "target-named" && native.id === binding.identity && (native.typeArguments?.length ?? 0) === 0;
}
