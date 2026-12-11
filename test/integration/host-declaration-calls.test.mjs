import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

async function compile(source, entries) {
  const result = await compileReflectedSource(source, entries, (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  return artifact;
}

test("a source-owned generic call consumes its applied native callable signature", async () => {
  const artifact = await compile(`
    import type { int } from "@tsonic/csharp/types.js";
    export function identity<T>(value: T): T { return value; }
    export function run(seed: int): int { return identity<int>(seed); }
  `, ["run"]);
  assert.equal(runNative(artifact, `
    System.Func<int,int> apply = Module.run;
    System.Console.Write($"{apply(int.MinValue)}:{apply(int.MaxValue)}");
  `), "-2147483648:2147483647");
});

test("written type arguments select a native callback for a literal actual without value inference", async () => {
  const source = `
    import type { int } from "@tsonic/csharp/types.js";
    function transform<T, U>(value: T, fn: (input: T) => U): U { return fn(value); }
    export function main(): string { return transform<int, string>(7, (value) => \`N=\${value}\`); }
  `;
  const result = await compileReflectedSource(source, ["main"], (program, options, target) => {
    for (const module of program.modules) for (const body of module.bodies) {
      if (body.kind === "template") continue;
      for (const block of body.mir.blocks) {
        const call = block.terminator;
        if (call.kind !== "call" || call.callee.kind !== "direct") continue;
        const mapping = call.callee.resolution.decision.parameters[0];
        if (mapping?.kind !== "converted-argument" || mapping.conversion.kind !== "literal-fit") continue;
        const argument = call.arguments[0];
        assert.equal(argument?.kind, "value");
        assert.equal(argument.operand.kind, "constant");
        const row = body.mir.constants[argument.operand.constant];
        assert.equal(row.type, mapping.conversion.to);
        assert.deepEqual(program.index.types.terms[row.type], { kind: "primitive", primitive: "int32" });
        assert.deepEqual(row.value, { kind: "literal", value: { kind: "number", token: "7",
          value: { numerator: 7n, denominator: 1n, negativeZero: false } } });
        return target.handoff(program, options);
      }
    }
    assert.fail("the actual native literal did not reach its completed call");
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.match(artifact.text, /global::System\.Func<int, string>/u);
  assert.equal(runNative(artifact, "System.Console.Write(Module.main());"), "N=7");

  const original = source.replace("`N=${value}`", '"N=" + value');
  const denied = await compileReflectedSource(original, ["main"], () => assert.fail("implicit numeric formatting reached C#"));
  assert.equal(denied.kind, "refused");
  assert.deepEqual(denied.diagnostics.map(row => row.code.rendered), ["TSONIC_NATIVE_STRING_OPERANDS"]);

  const tooWide = source.replace("(7,", "(2147483648,");
  const outside = await compileReflectedSource(tooWide, ["main"], () => assert.fail("an out-of-range literal reached C#"));
  assert.equal(outside.kind, "refused");
  assert.deepEqual(outside.diagnostics.map(row => row.code.rendered), ["TSONIC_NO_APPLICABLE_NATIVE_CANDIDATE"]);
});

test("an interface call uses the selected native slot and the actual supplied receiver", async () => {
  const artifact = await compile(`
    import type { int } from "@tsonic/csharp/types.js";
    export interface Reader { read(value: int): string; }
    export function call(reader: Reader, value: int): string { return reader.read(value); }
  `, ["call"]);
  assert.equal(runNative(artifact, `
    System.Func<Reader,int,string> apply = Module.call;
    var baseline = new Baseline(); var other = new Other();
    System.Console.Write($"{apply(baseline,17)}:{apply(other,17)}:{baseline.Received}");
    sealed class Baseline : Reader {
      public int Received;
      public string read(int value) { Received = value; return "first"; }
    }
    sealed class Other : Reader { public string read(int value) => "other"; }
  `), "first:other:17");
});
