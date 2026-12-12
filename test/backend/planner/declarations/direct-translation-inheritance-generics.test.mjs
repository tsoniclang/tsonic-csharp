import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../../helpers/native-source-package.mjs";

const heritage = `
export interface Named<T> {}
export class Base<T> {}
export class Middle<T> extends Base<T> implements Named<T> {}
export class StringBox extends Middle<string> {}
export function consumeBase(value: Base<string>): void {}
export function consumeNamed(value: Named<string>): void {}
export function run(): void {
  const value = new StringBox();
  consumeBase(value);
  consumeNamed(value);
}`;

test("C# preserves generic transitive heritage and erases an assertion that does not change native storage", async () => {
  const source = `${heritage}
export function keep(value: Base<string>): Base<string> { return value as StringBox; }`;
  const compiled = await compileReflectedSource(source, ["run", "keep", "consumeBase", "consumeNamed"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var child = new StringBox();
Middle<string> middle = child;
Base<string> ancestor = middle;
Named<string> named = middle;
Module.consumeBase(ancestor);
Module.consumeNamed(named);
Module.run();
var baseOnly = new Base<string>();
System.Console.Write($"{object.ReferenceEquals(child, ancestor)}:{object.ReferenceEquals(Module.keep(baseOnly), baseOnly)}");`), "True:True");
});

test("an erased nominal assertion cannot supply an unchecked narrower native return", async () => {
  const source = `${heritage}
export function narrow(value: Base<string>): StringBox { return value as StringBox; }`;
  const compiled = await compileReflectedSource(source, ["narrow", "run"], () => assert.fail("incompatible flow reached C#"));
  assert.equal(compiled.kind, "refused");
  assert.deepEqual(compiled.diagnostics.map(row => [row.code.rendered, row.site.kind, row.site.origin.start, row.site.origin.length]),
    [["TSONIC_INCOMPATIBLE_NATIVE_FLOW", "source", source.indexOf("value as StringBox"), "value as StringBox".length]]);
});
