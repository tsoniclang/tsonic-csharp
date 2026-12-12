import type { HostProgram } from "@tsonic/host";
import { tryCsharpIdentifier } from "../../../target-model/names/identifiers.js";
import type { CsharpBlock, CsharpClassDeclaration, CsharpExpression, CsharpInterfaceDeclaration, CsharpInterfaceMember, CsharpModifier, CsharpParameter, CsharpPropertyDeclaration, CsharpTypeMember, CsharpTypeNode, CsharpUnionDeclaration } from "../../target-ast/roslyn/index.js";
import { csharpTypeRequiresUnsafe } from "../types/target-type-unsafe.js";
import { sameCsharpType } from "../types/csharp-type-equality.js";

type Chapter = Extract<HostProgram["modules"][number]["tree"], { readonly kind: "ready-root" }>;
type Statement = Extract<Chapter["root"]["statements"]["nodes"][number], { readonly kind: "ready-statement" }>["node"];
type Class = Extract<Statement, { readonly kind: "ClassDeclaration" }>;
type Interface = Extract<Statement, { readonly kind: "InterfaceDeclaration" }>;
type InterfaceMember = Extract<Interface["members"]["nodes"][number], { readonly kind: "MethodSignature" | "PropertySignature" }>;
type Field = Extract<Class["members"]["nodes"][number], { readonly kind: "PropertyDeclaration" }>;
type Method = Extract<Class["members"]["nodes"][number], { readonly kind: "MethodDeclaration" }>;
type Nominal = Extract<HostProgram["index"]["types"]["terms"][number], { readonly kind: "declared" }>;
type Definition = Nominal["definition"];
type Storage = Nominal["arguments"][number];
type ParameterName = Extract<CsharpTypeNode, { kind: "IdentifierName" }>;
type ParameterScope = ReadonlyMap<Definition, ParameterName>;
type Access = "public" | "protected" | "private";

export interface AuthoredClassField {
  readonly name: string;
  readonly inherited: Definition | null | undefined;
  readonly origin: Field["origin"];
  readonly node: Field["id"];
  readonly storage: Field["tsonic"]["storage"];
  readonly modifiers: readonly CsharpModifier[];
  readonly initializer: Field["tsonic"]["initializer"];
}

export type AuthoredClassCallable = { readonly body: NonNullable<Method["tsonic"]["template"]>["body"] | null } & (
  | { readonly kind: "constructor"; readonly access: Access }
  | { readonly kind: "method"; readonly name: string; readonly access: Access; readonly parameters: ParameterScope }
  | { readonly kind: "getter" | "setter"; readonly name: string; readonly access: Access });

export type ClassEntry = { readonly owner: AuthoredClass; readonly member: AuthoredClassCallable |
  { readonly kind: "initializer"; readonly field: AuthoredClassField } |
  { readonly kind: "placed-initializer"; readonly name: string; readonly access: "private"; readonly beforeBase: boolean;
    readonly callable: Definition; readonly parameters: ParameterScope } |
  { readonly kind: "bound-closure"; readonly name: string; readonly access: "private" } };

export interface AuthoredPropertyArm {
  readonly storage: Field["tsonic"]["storage"];
  readonly type: CsharpTypeNode;
  readonly access: Access;
  readonly override: boolean;
  readonly unsafe: boolean;
  readonly body: CsharpBlock;
}

