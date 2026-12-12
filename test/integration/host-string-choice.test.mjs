import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

test("conditional text choices use a single native string reference on the taken path", async () => {
  const source = [
    'type Greeting = Capitalize<"hello" | "world">;',
    'export function greeting(flag:boolean):string { const text:Greeting = flag ? "Hello" : "World"; return text; }',
    'export function quoted(flag:boolean):string { const text:"Hello"|"World" = (flag = !flag) ? "Hello" : "World"; return `[${flag}:${text}]`; }',
  ].join("\n");
  const compile = input => compileReflectedSource(input, ["greeting", "quoted"], (program, options, target) => target.handoff(program, options));
  const emitted = await compile(source);
  assert.equal(emitted.kind, "ok", emitted.diagnostics[0]?.message);
  const artifact = emitted.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
string first = Module.greeting(true);
string second = Module.greeting(false);
System.Console.Write($"{object.ReferenceEquals(first, "Hello")}:{object.ReferenceEquals(second, "World")}:{Module.quoted(true)}:{Module.quoted(false)}");`),
    "True:True:[False:World]:[True:Hello]");
  const invalid = await compile(source.replace('flag ? "Hello" : "World"', 'flag ? "Hello" : "wrong"'));
  assert.equal(invalid.kind, "refused");
  assert.deepEqual(invalid.diagnostics.map(row => row.code.rendered), ["TS2322"]);
});
