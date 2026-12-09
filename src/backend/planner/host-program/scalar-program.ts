import type { HostProgram } from "@tsonic/host";
import type { ReflectionOf } from "../../../compilation/reflection-inputs.js";
import { instanceKey } from "@tsonic/host";
import type { ExtensionDiagnostic } from "@tsonic/tsts";
import type { CsharpClassDeclaration, CsharpCompilationUnit, CsharpExpression, CsharpModifier, CsharpStatement, CsharpTypeMember, CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import { tryCsharpIdentifier } from "../../../target-model/names/identifiers.js";
import type { CsharpTargetBinaryExecutionDriver } from "../../../target-model/types/model.js";
import type { SelectedSignaturePolicyOf } from "../../../providers/relations/selected-signatures.js";
import type { DotnetReflectionTypeDataProvider } from "../../../providers/native/reflection/provider.js";
import { binaryExecutionDriverStatement } from "../program/binary-driver.js";
import { moduleInitializerMethod } from "../program/module-initializer.js";
import { qualifiedCsharpType } from "../types/csharp-type-primitives.js";
import { csharpTypeRequiresUnsafe } from "../types/target-type-unsafe.js";
import { csharpQualifiedStaticOwner, csharpTypeFromTargetTypeRef } from "../types/target-type-rendering.js";
import { planScalarBody, scalarType } from "./scalar-body.js";
import type { ScalarBodyPlan } from "./scalar-body.js";
import { selectedNativeMembers } from "./native-call.js";
import { selectedNativeNominals } from "./native-nominal.js";
import { selectedNativeTasks } from "./native-task.js";

type Body = Extract<HostProgram["modules"][number]["bodies"][number], { readonly kind: "selected" }>;
type Origin = Body["mir"]["blocks"][number]["origin"];
type Definition = Body["tir"]["owner"];
type LocalPlan = Extract<ScalarBodyPlan, { readonly kind: "complete" }>;
type Rejected = Extract<ScalarBodyPlan, { readonly kind: "unsupported" }>;
type Candidate = { readonly name: string; readonly body: Body; readonly entry: Body["mir"]["entries"][number]; readonly exposed: boolean };
type EntryMode = { readonly kind: "user-owned" | "generated-library" }
  | { readonly kind: "generated-executable"; readonly driver: CsharpTargetBinaryExecutionDriver | undefined };

export type ScalarProgramPlan =
  | { readonly kind: "complete"; readonly syntax: CsharpCompilationUnit; readonly startupType: string | null }
  | { readonly kind: "provider-refused"; readonly origin: Origin; readonly diagnostic: ExtensionDiagnostic }
  | (Omit<Rejected, "origin"> & { readonly origin: Origin | null });

const identifier = (name: string): CsharpTypeNode => ({ kind: "IdentifierName", name });
const declined = (operation: string, origin: Origin | null = null): ScalarProgramPlan => ({ kind: "unsupported", operation, origin });

function available(stem: string, used: Set<string>): string {
  let suffix = 0;
  let candidate = stem;
  while (used.has(candidate)) candidate = `${stem}_${++suffix}`;
  used.add(candidate);
  return candidate;
}

export function planScalarProgram(program: HostProgram, reflectionOf: ReflectionOf,
  directSignatureOf: SelectedSignaturePolicyOf, namespace: string | null, addressWidth: 32 | 64 | null, entryMode: EntryMode): ScalarProgramPlan {
  const { index } = program;
  const selectedModules = new Set<HostProgram["modules"][number]["module"]>();
  const ready = new Map<string, Body>();
  for (const module of program.modules) for (const body of module.bodies) {
    if (body.kind !== "selected") continue;
    const identity = instanceKey(body.instance);
    if (body.instance.bindings.kind !== "instantiated" || ready.has(identity)) return declined("scalar selected instance", body.mir.blocks[0]?.origin);
    ready.set(identity, body);
    selectedModules.add(module.module);
  }

  const ownedDefinitions = new Set<Definition>();
  for (const module of index.modules) if (selectedModules.has(module.module)) {
    for (const item of module.items) ownedDefinitions.add(item.definition);
  }
  const used = new Set<string>();
  const exposed = new Map<string, { readonly name: string; readonly provided: ReadonlySet<number> }>();
  const exposedStorage = new Map<string, Definition>();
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
  for (const entry of index.initialization.external) {
    if (!selectedModules.has(entry.module) || entry.definitions.length !== 1)
      return declined("scalar external entry");
    const [definition] = entry.definitions;
    const execution = entry.storage.length === 0 ? byDefinition.get(definition) : null;
    if (entry.storage.length === 0 && execution == null) return declined("unambiguous scalar entry");
    const origin = execution == null ? undefined : ready.get(execution.identity)?.mir.blocks[0]?.origin;
    const name = tryCsharpIdentifier(entry.name);
    if (name === undefined) return declined(`native spelling for export '${entry.name}'`, origin);
    if (used.has(name)) return declined("unambiguous scalar entry", origin);
    used.add(name);
    if (execution == null) {
      if (entry.storage.length !== 1 || entry.storage[0]?.definition !== definition || entry.storage[0].bindings.kind !== "instantiated")
        return declined("selected scalar external storage");
      exposedStorage.set(name, definition);
      continue;
    }
    if (exposed.has(execution.identity)) return declined("unambiguous scalar entry", origin);
    exposed.set(execution.identity, { name, provided: execution.provided });
  }

  const moduleClass = available("Module", used);
  const moduleOwner: CsharpTypeNode = { kind: "AliasQualifiedName", alias: "global",
    name: namespace === null ? identifier(moduleClass) : qualifiedCsharpType(namespace, moduleClass) };
  const member = (name: string): Extract<CsharpExpression, { readonly kind: "SimpleMemberAccessExpression" }> => ({
    kind: "SimpleMemberAccessExpression",
    receiver: moduleOwner,
    name,
  });
  const checkedReferences = new Set<DotnetReflectionTypeDataProvider>();
  let referenceFailure: ExtensionDiagnostic | undefined;
  const admitReferences = (reflection: DotnetReflectionTypeDataProvider) => {
    if (referenceFailure === undefined && !checkedReferences.has(reflection)) {
      referenceFailure = reflection.validateReferences();
      checkedReferences.add(reflection);
    }
    return referenceFailure === undefined;
  };
  const rejected = (failure: Rejected): ScalarProgramPlan => referenceFailure === undefined
    ? failure : { kind: "provider-refused", origin: failure.origin, diagnostic: referenceFailure };
  const nominal = selectedNativeNominals(index, reflectionOf, admitReferences, (type, selected) => scalarType(index.types, type, selected));
  const tasks = selectedNativeTasks(index.types, ready.values(), type => scalarType(index.types, type, nominal));
  const native = selectedNativeMembers(index, reflectionOf, directSignatureOf, nominal, {
    newName: () => available("native", used), qualify: member,
  }, admitReferences, diagnostic => { referenceFailure ??= diagnostic; });
  const candidates = new Map<string, ReadonlyMap<number, Candidate>>();
  for (const [identity, body] of ready) {
    const exterior = exposed.get(identity);
    const entries = new Map<number, Candidate>();
    for (const entry of body.mir.entries) {
      if (entries.has(entry.provided)) return declined("unique scalar entry", body.mir.blocks[0]?.origin);
      const publicName = exterior?.provided.has(entry.provided) ? exterior.name : undefined;
      entries.set(entry.provided, { name: publicName ?? available("body", used), body, entry, exposed: publicName !== undefined });
    }
    if (exterior !== undefined) for (const provided of exterior.provided) {
      if (!entries.has(provided)) return declined("selected scalar external execution", body.mir.blocks[0]?.origin);
    }
    candidates.set(identity, entries);
  }

  const definitions = new Map<Definition, { readonly name: string; readonly storage: Body["mir"]["result"]; readonly type: CsharpTypeNode }>();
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
      definitions.set(declaration, { name: available("field", used), storage: place.storage, type });
    }
  }

  function bodyOf({ body, entry }: Candidate): ScalarBodyPlan {
    const signature = index.types.signatures[body.tir.signature];
    if (signature === undefined) throw new Error("A selected body must carry its signature.");
    const entryOf = (instance: Body["instance"], provided: number): CsharpExpression | null => {
      const target = candidates.get(instanceKey(instance))?.get(provided);
      return target === undefined ? null : member(target.name);
    };
    return planScalarBody(body.mir, entry, signature, index.types, body.tir.asynchronous, {
      type: tasks.type,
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
      field: native.field,
      staticField(definition) {
        const field = definitions.get(definition);
        return field === undefined ? null : member(field.name);
      },
      callee(call, provided) {
        const actual = call.callee;
        if (actual.kind === "accessor") return native.accessor(body.mir, call, actual);
        const instance = actual.kind === "direct" ? actual.resolution.activation
          : actual.kind === "body" ? actual.instance : null;
        if (instance === null) return actual.kind === "direct"
          ? native.callee(body.mir, call, actual.resolution.decision)
          : null;
        const selected = entryOf(instance, provided);
        return selected === null ? null : { kind: "invoke", member: selected };
      },
      entry: entryOf,
    });
  }

  const initializers = new Map<Candidate, boolean>();
  let startsEntry = false;
  for (const execution of index.initialization.modules) {
    const entry = candidates.get(instanceKey(execution.instance))?.get(execution.provided);
    if (entry === undefined || entry.exposed || execution.provided !== 0 || initializers.has(entry) || entry.body.tir.root.kind !== "SourceFile")
      return declined("selected scalar module initializer", entry?.body.mir.blocks[0]?.origin);
    if (entry.body.tir.root.origin.module === index.initialization.entry) startsEntry = true;
    initializers.set(entry, false);
  }
  if (!startsEntry) return declined("selected scalar entry-module initialization");
  const members: CsharpTypeMember[] = [];
  for (const field of definitions.values()) members.push({
    kind: "FieldDeclaration", name: field.name,
    modifiers: csharpTypeRequiresUnsafe(field.type) ? ["private", "static", "unsafe"] : ["private", "static"],
    type: field.type,
  });
  if (exposedStorage.size !== 0) {
    const requested = new Set(exposedStorage.values());
    const headers = new Map<Definition, { readonly reassignable: boolean; readonly storage: Body["mir"]["result"]; readonly origin: Origin }>();
    for (const module of program.modules) {
      if (module.tree.kind !== "ready-root") continue;
      for (const statement of module.tree.root.statements.nodes) {
        if (statement.kind !== "ready-statement" || statement.node.kind !== "VariableStatement") continue;
        const list = statement.node.declarationList;
        if (list.tsonic.role !== "ordinary") continue;
        for (const declaration of list.declarations.nodes) {
          const binding = declaration.tsonic;
          if (!("declaration" in binding) || binding.declaration.kind !== "definition" || !requested.has(binding.declaration.definition)) continue;
          headers.set(binding.declaration.definition, { reassignable: !list.flags.includes("Const"), storage: binding.storage, origin: declaration.origin });
        }
      }
    }
    for (const [name, definition] of exposedStorage) {
      const field = definitions.get(definition);
      const header = headers.get(definition);
      if (field === undefined || header === undefined || field.storage !== header.storage)
        return declined("original selected static export cell", header?.origin);
      const location = member(field.name);
      members.push({
        kind: "PropertyDeclaration", name, type: field.type,
        modifiers: csharpTypeRequiresUnsafe(field.type) ? ["public", "static", "unsafe"] : ["public", "static"],
        getter: { kind: "Block", statements: [{ kind: "ReturnStatement", expression: location }] },
        ...(header.reassignable ? { setterModifiers: ["internal"], setter: { kind: "Block", statements: [{
          kind: "ExpressionStatement", expression: { kind: "AssignmentExpression", operatorToken: { kind: "EqualsToken" },
            left: location, right: identifier("value") },
        }] } } : {}),
      });
    }
  }
  for (const entries of candidates.values()) for (const row of entries.values()) {
    const plan = bodyOf(row);
    if (plan.kind !== "complete") return rejected(plan);
    const initializer = initializers.has(row);
    if (initializer) {
      if (plan.returnType.kind !== "PredefinedType" || plan.returnType.name !== "void" || plan.parameters.length !== 0)
        return declined("scalar module completion", row.body.mir.blocks[0]?.origin);
      const [statement] = plan.block.statements;
      if (plan.block.statements.length === 1 && statement?.kind === "ReturnStatement" && statement.expression === undefined) continue;
      initializers.set(row, true);
    }
    members.push(method(row, plan, row.exposed ? "public" : entryMode.kind === "generated-executable" && initializer ? "internal" : "private"));
  }
  const startup: CsharpStatement[] = [];
  for (const [entry, needed] of initializers) if (needed) startup.push({ kind: "ExpressionStatement", expression: {
    kind: "InvocationExpression", callee: member(entry.name), arguments: [],
  } });
  if (startup.length !== 0) {
    if (entryMode.kind === "generated-library") members.push(moduleInitializerMethod(available("initializeModule", used), startup));
    else if (entryMode.kind === "user-owned")
      members.push({ kind: "StaticConstructorDeclaration", name: moduleClass, body: { kind: "Block", statements: startup } });
  }
  for (const forwarder of native.forwarders()) members.push(forwarder);
  const holder: CsharpClassDeclaration = {
    kind: "ClassDeclaration", name: moduleClass, modifiers: ["public", "static"], members,
  };
  const declarations: CsharpClassDeclaration[] = [holder];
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
    const method = tryCsharpIdentifier(driver.runMethodName);
    if (owner === undefined || method === undefined) return declined("the provider binary execution driver's entrypoint");
    startup.push(binaryExecutionDriverStatement({ runMethodName: method, runWithEntrypointMethodName: driver.runWithEntrypointMethodName }, owner));
  }
  const startupType = entryMode.kind === "generated-executable" ? "TsonicEntrypoint" : null;
  if (startupType !== null) declarations.push({ kind: "ClassDeclaration", name: startupType, modifiers: ["internal", "static"], members: [{
    kind: "MethodDeclaration", name: "Main", modifiers: ["private", "static"], returnType: { kind: "PredefinedType", name: "void" },
    parameters: [], body: { kind: "Block", statements: startup },
  }] });
  return { kind: "complete", startupType, syntax: { kind: "CompilationUnit", usings: [],
    members: namespace === null ? declarations : [{ kind: "NamespaceDeclaration", name: namespace, members: declarations }] } };
}

function method(candidate: Candidate, plan: LocalPlan, access: "public" | "internal" | "private"): CsharpTypeMember {
  const modifiers: CsharpModifier[] = [access, "static"];
  if (plan.unsafe) modifiers.push("unsafe");
  if (plan.async !== "none") modifiers.push("async");
  return { kind: "MethodDeclaration", name: candidate.name,
    modifiers,
    ...(plan.async === "without-await" ? { asyncWithoutAwait: true } : {}),
    returnType: plan.returnType, parameters: plan.parameters, body: plan.block };
}