export function authoredProperty(name: string, getter: AuthoredPropertyArm | undefined,
  setter: AuthoredPropertyArm | undefined): CsharpPropertyDeclaration | null {
  const arm = getter ?? setter;
  if (arm === undefined || getter !== undefined && setter !== undefined &&
    (getter.storage !== setter.storage || getter.override !== setter.override)) return null;
  const access = getter?.access === "public" || setter?.access === "public" ? "public"
    : getter?.access === "protected" || setter?.access === "protected" ? "protected" : "private";
  const modifiers: CsharpModifier[] = [access];
  if (access !== "private") modifiers.push(arm.override ? "override" : "virtual");
  if (getter?.unsafe || setter?.unsafe) modifiers.push("unsafe");
  return { kind: "PropertyDeclaration", name, modifiers, type: arm.type,
    ...(getter === undefined ? {} : { getter: getter.body, ...(getter.access === "public" || getter.access === access ? {} : { getterModifiers: [getter.access] }) }),
    ...(setter === undefined ? {} : { setter: setter.body, ...(setter.access === "public" || setter.access === access ? {} : { setterModifiers: [setter.access] }) }) };
}

type AllocateClassName = (stem: string, memberNames: Pick<ReadonlySet<string>, "has">) => string;

export interface AuthoredClass {
  readonly kind: "class";
  readonly originalName: string;
  readonly origin: Class["origin"];
  readonly constructorFormals: ReadonlySet<string>;
  readonly parameterDefaults: ReadonlyMap<Definition, { readonly body: NonNullable<Field["tsonic"]["initializer"]>; readonly callable: Definition; readonly beforeBase: boolean }>;
  readonly memberNames: ReadonlyMap<string, Definition | null>;
  readonly name: string;
  readonly type: CsharpTypeNode;
  readonly base: Nominal | null;
  readonly parameters: ParameterScope;
  readonly interfaces: readonly Storage[];
  readonly fields: ReadonlyMap<Definition, AuthoredClassField>;
  readonly callables: ReadonlyMap<Definition, AuthoredClassCallable>;
  readonly explicitConstructor: boolean;
}

export interface AuthoredInterface {
  readonly kind: "interface";
  readonly originalName: string | null;
  readonly name: string;
  readonly type: CsharpTypeNode;
  readonly origin: Interface["origin"];
  readonly bases: readonly Storage[];
  readonly parameters: ParameterScope;
  readonly members: ReadonlyMap<Definition, { readonly name: string; readonly declaration: InterfaceMember }>;
}

export type AuthoredNominal = AuthoredClass | AuthoredInterface;
export type NativeDeclaration = CsharpClassDeclaration | CsharpInterfaceDeclaration | CsharpUnionDeclaration;

function access(node: Pick<Field | Method, "modifiers">): Access {
  for (const modifier of node.modifiers?.nodes ?? []) {
    if (modifier.kind === "PrivateKeyword") return "private";
    if (modifier.kind === "ProtectedKeyword") return "protected";
  }
  return "public";
}

