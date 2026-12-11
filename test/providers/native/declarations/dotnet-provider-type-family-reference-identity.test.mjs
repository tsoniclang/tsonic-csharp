import assert from "node:assert/strict";
import test from "node:test";

import {
  createDotnetReflectionTypeDataProvider,
} from "../../../helpers/dotnet-reflection-provider.mjs";
import { checkNativeSource, compileReflectedSource, runNative } from "../../../helpers/native-source-package.mjs";
import { getCompleteDotnetModule } from "../../../fixtures/dotnet-provider/dotnet-provider.helpers.mjs";

test(".NET provider source refs use public type-family exports for every concrete arity", () => {
  const provider = createDotnetReflectionTypeDataProvider({ disablePersistentCache: true });
  const modules = [
    requireModule(getCompleteDotnetModule(provider, "@tsonic/dotnet/System.js", { requestedExports: ["Int32"] })),
    requireModule(getCompleteDotnetModule(provider, "@tsonic/dotnet/System.Threading.Tasks.js", { requestedExports: ["TaskFactory"] })),
  ];

  const observedPublicFamilies = new Set();
  for (const module of modules) {
    const concreteVariantNames = new Map(module.exports
      .filter((declaration) =>
        declaration.kind === "type" &&
        declaration.sourceTypeFamily !== undefined &&
        declaration.sourceName !== declaration.sourceTypeFamily.exportName)
      .map((declaration) => [declaration.sourceName, declaration.sourceTypeFamily.exportName]));
    const providerRefs = collectProviderRefs(module);
    const illegalConcreteRefs = providerRefs
      .filter((reference) => reference.moduleSpecifier === module.moduleSpecifier && concreteVariantNames.has(reference.exportName))
      .map((reference) => ({
        exportName: reference.exportName,
        expectedPublicExport: concreteVariantNames.get(reference.exportName),
      }));
    assert.deepEqual(illegalConcreteRefs, []);
    for (const reference of providerRefs) {
      if (reference.moduleSpecifier !== module.moduleSpecifier) continue;
      if ([...concreteVariantNames.values()].includes(reference.exportName)) {
        observedPublicFamilies.add(reference.exportName);
      }
    }
  }

  assert.equal(observedPublicFamilies.has("IComparable"), true);
  assert.equal(observedPublicFamilies.has("Task"), true);
  const taskModule = modules[1];
  const taskVariants = taskModule.exports.filter((declaration) =>
    declaration.kind === "type" && declaration.sourceTypeFamily?.exportName === "Task");
  assert.deepEqual(taskVariants.map((declaration) => declaration.sourceTypeFamily.typeArgumentCount).sort(), [0, 1]);
  assert.equal(new Set(taskVariants.map((declaration) => declaration.targetId)).size, 2);
});

test("the selected native session keeps plain and generic provider-family variants separate", async () => {
  const source = `
      import type { Span } from "@tsonic/dotnet/System.js";
      import type { Task } from "@tsonic/dotnet/System.Threading.Tasks.js";
      import type { int } from "@tsonic/csharp/types.js";
      export function select(
        plain: Task,
        generic: Task<string>,
      ): Task<string> {
        return generic;
      }
      export function preserveAuthoredTypeArgument(
        value: Span<int>,
      ): Span<int> {
        return value;
      }
`;
  const compiled = await compileReflectedSource(source, ["select", "preserveAuthoredTypeArgument"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  const output = runNative(artifact, `
    var actual = System.Threading.Tasks.Task.FromResult("selected");
    var result = Module.select(System.Threading.Tasks.Task.CompletedTask, actual);
    System.Span<int> source = stackalloc int[] { 40 };
    var view = Module.preserveAuthoredTypeArgument(source);
    view[0] = 42;
    System.Console.Write($"{object.ReferenceEquals(result, actual)}:{result.Result}:{source[0]}");
  `);
  assert.equal(output, "True:selected:42");
});

test("plain provider-family variants do not expose generic-only members", async () => {
  const source = `
      import type { Task } from "@tsonic/dotnet/System.Threading.Tasks.js";
      export function read(plain: Task): unknown {
        return plain.Result;
      }
`;
  const checked = await checkNativeSource(source);
  assert.deepEqual(checked.diagnostics.map(row => row.code), [2339]);
  assert.deepEqual(checked.extensionDiagnostics, []);
  const denied = await compileReflectedSource(source, ["read"],
    () => assert.fail("An unavailable member on the plain family variant must not reach native handoff."));
  assert.equal(denied.kind, "refused");
  assert.deepEqual(denied.diagnostics.map(row => [row.code.rendered, row.site.origin.start, row.site.origin.length]),
    [["TS2339", source.indexOf(".Result") + 1, "Result".length]]);
});

function requireModule(result) {
  assert.equal("exports" in result, true, JSON.stringify(result));
  return result;
}

function collectProviderRefs(value, refs = [], visited = new WeakSet()) {
  if (value === null || typeof value !== "object" || visited.has(value)) return refs;
  visited.add(value);
  if (value.kind === "provider-ref") refs.push(value);
  if (Array.isArray(value)) {
    for (const item of value) collectProviderRefs(item, refs, visited);
    return refs;
  }
  for (const nested of Object.values(value)) collectProviderRefs(nested, refs, visited);
  return refs;
}
