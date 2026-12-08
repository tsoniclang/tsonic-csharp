import type { HostProgram } from "@tsonic/host";
import type { CsharpCompilationUnit, CsharpExpression, CsharpStatement, CsharpTypeMember, CsharpTypeNode } from "../../target-ast/roslyn/index.js";
import { tryCsharpIdentifier } from "../../../target-model/names/identifiers.js";
import { planScalarBody, scalarType } from "./scalar-body.js";
import type { ScalarBodyPlan } from "./scalar-body.js";

type Body = Extract<HostProgram["modules"][number]["bodies"][number], { readonly kind: "selected" }>;
type Instance = Body["instance"];
type Origin = Body["mir"]["blocks"][number]["origin"];
type Definition = Body["tir"]["owner"];
type LocalPlan = Extract<ScalarBodyPlan, { readonly kind: "complete" }>;
type Rejected = Extract<ScalarBodyPlan, { readonly kind: "unsupported" }>;
type Candidate = { readonly name: string; readonly body: Body; readonly exposed: boolean };

export type ScalarProgramPlan =
  | { readonly kind: "complete"; readonly syntax: CsharpCompilationUnit }
  | (Omit<Rejected, "origin"> & { readonly origin: Origin | null });

const identifier = (name: string): CsharpExpression => ({ kind: "IdentifierName", name });
const declined = (operation: string, origin: Origin | null = null): ScalarProgramPlan => ({ kind: "unsupported", operation, origin });

function closed(instance: Instance): boolean {
  if (instance.bindings.kind !== "instantiated") return false;
  const { classBindings, methodBindings, capturedBindings, selfBindings } = instance.bindings.bindings;
  return classBindings.length === 0 && methodBindings.length === 0 && capturedBindings.length === 0 && selfBindings.length === 0;
}

function available(stem: string, used: Set<string>): string {
  let suffix = 0;
  let candidate = stem;
  while (used.has(candidate)) candidate = `${stem}_${++suffix}`;
  used.add(candidate);
  return candidate;
}

export function planScalarProgram(program: HostProgram): ScalarProgramPlan {
  const { index } = program;
  const selectedModules = new Set<HostProgram["modules"][number]["module"]>();
  const ready = new Map<Instance["body"], Body>();
  for (const module of program.modules) for (const body of module.bodies) {
    if (body.kind !== "selected") continue;
    if (!closed(body.instance) || ready.has(body.instance.body)) return declined("scalar selected instance", body.mir.blocks[0]?.origin);
    ready.set(body.instance.body, body);
    selectedModules.add(module.module);
  }

  const moduleClass = "Module";
  const ownedDefinitions = new Set<Definition>();
  for (const module of index.modules) if (selectedModules.has(module.module)) {
    for (const item of module.items) ownedDefinitions.add(item.definition);
  }
  const used = new Set([moduleClass]);
  const exposed = new Map<Instance["body"], string>();
  for (const entry of index.initialization.external) {
    if (!selectedModules.has(entry.module) || entry.definitions.length !== 1 || entry.storage.length !== 0)
      return declined("scalar external callable entry");
    const [definition] = entry.definitions;
    const candidates = index.initialization.entries.filter(execution =>
      closed(execution.instance) && ready.get(execution.instance.body)?.tir.owner === definition);
    const [execution] = candidates;
    const name = tryCsharpIdentifier(entry.name);
    if (candidates.length !== 1 || execution === undefined || name === undefined || used.has(name) ||
      ready.get(execution.instance.body)?.mir.entries[0]?.provided !== execution.provided ||
      exposed.has(execution.instance.body)) return declined("unambiguous scalar entry");
    used.add(name);
    exposed.set(execution.instance.body, name);
  }

  const candidates = new Map<Instance["body"], Candidate>();
  for (const body of ready.values()) {
    const exterior = exposed.get(body.instance.body);
    candidates.set(body.instance.body, { name: exterior ?? available("body", used), body, exposed: exterior !== undefined });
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
      const type = scalarType(index.types, place.storage);
      if (type === null || type.kind === "PredefinedType" && type.name === "void") return declined("scalar static storage", place.origin);
      definitions.set(declaration, { name: available("field", used), storage: place.storage, type });
    }
  }

  function bodyOf(body: Body): ScalarBodyPlan {
    const signature = index.types.signatures[body.tir.signature];
    if (signature === undefined) throw new Error("A selected body must carry its signature.");
    return planScalarBody(body.mir, signature, index.types, {
      staticField(definition) {
        const field = definitions.get(definition);
        return field === undefined ? null : identifier(field.name);
      },
      callee(call) {
        const actual = call.callee;
        const instance = actual.kind === "direct" ? actual.resolution.activation
          : actual.kind === "body" && actual.captures.length === 0 ? actual.instance : null;
      if (instance === null || !closed(instance)) return null;
        const target = candidates.get(instance.body);
        if (target === undefined || target.body.mir.entries.length !== 1 ||
          target.body.mir.entries[0]?.provided !== call.arguments.length) return null;
        return identifier(target.name);
      },
    });
  }

  const initializers = new Set<Instance["body"]>();
  const startup: CsharpStatement[] = [];
  for (const execution of index.initialization.modules) {
    const identity = execution.instance.body;
    const entry = candidates.get(identity);
    if (entry === undefined || entry.exposed || !closed(execution.instance) || execution.provided !== 0 || initializers.has(identity))
      return declined("selected scalar module initializer", entry?.body.mir.blocks[0]?.origin);
    initializers.add(identity);
    startup.push({ kind: "ExpressionStatement", expression: {
      kind: "InvocationExpression", callee: identifier(entry.name), arguments: [],
    } });
  }
  if (startup.length === 0) return declined("selected scalar module initialization");
  const members: CsharpTypeMember[] = [];
  for (const field of definitions.values()) members.push({
    kind: "FieldDeclaration", name: field.name, modifiers: field.type.kind === "PointerType" ? ["private", "static", "unsafe"] : ["private", "static"],
    type: field.type,
  });
  members.push({ kind: "StaticConstructorDeclaration", name: moduleClass, body: { kind: "Block", statements: startup } });
  for (const [identity, row] of candidates) {
    const plan = bodyOf(row.body);
    if (plan.kind !== "complete") return plan;
    if (initializers.has(identity) && (plan.returnType.kind !== "PredefinedType" || plan.returnType.name !== "void" || plan.parameters.length !== 0))
      return declined("scalar module completion", row.body.mir.blocks[0]?.origin);
    members.push(method(row, plan));
  }
  return { kind: "complete", syntax: { kind: "CompilationUnit", usings: [], members: [{
    kind: "ClassDeclaration", name: moduleClass, modifiers: ["public", "static"], members,
  }] } };
}

function method(candidate: Candidate, plan: LocalPlan): CsharpTypeMember {
  const access = candidate.exposed ? "public" : "private";
  return { kind: "MethodDeclaration", name: candidate.name,
    modifiers: plan.unsafe ? [access, "static", "unsafe"] : [access, "static"],
    returnType: plan.returnType, parameters: plan.parameters, body: plan.block };
}