function selectedClass(declaration: Class, originalName: string, parameters: ParameterScope, base: Nominal | null, interfaces: readonly Storage[], allocate: AllocateClassName,
  qualify: (name: string) => CsharpTypeNode, privateFieldName: () => string): AuthoredClass | null {
  const fields = new Map<Definition, AuthoredClassField>();
  const callables = new Map<Definition, AuthoredClassCallable>();
  const memberNames = new Map<string, Definition | null>();
  const constructorFormals = new Set<string>();
  const parameterDefaults = new Map<Definition, { readonly body: NonNullable<Field["tsonic"]["initializer"]>; readonly callable: Definition; readonly beforeBase: boolean }>();
  let explicitConstructor = false;
  for (const member of declaration.members.nodes) {
    if (member.kind === "SemicolonClassElement") continue;
    if (member.modifiers?.nodes.some(modifier => modifier.kind === "StaticKeyword"
      || modifier.kind === "AbstractKeyword" || modifier.kind === "DeclareKeyword") === true) return null;
    if (member.kind === "PropertyDeclaration") {
      const lexical = member.name.kind === "PrivateIdentifier";
      const field = lexical ? privateFieldName() : member.name.kind === "Identifier" ? tryCsharpIdentifier(member.name.text) : undefined;
      if (field === undefined) return null;
      const modifiers: CsharpModifier[] = [lexical ? "private" : access(member)];
      if (member.modifiers?.nodes.some(modifier => modifier.kind === "ReadonlyKeyword") === true) modifiers.push("readonly");
      fields.set(member.tsonic.definition, { name: field, inherited: member.tsonic.inheritedField, origin: member.origin, node: member.id, storage: member.tsonic.storage, modifiers,
        initializer: member.tsonic.initializer });
      memberNames.set(field, member.tsonic.definition);
      continue;
    }
    if ("parameters" in member && "body" in member && member.body !== null) for (const parameter of member.parameters.nodes) {
      if (parameter.tsonic.initializer !== null) parameterDefaults.set(parameter.tsonic.declaration,
        { body: parameter.tsonic.initializer, callable: member.tsonic.definition, beforeBase: member.kind === "Constructor" && base !== null });
    }
    if (member.kind === "Constructor") {
      if (member.body === null) continue;
      explicitConstructor = true;
      callables.set(member.tsonic.definition, { kind: "constructor", access: access(member), body: member.tsonic.template?.body ?? null });
      for (const parameter of member.parameters.nodes) {
        if (parameter.name.kind === "Identifier") constructorFormals.add(parameter.name.text);
        if (parameter.tsonic.receiverField === undefined) continue;
        const field = parameter.name.kind === "Identifier" ? tryCsharpIdentifier(parameter.name.text) : undefined;
        if (field === undefined) return null;
        const modifiers: CsharpModifier[] = [access(parameter)];
        if (parameter.modifiers?.nodes.some(modifier => modifier.kind === "ReadonlyKeyword") === true) modifiers.push("readonly");
        fields.set(parameter.tsonic.declaration, { name: field, inherited: parameter.tsonic.inheritedField, origin: parameter.origin,
          node: parameter.id, storage: parameter.tsonic.storage, modifiers, initializer: null });
        memberNames.set(field, parameter.tsonic.declaration);
      }
      continue;
    }
    if (member.kind !== "MethodDeclaration" && member.kind !== "GetAccessor" && member.kind !== "SetAccessor" || member.name.kind !== "Identifier") return null;
    if (member.body === null) continue;
    const method = tryCsharpIdentifier(member.name.text);
    if (method === undefined) return null;
    const common = { body: member.tsonic.template?.body ?? null, name: method, access: access(member) };
    if (member.kind === "MethodDeclaration") {
      const binders = declarationParameters(member);
      if (binders === null) return null;
      callables.set(member.tsonic.definition, { ...common, kind: "method", parameters: binders });
    } else {
      if (member.typeParameters !== null) return null;
      callables.set(member.tsonic.definition, { ...common, kind: member.kind === "GetAccessor" ? "getter" : "setter" });
    }
    memberNames.set(method, member.tsonic.definition);
  }
  const name = allocate(originalName, memberNames);
  memberNames.set(name, null);
  return { kind: "class", name, memberNames, originalName, origin: declaration.origin, type: qualify(name), parameters, base, interfaces, fields, callables, explicitConstructor, constructorFormals, parameterDefaults };
}

const noParameters: ParameterScope = new Map();

function declarationParameters(declaration: Class | Interface | Method): ParameterScope | null {
  if (declaration.typeParameters === null) return declaration.tsonic.parameters.length === 0 ? noParameters : null;
  const parameters = new Map<Definition, ParameterName>();
  for (const parameter of declaration.typeParameters.nodes) {
    const selected = parameter.tsonic.parameter;
    const spelling = tryCsharpIdentifier(parameter.name.text);
    if (spelling === undefined || selected.constraint !== null || parameter.modifiers !== null
      || selected.declaration !== declaration.tsonic.parameters[parameters.size]?.declaration) return null;
    parameters.set(selected.declaration, { kind: "IdentifierName", name: spelling });
  }
  return parameters.size === declaration.tsonic.parameters.length ? parameters : null;
}

