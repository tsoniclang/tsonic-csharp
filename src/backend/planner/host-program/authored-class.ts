import type { HostProgram } from "@tsonic/host";
import { tryCsharpIdentifier } from "../../../target-model/names/identifiers.js";
import type { CsharpClassDeclaration, CsharpModifier, CsharpTypeMember, CsharpTypeNode } from "../../target-ast/roslyn/index.js";

type Chapter = Extract<HostProgram["modules"][number]["tree"], { readonly kind: "ready-root" }>;
type Statement = Extract<Chapter["root"]["statements"]["nodes"][number], { readonly kind: "ready-statement" }>["node"];
type Class = Extract<Statement, { readonly kind: "ClassDeclaration" }>;
type Field = Extract<Class["members"]["nodes"][number], { readonly kind: "PropertyDeclaration" }>;
type Method = Extract<Class["members"]["nodes"][number], { readonly kind: "MethodDeclaration" }>;
type Nominal = Extract<HostProgram["index"]["types"]["terms"][number], { readonly kind: "declared" }>;
type Definition = Nominal["definition"];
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

export type AuthoredClassMethod =
  | { readonly kind: "constructor"; readonly access: Access }
  | { readonly kind: "method"; readonly name: string; readonly access: Access };

type AllocateClassName = (stem: string, memberNames: ReadonlySet<string>) => string;

export interface AuthoredClass {
  readonly originalName: string;
  readonly origin: Class["origin"];
  readonly constructorFormals: ReadonlySet<string>;
  readonly name: string;
  readonly type: CsharpTypeNode;
  readonly base: Definition | null;
  readonly fields: ReadonlyMap<Definition, AuthoredClassField>;
  readonly methods: ReadonlyMap<Definition, AuthoredClassMethod>;
  readonly explicitConstructor: boolean;
}

function access(node: Pick<Field | Method, "modifiers">): Access {
  for (const modifier of node.modifiers?.nodes ?? []) {
    if (modifier.kind === "PrivateKeyword") return "private";
    if (modifier.kind === "ProtectedKeyword") return "protected";
  }
  return "public";
}

function selectedClass(declaration: Class, originalName: string, base: Definition | null, allocate: AllocateClassName,
  qualify: (name: string) => CsharpTypeNode): AuthoredClass | null {
  const fields = new Map<Definition, AuthoredClassField>();
  const methods = new Map<Definition, AuthoredClassMethod>();
  const memberNames = new Set<string>();
  const constructorFormals = new Set<string>();
  let explicitConstructor = false;
  for (const member of declaration.members.nodes) {
    if (member.kind === "SemicolonClassElement") continue;
    if (member.modifiers?.nodes.some(modifier => modifier.kind === "StaticKeyword"
      || modifier.kind === "AbstractKeyword" || modifier.kind === "DeclareKeyword") === true) return null;
    if (member.kind === "PropertyDeclaration") {
      const field = member.name.kind === "Identifier" ? tryCsharpIdentifier(member.name.text) : undefined;
      if (field === undefined || member.postfixToken?.kind === "QuestionToken") return null;
      const modifiers: CsharpModifier[] = [access(member)];
      if (member.modifiers?.nodes.some(modifier => modifier.kind === "ReadonlyKeyword") === true) modifiers.push("readonly");
      fields.set(member.tsonic.definition, { name: field, inherited: member.tsonic.inheritedField, origin: member.origin, node: member.id, storage: member.tsonic.storage, modifiers,
        initializer: member.tsonic.initializer });
      memberNames.add(field);
      continue;
    }
    if (member.kind === "Constructor") {
      if (member.body === null) continue;
      explicitConstructor = true;
      methods.set(member.tsonic.definition, { kind: "constructor", access: access(member) });
      for (const parameter of member.parameters.nodes) {
        if (parameter.name.kind === "Identifier") constructorFormals.add(parameter.name.text);
        if (parameter.tsonic.receiverField === undefined) continue;
        const field = parameter.name.kind === "Identifier" ? tryCsharpIdentifier(parameter.name.text) : undefined;
        if (field === undefined) return null;
        const modifiers: CsharpModifier[] = [access(parameter)];
        if (parameter.modifiers?.nodes.some(modifier => modifier.kind === "ReadonlyKeyword") === true) modifiers.push("readonly");
        fields.set(parameter.tsonic.declaration, { name: field, inherited: parameter.tsonic.inheritedField, origin: parameter.origin,
          node: parameter.id, storage: parameter.tsonic.storage, modifiers, initializer: null });
        memberNames.add(field);
      }
      continue;
    }
    if (member.kind !== "MethodDeclaration" || member.typeParameters !== null || member.name.kind !== "Identifier") return null;
    if (member.body === null) continue;
    const method = tryCsharpIdentifier(member.name.text);
    if (method === undefined) return null;
    methods.set(member.tsonic.definition, { kind: "method", name: method, access: access(member) });
    memberNames.add(method);
  }
  if (base !== null && !explicitConstructor) return null;
  const name = allocate(originalName, memberNames);
  return { name, originalName, origin: declaration.origin, type: qualify(name), base, fields, methods, explicitConstructor, constructorFormals };
}

export function prepareAuthoredClasses(program: HostProgram, allocate: AllocateClassName,
  qualify: (name: string) => CsharpTypeNode): ReadonlyMap<Definition, AuthoredClass | null> {
  const result = new Map<Definition, AuthoredClass | null>();
  for (const module of program.modules) {
    if (module.tree.kind !== "ready-root") continue;
    for (const slot of module.tree.root.statements.nodes) {
      if (slot.kind !== "ready-statement" || slot.node.kind !== "ClassDeclaration") continue;
      const declaration = slot.node;
      const original = declaration.name === null ? undefined : tryCsharpIdentifier(declaration.name.text);
      if (original === undefined || declaration.tsonic.parameters.length !== 0) {
        result.set(declaration.tsonic.definition, null);
        continue;
      }
      let base: Definition | null = null;
      const clauses = declaration.heritageClauses?.nodes ?? [];
      if (clauses.length !== 0) {
        const [clause] = clauses;
        const type = clause?.tsonic.types[0];
        const selected = type === undefined ? undefined : program.index.types.terms[type];
        if (clauses.length !== 1 || clause?.token !== "ExtendsKeyword" || clause.tsonic.types.length !== 1
          || selected?.kind !== "declared" || selected.facet !== "instance" || selected.arguments.length !== 0
          || selected.extent !== null || selected.definition === declaration.tsonic.definition) {
          result.set(declaration.tsonic.definition, null);
          continue;
        }
        base = selected.definition;
      }
      result.set(declaration.tsonic.definition, selectedClass(declaration, original, base, allocate, qualify));
    }
  }
  return result;
}

export function exposedClasses(holders: readonly CsharpClassDeclaration[], classes: ReadonlyMap<AuthoredClass, CsharpClassDeclaration>) {
  const byType = new Map<CsharpTypeNode, AuthoredClass>();
  for (const owner of classes.keys()) byType.set(owner.type, owner);
  const pending: CsharpTypeNode[] = [];
  const exposed = new Set<AuthoredClass>();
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
      if (exposed.has(owner)) continue;
      exposed.add(owner);
      const declaration = classes.get(owner);
      if (declaration?.baseType !== undefined) pending.push(declaration.baseType);
      for (const member of declaration?.members ?? []) signature(member);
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
