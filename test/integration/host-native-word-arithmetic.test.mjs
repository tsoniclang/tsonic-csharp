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

const words = 'import type { nint, nuint, uint } from "@tsonic/csharp/types.js";';
const optionsFor = platform => ({ kind: "record", fields: platform === null ? []
  : [["properties", { kind: "record", fields: [["PlatformTarget", platform]] }]] });
const emit = (program, options, target) => target.handoff(program, options);

test("a written native-word destination selects exact lexical operands, not a cast of the result", async () => {
  const source = `${words}
    export function exact(): nuint { const value: nuint = 9007199254740993 + 2; return value; }
    export function scaled(): nuint { return (64 * 1024) * 1024; }
    export function signed(): nint { return (-4 + 1) * 2; }
    export function keep(value: uint): nuint { return value + 2; }
  `;
  const result = await compileReflectedSource(source, ["exact", "scaled", "signed", "keep"], (program, options, target) => {
    const decisions = program.modules.flatMap(module => module.bodies.flatMap(body => body.kind === "selected"
      ? body.mir.blocks.flatMap(block => block.statements.flatMap(row => row.kind === "assign" && row.value.kind === "binary"
        ? [row.value.operation.decision.operation.carrier] : [])) : []));
    assert.deepEqual(decisions.sort(), ["native-int", "native-int", "native-uint", "native-uint", "native-uint", "uint32"]);
    return emit(program, options, target);
  }, [], { options: optionsFor("x64"), library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact.text.includes("9007199254740993"));
  assert.doesNotMatch(artifact.text, /\(double\)|throw/u);
  assert.equal(runNative(artifact, `
    System.Console.Write($"{Module.exact()}:{Module.scaled()}:{Module.signed()}:{Module.keep(uint.MaxValue)}");
  `, { platform: "x64" }), "9007199254740995:67108864:-6:1");
});

test("native-word literal fit respects the portable domain and never retypes an evaluated operand", async () => {
  const portable = await compileReflectedSource(`${words}
    export function scaled(): nuint { return (64 * 1024) * 1024; }
  `, ["scaled"], emit);
  assert.equal(portable.kind, "ok", portable.diagnostics[0]?.message);
  const artifact = portable.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, "System.Console.Write(Module.scaled());"), "67108864");

  for (const [platform, expression, parameters, diagnostic] of [
    [null, "9007199254740993 + 2", "", "TSONIC_NATIVE_STORAGE_LITERAL_INEXACT"],
    ["x86", "9007199254740993 + 2", "", "TSONIC_NATIVE_STORAGE_LITERAL_INEXACT"],
    ["x64", "-1 + 2", "", "TSONIC_NATIVE_STORAGE_LITERAL_INEXACT"],
    ["x64", "next() + 2", "next: () => nint", "TSONIC_INCOMPATIBLE_NATIVE_FLOW"],
  ]) {
    const result = await compileReflectedSource(`${words}
      export function refused(${parameters}): nuint { return ${expression}; }
    `, ["refused"], () => assert.fail("Invalid native word flow reached handoff."), [], { options: optionsFor(platform) });
    assert.equal(result.kind, "refused");
    assert.deepEqual(result.diagnostics.map(row => row.code.rendered), [diagnostic]);
  }
});