function selectedInterface(program: HostProgram, declaration: Interface, originalName: string, parameters: ParameterScope,
  allocate: AllocateClassName, qualify: (name: string) => CsharpTypeNode): AuthoredInterface | null {
  const bases: Storage[] = [];
  for (const clause of declaration.heritageClauses?.nodes ?? []) {
    if (clause.token !== "ExtendsKeyword") return null;
    for (const type of clause.tsonic.types) {
      const selected = program.index.types.terms[type];
      if (selected?.kind !== "declared" || selected.facet !== "instance"
        || selected.extent !== null || selected.definition === declaration.tsonic.definition) return null;
      bases.push(type);
    }
  }
  const members = new Map<Definition, { readonly name: string; readonly declaration: InterfaceMember }>();
  const names = new Set<string>();
  for (const member of declaration.members.nodes) {
    if (member.kind !== "MethodSignature" && member.kind !== "PropertySignature"
      || member.kind === "MethodSignature" && member.typeParameters !== null || member.name.kind !== "Identifier"
      || member.postfixToken !== null && (member.kind !== "PropertySignature" || member.postfixToken.kind !== "QuestionToken")
      || member.tsonic.attributes.length !== 0) return null;
    const name = tryCsharpIdentifier(member.name.text);
    if (name === undefined || members.has(member.tsonic.definition)) return null;
    names.add(name);
    members.set(member.tsonic.definition, { name, declaration: member });
  }
  const name = allocate(originalName, names);
  return { kind: "interface", originalName, name, type: qualify(name), origin: declaration.origin, members, bases, parameters };
}

function authoredFieldNameConflicts(program: HostProgram): ReadonlySet<string> {
  const names = new Set<string>();
  for (const module of program.modules) {
    if (module.tree.kind !== "ready-root") continue;
    for (const slot of module.tree.root.statements.nodes) {
      if (slot.kind !== "ready-statement") continue;
      const declaration = slot.node;
      if (declaration.kind !== "ClassDeclaration" && declaration.kind !== "InterfaceDeclaration") continue;
      if (declaration.name !== null) names.add(declaration.name.text);
      if (declaration.kind !== "ClassDeclaration") continue;
      for (const parameter of declaration.typeParameters?.nodes ?? []) names.add(parameter.name.text);
      for (const member of declaration.members.nodes) {
        if ("name" in member && member.name.kind === "Identifier") names.add(member.name.text);
        if (member.kind === "Constructor") for (const parameter of member.parameters.nodes) {
          if (parameter.name.kind === "Identifier") names.add(parameter.name.text);
        }
      }
    }
  }
  return names;
}

