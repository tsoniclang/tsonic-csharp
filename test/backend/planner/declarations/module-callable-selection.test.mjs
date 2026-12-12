import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../../helpers/native-source-package.mjs";

test("imported callable bindings and a factory result invoke the actual stored delegates", { timeout: 300_000 }, async () => {
  const source = `
import { direct, alias, retain, retained } from "./functions.js";
export function run(): boolean {
  return direct("one") === "one" && alias("two") === "two" &&
    retain() === retained && retain()("three") === "three";
}`;
  const result = await compileReflectedSource(source, ["run"], (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "run");
    const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const calls = body.mir.blocks.flatMap(block => block.terminator.kind === "call" ? [block.terminator.callee.kind] : []);
    assert.equal(calls.filter(kind => kind === "indirect").length, 3);
    assert.equal(calls.filter(kind => kind === "direct").length, 2);
    return target.handoff(program, options);
  }, [], { sources: {
    "functions.ts": `
export const direct = (value: string): string => value;
const renamed = (value: string): string => value;
export { renamed as alias };
export const retained = (value: string): string => value;
export function retain() { return retained; }`,
  } });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, "System.Console.Write(Module.run());"), "True");
});

test("the factory runs before the outer arguments and the selected delegate runs afterward", async () => {
  const source = `
let trace: string = "";
function mark(value: string): string { trace = trace + value; return value; }
const saved = (value: string): string => mark(value);
function retain(unused: string = mark("factory:")): (value: string) => string { return saved; }
export function order(): string {
  retain()((mark("argument:"), "delegate"));
  return trace;
}`;
  const result = await compileReflectedSource(source, ["order"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, "System.Console.Write(Module.order());"), "factory:argument:delegate");
});

test("passing a saved local delegate retains its selected code while the public callback stays open", async () => {
  const source = `
export function invoke(next: () => string): string { return next(); }
export function run(): string {
  const next = (): string => "ready";
  return invoke(next);
}`;
  const result = await compileReflectedSource(source, ["invoke", "run"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
int effects = 0;
System.Console.Write($"{Module.run()}:{Module.invoke(() => { ++effects; return "external"; })}:{effects}");`), "ready:external:1");
});
