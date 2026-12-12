import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

const source = `
import type { long, ulong } from "@tsonic/csharp/types.js";
class Box { value = 2; }
export function created(): string { return typeof new Box(); }
export function text(value: string | undefined): string { return typeof value!; }
export function singleton(value: "one"): string { return typeof value; }
export function empty(): string { return typeof ""; }
export function absent(): string { return typeof undefined; }
export function bool(value: boolean | undefined): string { return typeof value; }
export function integer(): string { const saved = 1; return typeof saved; }
export function wide(): string { const saved: long = 1n; return typeof saved; }
export function signed(value: long | undefined): string { return typeof value; }
export function unsigned(value: () => ulong): string { return typeof value(); }
export function callback(value: () => string): string { return typeof value; }
export function observed(value: () => string | undefined): string { return typeof value(); }
export function compared(value: () => number): boolean { return typeof value() === "number"; }
export function discarded(value: () => number): void { typeof value(); }
export function action(value: () => void): string { return typeof value(); }
export function guarded(value: number | undefined): number {
  if (typeof value === "number") return value;
  return 1;
}
export function reversed(value: number | undefined): number {
  if ("number" !== typeof value) return 1;
  return value;
}
`;

const roots = ["created", "text", "singleton", "empty", "absent", "bool", "integer", "wide", "signed",
  "unsigned", "callback", "observed", "compared", "discarded", "action", "guarded", "reversed"];

for (const library of ["native", "es5"]) {
  test(`typeof preserves source categories, normal completion and one effect (${library})`, async () => {
    const result = await compileReflectedSource(source, roots, (program, options, target) => target.handoff(program, options),
      [], { library });
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const module = result.value.artifacts.find(artifact => artifact.path === "Module.cs");
    assert.ok(module);
    assert.doesNotMatch(module.text, /System\.Reflection|GetType\(|\bdynamic\b|\(object\)/u);
    const actual = runNative(module, `
      int calls = 0;
      System.Console.WriteLine($"{Module.created()}:{Module.text(null)}:{Module.text("")}:{Module.singleton(null!)}:{Module.empty()}:{Module.absent()}");
      System.Console.WriteLine($"{Module.@bool(false)}:{Module.@bool(null)}:{Module.integer()}:{Module.wide()}:{Module.signed(0L)}:{Module.signed(null)}");
      System.Console.WriteLine($"{Module.unsigned(() => { calls++; return ulong.MaxValue; })}:{Module.callback(() => throw new System.Exception())}");
      System.Console.WriteLine($"{Module.observed(() => { calls++; return null; })}:{Module.observed(() => { calls++; return ""; })}");
      System.Console.WriteLine(Module.compared(() => ++calls));
      Module.discarded(() => ++calls);
      System.Console.WriteLine(Module.action(() => { calls++; }));
      System.Console.WriteLine($"{Module.guarded(0)}:{Module.guarded(null)}:{Module.reversed(-2)}:{Module.reversed(null)}");
      var failure = new System.InvalidOperationException();
      try { Module.observed(() => { calls++; throw failure; }); }
      catch (System.InvalidOperationException error) when (error == failure) { System.Console.Write($"caught:{calls}"); }
    `, { nullable: true });
    assert.equal(actual, ["object:object:string:object:string:object", "boolean:object:number:bigint:bigint:object",
      "bigint:function", "object:string", "True", "object", "0:1:-2:1", "caught:7"].join("\n"));
  });
}

test("typeof retains the original failed name even with a mixed argument", async () => {
  const authored = "export function read(value: string | number): string { return typeof missing; }";
  const result = await compileReflectedSource(authored, ["read"], () => assert.fail("A refused input reached emission."));
  assert.equal(result.kind, "refused");
  assert.deepEqual(result.diagnostics.map(row => [row.code.rendered, row.site.origin.start, row.site.origin.length]),
    [["TS2304", authored.indexOf("missing"), "missing".length]]);
});

test("a category guard cannot prove presence for a changed cell, another cell or a test that allows absence", async () => {
  for (const statement of [
    'if (typeof value === "number") { value = undefined; return value!; }',
    'if (typeof value === "number") return peer!;',
    'if (typeof value !== "undefined") return value;',
  ]) {
    const authored = `export function read(value: number | undefined, peer: number | undefined): number { ${statement} return 1; }`;
    const result = await compileReflectedSource(authored, ["read"], () => assert.fail("A possibly absent value reached a required native result."));
    assert.equal(result.kind, "refused");
    assert.deepEqual(result.diagnostics.map(row => row.code.rendered), ["TSONIC_INCOMPATIBLE_NATIVE_FLOW"]);
  }
});

test("mixed native arguments and returns share the same cases with or without absence", async () => {
  const authored = `
    type Choice = number | string;
    function accept(value: Choice): boolean { return typeof value === "number"; }
    function maybe(value: Choice | undefined): boolean { return typeof value === "number"; }
    export function run(): boolean { return accept(2) && maybe(2) && !maybe(undefined); }
    export function read(value: Choice): string { return typeof value; }
    export function select(flag: boolean): Choice { return flag ? 1.25 : "one"; }
  `;
  const result = await compileReflectedSource(authored, ["run", "read", "select"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const module = result.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.ok(module);
  assert.match(module.text, /public union Choice\(string, double\);/u);
  assert.equal(module.text.match(/\bunion /gu)?.length, 1);
  assert.doesNotMatch(module.text, /Choice\?|\bdynamic\b|\bobject\b\s+\w+\(|\(object\)/u);
  const actual = runNative(module, `
    System.Console.WriteLine(Module.run());
    System.Console.WriteLine(Module.read(Module.select(true)));
    System.Console.WriteLine(Module.read(Module.select(false)));
    System.Console.Write(Module.select(true).Value is double value && value == 1.25);
  `, { nullable: true });
  assert.equal(actual, "True\nnumber\nstring\nTrue");
});
