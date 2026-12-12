import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

for (const useCalls of [false, true]) {
  test(`cyclic type imports retain ${useCalls ? "called" : "literal"} defaults in the emitted program`, async () => {
    const sources = {
      "first.ts": `import { second } from "./second.js"; import type { Second } from "./second.js";
        export interface First { next?: Second; } export function first(value: number = ${useCalls ? "second()" : "0"}): number { return second() + value; }`,
      "second.ts": `import type { First } from "./first.js"; export interface Second { next?: First; }
        function defaultValue(): number { return 0; } export function second(value: number = ${useCalls ? "defaultValue()" : "0"}): number { return 3 + value; }`,
    };
    const source = `import { first } from "./first.js"; export function run(): boolean { return first() === ${useCalls ? 6 : 3}; }`;
    const compiled = await compileReflectedSource(source, ["run"], (program, options, target) =>
      target.handoff(program, options), [], { sources });
    assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
    const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
    assert.ok(artifact);
    assert.equal(runNative(artifact, "System.Console.Write(Module.run());"), "True");
  });
}
