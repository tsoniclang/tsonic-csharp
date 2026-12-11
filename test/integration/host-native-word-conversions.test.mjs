import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

const emit = (program, options, target) => target.handoff(program, options);

for (const library of ["native", "es5"]) {
  test(`C# native-word implicit conversions use their native numeric domains on ${library}`, async () => {
    const input = `
      import type { int as int32, nint as nativeInt, nuint as nativeUint, ushort as uint16, uint as uint32 } from "@tsonic/csharp/types.js";
      function signed(value: int32): nativeInt { return value; }
      function unsigned(value: uint32): nativeUint { return value; }
      function small(value: uint16): nativeInt { return value; }
      export function run(): boolean {
        return signed(-2147483648) === -2147483648 &&
          unsigned(4294967295) === 4294967295 && small(65535) === 65535;
      }`;
    const result = await compileReflectedSource(input, ["run"], emit, [], { library });
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
    assert.doesNotMatch(artifact.text, /Convert\.ToDouble|\(double\)/u);
    assert.equal(runNative(artifact, "System.Console.Write(Module.run());"), "True");
  });

  test(`an optional native word widens without lifting source operations into a guard on ${library}`, async () => {
    const imports = 'import type { ushort, uint, nuint } from "@tsonic/csharp/types.js";';
    const input = `${imports}
      export function widen(value: ushort | undefined): nuint | undefined { return value; }
      export function inject(value: ushort): nuint | undefined { return value; }
      function keep(value: nuint | undefined): nuint | undefined { return value; }
      export function read(next: () => ushort | undefined): nuint | undefined { return widen(next()); }
      export function readPresent(next: () => ushort): nuint | undefined { return keep(next()); }`;
    const result = await compileReflectedSource(input, ["read", "readPresent", "widen", "inject"], emit, [], { library });
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
    assert.match(artifact.text, /\(nuint\?\)value/u);
    assert.doesNotMatch(artifact.text, /HasValue|GetValueOrDefault|throw|\(double\)/u);
    assert.equal(runNative(artifact, `
      int calls = 0;
      nuint? present = Module.read(() => { calls++; return 65535; });
      nuint? absent = Module.read(() => { calls++; return null; });
      nuint? injected = Module.inject(0);
      nuint? passed = Module.readPresent(() => { calls++; return 65534; });
      System.Console.Write($"{present}:{absent is null}:{injected}:{passed}:{calls}");
    `), "65535:True:0:65534:3");

    const refused = await compileReflectedSource(`${imports}
      export function narrow(value: uint | undefined): ushort | undefined { return value; }`, ["narrow"],
    () => assert.fail("A lossy nullable conversion reached emission."), [], { library });
    assert.equal(refused.kind, "refused");
    assert.deepEqual(refused.diagnostics.map(row => row.code.rendered), ["TSONIC_INCOMPATIBLE_NATIVE_FLOW"]);
    assert.equal(Object.hasOwn(refused, "value"), false);
  });
}
