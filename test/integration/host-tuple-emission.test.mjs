import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

test("tuple annotations and checked parameter tuples retain the same native by-value ABI", async () => {
  const source = `import type { int, long } from "@tsonic/csharp/types.js";
    type Formal = (wide: long, small: int) => void;
    type FromFormals = Parameters<Formal>;
    type Named = [wide: long, small: int];
    type Plain = [long, int];
    export function formals(input: FromFormals): FromFormals { return input; }
    export function named(input: Named): Named { return input; }
    export function plain(input: Plain): Plain { return input; }`;
  const result = await compileReflectedSource(source, ["formals", "named", "plain"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
System.Func<(long, int), (long, int)> fromFormals = Module.formals;
System.Func<(long, int), (long, int)> named = Module.named;
System.Func<(long, int), (long, int)> plain = Module.plain;
(long, int) original = (9007199254740993L, 42);
var copy = plain(named(fromFormals(original)));
copy.Item2++;
System.Console.Write($"{copy.Item1}:{copy.Item2}:{original.Item2}");`), "9007199254740993:43:42");
});

test("a native value tuple is assembled and its destructured elements keep their positions", async () => {
  const source = `import type { int, long } from "@tsonic/csharp/types.js";
    export function pair(wide:long, small:int):[long,int] { return [wide,small]; }
    export function first(input:[long,int]):long { const [wide,small]=input; return wide; }
    export function second(input:[long,int]):int { const [wide,small]=input; return small; }`;
  const result = await compileReflectedSource(source, ["pair", "first", "second"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
(long, int) pair = Module.pair(9007199254740993L, -17);
System.Console.Write($"{Module.first(pair)}:{Module.second(pair)}");`), "9007199254740993:-17");
});
