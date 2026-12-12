import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

test("applied tuple aliases keep the declared slots and the carriers of the actual arguments", async () => {
  const result = await compileReflectedSource(`
    import type { int as int32 } from "@tsonic/csharp/types.js";
    import type { Parameters as LocalParameters, Flip, DefaultSlot } from "./aliases.js";
    export function keep(value: LocalParameters<(n:int32)=>int32>): [string] { return value; }
    export function first(value: Flip<int32,number>): number { return value[0]; }
    export function second(value: Flip<int32,number>): int32 { return value[1]; }
    export function native(value: Flip<number,int32>): int32 { return value[0]; }
    export function defaultSlot(value: DefaultSlot<int32>): int32 { return value[0]; }
    export function literal(): string { return keep(["tuple"])[0]; }
  `, ["keep", "first", "second", "native", "defaultSlot", "literal"], (program, options, session) => session.handoff(program, options), [],
  { sources: { "aliases.ts": "export type Parameters<T> = [string]; export type Flip<A,B> = [B,A]; export type DefaultSlot<A,B=A> = [value:B];" } });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.text.includes("public static double first("));
  assert.ok(artifact);
  assert.match(artifact.text, /public static double first\(\(double, int\) value\)/u);
  assert.match(artifact.text, /public static int native\(\(int, double\) value\)/u);
  assert.equal(runNative(artifact, `var text=new string('x',2);
    System.Console.Write($"{object.ReferenceEquals(text,Module.keep(System.ValueTuple.Create(text)).Item1)}:{Module.literal()}:{Module.first((1.5,int.MinValue))}:{Module.second((1.5,int.MinValue))}:{Module.native((int.MaxValue,2.5))}:{Module.defaultSlot(System.ValueTuple.Create(42))}");`),
    "True:tuple:1.5:-2147483648:2147483647:42");
});
