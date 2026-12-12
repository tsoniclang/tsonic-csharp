import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

const values = `
  export function first(value: string | string[]): string {
    return typeof value === "string" ? value : value[0]!;
  }
  export function call(value: string | ((amount: number) => number) | undefined): number {
    if (value === undefined) return -1;
    return typeof value === "function" ? value(4) : value === "abc" ? 3 : 0;
  }
`;
const source = `
  import { first, call } from "./values.js";
  function create(): string | ((amount: number) => number) | undefined {
    return amount => amount * 3;
  }
  export function run(): boolean {
    return first("left") === "left" && first(["right"]) === "right"
      && call("abc") === 3 && call(amount => amount * 2) === 8 && call(undefined) === -1
      && call(function(amount) { return amount + 2; }) === 6 && call(create()) === 12;
  }
`;

for (const library of ["native", "es5"]) {
  test(`scalar, array and callable payloads use closed native unions on ${library}`, { timeout: 300_000 }, async () => {
    const compiled = await compileReflectedSource(source, ["run"], (program, options, target) => target.handoff(program, options),
      [], { library, sources: { "values.ts": values } });
    assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
    const module = compiled.value.artifacts.find(artifact => artifact.path === "Module.cs");
    assert.ok(module);
    assert.equal(module.text.match(/\bunion\s+/gu)?.length, 2);
    assert.match(module.text, /\.Value is null/u);
    assert.doesNotMatch(module.text, /DynamicInvoke|System\.Reflection|\bdynamic\b/u);
    assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "True");
  });
}