export function prepareAuthoredNominals(program: HostProgram, literalTypes: ReadonlySet<Storage>, allocate: AllocateClassName,
  qualify: (name: string) => CsharpTypeNode): { readonly classes: ReadonlyMap<Definition, AuthoredClass | null>;
    readonly literalInterfaces: ReadonlyMap<Storage, AuthoredInterface>;
    readonly interfaces: ReadonlyMap<Definition, AuthoredInterface | null>; readonly unionNames: ReadonlyMap<Storage, string> } {
  const classes = new Map<Definition, AuthoredClass | null>();
  const interfaces = new Map<Definition, AuthoredInterface | null>();
  const empty = new Map<Definition, number>();
  const unionNames = new Map<Storage, string>();
  const native = new Set(program.index.nativeNominals.map(row => row.definition));
  let fieldConflicts: ReadonlySet<string> | undefined;
  const privateFieldName = (): string => allocate("__tsonicPrivate", fieldConflicts ??= authoredFieldNameConflicts(program));
  for (const module of program.modules) {
    if (module.tree.kind === "checked-root") {
      if (literalTypes.size !== 0) for (const statement of module.tree.root.statements.nodes) {
        if (statement.kind !== "InterfaceDeclaration") continue;
        const { definition, core, members, parameters } = statement.tsonic;
        if (core.provider.kind === "available" && core.provider.value === null && !native.has(definition)
          && members.length === 0 && statement.members.nodes.length === 0 && statement.heritageClauses === null)
          empty.set(definition, parameters.length);
      }
      continue;
    }
    for (const slot of module.tree.root.statements.nodes) {
      if (slot.kind !== "ready-statement") continue;
      if (slot.node.kind === "TypeAliasDeclaration" && slot.node.tsonic.parameters.length === 0) {
        const id = slot.node.tsonic.type;
        const term = program.index.types.terms[id];
        const present = term?.kind === "optional" ? term.value : id;
        const name = tryCsharpIdentifier(slot.node.name.text);
        if (name !== undefined && program.index.types.terms[present]?.kind === "union" && !unionNames.has(present))
          unionNames.set(present, name);
        continue;
      }
      if (slot.node.kind !== "ClassDeclaration" && slot.node.kind !== "InterfaceDeclaration") continue;
      const declaration = slot.node;
      if (native.has(declaration.tsonic.definition)) continue;
      const original = declaration.name === null ? undefined : tryCsharpIdentifier(declaration.name.text);
      const parameters = declarationParameters(declaration);
      if (declaration.kind === "InterfaceDeclaration") {
        interfaces.set(declaration.tsonic.definition, original === undefined || parameters === null
          || interfaces.has(declaration.tsonic.definition) ? null : selectedInterface(program, declaration, original, parameters, allocate, qualify));
        continue;
      }
      if (original === undefined || parameters === null) {
        classes.set(declaration.tsonic.definition, null);
        continue;
      }
      let base: Nominal | null = null;
      const implemented: Storage[] = [];
      let supported = true;
      for (const clause of declaration.heritageClauses?.nodes ?? []) {
        if (clause.token === "ExtendsKeyword" && (clause.tsonic.types.length !== 1 || base !== null)) supported = false;
        for (const type of clause.tsonic.types) {
          const selected = program.index.types.terms[type];
          if (selected?.kind !== "declared" || selected.facet !== "instance"
            || selected.extent !== null || selected.definition === declaration.tsonic.definition) supported = false;
          else if (clause.token === "ExtendsKeyword") base = selected;
          else if (clause.token === "ImplementsKeyword") implemented.push(type);
          else supported = false;
        }
      }
      classes.set(declaration.tsonic.definition, supported ? selectedClass(declaration, original, parameters, base, implemented, allocate, qualify, privateFieldName) : null);
    }
  }
  const literalInterfaces = new Map<Storage, AuthoredInterface>();
  literal: for (const storage of literalTypes) {
    const composite = program.index.types.terms[storage];
    if (composite?.kind !== "intersection") continue;
    const bases: Storage[] = [];
    let origin: Interface["origin"] | undefined;
    for (const part of composite.members) {
      const term = program.index.types.terms[part];
      if (term?.kind !== "declared" || term.facet !== "instance" || term.extent !== null) continue literal;
      const owner = interfaces.get(term.definition);
      if (owner === undefined && empty.get(term.definition) === term.arguments.length) continue;
      if (owner == null || owner.parameters.size !== term.arguments.length) continue literal;
      origin ??= owner.origin;
      bases.push(part);
    }
    if (origin === undefined) continue;
    const name = allocate("Literal", new Set());
    literalInterfaces.set(storage, { kind: "interface", originalName: null, name, type: qualify(name), origin,
      members: new Map(), parameters: new Map(), bases });
  }
  return { classes, interfaces, literalInterfaces, unionNames };
}

