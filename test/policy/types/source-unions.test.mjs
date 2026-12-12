import assert from "node:assert/strict";
import test from "node:test";
import * as provider from "../../../dist/public/provider.js";
import { resolveCsharpOptionalStorage } from "../../../dist/target-model/types/optional-storage.js";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

test("providers cannot supply a competing union factory or recombination policy", () => {
  assert.equal("csharpRuntimeUnionTargetType" in provider, false);
  assert.equal("combineCsharpTargetUnionMembers" in provider, false);
});

test("a provider union has one physical storage type even as an optional generic argument", () => {
  const actual = provider.csharpTargetNamedType("Provider.Input", undefined,
    provider.csharpQualifiedTypeRenderShape("Provider", "Input"), { specialType: "union" });
  const storage = resolveCsharpOptionalStorage({ kind: "optional", part: "storage", arguments: [actual] }, actual);
  const operations = resolveCsharpOptionalStorage({ kind: "optional", part: "operations", arguments: [actual] }, actual);
  assert.equal(storage, actual);
  assert.equal(operations.id, "Tsonic.CSharp.Runtime.UnionOptionalStorage`1");
  assert.deepEqual(operations.typeArguments, [actual]);
});

test("reordered aliases name the same emitted choice while a singleton stays scalar", async () => {
  const result = await compileReflectedSource(`
    type First = number | string;
    type Second = string | number;
    type Scalar = string | string;
    export function pass(value: First): Second { return value; }
    export function echo(value: Scalar): Scalar { return value; }
  `, ["pass", "echo"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const module = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(module.text, /public static global::(\w+) pass\(global::\1 value\)/u);
  assert.equal(module.text.match(/\bunion /gu)?.length, 1);
  assert.match(module.text, /public static string echo\(string value\)/u);
  assert.equal(runNative(module, `
    var text = new string('x', 3);
    System.Console.Write(object.ReferenceEquals(Module.pass(text).Value, Module.echo(text)));
  `, { nullable: true }), "True");
});
