import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

const source = `
type Pair = string | number;
type Wide = Pair | boolean;
function widen(value: Pair): Wide { return value; }
function narrow(value: Wide): Pair {
  if (typeof value === "boolean") return 7;
  return value;
}
function optional(value: Wide | undefined): Pair | undefined {
  if (typeof value === "boolean") return undefined;
  return value;
}
function widenOptional(value: Pair | undefined): Wide | undefined { return value; }
function text(value: Pair): string {
  if (typeof value === "string") return value;
  return "number";
}
class Counter { calls = 0; }
function count(value: Pair, counter: Counter): Pair { counter.calls++; return value; }
function callable(value: string | number | (() => string)): string | (() => string) {
  if (typeof value === "number") return "number";
  return value;
}
function call(value: string | (() => string)): string {
  if (typeof value === "string") return value;
  return value();
}
export function run(): boolean {
  const counter = new Counter();
  const widened = widen(count("once", counter));
  const result = text(narrow(widened));
  const retained = text(narrow(widened));
  return result === "once" && retained === "once" && counter.calls === 1 &&
    text(narrow(widen(3))) === "number" && text(narrow(true)) === "number" &&
    optional(undefined) === undefined && optional(false) === undefined &&
    optional("kept") === "kept" && optional(9) === 9 &&
    widenOptional(undefined) === undefined && widenOptional("wide") === "wide" &&
    call(callable(() => "called")) === "called" && call(callable("text")) === "text" && call(callable(4)) === "number";
}
`;

for (const library of ["native", "es5"]) {
  test(`union arm correspondence preserves subsets and widening on ${library}`, { timeout: 300_000 }, async () => {
    const compiled = await compileReflectedSource(source, ["run"], (program, options, target) => target.handoff(program, options), [], { library });
    assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
    const module = compiled.value.artifacts.find(artifact => artifact.path === "Module.cs");
    assert.ok(module);
    assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "True");
  });
}

test("native union equality compares both selected operands without object value equality", { timeout: 300_000 }, async () => {
  const source = `
    import type { long as int64 } from "@tsonic/csharp/types.js";
    class Token { value = 3; }
    type Choice = Token | boolean | string;
    function equal(left: Choice, right: Choice): boolean { return left === right; }
    function unequal(left: Choice, right: Choice): boolean { return left !== right; }
    function accepted(value: Choice): boolean { return value !== false && false !== value; }
    function floating(left: Token | number, right: Token | number): boolean { return left === right; }
    function failed(value: Token | number): boolean { return value === -1 || -1 === value; }
    function wide(value: Token | int64, expected: int64): boolean { return value === expected && expected === value; }
    function arrays(left: string[] | boolean, right: string[] | boolean): boolean { return left === right; }
    function matches(left: string | number | undefined, right: string | number | undefined): boolean { return left === right; }
    export function run(nan: number): boolean {
      const token = new Token();
      const other = new Token();
      const exact: int64 = 9007199254740993n;
      const values = ["a"];
      return equal(token, token) && unequal(token, other) && equal("a", "a") && unequal("a", "b") &&
        equal(false, false) && unequal(false, true) && unequal(token, false) && unequal("a", token) &&
        accepted(token) && accepted("a") && !accepted(false) && failed(-1) && !failed(token) &&
        wide(exact, exact) && !wide(token, exact) && !wide(exact, 9007199254740992n) &&
        floating(0, -0) && !floating(nan, nan) && !floating(0, token) &&
        !matches(nan, nan) && matches(0, -0) && matches(undefined, undefined) && !matches(undefined, 0) &&
        arrays(values, values) && !arrays(values, ["a"]) && !arrays(values, true);
    }
  `;
  const compiled = await compileReflectedSource(source, ["run"], (program, options, target) => target.handoff(program, options), [], { library: "es5" });
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const module = compiled.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.ok(module);
  assert.match(module.text, /Object\.ReferenceEquals\(/u);
  assert.doesNotMatch(module.text, /EqualityComparer|\.Equals\(|\.Match\(/u);
  assert.equal(runNative(module, "System.Console.Write(Module.run(double.NaN));", { nullable: true }), "True");
});

test("indirectly forwarded array and callback alternatives retain the selected storage and effects", async () => {
  const source = `
    import type { ulong } from "@tsonic/csharp/types.js";
    type Items<T> = string | T[];
    type Others = boolean | (() => ulong);
    type Group = Items<ulong> | Others;
    type Flat = string | ulong[] | boolean | (() => ulong);
    function first(items: Items<ulong>): ulong {
      return typeof items === "string" ? 0n : items[0];
    }
    function group(value: Flat): Group { return value; }
    function read(value: Flat): ulong {
      if (typeof value === "boolean") return value ? 1n : 0n;
      if (typeof value === "string") return 2n;
      if (typeof value === "function") return value();
      return value[0];
    }
    function forward(value: Group): ulong { return read(value); }
    export function run(): boolean {
      const wide: ulong = 9007199254740993n;
      const items = [wide];
      const grouped = group(items);
      return first(items) === wide && first("") === 0n && forward(grouped) === wide &&
        forward(group(true)) === 1n && forward(group("text")) === 2n &&
        forward(group((): ulong => 18446744073709551615n)) === 18446744073709551615n;
    }
  `;
  const compile = sourceText => compileReflectedSource(sourceText, ["run"], (program, options, target) => target.handoff(program, options), [], { library: "es5" });
  const compiled = await compile(source);
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const module = compiled.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.ok(module);
  assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "True");
  const overflow = await compile(source.replace("? 0n", "? 18446744073709551616n"));
  assert.equal(overflow.kind, "refused");
  assert.equal(overflow.diagnostics[0]?.code.name, "TSONIC_NATIVE_STORAGE_LITERAL_INEXACT");
});
