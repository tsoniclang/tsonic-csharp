import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

const source = `
function keep<T>(values: readonly T[]): readonly T[] { return values; }
export function run(values: readonly number[]): readonly number[] { return keep(values); }`;

for (const library of ["native", "es5"]) test(`selected generic array element keeps the original array on ${library}`, async () => {
  const result = await compileReflectedSource(source, ["run"], (program, options, target) => target.handoff(program, options),
    [], { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(entry => entry.path === "Module.cs");
  assert.ok(artifact);
  assert.match(artifact.text, /double\[\]/u);
  assert.doesNotMatch(artifact.text, /new double\[|\.ToArray\(|\.Clone\(/u);
  assert.equal(runNative(artifact, `
    double[] first = { 1.25D };
    double[] other = { 1.25D };
    System.Console.Write(object.ReferenceEquals(first, Module.run(first)) + ":");
    System.Console.Write(object.ReferenceEquals(other, Module.run(other)) + ":");
    System.Console.Write(object.ReferenceEquals(first, Module.run(other)));
  `), "True:True:False");
});
