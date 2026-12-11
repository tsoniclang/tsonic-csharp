import { structuralPropertyTemplate } from "../../../policy/types/objects/object-shape-policy/structural-contracts.js";
import { objectShapeMemberTargetName } from "../../../policy/types/objects/object-shape-policy/construction.js";
import { csharpStructuralObjectShapeIdentity } from "../../../target-model/types/object-shape-identity.js";
import { csharpRenderShapeForTargetNamedType } from "../../../target-model/types/render-shapes.js";
import { selectCsharpObjectShapeDisplayNames } from "../../target-ast/normalization/object-shape-names.js";
import type { CsharpClassDeclaration, CsharpInterfaceDeclaration, CsharpPropertyDeclaration, CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import { csharpTypeRequiresUnsafe } from "../types/target-type-unsafe.js";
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
  const storage = new Map<PropertyContract, Map<string | null, CsharpClassDeclaration>>();
  const keyMethods = new Map<PropertyContract, string>();
  const stringType: CsharpTypeNode = { kind: "PredefinedType", name: "string" };
  const keyType: CsharpTypeNode = { kind: "ArrayType", elementType: stringType };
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
  function requireKeys(shape: PropertyShape): string | null {
    const selected = application(shape);
    if (selected === null) return null;
    const { contract } = selected;
    const existing = keyMethods.get(contract);
    if (existing !== undefined) return existing;
    const occupied = new Set(contract.declaration.members.flatMap(member => "name" in member ? [member.name] : []));
    let name = "__tsonicKeys";
    while (occupied.has(name)) name += "_";
    keyMethods.set(contract, name);
    return name;
  }
  function keyMethod(shape: PropertyShape): string | undefined {
    if (keyMethods.size === 0) return undefined;
    const selected = application(shape);
    return selected === null ? undefined : firstKeyMethod(selected.contract);
  }
  function firstKeyMethod(owner: PropertyContract): string | undefined {
    for (let current: PropertyContract | undefined = owner; current !== undefined; current = readonlyBases.get(current)?.owner) {
      const name = keyMethods.get(current);
      if (name !== undefined) return name;
    }
    return undefined;
  }
  function* requiredKeyMethods(owner: PropertyContract) {
    const names = new Set<string>();
    for (let current: PropertyContract | undefined = owner; current !== undefined; current = readonlyBases.get(current)?.owner) {
      const name = keyMethods.get(current);
      if (name !== undefined && !names.has(name)) { names.add(name); yield name; }
    }
  }
  function backing(stem: string, parameters: readonly { readonly name: string }[], implemented: CsharpTypeNode,
    properties: Iterable<Pick<CsharpPropertyDeclaration, "name" | "type">>,
    enumeration: { readonly methods: readonly string[]; readonly keys: readonly string[] } | null): CsharpClassDeclaration {
    const names = new Set<string>();
    const members: CsharpClassDeclaration["members"][number][] = [];
    for (const { name, type } of properties) {
      names.add(name);
      members.push({ kind: "PropertyDeclaration", name, type, modifiers: csharpTypeRequiresUnsafe(type) ? ["public", "unsafe"] : ["public"],
        autoGetter: true, autoSetter: true,
        initializer: { kind: "DefaultExpression", type, ...(type.kind === "PointerType" ? {} : { nullForgiving: true }) } });
    }
    if (enumeration !== null) {
      for (const method of enumeration.methods) names.add(method);
      let data = "__tsonicKeyOrder";
      while (names.has(data)) data += "_";
      names.add(data);
      members.push({
        kind: "FieldDeclaration", name: data, modifiers: ["private", "static", "readonly"], type: keyType,
        initializer: { kind: "ArrayCreationExpression", elementType: stringType,
          elements: enumeration.keys.map(value => ({ kind: "LiteralExpression", value })) },
      });
      for (const method of enumeration.methods) members.push({
        kind: "MethodDeclaration", name: method, modifiers: ["public"], returnType: keyType, parameters: [],
        body: { kind: "Block", statements: [{ kind: "ReturnStatement", expression: { kind: "IdentifierName", name: data } }] },
      });
    }
    for (const { name } of parameters) names.add(name);
    return { kind: "ClassDeclaration", name: storageName(stem.replace(/^@/u, "") + "Storage", names), modifiers: ["internal"],
      typeParameters: parameters, interfaces: [implemented], members };
  }

  function* propertySlots(contract: PropertyContract) {
    for (const property of contract.declaration.members) {
      if (property.kind !== "PropertyDeclaration") throw new Error("Structural storage requires its selected property template.");
      yield property;
    }
  }

  function allocation(shape: PropertyShape, typeOf: (type: PropertyApplication["elements"][number]["type"]) => CsharpTypeNode | null,
    keys: readonly string[] | null) {
    const selected = application(shape);
    if (selected === null) return null;
    const arguments_: CsharpTypeNode[] = [];
    for (const slot of selected.elements) {
      const type = typeOf(slot.type);
      if (type === null || slot.kind === "optional" && type.kind !== "NullableType") return null;
      arguments_.push(type);
    }
    const contract = selected.contract;
    const methods = firstKeyMethod(contract) === undefined ? null : [...requiredKeyMethods(contract)];
    if (methods !== null && keys === null) return null;
    const order = methods === null ? null : JSON.stringify(keys);
    let variants = storage.get(contract);
    if (variants === undefined) { variants = new Map(); storage.set(contract, variants); }
    let declaration = variants.get(order);
    if (declaration === undefined) {
      const parameters = contract.declaration.typeParameters?.map(({ name }) => ({ name })) ?? [];
      declaration = backing(contract.name, parameters,
        selected.apply(parameters.map(({ name }) => ({ kind: "IdentifierName", name }))), propertySlots(contract),
        methods !== null && keys !== null ? { methods, keys } : null);
      variants.set(order, declaration);
    }
    return qualify(declaration.name, arguments_);
  }
  function* declarations(): Iterable<readonly [PropertyContract, CsharpInterfaceDeclaration]> {
    for (const owner of contracts.values()) {
      const base = readonlyBases.get(owner);
      const declaration = owner.declaration;
      const method = keyMethods.get(owner);
      const inheritedMethod = method !== undefined && base !== undefined
        && [...requiredKeyMethods(base.owner)].includes(method);
      const surface = base === undefined ? declaration : { ...declaration, interfaces: [base.type],
        members: declaration.members.flatMap(member => member.kind === "PropertyDeclaration" && member.writable
          ? [{ ...member, modifiers: ["new" as const] }] : []) };
      yield [owner, method === undefined || inheritedMethod ? surface : { ...surface,
        members: [...surface.members, { kind: "MethodDeclaration", name: method, returnType: keyType, parameters: [] }] }];
    }
  }
  function* storageDeclarations() {
    for (const variants of storage.values()) yield* variants.values();
  }
  return { application, readonlyView, declarations, allocation, backing, requireKeys, keyMethod, hasKeyDemand: () => keyMethods.size !== 0,
    requiresKeyMethod: (owner: PropertyContract) => keyMethods.size !== 0 && firstKeyMethod(owner) !== undefined,
    storage: storageDeclarations };
}
