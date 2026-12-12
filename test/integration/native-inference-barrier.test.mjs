import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

const choose = "function choose<C extends string>(value:C, fallback:NoInfer<C>):C { return value; }";

test("a checked inference barrier erases to its original native carrier", async () => {
  const result = await compileReflectedSource(`
    import type {int as int32} from "@tsonic/csharp/types.js";
    function choose<C>(value:C, fallback:NoInfer<C>):C { void fallback; return value; }
    export function chooseLiteral():string { return choose("red","red"); }
    export function integer(value:NoInfer<int32>):int32 { return value; }
    export function slot(value:NoInfer<[string,boolean]>):boolean { return value[1]; }
  `, ["chooseLiteral", "integer", "slot"], (program, options, session) => session.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.doesNotMatch(artifact.text, /\bNoInfer\b/u);
  assert.match(artifact.text, /public static int integer\(int value\)/u);
  assert.match(artifact.text, /public static bool slot\(\(string, bool\) value\)/u);
  assert.equal(runNative(artifact, `System.Console.Write($"{Module.chooseLiteral()}:{Module.integer(int.MinValue)}:{Module.slot(("",true))}");`),
    "red:-2147483648:True");
});

test("the checker owns inference exclusion; an unrelated same-named alias keeps its meaning", async () => {
  const denied = await compileReflectedSource(choose + 'export function bad():string {return choose("red","blue");}', ["bad"],
    () => assert.fail("A rejected argument must not reach C#"));
  assert.equal(denied.kind, "refused");
  assert.deepEqual(denied.diagnostics.map(row => row.code.rendered), ["TS2345"]);
  assert.match(denied.diagnostics[0].message, /'"blue"'.*'"red"'/u);
  const shadow = await compileReflectedSource("type NoInfer<T>=boolean; export function keep(value:NoInfer<string>):boolean{return value;}",
    ["keep"], (program, options, session) => session.handoff(program, options));
  assert.equal(shadow.kind, "ok", shadow.diagnostics[0]?.message);
  assert.match(shadow.value.artifacts[0].text, /public static bool keep\(bool value\)/u);
});
