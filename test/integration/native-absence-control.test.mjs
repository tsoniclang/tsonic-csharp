import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

test("coalescing tests a native string returned through a required reference ABI", async () => {
  const source = `
    export function keep(value:string|undefined):string { return value!; }
    export function choose(value:string|undefined, fallback:()=>string):string { return keep(value) ?? fallback(); }
    export function withLiteral(value:string|undefined):string { return keep(value) ?? "missing"; }
    export function widened(value:"ok", fallback:()=>string):string { return value ?? fallback(); }
    export function singleton(value:"ok", fallback:()=>"ok"):"ok" { return value ?? fallback(); }
    export function distinct(value:"ok", fallback:()=>"other"):string { return value ?? fallback(); }
  `;
  const result = await compileReflectedSource(source, ["keep", "choose", "withLiteral", "widened", "singleton", "distinct"],
    (program, options, session) => session.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /public static string keep\(string\? value\)/u);
  assert.equal(runNative(artifact, `int calls=0;
    string fallback(){ ++calls; return "fallback"; }
    string text=new string('x',2);
    System.Console.Write($"[{Module.choose(null,fallback)}]:[{Module.choose("",fallback)}]:{calls}:");
    System.Console.Write($"{object.ReferenceEquals(text,Module.choose(text,fallback))}:{calls}:{Module.withLiteral(null)}");
    string ok(){ ++calls; return "ok"; }
    string other(){ ++calls; return "other"; }
    System.Console.Write($":{Module.widened(null!,fallback)}:{Module.singleton(null!,ok)}:{Module.distinct(null!,other)}:{calls}");
    System.Console.Write($":{Module.widened("ok",fallback)}:{Module.singleton("ok",ok)}:{Module.distinct("ok",other)}:{calls}");
  `, {nullable:true}), "[fallback]:[]:1:True:1:missing:fallback:ok:other:4:ok:ok:ok:4");
});
