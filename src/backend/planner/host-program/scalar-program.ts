import type { HostProgram } from "@tsonic/host";
import type { ReflectionOf } from "../../../compilation/reflection-inputs.js";
import { decodeModuleId, fixedFormalCount, instanceKey, visitNativeSum } from "@tsonic/host";
import type { ExtensionDiagnostic } from "@tsonic/tsts";
import type { CsharpArgument, CsharpClassDeclaration, CsharpCompilationUnit, CsharpConstructorDeclaration, CsharpExpression, CsharpModifier, CsharpParameter, CsharpStatement, CsharpTypeMember, CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import { tryCsharpIdentifier } from "../../../target-model/names/identifiers.js";
import type { CsharpTargetBinaryExecutionDriver } from "../../../target-model/types/model.js";
import type { SelectedSignaturePolicyOf } from "../../../providers/relations/selected-signatures.js";
import { binaryExecutionDriverStatement } from "../program/binary-driver.js";
import { moduleInitializerMethod } from "../program/module-initializer.js";
import { qualifiedCsharpType } from "../types/csharp-type-primitives.js";
import { sameCsharpType } from "../types/csharp-type-equality.js";
import { csharpTypeRequiresUnsafe } from "../types/target-type-unsafe.js";
import { csharpQualifiedStaticOwner, csharpTypeFromTargetTypeRef } from "../types/target-type-rendering.js";
import { isManagedReferenceStorage } from "./native-choices.js";
import { planNativeFieldInitializer, planScalarBody, scalarType } from "./scalar-body.js";
import type { NativeFieldInitializer, NativeJoinedPlacement, ScalarBodyNames, ScalarBodyPlan } from "./scalar-body.js";
import { authoredConstruction, constructorSignatureFailure, inheritedConstructorParameters } from "./authored-construction.js";
import { authoredProperty, exposedNominals, implementInterfaceFields, interfaceDeclaration, interfaceLineage, prepareAuthoredNominals } from "./authored-class.js";
import { sourceFileModuleClassName } from "../names/module-holder.js";
import type { AuthoredClass, AuthoredClassField, AuthoredInterface, ClassEntry, AuthoredNominal, AuthoredPropertyArm, InterfaceApplication, NativeDeclaration, NominalApplication } from "./authored-class.js";
import { selectedNativeMembers } from "./native-call.js";
import { selectedNativeNominals } from "./native-nominal.js";
import type { SelectedNominalOf } from "./native-nominal.js";
import { nativeTaskType, selectedNativeTasks } from "./native-task.js";
import { structuralPropertyContracts } from "./structural-properties.js";
import type { PropertyContract } from "./structural-properties.js";

type Body = Exclude<HostProgram["modules"][number]["bodies"][number], { readonly kind: "template" }>;
type Origin = Body["mir"]["blocks"][number]["origin"];
type Definition = Body["tir"]["owner"];
type Module = HostProgram["modules"][number]["module"];
type Storage = Body["mir"]["result"];
type Term = HostProgram["index"]["types"]["terms"][number];
type Nominal = Extract<Term, { readonly kind: "declared" }>;
type LocalPlan = Extract<ScalarBodyPlan, { readonly kind: "complete" }>;
type Rejected = Extract<ScalarBodyPlan, { readonly kind: "unsupported" }>;
type ParameterNames = Extract<ClassEntry["member"], { kind: "method" }>["parameters"];
const noMethodParameters: ParameterNames = new Map();

function formalNames(body: Body, setter: boolean): ReadonlyMap<number, string> | Rejected {
  const names = new Map<number, string>();
  let ordinal = 0;
  for (const formal of body.tir.params) {
    if (formal.tsonic.role === "this") continue;
    if (setter && ordinal === 0) names.set(ordinal, "value");
    else if (formal.name.kind === "Identifier") {
      const name = tryCsharpIdentifier(formal.name.text);
      if (name === undefined) return { kind: "unsupported", operation: "authored formal identifier", origin: formal.origin };
      names.set(ordinal, body.tir.asynchronous && name === "await" ? "@await" : name);
    }
    ++ordinal;
  }
  return names;
}

function methodParameterNames(authored: ParameterNames, formals: ReadonlyMap<number, string>, enclosing: ParameterNames): ParameterNames {
  if (authored.size === 0) return authored;
  const spelling = (name: string) => name.startsWith("@") ? name.slice(1) : name;
  const values = new Set(Array.from(formals.values(), spelling));
  let occupied: Set<string> | undefined;
  let renamed: Map<Definition, Extract<CsharpTypeNode, { kind: "IdentifierName" }>> | undefined;
  for (const [definition, parameter] of authored) {
    const name = spelling(parameter.name);
    if (!values.has(name)) continue;
    occupied ??= new Set([...values, ...Array.from(authored.values(), row => spelling(row.name)),
      ...Array.from(enclosing.values(), row => spelling(row.name))]);
    (renamed ??= new Map(authored)).set(definition, { kind: "IdentifierName", name: available(name, occupied) });
  }
  return renamed ?? authored;
}

function matchesMethodParameters(body: Body, signature: HostProgram["index"]["types"]["signatures"][number],
  parameters: ReadonlyMap<Definition, CsharpTypeNode>, lexical: boolean): boolean {
  if ((lexical ? 0 : parameters.size) !== signature.typeParameters.length
    || lexical && parameters.size !== body.tir.lexicalBindings.methodBindings.length) return false;
  let position = 0;
  for (const parameter of parameters.keys()) {
    const binding = body.tir.lexicalBindings.methodBindings[position];
    if (body.kind !== "declaration" || binding?.kind !== "rigid" || binding.parameter !== parameter
      || !lexical && signature.typeParameters[position]?.declaration !== parameter) return false;
    ++position;
  }
  return true;
}
interface ClassRender {
  readonly members: CsharpTypeMember[];
  continuations: CsharpConstructorDeclaration[] | null;
  beforeFields: Map<CsharpConstructorDeclaration, readonly CsharpTypeNode[]> | null;
  properties: Map<string, { getter?: AuthoredPropertyArm; setter?: AuthoredPropertyArm }> | null;
  initializers: Map<AuthoredClassField, LocalPlan | NativeFieldInitializer> | null;
  coldInitializer: AuthoredClassField | null;
}
interface LiteralBacking {
  readonly owner: AuthoredInterface;
  readonly declaration: CsharpClassDeclaration;
  readonly names: ReadonlyMap<Definition, string>;
  readonly methods: CsharpTypeMember[];
}
type Candidate = { readonly name: string; readonly body: Body; readonly entry: Body["mir"]["entries"][number]; readonly exterior: Module | null;
  readonly placement: ClassEntry | null; readonly literal: LiteralBacking | null; readonly optionalFrom?: number };
type EntryMode = { readonly kind: "user-owned" | "generated-library" }
  | { readonly kind: "generated-executable"; readonly driver: CsharpTargetBinaryExecutionDriver | undefined };

export type ScalarProgramPlan =
  | { readonly kind: "complete"; readonly syntax: CsharpCompilationUnit; readonly startupType: string | null }
  | { readonly kind: "async-startup-refused"; readonly mode: "generated-library" | "user-owned"; readonly origin: Origin }
  | { readonly kind: "provider-refused"; readonly origin: Origin; readonly diagnostic: ExtensionDiagnostic }
  | (Omit<Rejected, "origin"> & { readonly origin: Origin | null });

const identifier = (name: string): CsharpTypeNode => ({ kind: "IdentifierName", name });
const declined = (operation: string, origin: Origin | null = null): ScalarProgramPlan => ({ kind: "unsupported", operation, origin });

function publicOptionalRest(body: Body, types: HostProgram["index"]["types"], offered: ReadonlySet<number>):
  { readonly start: number; readonly full: number } | null {
  const signature = types.signatures[body.tir.signature];
  if (signature?.kind !== "call" || body.tir.captures.length !== 0) return null;
  const full = fixedFormalCount(signature);
  if (signature.parameters[full]?.kind !== "rest" || !offered.has(full)) return null;
  let start = full;
  for (const provided of offered) if (provided < start) start = provided;
  if (start === full) return null;
  for (let position = start; position < full; position++) {
    const formal = signature.parameters[position];
    if (!offered.has(position) || formal?.kind !== "optional" || !formal.acceptsOmission || formal.initializer !== null
      || formal.passing !== "by-value" || types.terms[formal.type]?.kind !== "optional") return null;
  }
  return { start, full };
}

interface NativeUnion {
  readonly kind: "union";
  readonly type: CsharpTypeNode;
  readonly declaration: Extract<NativeDeclaration, { readonly kind: "UnionDeclaration" }>;
}

const unionMemberNames = new Set(["Value"]);

function available(stem: string, used: Set<string>, members: Pick<ReadonlySet<string>, "has"> | null = null): string {
  let suffix = 0;
  let candidate = stem;
  while (used.has(candidate) || members?.has(candidate) === true) candidate = `${stem}_${++suffix}`;
  used.add(candidate);
  return candidate;
}

export function planScalarProgram(program: HostProgram, reflectionOf: ReflectionOf,
  directSignatureOf: SelectedSignaturePolicyOf, namespace: string | null, addressWidth: 32 | 64 | null, entryMode: EntryMode): ScalarProgramPlan {
  const { index } = program;
  const selectedModules = new Set<HostProgram["modules"][number]["module"]>();
  const ready = new Map<string, Body>();
  const openMembers = new Map<Body["instance"]["body"], Body>();
  const literalTypes = new Set<Storage>();
  for (const module of program.modules) for (const body of module.bodies) {
    if (body.kind === "template") continue;
    const identity = instanceKey(body.instance);
    if (body.instance.bindings.kind !== "instantiated" || ready.has(identity)) return declined("scalar selected instance", body.mir.blocks[0]?.origin);
    ready.set(identity, body);
    const receiver = body.tir.receiver;
    if (receiver?.role === "object-method" && index.types.terms[receiver.storage]?.kind === "intersection")
      literalTypes.add(receiver.storage);
    if (body.kind === "declaration") {
      if (openMembers.has(body.instance.body)) return declined("one open implementation per member body", body.mir.blocks[0]?.origin);
      openMembers.set(body.instance.body, body);
    }
    selectedModules.add(module.module);
  }

  const ownedDefinitions = new Set<Definition>();
  for (const module of index.modules) if (selectedModules.has(module.module)) {
    for (const item of module.items) ownedDefinitions.add(item.definition);
  }
  const reserved = new Map<Module, Set<string>>();
  const exposed = new Map<string, { readonly module: Module; readonly name: string; readonly provided: ReadonlySet<number> }>();
  const exposedStorage: { module: Module; name: string; definition: Definition }[] = [];
  const byDefinition = new Map<Definition, { readonly identity: string; readonly provided: Set<number> } | null>();
  for (const execution of index.initialization.entries) {
    const identity = instanceKey(execution.instance);
    const selected = ready.get(identity);
    if (selected === undefined) continue;
    const definition = selected.tir.owner;
    const prior = byDefinition.get(definition);
    if (prior === undefined) byDefinition.set(definition, { identity, provided: new Set([execution.provided]) });
    else if (prior?.identity === identity) prior.provided.add(execution.provided);
    else byDefinition.set(definition, null);
  }
  const qualify = (name: string, typeArguments?: readonly CsharpTypeNode[]): CsharpTypeNode => ({ kind: "AliasQualifiedName", alias: "global",
    name: namespace === null ? { kind: "IdentifierName", name, ...(typeArguments === undefined ? {} : { typeArguments }) }
      : qualifiedCsharpType(namespace, name, typeArguments) });
  const typeNames = new Set<string>();
  const { classes, interfaces, literalInterfaces, unionNames } = prepareAuthoredNominals(program, literalTypes,
    (name, members) => available(name, typeNames, members), qualify);
  const namedClasses = new Set<AuthoredClass>();
  for (const entry of index.initialization.external) {
    if (!selectedModules.has(entry.module) || entry.definitions.length !== 1)
      return declined("scalar external entry");
    const [definition] = entry.definitions;
    if (entry.storage.length === 0 && classes.has(definition)) {
      const owner = classes.get(definition);
      if (owner == null || tryCsharpIdentifier(entry.name) !== owner.originalName)
        return declined("the selected public class declaration and its native export name", owner?.origin);
      namedClasses.add(owner);
      continue;
    }
    const execution = entry.storage.length === 0 ? byDefinition.get(definition) : null;
    if (entry.storage.length === 0 && execution == null) return declined("unambiguous scalar entry");
    const origin = execution == null ? undefined : ready.get(execution.identity)?.mir.blocks[0]?.origin;
    const name = tryCsharpIdentifier(entry.name);
    if (name === undefined) return declined(`native spelling for export '${entry.name}'`, origin);
    let names = reserved.get(entry.module);
    if (names === undefined) reserved.set(entry.module, names = new Set());
    if (names.has(name)) return declined("unambiguous scalar entry", origin);
    names.add(name);
    if (execution == null) {
      if (entry.storage.length !== 1 || entry.storage[0]?.definition !== definition || entry.storage[0].bindings.kind !== "instantiated")
        return declined("selected scalar external storage");
      exposedStorage.push({ module: entry.module, name, definition });
      continue;
    }
    if (exposed.has(execution.identity)) return declined("unambiguous scalar entry", origin);
    exposed.set(execution.identity, { module: entry.module, name, provided: execution.provided });
  }

  const home = index.initialization.entry;
  const used = reserved.get(home) ?? new Set<string>();
  const moduleClass = available("Module", typeNames, used);
  used.add(moduleClass);
  const holders = new Map<Module, { name: string; type: CsharpTypeNode; members: CsharpTypeMember[] }>();
  const members: CsharpTypeMember[] = [];
  holders.set(home, { name: moduleClass, type: qualify(moduleClass), members });
  for (const [module, members] of reserved) {
    if (module === home) continue;
    const decoded = decodeModuleId(module);
    if (decoded.kind !== "decoded") return declined("qualified native module declaration");
    const name = available(sourceFileModuleClassName(decoded.value.path), typeNames, members);
    holders.set(module, { name, type: qualify(name), members: [] });
  }
  const startupType = entryMode.kind === "generated-executable" ? available("TsonicEntrypoint", typeNames) : null;
  const holderOf = (module: Module) => {
    const holder = holders.get(module);
    if (holder === undefined) throw new Error("A selected public entry requires its declaring module.");
    return holder;
  };
  const member = (name: string, module = home): Extract<CsharpExpression, { readonly kind: "SimpleMemberAccessExpression" }> => ({
    kind: "SimpleMemberAccessExpression",
    receiver: holderOf(module).type,
    name,
  });
  let providerFailure: ExtensionDiagnostic | undefined;
  const rejected = (failure: Rejected): ScalarProgramPlan => providerFailure === undefined
    ? failure : { kind: "provider-refused", origin: failure.origin, diagnostic: providerFailure };
  const emittedClasses = new Map<AuthoredClass, ClassRender>();
  const requiredTypes = new Set<AuthoredNominal>();
  const emitClass = (owner: AuthoredClass): ClassRender => {
    const existing = emittedClasses.get(owner);
    if (existing !== undefined) return existing;
    const rows: ClassRender = { members: [], continuations: null, beforeFields: null, initializers: null, properties: null, coldInitializer: null };
    emittedClasses.set(owner, rows);
    requiredTypes.add(owner);
    return rows;
  };
  const usedApplications = new Map<CsharpTypeNode, AuthoredNominal | PropertyContract>();
  const properties = structuralPropertyContracts(typeNames, qualify, (type, owner) => usedApplications.set(type, owner),
    (stem, members) => available(stem, typeNames, members));
  let keyViewBases: (readonly [Storage, Storage])[] | null = null;
  let joinedInitializers: Set<string> | null = null;
  for (const body of ready.values()) for (const block of body.mir.blocks) {
    const end = block.terminator;
    if (end.kind === "call" && end.callee.kind === "body") {
      const key = instanceKey(end.callee.instance);
      if (end.callee.completion === "join" || end.callee.captures.some(capture => capture.capture === "captured-location")
        && ready.get(key)?.mir.blocks.some(step => {
          const operation = step.terminator.kind === "invoke" ? step.terminator.operation.decision.operation : null;
          return operation?.kind === "closure-allocate" && ready.get(instanceKey(operation.instance))?.tir.captures
            .some(capture => capture.capture === "captured-location");
        })) (joinedInitializers ??= new Set()).add(key);
    }
    for (const statement of block.statements) {
      if (statement.kind !== "assign" || statement.value.kind !== "unary" && statement.value.kind !== "convert") continue;
      const { operation, operands } = statement.value.operation.decision;
      if (operation.kind === "conversion" && operation.embedding.kind === "conversion" && operation.embedding.conversion === "readonly")
        (keyViewBases ??= []).push([operation.from, operation.to]);
      if (operation.kind !== "property-key-view") continue;
      const receiver = operands[0];
      const shape = receiver === undefined ? undefined : index.types.terms[receiver];
      if (shape?.kind !== "shape" || properties.requireKeys(shape) === null)
        return declined("property-key traversal of a generated structural receiver", statement.origin);
    }
  }
  if (properties.hasKeyDemand() && keyViewBases !== null) for (const [from, to] of keyViewBases) {
    const source = index.types.terms[from];
    const target = index.types.terms[to];
    if (source?.kind === "shape" && target?.kind === "shape") properties.readonlyView(source, target);
  }
  for (const owner of namedClasses) emitClass(owner);
  type Scope = InterfaceApplication["arguments"];
  const closed: Scope = new Map();
  function declaredNominal(term: Term | undefined): AuthoredNominal | null {
    if (term?.kind !== "declared" || term.facet !== "instance" || term.extent !== null) return null;
    const owner = classes.get(term.definition) ?? interfaces.get(term.definition);
    return owner != null && owner.parameters.size === term.arguments.length ? owner : null;
  }
  function applyNominal<Owner extends AuthoredNominal>(owner: Owner, argument: (parameter: Definition, position: number) => CsharpTypeNode | null): NominalApplication<Owner> | null {
    if (owner.kind === "class") emitClass(owner); else requiredTypes.add(owner);
    if (owner.parameters.size === 0) return { owner, type: owner.type, arguments: closed };
    const arguments_ = new Map<Definition, CsharpTypeNode>();
    for (const parameter of owner.parameters.keys()) {
      const type = argument(parameter, arguments_.size);
      if (type === null) return null;
      arguments_.set(parameter, type);
    }
    const type = qualify(owner.name, Array.from(arguments_.values()));
    usedApplications.set(type, owner);
    return { owner, type, arguments: arguments_ };
  }
  function appliedTerm<Owner extends AuthoredNominal>(owner: Owner, term: Nominal, scope: Scope, nativeOf: SelectedNominalOf) {
    if (term.arguments.length !== owner.parameters.size) return null;
    return applyNominal(owner, (_parameter, position) => {
      const storage = term.arguments[position];
      return storage === undefined ? null : renderType(storage, scope, nativeOf);
    });
  }
  const unions = new Map<Storage, NativeUnion | { readonly kind: "shared"; readonly type: CsharpTypeNode }>();
  const preparingUnions = new Set<Storage>();
  function renderType(storage: Storage, scope: Scope, nativeOf: SelectedNominalOf): CsharpTypeNode | null {
    const composite = literalInterfaces.get(storage);
    if (composite !== undefined) return composite.type;
    return scalarType(index.types, storage, term => {
      const owner = declaredNominal(term);
      return owner === null ? nativeOf(term)?.type ?? null : appliedTerm(owner, term, scope, nativeOf)?.type ?? null;
    }, properties.application, choice => renderUnion(choice, nativeOf), scope);
  }
  function renderUnion(payload: Storage, nativeOf: SelectedNominalOf): CsharpTypeNode | null {
    const prior = unions.get(payload);
    if (prior !== undefined) return prior.type;
    if (preparingUnions.has(payload)) return null;
    preparingUnions.add(payload);
    const cases: CsharpTypeNode[] = [];
    let structural = true;
    const result = visitNativeSum(index.types.terms[payload], id => index.types.terms[id], () => true, (member, term) => {
      structural &&= term.kind === "shape";
      const type = renderType(member, closed, nativeOf);
      if (type === null) return "unavailable";
      cases.push(type);
      return "continue";
    });
    preparingUnions.delete(payload);
    if (result === "unavailable" || result === "resource-stop") return null;
    const first = cases[0];
    if (structural && first !== undefined && cases.every(type => sameCsharpType(type, first))) {
      unions.set(payload, { kind: "shared", type: first });
      return first;
    }
    for (let index = 0; index < cases.length; index += 1) {
      const current = cases[index];
      if (current === undefined || cases.findIndex(other => sameCsharpType(current, other)) !== index) return null;
    }
    for (const owner of unions.values()) {
      if (owner.kind !== "union" || owner.declaration.cases.length !== cases.length
        || !cases.every(type => owner.declaration.cases.some(member => sameCsharpType(type, member)))) continue;
      unions.set(payload, owner);
      return owner.type;
    }
    const name = available(unionNames.get(payload) ?? "Choice", typeNames, unionMemberNames);
    const type = qualify(name);
    unions.set(payload, { kind: "union", type, declaration: { kind: "UnionDeclaration", name, modifiers: ["internal"], cases } });
    return type;
  }
  const nominal = selectedNativeNominals(index, reflectionOf, (storage, selected) => renderType(storage, closed, selected));
  const nominalHolding: ScalarBodyNames["nominalHolding"] = term => declaredNominal(term) === null ? nominal(term)?.holding ?? null : "by-reference";
  const tasks = selectedNativeTasks(index.types, ready.values(), storage => renderType(storage, closed, nominal));
  const scopedType = (storage: Storage, scope?: Scope) => scope === undefined || scope.size === 0
    ? tasks.type(storage) : renderType(storage, scope, nominal);
  function interfaceAt(storage: Storage, scope: Scope) {
    const composite = literalInterfaces.get(storage);
    if (composite !== undefined) {
      requiredTypes.add(composite);
      return { owner: composite, type: composite.type, arguments: closed };
    }
    const term = index.types.terms[storage];
    const owner = declaredNominal(term);
    return owner?.kind === "interface" && term?.kind === "declared" ? appliedTerm(owner, term, scope, nominal) : null;
  }
  const literalBackings = new Map<AuthoredInterface | string, LiteralBacking>();
  const literalKey = (at: Body["mir"]["blocks"][number]["tir"], bindings: Body["instance"]["bindings"]): string =>
    `${instanceKey({ body: at.body, bindings })}:${at.node}`;
  function literalBacking(owner: AuthoredInterface, key: AuthoredInterface | string): LiteralBacking | null {
    const existing = literalBackings.get(key);
    if (existing !== undefined) return existing.owner === owner ? existing : null;
    const bindings = new Map<Definition, Extract<CsharpTypeNode, { readonly kind: "IdentifierName" }>>();
    if (owner.parameters.size !== 0) {
      const occupied = new Set<string>();
      const visited = new Set<AuthoredInterface>([owner]);
      const pending = [owner];
      for (const current of pending) {
        for (const member of current.members.values()) occupied.add(member.name.replace(/^@/u, ""));
        for (const basis of current.bases) {
          const inherited = declaredNominal(index.types.terms[basis]);
          if (inherited?.kind !== "interface") return null;
          if (visited.has(inherited)) continue;
          visited.add(inherited);
          pending.push(inherited);
        }
      }
      for (const [definition, parameter] of owner.parameters) bindings.set(definition,
        { kind: "IdentifierName", name: available(parameter.name.replace(/^@/u, "") + "Storage", occupied) });
    }
    const open = applyNominal(owner, parameter => bindings.get(parameter) ?? null);
    if (open === null) return null;
    const slots = new Map<string, { readonly name: string; readonly type: CsharpTypeNode }>();
    const names = new Map<Definition, string>();
    for (const selected of interfaceLineage([open], interfaceAt)) {
      if (selected === null) return null;
      for (const [definition, { name, declaration }] of selected.owner.members) {
        if (typeof key === "string" && declaration.kind === "MethodSignature") continue;
        if (declaration.kind !== "PropertySignature") return null;
        const type = scopedType(declaration.tsonic.storage, selected.arguments);
        if (type === null) return null;
        const prior = slots.get(name);
        if (prior === undefined) slots.set(name, { name, type });
        else if (!sameCsharpType(prior.type, type)) return null;
        names.set(definition, name);
      }
    }
    const declaration = properties.backing(owner.name, Array.from(bindings.values(), ({ name }) => ({ name })), open.type, slots.values(), null);
    const backing = { owner, declaration, names, methods: [] };
    literalBackings.set(key, backing);
    return backing;
  }
  function interfaceMember(receiver: AuthoredInterface, declaration: Definition, bindings: Extract<Body["instance"]["bindings"], { kind: "instantiated" }>["bindings"]) {
    for (const self of bindings.selfBindings) {
      const owner = interfaces.get(self.owner);
      const slot = owner?.members.get(declaration);
      if (owner == null || slot === undefined) continue;
      if (owner === receiver) return { slot, qualifier: undefined };
      const applied = applyNominal(owner, key => {
        const row = bindings.classBindings.find(binding => binding.parameter === key);
        return row?.kind === "bound" ? tasks.type(row.type) : null;
      });
      return applied === null ? null : { slot, qualifier: applied.type };
    }
    return null;
  }
  const native = selectedNativeMembers(index, reflectionOf, directSignatureOf, nominal, {
    newName: () => available("native", used), qualify: member,
  }, diagnostic => { providerFailure ??= diagnostic; });
  const candidates = new Map<string, ReadonlyMap<number, Candidate>>();
  for (const [identity, body] of ready) {
    const exterior = exposed.get(identity);
    let placement: ClassEntry | null = null;
    let literal: { readonly backing: LiteralBacking; readonly name: string } | null = null;
    const receiver = body.tir.receiver;
    if (receiver?.role === "object-method") {
      const applied = interfaceAt(receiver.storage, closed);
      if (applied === null || exterior !== undefined) return declined("authored literal-method entry placement", body.mir.blocks[0]?.origin);
      const backing = literalBacking(applied.owner, literalKey(receiver.literal, body.instance.bindings));
      if (backing === null) return declined("the selected literal backing", body.mir.blocks[0]?.origin);
      for (const contract of interfaceLineage([applied], interfaceAt)) {
        if (contract === null) return declined("the literal method's declaring interface", body.mir.blocks[0]?.origin);
        const slot = contract.owner.members.get(receiver.member);
        if (slot?.declaration.kind !== "MethodSignature") continue;
        literal = { backing, name: slot.name };
        break;
      }
      if (literal === null) return declined("the selected literal method's interface slot", body.mir.blocks[0]?.origin);
    } else if (receiver !== undefined) {
      const owner = classes.get(receiver.declaration.owner);
      const member = owner?.callables.get(body.tir.owner);
      if (owner == null || exterior !== undefined)
        return declined("authored class entry placement", body.mir.blocks[0]?.origin);
      const parameter = owner.parameterDefaults.get(body.tir.owner);
      if (receiver.role === "bound-closure") {
        placement = { owner, member: { kind: "bound-closure", name: available("closure", used, owner.memberNames), access: "private" } };
      } else if (receiver.role === "local-initializer" || parameter?.body === body.instance.body) {
        const local = receiver.role === "local-initializer";
        const callable = local ? receiver.member : parameter?.callable;
        const enclosing = callable === undefined ? undefined : owner.callables.get(callable);
        if (callable === undefined || enclosing === undefined) return declined("a placed initializer's declaring member", body.mir.blocks[0]?.origin);
        placement = { owner, member: { kind: "placed-initializer", name: available(local ? "initializer" : "defaultArgument", used, owner.memberNames),
          access: "private", callable, parameters: enclosing.kind === "method" ? enclosing.parameters : noMethodParameters,
          beforeBase: !local && parameter?.beforeBase === true } };
      } else if (member !== undefined) {
        if (body.kind === "declaration" && member.body !== body.instance.body) return declined("the declaring member body", body.mir.blocks[0]?.origin);
        if (member.kind !== "constructor" && owner.base !== null) {
          if (body.inheritedMember === undefined) return declined("authored derived member slot", body.mir.blocks[0]?.origin);
          if (body.inheritedMember !== null) {
            const base = classes.get(owner.base.definition);
            const slot = body.inheritedMember;
            const declaring = base == null ? null : declaringClass(base, candidate => candidate.callables.has(slot));
            const inherited = declaring?.callables.get(slot);
            if (inherited?.kind !== member.kind || inherited.name !== member.name)
              return declined("authored inherited member declaration", body.mir.blocks[0]?.origin);
          }
        }
        placement = { owner, member };
      }
      else {
        const field = owner.fields.get(body.tir.owner);
        if (field === undefined || field.initializer !== body.instance.body || field.storage !== body.mir.result)
          return declined("authored class field initializer placement", body.mir.blocks[0]?.origin);
        placement = { owner, member: { kind: "initializer", field } };
      }
    }
    const entries = new Map<number, Candidate>();
    const optionalRest = exterior === undefined || placement !== null || literal !== null ? null
      : publicOptionalRest(body, index.types, exterior.provided);
    for (const entry of body.mir.entries) {
      if (entries.has(entry.provided)) return declined("unique scalar entry", body.mir.blocks[0]?.origin);
      const publicName = exterior?.provided.has(entry.provided) && (optionalRest === null || optionalRest.full === entry.provided)
        ? exterior.name : undefined;
      const name = placement === null ? literal?.name ?? publicName ?? available("body", used)
        : placement.member.kind === "constructor" ? placement.owner.name
          : placement.member.kind === "initializer" ? placement.member.field.name : placement.member.name;
      entries.set(entry.provided, { name, body, entry,
        exterior: publicName === undefined || exterior === undefined ? null : exterior.module, placement, literal: literal?.backing ?? null,
        ...(publicName === undefined || optionalRest === null ? {} : { optionalFrom: optionalRest.start }) });
    }
    if (exterior !== undefined) for (const provided of exterior.provided) {
      if (!entries.has(provided)) return declined("selected scalar external execution", body.mir.blocks[0]?.origin);
    }
    candidates.set(identity, entries);
  }

  const nativeStaticOutputs = new Set(index.nativeStaticOutputs);
  const definitions = new Map<Definition, { readonly name: string; readonly storage: Body["mir"]["result"]; readonly type: CsharpTypeNode;
    readonly nativeOutput: boolean }>();
  for (const body of ready.values()) {
    for (const place of body.mir.places) {
      if (place.base.kind !== "static") continue;
      const declaration = place.base.definition;
      if (!ownedDefinitions.has(declaration)) return declined("foreign static storage", place.origin);
      const prior = definitions.get(declaration);
      if (prior !== undefined) {
        if (prior.storage !== place.storage) return declined("conflicting scalar static storage", place.origin);
        continue;
      }
      const type = tasks.type(place.storage);
      if (type === null || type.kind === "PredefinedType" && type.name === "void")
        return rejected({ kind: "unsupported", operation: "scalar static storage", origin: place.origin });
      const nativeOutput = nativeStaticOutputs.has(declaration)
        && isManagedReferenceStorage(index.types.terms[place.storage], type, nominalHolding);
      definitions.set(declaration, { name: available("field", used), storage: place.storage, type, nativeOutput });
    }
  }

  const candidateOf = (instance: Body["instance"], provided: number) => candidates.get(instanceKey(instance))?.get(provided);
  const memberCandidate = (instance: Body["instance"], provided: number) => candidateOf(openMembers.get(instance.body)?.instance ?? instance, provided);
  function declaringClass(owner: AuthoredClass, owns: (candidate: AuthoredClass) => boolean): AuthoredClass | null {
    return declaringStorage(owner, owner.parameters, owns)?.owner ?? null;
  }
  function classAt(storage: Storage) {
    const term = index.types.terms[storage];
    const owner = declaredNominal(term);
    return owner?.kind === "class" && term?.kind === "declared" ? appliedTerm(owner, term, closed, nominal) : null;
  }
  function declaringStorage(owner: AuthoredClass, arguments_: Scope, owns: (candidate: AuthoredClass) => boolean) {
    let current = owner;
    let scope = arguments_;
    for (let remaining = classes.size; remaining > 0; remaining--) {
      if (owns(current)) return { owner: current, arguments: scope };
      const term = current.base;
      const base = term === null ? null : classes.get(term.definition);
      const application = base == null || term === null ? null : appliedTerm(base, term, scope, nominal);
      if (application === null) return null;
      current = application.owner;
      scope = application.arguments;
    }
    return null;
  }
  const construction = authoredConstruction(classes, classAt, (instance, provided) => memberCandidate(instance, provided)?.placement);
  function bodyOf({ body, entry, placement }: Candidate, joined: NativeJoinedPlacement | null = null): ScalarBodyPlan | NativeFieldInitializer {
    const owner = body.kind === "declaration" ? placement?.owner : undefined;
    const openReceiver = owner === undefined ? null : applyNominal(owner, parameter => owner.parameters.get(parameter) ?? null);
    const formals = formalNames(body, placement?.member.kind === "setter");
    if ("kind" in formals) return formals;
    const methodParameters = placement?.member.kind === "method" || placement?.member.kind === "placed-initializer"
      ? methodParameterNames(placement.member.parameters, formals, placement.owner.parameters) : noMethodParameters;
    const scope = methodParameters.size === 0 ? openReceiver?.arguments : new Map([...(openReceiver?.arguments ?? []), ...methodParameters]);
    const lexicalReceiver = (storage: Storage) => {
      const term = index.types.terms[storage];
      return openReceiver !== null && term?.kind === "self" && classes.get(term.owner) === openReceiver.owner ? openReceiver : null;
    };
    const locationType = (storage: Storage) => lexicalReceiver(storage)?.type ?? scopedType(storage, scope);
    const callTypeArguments = (member: { readonly parameters: ParameterNames },
      bindings: Extract<Body["instance"]["bindings"], { kind: "instantiated" }>["bindings"]) => {
      if (member.parameters.size !== bindings.methodBindings.length) return null;
      const arguments_: CsharpTypeNode[] = [];
      for (const parameter of member.parameters.keys()) {
        const binding = bindings.methodBindings[arguments_.length];
        if (binding?.parameter !== parameter) return null;
        const type = binding.kind === "bound" ? locationType(binding.type) : scope?.get(parameter);
        if (type == null) return null;
        arguments_.push(type);
      }
      return arguments_;
    };
    const receiverOwner = (storage: Storage) => lexicalReceiver(storage)?.owner ?? literalInterfaces.get(storage) ?? declaredNominal(index.types.terms[storage]);
    const signature = index.types.signatures[body.tir.signature];
    const header = body.mir.blocks[0];
    if (signature === undefined || header === undefined) throw new Error("A selected body must carry its signature and entry.");
    const constructor = placement?.member.kind === "constructor";
    if (constructor) {
      const failure = constructorSignatureFailure(body, signature, index.types, openReceiver);
      if (failure !== null) return { kind: "unsupported", operation: failure, origin: header.origin };
    } else if (!matchesMethodParameters(body, signature, methodParameters, placement?.member.kind === "placed-initializer"))
      return { kind: "unsupported", operation: "the declaring method type parameters", origin: header.origin };
    const derived = placement?.member.kind === "constructor" && placement.owner.base !== null;
    const omission = derived && entry.provided < fixedFormalCount(signature);
    const base = derived && !omission ? construction.base(placement.owner, body, entry) : null;
    if (base !== null && "kind" in base) return base;
    const entryOf = (target: Candidate | undefined): CsharpExpression | null =>
      target === undefined || target.placement !== null || target.literal !== null ? null : member(target.name, target.exterior ?? home);
    const names: ScalarBodyNames = {
      formals, methodParameters: Array.from(methodParameters.values(), ({ name }) => ({ name })),
      type: locationType,
      unionCases(storage) {
        const term = index.types.terms[storage];
        const payload = term?.kind === "optional" ? term.value : storage;
        if (index.types.terms[payload]?.kind !== "union" || locationType(payload) === null) return null;
        const choice = unions.get(payload);
        return choice?.kind === "union" ? choice.declaration.cases : null;
      },
      nominalHolding,
      classTest(definition) {
        const owner = classes.get(definition);
        if (owner == null || owner.parameters.size !== 0) return null;
        emitClass(owner);
        return owner.type;
      },
      readonlyView: properties.readonlyView,
      objectAllocation(storage, keys, at) {
        const term = index.types.terms[storage];
        if (term?.kind === "shape") {
          const type = properties.allocation(term, locationType, keys);
          return type === null ? null : { type, fields: null };
        }
        const selected = interfaceAt(storage, scope ?? closed);
        if (selected === null) return null;
        const occurrence = literalKey(at, body.instance.bindings);
        const backing = literalBacking(selected.owner, literalBackings.has(occurrence) ? occurrence : selected.owner);
        return backing === null ? null : { type: qualify(backing.declaration.name, Array.from(selected.arguments.values())), fields: backing.names };
      },
      propertyKeyMethod: properties.keyMethod,
      hasKeyDemand: properties.hasKeyDemand(),
      receiver: body.tir.receiver?.storage ?? null,
      addressWidth,
      layoutValue(constant) {
        const values = body.layoutValues;
        if (values === null) return undefined;
        let first = 0;
        let end = values.length;
        while (first < end) {
          const middle = Math.floor((first + end) / 2);
          const row = values[middle];
          if (row === undefined) return undefined;
          if (row.constant === constant) return row.value;
          if (row.constant < constant) first = middle + 1;
          else end = middle;
        }
        return undefined;
      },
      taskCompletion: tasks.completion,
      field(projection, receiver, storage) {
        const applied = lexicalReceiver(receiver) ?? classAt(receiver);
        if (applied === null) return native.field(projection, receiver, storage);
        const declaration = projection.member.decision.primary;
        if (declaration === null) return null;
        const actual = declaringStorage(applied.owner, applied.arguments, candidate => candidate.fields.has(declaration));
        const field = actual?.owner.fields.get(declaration);
        if (actual == null || field === undefined) return null;
        if (field.storage === storage) return field.name;
        const selectedType = scopedType(field.storage, actual.arguments);
        const location = locationType(storage);
        return selectedType !== null && location !== null && sameCsharpType(selectedType, location) ? field.name : null;
      },
      formalField(projection, receiver, storage) {
        const field = projection.placement === "formal" && receiver === body.tir.receiver?.storage
          ? placement?.owner.fields.get(projection.field.owner) : undefined;
        return field?.storage === storage && field.node === projection.field.node ? field.name : null;
      },
      classAllocation(block) {
        return construction.allocation(body, block);
      },
      staticField(definition) {
        const field = definitions.get(definition);
        return field === undefined ? null : member(field.name);
      },
      callee(call, provided) {
        const actual = call.callee;
        if (actual.kind === "virtual") {
          const owner = receiverOwner(actual.slot.carrier);
          const declaration = actual.slot.decision.advertised.declaration;
          if (owner?.kind === "interface") {
            const selected = interfaceMember(owner, declaration, actual.slot.decision.bindings);
            return selected?.slot.declaration.kind !== "MethodSignature" ? null : { kind: "receiver-invoke", name: selected.slot.name, returnsLocation: false,
              ...(selected.qualifier === undefined ? {} : { declaringReceiver: selected.qualifier }), typeArguments: [] };
          }
          const declaring = owner === null ? null : declaringClass(owner, candidate => candidate.callables.has(declaration));
          const selected = declaring?.callables.get(declaration);
          if (selected?.kind !== "method") return null;
          const typeArguments = callTypeArguments(selected, actual.slot.decision.bindings);
          return typeArguments === null ? null : { kind: "receiver-invoke", name: selected.name, typeArguments, returnsLocation: false };
        }
        if (actual.kind === "accessor") {
          const place = call.receiver?.kind === "place" ? body.mir.places[call.receiver.place] : undefined;
          const receiver = place === undefined ? null : receiverOwner(place.storage);
          let name: string;
          let qualifier: CsharpTypeNode | undefined;
          if (actual.endpoint.body === null) {
            if (receiver?.kind !== "interface") return native.accessor(body.mir, call, actual);
            const selected = interfaceMember(receiver, actual.endpoint.declaration, actual.application.bindings);
            if (selected?.slot.declaration.kind !== "PropertySignature") return null;
            name = selected.slot.name;
            qualifier = selected.qualifier;
          } else {
            const declaring = receiver?.kind !== "class" ? null : declaringClass(receiver, owner => owner.callables.has(actual.endpoint.declaration));
            const slot = declaring?.callables.get(actual.endpoint.declaration);
            if (slot?.kind !== actual.role) return null;
            name = slot.name;
          }
          const signature = index.types.signatures[actual.application.signature];
          if (signature === undefined) return null;
          const discarded = actual.role === "getter" && call.destination === null ? tasks.type(signature.result) : null;
          if (actual.role === "getter" && call.destination === null && discarded === null) return null;
          return { kind: "member", receiver: null, name, discarded, ...(qualifier === undefined ? {} : { declaringReceiver: qualifier }), invocation: actual.role === "getter"
            ? { operation: "property-get" } : { operation: "property-set", valueParameterIndex: 0 } };
        }
        const instance = actual.kind === "direct" ? actual.resolution.activation
          : actual.kind === "body" ? actual.instance : null;
        if (instance === null) return actual.kind === "direct"
          ? native.callee(body.mir, call, actual.resolution.decision)
          : null;
        if (actual.kind === "body" && joinedInitializers?.has(instanceKey(instance))) {
          const target = candidateOf(instance, provided);
          if (target === undefined || target.body.tir.asynchronous !== (actual.completion === "join") || target.body.tir.root.kind === "SourceFile"
            || target.body.tir.root.kind === "Block") return null;
          return { kind: "joined-initializer", render: selected => {
            const result = bodyOf(target, selected);
            return result.kind !== "field-initializer" ? result
              : { kind: "unsupported", operation: "joined lexical initializer placement", origin: call.origin };
          } };
        }
        if (actual.kind === "body" && call.receiver !== null) {
          const target = memberCandidate(instance, provided)?.placement;
          const receiver = call.receiver.kind === "place" ? body.mir.places[call.receiver.place] : undefined;
          if (target?.member.kind !== "placed-initializer" || target.member.callable !== body.tir.owner
            || target.owner !== placement?.owner || receiver?.base.kind !== "local"
            || body.mir.locals[receiver.base.local]?.role.kind !== "receiver") return null;
          if (target.member.beforeBase) {
            const type = locationType(receiver.storage);
            return type === null ? null : { kind: "pre-base-default", member: { kind: "SimpleMemberAccessExpression", receiver: type, name: target.member.name } };
          }
          const typeArguments = instance.bindings.kind === "instantiated" ? callTypeArguments(target.member, instance.bindings.bindings) : null;
          return typeArguments === null ? null : { kind: "receiver-invoke", name: target.member.name, typeArguments, returnsLocation: false };
        }
        if (actual.kind === "direct" && call.receiver !== null) {
          const base = placement?.owner.base;
          const owner = base == null ? null : classes.get(base.definition);
          const endpoint = actual.resolution.decision.api;
          const target = memberCandidate(instance, provided)?.placement;
          const receiver = call.receiver.kind === "place" ? body.mir.places[call.receiver.place] : undefined;
          if (target?.member.kind !== "method" || owner == null || receiver?.base.kind !== "local"
            || body.mir.locals[receiver.base.local]?.role.kind !== "receiver" || receiver.storage !== body.tir.receiver?.storage
            || declaringClass(owner, candidate => candidate.callables.get(endpoint.declaration)?.body === instance.body) !== target.owner) return null;
          const typeArguments = callTypeArguments(target.member, actual.resolution.decision.implementationBindings);
          return typeArguments === null ? null : { kind: "base-invoke", name: target.member.name, typeArguments };
        }
        const selected = entryOf(candidateOf(instance, provided));
        return selected === null ? null : { kind: "invoke", member: selected, returnsLocation: false };
      },
      delegateEntry(instance, provided, receiver, inputs) {
        const target = candidateOf(instance, provided);
        const first = receiver === null ? 0 : 1;
        if (target === undefined || target.body.tir.captures.length !== inputs.length - first) return null;
        const captures = target.body.tir.captures;
        if (inputs.length > first) for (const local of target.body.mir.locals) {
          if (local.role.kind !== "capture") continue;
          const capture = captures[local.role.index];
          if (capture === undefined || capture.capture === null || local.mode !== capture.capture
            || local.source?.body !== capture.local.body || local.source.local !== capture.local.local
            || local.storage !== inputs[first + local.role.index]) return null;
        }
        const callee: CsharpExpression | null = receiver === null ? entryOf(target)
          : placement !== null && target.placement?.member.kind === "bound-closure" && target.placement.owner === placement.owner
            ? { kind: "SimpleMemberAccessExpression", receiver, name: target.name } : null;
        return callee === null ? null : { callee, captures };
      },
    };
    if (placement?.member.kind === "initializer" && placement.owner.base !== null)
      return planNativeFieldInitializer(body.mir, entry, signature, index.types, names);
    return planScalarBody(body, entry, signature, index.types, names, constructor, base,
      joined ?? (placement?.member.kind === "initializer" ? { kind: "initializer", field: placement.member.field.name, enclosingFormals: placement.owner.constructorFormals }
      : omission ? { kind: "constructor-omission" }
      : placement?.member.kind === "placed-initializer" && placement.member.beforeBase ? { kind: "pre-base-default" } : null));
  }

  const initializers = new Map<Candidate, false | "sync" | "async">();
  const openConstructors = new Map<CsharpConstructorDeclaration, Body>();
  let startsEntry = false;
  for (const execution of index.initialization.modules) {
    const entry = candidates.get(instanceKey(execution.instance))?.get(execution.provided);
    if (entry === undefined || entry.exterior !== null || execution.provided !== 0 || initializers.has(entry) || entry.body.tir.root.kind !== "SourceFile")
      return declined("selected scalar module initializer", entry?.body.mir.blocks[0]?.origin);
    if (entry.body.tir.root.origin.module === index.initialization.entry) startsEntry = true;
    initializers.set(entry, false);
  }
  if (!startsEntry) return declined("selected scalar entry-module initialization");
  for (const field of definitions.values()) {
    const reference = !field.nativeOutput && isManagedReferenceStorage(index.types.terms[field.storage], field.type, nominalHolding);
    members.push({
      kind: "FieldDeclaration", name: field.name,
      modifiers: csharpTypeRequiresUnsafe(field.type) ? ["internal", "static", "unsafe"] : ["internal", "static"],
      type: field.nativeOutput ? { kind: "NullableType", inner: field.type } : field.type,
      ...(reference ? { initializer: { kind: "DefaultExpression", type: field.type, nullForgiving: true } } : {}),
    });
  }
  if (exposedStorage.length !== 0) {
    const requested = new Set(exposedStorage.map(entry => entry.definition));
    const headers = new Map<Definition, { readonly reassignable: boolean; readonly inferred: boolean;
      readonly storage: Body["mir"]["result"]; readonly origin: Origin }>();
    for (const module of program.modules) {
      if (module.tree.kind !== "ready-root") continue;
      for (const statement of module.tree.root.statements.nodes) {
        if (statement.kind !== "ready-statement" || statement.node.kind !== "VariableStatement") continue;
        const list = statement.node.declarationList;
        if (list.tsonic.role !== "ordinary") continue;
        for (const declaration of list.declarations.nodes) {
          const binding = declaration.tsonic;
          if (!("declaration" in binding) || binding.declaration.kind !== "definition" || !requested.has(binding.declaration.definition)) continue;
          headers.set(binding.declaration.definition, { reassignable: !list.flags.includes("Const"), inferred: declaration.type === null,
            storage: binding.storage, origin: declaration.origin });
        }
      }
    }
    for (const { module, name, definition } of exposedStorage) {
      const field = definitions.get(definition);
      const header = headers.get(definition);
      if (field === undefined || header === undefined || field.storage !== header.storage)
        return declined("original selected static export cell", header?.origin);
      const location = member(field.name);
      holderOf(module).members.push({
        kind: "PropertyDeclaration", name, type: field.nativeOutput && header.inferred ? { kind: "NullableType", inner: field.type } : field.type,
        modifiers: csharpTypeRequiresUnsafe(field.type) ? ["public", "static", "unsafe"] : ["public", "static"],
        getter: { kind: "Block", statements: [{ kind: "ReturnStatement", expression: location }] },
        ...(header.reassignable ? { setterModifiers: ["internal"], setter: { kind: "Block", statements: [{
          kind: "ExpressionStatement", expression: { kind: "AssignmentExpression", operatorToken: { kind: "EqualsToken" },
            left: location, right: identifier("value") },
        }] } } : {}),
      });
    }
  }
  for (const entries of candidates.values()) {
    let continuations: Map<number, Candidate> | undefined;
    function* renderEntries(): Iterable<Candidate> {
      yield* entries.values();
      if (continuations !== undefined) yield* continuations.values();
    }
    for (const row of renderEntries()) {
      if (joinedInitializers?.has(instanceKey(row.body.instance)) === true) continue;
      if (row.placement !== null && row.body.kind !== "declaration"
        && (row.placement.owner.parameters.size !== 0 || row.placement.member.kind === "method" && row.placement.member.parameters.size !== 0
          || openMembers.has(row.body.instance.body))) {
        const open = openMembers.get(row.body.instance.body);
        if (open === undefined || open.tir.owner !== row.body.tir.owner || candidateOf(open.instance, row.entry.provided)?.placement?.owner !== row.placement.owner)
          return declined("an open implementation for the selected generic member", row.body.mir.blocks[0]?.origin);
        continue;
      }
      const plan = bodyOf(row);
      if (plan.kind === "unsupported") return rejected(plan);
      if (row.placement?.member.kind === "initializer") {
        const rendered = emitClass(row.placement.owner);
        const initializers = rendered.initializers ??= new Map();
        if (initializers.has(row.placement.member.field) || plan.kind === "complete" && (plan.parameters.length !== 0 || plan.async !== "none"))
          return declined("one selected execution for an authored field initializer", row.body.mir.blocks[0]?.origin);
        initializers.set(row.placement.member.field, plan);
        continue;
      }
      if (plan.kind === "field-initializer") return declined("authored field initializer placement", row.body.mir.blocks[0]?.origin);
      const initializer = initializers.has(row);
      if (initializer) {
        const result = index.types.terms[row.body.mir.result];
        if (result?.kind !== "intrinsic" || result.intrinsic !== "void" || plan.parameters.length !== 0)
          return declined("scalar module completion", row.body.mir.blocks[0]?.origin);
        const [statement] = plan.block.statements;
        if (plan.block.statements.length === 1 && statement?.kind === "ReturnStatement" && statement.expression === undefined) continue;
        if (plan.async !== "none" && entryMode.kind !== "generated-executable")
          return { kind: "async-startup-refused", mode: entryMode.kind, origin: row.body.tir.root.origin };
        initializers.set(row, plan.async === "none" ? "sync" : "async");
      }
      if (row.literal !== null)
        row.literal.methods.push(method(row, plan, "public"));
      else if (row.placement === null)
        holderOf(row.exterior ?? home).members.push(method(row, plan, row.exterior === null ? "internal" : "public"));
      else {
        const rendered = emitClass(row.placement.owner);
        const member = row.placement.member;
        if (member.kind === "getter" || member.kind === "setter") {
          const signature = index.types.signatures[row.body.tir.signature];
          const writing = member.kind === "setter";
          const storage = writing ? signature?.parameters[0]?.type : signature?.result;
          const type = writing ? plan.parameters[0]?.type : plan.returnType;
          if (storage === undefined || type === undefined || plan.async !== "none" || plan.parameters.length !== Number(writing))
            return declined("authored property access signature", row.body.mir.blocks[0]?.origin);
          const properties = rendered.properties ??= new Map();
          const property = properties.get(member.name) ?? {};
          if (property[member.kind] !== undefined) return declined("one native property body per accessor", row.body.mir.blocks[0]?.origin);
          property[member.kind] = { storage, type, access: member.access, override: row.body.inheritedMember != null,
            unsafe: plan.unsafe, body: plan.block };
          properties.set(member.name, property);
        } else {
          const internal = !entries.has(row.entry.provided);
          const declaration = method(row, plan, internal ? "private" : member.access);
          if (internal && declaration.kind === "ConstructorDeclaration") (rendered.continuations ??= []).push(declaration);
          else rendered.members.push(declaration);
          if (!internal && declaration.kind === "ConstructorDeclaration" && row.body.kind === "declaration")
            openConstructors.set(declaration, row.body);
          if (declaration.kind === "ConstructorDeclaration" && plan.initializer?.kind === "base" && plan.initializer.beforeFields !== null)
            (rendered.beforeFields ??= new Map()).set(declaration, plan.initializer.beforeFields);
          if (plan.initializer?.kind === "this") {
            const next = plan.initializer.next;
            const existing = entries.get(next.provided) ?? continuations?.get(next.provided);
            if (existing !== undefined && existing.entry.block !== next.block)
              return declined("one continuation per actual constructor entry", row.body.mir.blocks[row.entry.block]?.origin);
            if (existing === undefined) {
              const continuation = { ...row, entry: next };
              (continuations ??= new Map()).set(next.provided, continuation);
            }
          }
        }
      }
    }
  }
  const startup: CsharpStatement[] = [];
  let startupAsync = false;
  for (const [entry, mode] of initializers) if (mode !== false) {
    const call: CsharpExpression = { kind: "InvocationExpression", callee: member(entry.name), arguments: [] };
    startupAsync ||= mode === "async";
    startup.push({ kind: "ExpressionStatement", expression: mode === "async" ? { kind: "AwaitExpression", expression: call } : call });
  }
  if (startup.length !== 0) {
    if (entryMode.kind === "generated-library") members.push(moduleInitializerMethod(available("initializeModule", used), startup));
    else if (entryMode.kind === "user-owned") {
      members.push({ kind: "StaticConstructorDeclaration", name: moduleClass, body: { kind: "Block", statements: startup } });
      if (holders.size > 1) {
        const ensure = available("ensureInitialized", used);
        members.push({ kind: "MethodDeclaration", name: ensure, modifiers: ["internal", "static"],
          returnType: { kind: "PredefinedType", name: "void" }, parameters: [], body: { kind: "Block", statements: [] } });
        for (const [module, holder] of holders) if (module !== home) holder.members.push({
          kind: "StaticConstructorDeclaration", name: holder.name, body: { kind: "Block", statements: [{
            kind: "ExpressionStatement", expression: { kind: "InvocationExpression", callee: member(ensure), arguments: [] },
          }] },
        });
      }
    }
  }
  for (const forwarder of native.forwarders()) members.push(forwarder);
  const moduleDeclarations: CsharpClassDeclaration[] = Array.from(holders.values(), holder => ({
    kind: "ClassDeclaration", name: holder.name, modifiers: ["public", "static"], members: holder.members,
  }));
  const nominalDeclarations = new Map<AuthoredNominal | PropertyContract | NativeUnion, NativeDeclaration>();
  for (const owner of requiredTypes) {
    const scope = owner.parameters;
    if (owner.kind === "interface") {
      const bases: CsharpTypeNode[] = [];
      for (const storage of owner.bases) {
        const base = interfaceAt(storage, scope);
        if (base === null) return declined("the declared base interface", owner.origin);
        bases.push(base.type);
      }
      const declaration = interfaceDeclaration(owner, program, storage => scopedType(storage, scope), bases);
      if (declaration === null) return declined("authored native interface declaration", owner.origin);
      nominalDeclarations.set(owner, declaration);
      continue;
    }
    const render = emittedClasses.get(owner);
    if (render === undefined) throw new Error("An emitted class owns its member inventory.");
    const entries = render.continuations === null ? render.members : [...render.members, ...render.continuations];
    if (render.properties !== null) for (const [name, property] of render.properties) {
      const declaration = authoredProperty(name, property.getter, property.setter);
      if (declaration === null) return declined("one native storage type and virtual slot for the property's selected arms", owner.origin);
      entries.push(declaration);
    }
    const hasConstructor = entries.some(entry => entry.kind === "ConstructorDeclaration");
    if (owner.explicitConstructor && !hasConstructor)
      return declined("selected authored class constructor entry");
    const fields: CsharpTypeMember[] = [];
    const initialize: CsharpStatement[] = [];
    let unsafeInitialization = false;
    const base = owner.base === null ? null : classes.get(owner.base.definition);
    const baseApplication = base == null || owner.base === null ? null : appliedTerm(base, owner.base, scope, nominal);
    if (owner.base !== null && baseApplication === null) return declined("authored native base declaration");
    for (const [definition, callable] of owner.callables) {
      if (owner.parameters.size === 0 && (callable.kind !== "method" || callable.parameters.size === 0)) continue;
      if (callable.body === null || openMembers.get(callable.body)?.tir.owner !== definition)
        return declined("an open implementation for the declared generic member", owner.origin);
    }
    if (baseApplication !== null && !owner.explicitConstructor) {
      const declaring = declaringStorage(baseApplication.owner, baseApplication.arguments, candidate => candidate.explicitConstructor || candidate.base === null);
      if (declaring === null) return declined("inherited constructor declaration", owner.origin);
      const implementation = declaring.owner;
      if (implementation.explicitConstructor) {
        const baseEntries = emittedClasses.get(implementation)?.members;
        if (baseEntries === undefined || !baseEntries.some(entry => entry.kind === "ConstructorDeclaration"))
          return declined("selected inherited constructor entry", owner.origin);
        for (const entry of baseEntries) if (entry.kind === "ConstructorDeclaration") {
          const open = openConstructors.get(entry);
          const parameters = open === undefined ? entry.parameters : inheritedConstructorParameters(entry.parameters, open, index.types,
            storage => scopedType(storage, declaring.arguments));
          if (parameters === null) return declined("an inherited constructor parameter in its applied base", owner.origin);
          entries.push({ kind: "ConstructorDeclaration", name: owner.name, modifiers: entry.modifiers, parameters,
            initializer: { kind: "base", arguments: parameters.map(forwardParameter) },
            body: { kind: "Block", statements: [] } });
        }
      }
    }
    for (const field of owner.fields.values()) {
      if (base != null) {
        if (field.inherited === undefined) return declined("selected derived instance field storage", field.origin);
        const inherited = field.inherited;
        if (inherited !== null) {
          if (field.initializer !== null) return declined("a pre-base initializer on the inherited native field", field.origin);
          const original = declaringClass(base, candidate => candidate.fields.has(inherited))?.fields.get(inherited);
          if (original === undefined || original.storage !== field.storage || original.name !== field.name
            || original.modifiers.length !== field.modifiers.length || original.modifiers.some((entry, index) => entry !== field.modifiers[index]))
            return declined("one inherited field with its original native storage and access", field.origin);
          continue;
        }
      }
      const type = scopedType(field.storage, scope);
      if (type === null) return declined("authored class field carrier");
      const plan = field.initializer === null ? null : render.initializers?.get(field);
      if (plan === undefined) {
        if (hasConstructor || render.initializers !== null) return declined("selected authored field initializer entry", field.origin);
        render.coldInitializer ??= field;
      }
      fields.push({ kind: "FieldDeclaration", name: field.name, type,
        modifiers: csharpTypeRequiresUnsafe(type) ? [...field.modifiers, "unsafe"] : field.modifiers,
        ...(plan?.kind === "field-initializer" ? { initializer: plan.expression } : {}) });
      if (plan == null || plan.kind === "field-initializer") continue;
      initialize.push({ kind: "Block", body: plan.block });
      unsafeInitialization ||= plan.unsafe;
    }
    if (initialize.length !== 0 && !owner.explicitConstructor) entries.push({
      kind: "ConstructorDeclaration", name: owner.name, parameters: [],
      modifiers: unsafeInitialization ? ["public", "unsafe"] : ["public"],
      body: { kind: "Block", statements: initialize },
    });
    const placed: CsharpTypeMember[] = [...fields];
    for (const entry of entries) {
      if (entry.kind !== "ConstructorDeclaration") { placed.push(entry); continue; }
      const implementation: CsharpConstructorDeclaration = initialize.length === 0 || !owner.explicitConstructor || entry.initializer?.kind === "this" ? entry : {
        ...entry, modifiers: unsafeInitialization && !entry.modifiers.includes("unsafe") ? [...entry.modifiers, "unsafe"] : entry.modifiers,
        body: { kind: "Block", statements: [...initialize, { kind: "Block", body: entry.body }] } };
      const saved = render.beforeFields?.get(entry);
      if (saved === undefined) placed.push(implementation);
      else placed.push(...orderedConstructor(implementation, saved, entries, render.beforeFields));
    }
    const implemented: CsharpTypeNode[] = [];
    const direct: InterfaceApplication[] = [];
    for (const storage of owner.interfaces) {
      const implementedType = interfaceAt(storage, scope);
      if (implementedType === null) return declined("the selected implemented interface", owner.origin);
      direct.push(implementedType);
      implemented.push(implementedType.type);
    }
    for (const contract of interfaceLineage(direct, interfaceAt)) {
      if (contract === null || !implementInterfaceFields(contract, name => declaringStorage(owner, scope, candidate => candidate.name !== name && candidate.memberNames.has(name)),
        scopedType, placed)) return declined("the implemented interface property's native storage", owner.origin);
    }
    nominalDeclarations.set(owner, { kind: "ClassDeclaration", name: owner.name, modifiers: ["internal"],
      ...(owner.parameters.size === 0 ? {} : { typeParameters: Array.from(owner.parameters.values(), ({ name }) => ({ name })) }),
      ...(baseApplication === null ? {} : { baseType: baseApplication.type }), ...(implemented.length === 0 ? {} : { interfaces: implemented }), members: placed });
  }
  for (const [owner, declaration] of properties.declarations()) nominalDeclarations.set(owner, declaration);
  for (const owner of unions.values()) if (owner.kind === "union") nominalDeclarations.set(owner, owner.declaration);
  const exposedTypes = exposedNominals(moduleDeclarations, nominalDeclarations, usedApplications, namedClasses);
  const declarations: NativeDeclaration[] = [...moduleDeclarations, ...properties.storage()];
  for (const { declaration, methods } of literalBackings.values())
    declarations.push(methods.length === 0 ? declaration : { ...declaration, members: [...declaration.members, ...methods] });
  for (const [owner, declaration] of nominalDeclarations) {
    if (owner.kind === "property-contract" && exposedTypes.has(owner) && properties.requiresKeyMethod(owner))
      return declined("a private property-key view cannot amend an exposed structural contract");
    if (owner.kind === "interface" && owner.originalName === null && exposedTypes.has(owner))
      return declined("a public signature exposing a private literal intersection", owner.origin);
    if (owner.kind !== "property-contract" && owner.kind !== "union" && exposedTypes.has(owner) && owner.name !== owner.originalName)
      return declined("authored public type name in its native declaring scope", owner.origin);
    if (owner.kind === "class" && exposedTypes.has(owner)) {
      const field = emittedClasses.get(owner)?.coldInitializer;
      if (field != null) return declined("selected authored field initializer entry", field.origin);
    }
    declarations.push(exposedTypes.has(owner) ? { ...declaration, modifiers: ["public"] } : declaration);
  }
  let entryStatements: readonly CsharpStatement[] = startup;
  const entryMethods: CsharpTypeMember[] = [];
  const voidType: CsharpTypeNode = { kind: "PredefinedType", name: "void" };
  if (entryMode.kind === "generated-executable" && entryMode.driver !== undefined) {
    const { driver } = entryMode;
    const type = driver.declaringType;
    const arguments_: CsharpTypeNode[] = [];
    if (type.kind !== "target-named") return declined("the provider binary execution driver's declaring type");
    for (const argument of type.typeArguments ?? []) {
      const syntax = csharpTypeFromTargetTypeRef(argument, undefined);
      if (syntax === undefined) return declined("the provider binary execution driver's type argument");
      arguments_.push(syntax);
    }
    const owner = csharpQualifiedStaticOwner(type, arguments_);
    const method = tryCsharpIdentifier(startupAsync ? driver.runWithEntrypointMethodName : driver.runMethodName);
    if (owner === undefined || method === undefined) return declined("the provider binary execution driver's entrypoint");
    if (startupAsync) {
      const name = "runSelectedModules";
      entryMethods.push({ kind: "MethodDeclaration", name, modifiers: ["private", "static", "async"],
        returnType: nativeTaskType(voidType), parameters: [], body: { kind: "Block", statements: startup } });
      entryStatements = [binaryExecutionDriverStatement(owner, method, { kind: "InvocationExpression", callee: identifier(name), arguments: [] })];
      startupAsync = false;
    } else startup.push(binaryExecutionDriverStatement(owner, method));
  }
  if (startupType !== null) declarations.push({ kind: "ClassDeclaration", name: startupType, modifiers: ["internal", "static"], members: [{
    kind: "MethodDeclaration", name: "Main", modifiers: startupAsync ? ["private", "static", "async"] : ["private", "static"],
    returnType: startupAsync ? nativeTaskType(voidType) : voidType, parameters: [], body: { kind: "Block", statements: entryStatements },
  }, ...entryMethods] });
  return { kind: "complete", startupType, syntax: { kind: "CompilationUnit", usings: [],
    members: namespace === null ? declarations : [{ kind: "NamespaceDeclaration", name: namespace, members: declarations }] } };
}

function forwardParameter(parameter: CsharpParameter): CsharpArgument {
  return { kind: "Argument", expression: identifier(parameter.name), ...(parameter.passing === undefined ? {} : { passing: parameter.passing }) };
}

function orderedConstructor(entry: CsharpConstructorDeclaration, saved: readonly CsharpTypeNode[], entries: readonly CsharpTypeMember[],
  ordered: ReadonlyMap<CsharpConstructorDeclaration, readonly CsharpTypeNode[]> | null): readonly CsharpConstructorDeclaration[] {
  if (entry.initializer?.kind !== "base" || saved.length === 0 || saved.length !== entry.initializer.arguments.length)
    throw new Error("An ordered base placement requires its evaluated arguments.");
  const occupied = new Set<string>();
  const arity = entry.parameters.length + saved.length;
  let sameArity = false;
  for (const constructor of entries) if (constructor.kind === "ConstructorDeclaration") {
    for (const parameter of constructor.parameters) occupied.add(parameter.name.replace(/^@/u, ""));
    const other = ordered?.get(constructor);
    if (constructor.parameters.length === arity || other !== undefined && other !== saved && constructor.parameters.length + other.length === arity)
      sameArity = true;
  }
  const parameters: CsharpParameter[] = [];
  const evaluated: CsharpArgument[] = [];
  for (const [index, argument] of entry.initializer.arguments.entries()) {
    const type = saved[index];
    if (type === undefined) throw new Error("A saved base argument requires its selected carrier.");
    const name = available(`baseArgument${entry.parameters.length}_${index}`, occupied);
    parameters.push({ type, name, ...(sameArity && index === saved.length - 1 ? { passing: "in" } : {}) });
    evaluated.push({ ...argument, name });
  }
  return [{ ...entry, initializer: { kind: "this", arguments: [
    ...evaluated, ...entry.parameters.map(forwardParameter),
  ] }, body: { kind: "Block", statements: [] } },
  { ...entry, modifiers: entry.modifiers.includes("unsafe") ? ["private", "unsafe"] : ["private"],
    parameters: [...parameters, ...entry.parameters], initializer: { kind: "base", arguments: parameters.map(parameter => ({
      kind: "Argument", expression: identifier(parameter.name),
    })) } }];
}

function method(candidate: Candidate, plan: LocalPlan, access: "public" | "internal" | "protected" | "private"): CsharpTypeMember {
  const modifiers: CsharpModifier[] = [access];
  if (candidate.literal === null && (candidate.placement === null || candidate.placement.member.kind === "placed-initializer" && candidate.placement.member.beforeBase))
    modifiers.push("static");
  if (plan.unsafe) modifiers.push("unsafe");
  if (candidate.placement?.member.kind === "constructor") return {
    kind: "ConstructorDeclaration", name: candidate.name, modifiers, parameters: plan.parameters, body: plan.block,
    ...(plan.initializer === null ? null : { initializer: { kind: plan.initializer.kind, arguments: plan.initializer.arguments } }),
  };
  if (candidate.placement?.member.kind === "method" && access !== "private")
    modifiers.push(candidate.body.inheritedMember == null ? "virtual" : "override");
  if (plan.async !== "none") modifiers.push("async");
  const optionalFrom = candidate.optionalFrom;
  const parameters = optionalFrom === undefined ? plan.parameters
    : plan.parameters.map((parameter, position): CsharpParameter => position >= optionalFrom && parameter.isParams !== true
      ? { ...parameter, defaultValue: { kind: "LiteralExpression", value: null } } : parameter);
  return { kind: "MethodDeclaration", name: candidate.name,
    modifiers,
    ...(plan.typeParameters.length === 0 ? {} : { typeParameters: plan.typeParameters }),
    ...(plan.async === "without-await" ? { asyncWithoutAwait: true } : {}),
    returnType: plan.returnType, parameters, body: plan.block };
}