export function interfaceDeclaration(owner: AuthoredInterface, program: HostProgram,
  typeOf: (storage: Nominal["arguments"][number]) => CsharpTypeNode | null, bases: readonly CsharpTypeNode[]): CsharpInterfaceDeclaration | null {
  const members: CsharpInterfaceMember[] = [];
  for (const { name, declaration } of owner.members.values()) {
    if (declaration.kind === "PropertySignature") {
      const type = typeOf(declaration.tsonic.storage);
      if (type === null) return null;
      members.push({ kind: "PropertyDeclaration", name, type, writable: writableProperty(declaration),
        ...(csharpTypeRequiresUnsafe(type) ? { modifiers: ["unsafe"] } : {}) });
      continue;
    }
    const [endpoint] = declaration.tsonic.signatures;
    if (endpoint === undefined || declaration.tsonic.signatures.length !== 1 || endpoint.role !== "api-signature") return null;
    const signature = program.index.types.signatures[endpoint.signature];
    if (signature === undefined) return null;
    const returnType = typeOf(signature.result);
    if (returnType === null) return null;
    const parameters: CsharpParameter[] = [];
    let unsafe = csharpTypeRequiresUnsafe(returnType);
    for (const formal of declaration.parameters.nodes) {
      const name = formal.name.kind === "Identifier" ? tryCsharpIdentifier(formal.name.text) : undefined;
      if (name === undefined || formal.tsonic.passing !== "by-value" || formal.tsonic.role !== "required" && formal.tsonic.role !== "rest") return null;
      const type = typeOf(formal.tsonic.storage);
      if (type === null) return null;
      parameters.push({ name, type, ...(formal.tsonic.role === "rest" ? { isParams: true } : {}) });
      unsafe ||= csharpTypeRequiresUnsafe(type);
    }
    members.push({ kind: "MethodDeclaration", name, returnType, parameters, ...(unsafe ? { modifiers: ["unsafe"] } : {}) });
  }
  return { kind: "InterfaceDeclaration", name: owner.name, modifiers: ["internal"], members,
    ...(owner.parameters.size === 0 ? {} : { typeParameters: Array.from(owner.parameters.values(), ({ name }) => ({ name })) }),
    ...(bases.length === 0 ? {} : { interfaces: bases }) };
}

export interface NominalApplication<Owner extends AuthoredNominal> {
  readonly owner: Owner;
  readonly type: CsharpTypeNode;
  readonly arguments: ReadonlyMap<Definition, CsharpTypeNode>;
}

export type InterfaceApplication = NominalApplication<AuthoredInterface>;

export function* interfaceLineage(roots: readonly InterfaceApplication[], apply: (type: Storage,
  arguments_: InterfaceApplication["arguments"]) => InterfaceApplication | null): Generator<InterfaceApplication | null> {
  const pending = [...roots];
  const seen = new Map<AuthoredInterface, CsharpTypeNode[]>();
  for (let index = 0; index < pending.length; index++) {
    const selected = pending[index];
    if (selected === undefined) continue;
    const prior = seen.get(selected.owner);
    if (prior?.some(type => sameCsharpType(type, selected.type))) continue;
    if (prior === undefined) seen.set(selected.owner, [selected.type]); else prior.push(selected.type);
    yield selected;
    for (const type of selected.owner.bases) {
      const base = apply(type, selected.arguments);
      if (base === null) { yield null; return; }
      pending.push(base);
    }
  }
}

function writableProperty(declaration: Extract<InterfaceMember, { readonly kind: "PropertySignature" }>): boolean {
  return declaration.modifiers?.nodes.some(modifier => modifier.kind === "ReadonlyKeyword") !== true;
}

