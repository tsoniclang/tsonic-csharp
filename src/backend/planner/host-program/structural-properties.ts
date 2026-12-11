import { structuralPropertyTemplate } from "../../../policy/types/objects/object-shape-policy/structural-contracts.js";
import { objectShapeMemberTargetName } from "../../../policy/types/objects/object-shape-policy/construction.js";
import { csharpStructuralObjectShapeIdentity } from "../../../target-model/types/object-shape-identity.js";
import { csharpRenderShapeForTargetNamedType } from "../../../target-model/types/render-shapes.js";
import { selectCsharpObjectShapeDisplayNames } from "../../target-ast/normalization/object-shape-names.js";
import type { CsharpClassDeclaration, CsharpInterfaceDeclaration, CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import type { PropertyApplication, PropertyShape } from "./scalar-body.js";

export interface PropertyContract {
  readonly kind: "property-contract";
  readonly name: string;
  readonly type: CsharpTypeNode;
  readonly declaration: CsharpInterfaceDeclaration;
}

export function structuralPropertyContracts(names: Set<string>, qualify: (name: string, arguments_?: readonly CsharpTypeNode[]) => CsharpTypeNode,
  remember: (type: CsharpTypeNode, owner: PropertyContract) => void, storageName: (stem: string, members: Set<string>) => string) {
  const contracts = new Map<string, PropertyContract>();
  const applications = new Map<PropertyShape, PropertyApplication & { readonly contract: PropertyContract }>();
  const readonlyBases = new Map<PropertyContract, { readonly owner: PropertyContract; readonly type: CsharpTypeNode }>();
  const storage = new Map<PropertyContract, CsharpClassDeclaration>();
  function application(shape: PropertyShape): (PropertyApplication & { readonly contract: PropertyContract }) | null {
    const existing = applications.get(shape);
    if (existing !== undefined) return existing;
    if (shape.members.length === 0 || shape.indexes.length !== 0 || shape.calls.length !== 0 || shape.constructs.length !== 0) return null;
    const properties = [];
    for (const member of shape.members) {
      if (member.kind === "method" || member.key.kind !== "text" || member.read === null ||
        (member.readonly ? member.write !== null : member.write !== member.read)) return null;
      const key = member.key.value;
      properties.push({ name: key, storage: member.read, readonly: member.readonly, optional: member.optional,
        accessor: member.kind === "accessor" });
    }
    const template = structuralPropertyTemplate(properties, property => ({
      memberKind: "property", sourceName: property.name, sourceKey: { kind: "property", name: property.name },
      targetName: objectShapeMemberTargetName(property.name), readonly: property.readonly, optional: property.optional,
      ...(property.accessor ? { accessor: { getter: true, setter: !property.readonly } } : {}),
    }));
    const identity = csharpStructuralObjectShapeIdentity(template.targetType);
    const render = csharpRenderShapeForTargetNamedType(template.targetType);
    if (identity === undefined || render?.kind !== "named") return null;
    let owner = contracts.get(identity);
    if (owner === undefined) {
      const name = selectCsharpObjectShapeDisplayNames([{ identity, canonicalName: render.name, preferredStem: "Object" }], names).get(render.name);
      if (name === undefined) throw new Error("A named structural declaration requires its allocated type name.");
      const typeParameters = [];
      const members = [];
      const slots = new Set(template.covariantTypeParameterIdentities);
      for (const member of template.members) {
        const parameter = member.type;
        if (parameter.kind !== "type-parameter") throw new Error("A structural property template requires its own slot parameter.");
        const readonly = slots.has(parameter.identity);
        typeParameters.push(readonly ? { name: parameter.name, variance: "out" as const } : { name: parameter.name });
        members.push({ kind: "PropertyDeclaration" as const, name: member.targetName,
          type: { kind: "IdentifierName" as const, name: parameter.name }, writable: !readonly });
      }
      names.add(name);
      owner = { kind: "property-contract", name, type: qualify(name),
        declaration: { kind: "InterfaceDeclaration", name, modifiers: ["internal"], typeParameters, members } };
      contracts.set(identity, owner);
    }
    const contract = owner;
    const selected: PropertyApplication & { readonly contract: PropertyContract } = { kind: "property-contract", contract,
      elements: template.values.map(property => ({ kind: property.optional ? "optional" : "required", type: property.storage })),
      apply: arguments_ => {
        const type = qualify(contract.name, arguments_);
        remember(type, contract);
        return type;
      } };
    applications.set(shape, selected);
    return selected;
  }
  function readonlyView(from: PropertyShape, to: PropertyShape): boolean {
    const source = application(from);
    const target = application(to);
    if (source === null || target === null || source.contract === target.contract) return false;
    const existing = readonlyBases.get(source.contract);
    if (existing !== undefined) return existing.owner === target.contract;
    const parameters = source.contract.declaration.typeParameters;
    if (parameters === undefined) return false;
    const type = target.apply(parameters.map(parameter => ({ kind: "IdentifierName", name: parameter.name })));
    readonlyBases.set(source.contract, { owner: target.contract, type });
    return true;
  }
  function allocation(shape: PropertyShape, typeOf: (type: PropertyApplication["elements"][number]["type"]) => CsharpTypeNode | null) {
    const selected = application(shape);
    if (selected === null) return null;
    const arguments_: CsharpTypeNode[] = [];
    for (const slot of selected.elements) {
      const type = typeOf(slot.type);
      if (type === null || slot.kind === "optional" && type.kind !== "NullableType") return null;
      arguments_.push(type);
    }
    const contract = selected.contract;
    let declaration = storage.get(contract);
    if (declaration === undefined) {
      const parameters = contract.declaration.typeParameters?.map(({ name }) => ({ name })) ?? [];
      const members = contract.declaration.members.map(property => {
        if (property.kind !== "PropertyDeclaration") throw new Error("Structural storage requires its selected property template.");
        return { kind: property.kind, name: property.name, type: property.type, modifiers: ["public"], autoGetter: true, autoSetter: true,
          initializer: { kind: "DefaultExpression", type: property.type, nullForgiving: true } } satisfies CsharpClassDeclaration["members"][number];
      });
      declaration = { kind: "ClassDeclaration", name: storageName(contract.name + "Storage", new Set(members.map(member => member.name))),
        modifiers: ["internal"], typeParameters: parameters,
        interfaces: [selected.apply(parameters.map(({ name }) => ({ kind: "IdentifierName", name })))], members };
      storage.set(contract, declaration);
    }
    return qualify(declaration.name, arguments_);
  }
  function* declarations(): Iterable<readonly [PropertyContract, CsharpInterfaceDeclaration]> {
    for (const owner of contracts.values()) {
      const base = readonlyBases.get(owner);
      const declaration = owner.declaration;
      yield [owner, base === undefined ? declaration : { ...declaration, interfaces: [base.type],
        members: declaration.members.flatMap(member => member.kind === "PropertyDeclaration" && member.writable
          ? [{ ...member, modifiers: ["new"] }] : []) }];
    }
  }
  return { application, readonlyView, declarations, allocation, storage: () => storage.values() };
}
