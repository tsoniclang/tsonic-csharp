import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../../helpers/native-source-package.mjs";

const emit = (program, options, target) => target.handoff(program, options);

function emittedModule(result) {
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  return artifact;
}

test("project heritage preserves a closed generic base across actual source modules", async () => {
  const result = await compileReflectedSource(`
    import { Base, Derived } from "./models.js";
    export function consume(value: Base<string>): void {}
    export function run(): void { consume(new Derived()); }
  `, ["consume", "run", { path: "src/models.ts", name: "Derived" }], emit, [], { sources: {
    "models.ts": `
      export class Base<T> {}
      export class Middle<T> extends Base<T> {}
      export class Derived extends Middle<string> {}
    `,
  } });
  assert.equal(runNative(emittedModule(result), `
var derived = new Derived();
Middle<string> middle = derived;
Base<string> ancestor = middle;
Module.consume(value: ancestor);
Module.run();
System.Console.Write(object.ReferenceEquals(derived, ancestor));`), "True");
});

test("an imported generic call closes independently of caller-first discovery", async () => {
  const result = await compileReflectedSource(`
    import type { int } from "@tsonic/csharp/types.js";
    import { identity } from "./z-library.js";
    export function run(value: int): int { return identity<int>(value); }
  `, ["run"], emit, [], { sources: {
    "z-library.ts": "export function identity<T>(value: T): T { return value; }",
  } });
  assert.equal(runNative(emittedModule(result), `
int answer = Module.run(value: int.MinValue);
System.Console.Write(answer);`), "-2147483648");
});
