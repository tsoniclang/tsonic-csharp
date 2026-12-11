import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

for (const library of ["native", "es5"]) test(`native-word arithmetic wraps on its actual signed and unsigned carriers on ${library}`, async () => {
  const source = `
    import type { nint, nuint } from "@tsonic/csharp/types.js";
    export function addS(left: nint, right: nint): nint { return left + right; }
    export function subtractS(left: nint, right: nint): nint { return left - right; }
    export function multiplyS(left: nint, right: nint): nint { return left * right; }
    export function addU(left: nuint, right: nuint): nuint { return left + right; }
    export function subtractU(left: nuint, right: nuint): nuint { return left - right; }
    export function multiplyU(left: nuint, right: nuint): nuint { return left * right; }
    export function addLiteral(value: nuint): nuint { return value + 2; }
  `;
  const compiled = await compileReflectedSource(source, ["addS", "subtractS", "multiplyS", "addU", "subtractU", "multiplyU", "addLiteral"],
    (program, options, target) => {
      const operations = program.modules.flatMap(module => module.bodies.flatMap(body => body.kind !== "selected" ? []
        : body.mir.blocks.flatMap(block => block.statements.flatMap(row => row.kind === "assign" && row.value.kind === "binary"
          ? [row.value.operation.decision] : []))));
      assert.deepEqual(operations.map(row => `${row.operation.carrier}/${row.operation.operator}`).sort(), [
        "native-int/*", "native-int/+", "native-int/-", "native-uint/*", "native-uint/+", "native-uint/+", "native-uint/-",
      ]);
      for (const row of operations) {
        assert.equal(row.execution.kind, "pure");
        assert.equal(program.index.types.terms[row.result].primitive, row.operation.carrier);
      }
      return target.handoff(program, options);
    }, [], { library });
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  for (const operator of ["+", "-", "*"]) assert.ok(artifact.text.includes(`unchecked(left ${operator} right)`));
  assert.doesNotMatch(artifact.text, /\(long\)|\(ulong\)|\(double\)|throw/u);
  assert.equal(runNative(artifact, `
    var signed = Module.addS(nint.MaxValue, 1) == nint.MinValue
      && Module.subtractS(nint.MinValue, 1) == nint.MaxValue
      && Module.multiplyS(nint.MinValue, 2) == 0;
    var unsigned = Module.addU(nuint.MaxValue, 1) == 0
      && Module.subtractU(0, 1) == nuint.MaxValue
      && Module.multiplyU(nuint.MaxValue, 2) == nuint.MaxValue - 1
      && Module.addLiteral(nuint.MaxValue) == 1;
    System.Console.Write($"{signed}:{unsigned}");
  `), "True:True");
});
