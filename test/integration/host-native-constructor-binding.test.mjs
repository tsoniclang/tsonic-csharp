import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

const imports = 'import type { int } from "@tsonic/csharp/types.js";';
const emit = (program, options, target) => target.handoff(program, options);

test("the selected generic constructor preserves its written native binding without retyping an unrelated formal", async () => {
  const source = `${imports}
    export class Holder<Value> {
      value: Value;
      measure: number;
      constructor(value: Value, measure: number) { this.value = value; this.measure = measure; }
    }
    export function exact(value: int, measure: number): Holder<int> { return new Holder<int>(value, measure); }
    export function ordinary(value: number, measure: number): Holder<number> { return new Holder<number>(value, measure); }
  `;
  const result = await compileReflectedSource(source, ["exact", "ordinary"], emit);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /Holder<int>\s+exact\(int value, double measure\)/u);
  assert.match(artifact.text, /Holder<double>\s+ordinary\(double value, double measure\)/u);
  assert.equal(runNative(artifact, `
    var exact = Module.exact(int.MaxValue, 0.25);
    var ordinary = Module.ordinary(2.5, 0.75);
    int value = exact.value;
    System.Console.Write($"{value}:{exact.measure}:{ordinary.value}:{ordinary.measure}");
  `), "2147483647:0.25:2.5:0.75");
});

test("a reflected generic construction keeps its exact type argument on both source profiles", async () => {
  for (const library of ["native", "es5"]) {
    const source = `${imports}
      import { Dictionary } from "@tsonic/dotnet/System.Collections.Generic.js";
      export function native(): int { return new Dictionary<int, boolean>().Count; }
      export function ordinary(): int { return new Dictionary<string, boolean>().Count; }
    `;
    const result = await compileReflectedSource(source, ["native", "ordinary"], emit, [], { library });
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
    assert.match(artifact.text, /new global::System\.Collections\.Generic\.Dictionary<int, bool>\(\)/u);
    assert.match(artifact.text, /new global::System\.Collections\.Generic\.Dictionary<string, bool>\(\)/u);
    assert.equal(runNative(artifact, 'System.Console.Write($"{Module.native()}:{Module.ordinary()}");'), "0:0");
  }
});