export function implementInterfaceFields(application: InterfaceApplication, declaring: (name: string) => { readonly owner: AuthoredClass; readonly arguments: InterfaceApplication["arguments"] } | null,
  typeOf: (storage: Storage, arguments_?: InterfaceApplication["arguments"]) => CsharpTypeNode | null, members: CsharpTypeMember[]): boolean {
  for (const { name, declaration } of application.owner.members.values()) {
    if (declaration.kind !== "PropertySignature") continue;
    const source = declaring(name);
    if (source === null) continue;
    const definition = source.owner.memberNames.get(name);
    const field = definition == null ? undefined : source.owner.fields.get(definition);
    if (field === undefined) continue;
    const writable = writableProperty(declaration);
    if (!field.modifiers.includes("public") || writable && field.modifiers.includes("readonly")) return false;
    const type = typeOf(field.storage, source.arguments);
    const contract = typeOf(declaration.tsonic.storage, application.arguments);
    if (type === null || contract === null || !sameCsharpType(type, contract)) return false;
    const cell: CsharpExpression = { kind: "SimpleMemberAccessExpression", receiver: { kind: "IdentifierName", name: "this" }, name };
    members.push({ kind: "PropertyDeclaration", explicitInterface: application.type, name, type,
      modifiers: csharpTypeRequiresUnsafe(type) ? ["unsafe"] : [],
      getter: { kind: "Block", statements: [{ kind: "ReturnStatement", expression: cell }] },
      ...(writable ? { setter: { kind: "Block", statements: [{ kind: "ExpressionStatement", expression: { kind: "AssignmentExpression",
        operatorToken: { kind: "EqualsToken" }, left: cell, right: { kind: "IdentifierName", name: "value" } } }] } } : {}) });
  }
  return true;
}

export function exposedNominals<Owner extends { readonly type: CsharpTypeNode }>(holders: readonly CsharpClassDeclaration[], declarations: ReadonlyMap<Owner, NativeDeclaration>,
  applications: ReadonlyMap<CsharpTypeNode, Owner>, namedClasses: ReadonlySet<Owner>) {
  const byType = new Map(applications);
  for (const owner of declarations.keys()) byType.set(owner.type, owner);
  const pending: CsharpTypeNode[] = [];
  for (const owner of namedClasses) pending.push(owner.type);
  const exposed = new Set<Owner>();
  function signature(member: CsharpTypeMember): void {
    if (member.kind === "StaticConstructorDeclaration" || !member.modifiers.includes("public") && !member.modifiers.includes("protected")) return;
    if (member.kind === "PropertyDeclaration" || member.kind === "FieldDeclaration") { pending.push(member.type); return; }
    if (member.kind === "MethodDeclaration") pending.push(member.returnType);
    for (const parameter of member.parameters) pending.push(parameter.type);
  }
  for (const holder of holders) for (const member of holder.members) signature(member);
  for (let type = pending.pop(); type !== undefined; type = pending.pop()) {
    const owner = byType.get(type);
    if (owner !== undefined) {
      if (type.kind === "AliasQualifiedName") pending.push(type.name);
      if (exposed.has(owner)) continue;
      exposed.add(owner);
      const declaration = declarations.get(owner);
      if (declaration === undefined) continue;
      if (declaration.kind === "UnionDeclaration") {
        for (const member of declaration.cases) pending.push(member);
        continue;
      }
      for (const type of declaration.interfaces ?? []) pending.push(type);
      if (declaration.kind === "ClassDeclaration") {
        if (declaration.baseType !== undefined) pending.push(declaration.baseType);
        for (const member of declaration.members) signature(member);
      } else for (const member of declaration.members) {
        if (member.kind === "MethodDeclaration") {
          pending.push(member.returnType);
          for (const parameter of member.parameters) pending.push(parameter.type);
        } else if (member.kind === "PropertyDeclaration") pending.push(member.type);
        else pending.push(member.keyType, member.valueType);
      }
      continue;
    }
    switch (type.kind) {
      case "ArrayType": pending.push(type.elementType); break;
      case "PointerType": pending.push(type.pointee); break;
      case "NullableType": pending.push(type.inner); break;
      case "AliasQualifiedName": pending.push(type.name); break;
      case "IdentifierName": case "QualifiedName":
        if (type.kind === "QualifiedName") pending.push(type.left);
        for (const argument of type.typeArguments ?? []) pending.push(argument);
        break;
      case "FunctionPointerType": pending.push(type.returnType, ...type.parameters); break;
      case "TupleType": pending.push(...type.elements); break;
    }
  }
  return exposed;
}
