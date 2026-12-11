import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../../helpers/native-source-package.mjs";

test("implicit derived constructors forward exact selected generic and optional source parameters", async () => {
  const source = `
import type { int } from "@tsonic/csharp/types.js";
export class Base<T> {
  constructor(value: T, count?: int) { void value; void count; }
}
export class Derived extends Base<string> {}
export function run(): Derived { return new Derived("ready", 1); }`;
  const compiled = await compileReflectedSource(source, ["run", "Derived"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
Base<string> omitted = new Derived(value: "omitted");
Base<string> present = new Derived(value: "present", count: 7);
Base<string> suppliedAbsent = new Derived(value: "absent", count: null);
Base<string> selected = Module.run();
System.Console.Write($"{omitted.GetType() == typeof(Derived)}:{present.GetType() == typeof(Derived)}:{suppliedAbsent.GetType() == typeof(Derived)}:{selected.GetType() == typeof(Derived)}");`), "True:True:True:True");
});

test("an object literal cannot bypass an inherited required class constructor", async () => {
  const source = `
export class Base {
  value: string;
  constructor(value: string) { this.value = value; }
}
export class Derived extends Base {}
export const item: Derived = { value: "ready" };`;
  const compiled = await compileReflectedSource(source, ["item"], () => assert.fail("the object literal reached C# as a class"));
  assert.equal(compiled.kind, "refused");
  const literal = '{ value: "ready" }';
  assert.deepEqual(compiled.diagnostics.map(row => [row.code.rendered, row.site.kind, row.site.origin.start, row.site.origin.length]),
    [["TSONIC_INCOMPATIBLE_NATIVE_FLOW", "source", source.indexOf(literal), literal.length]]);
});

test("the same literal constructs and returns its own finite structural storage", async () => {
  const source = 'export function make() { return { value: "ready" }; }';
  const compiled = await compileReflectedSource(source, ["make"], (program, options, target) => target.handoff(program, options));
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, "System.Console.Write(Module.make().value);"), "ready");
});
