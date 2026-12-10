import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

test("detached callable parameters retain native storage and omissions pass one native absence", async () => {
  const result = await compileReflectedSource(`
    import type { int as int32 } from "@tsonic/csharp/types.js";
    interface Receiver { value:int32 }
    type Bound = (this:Receiver, value:int32, label?:string)=>string;
    type Detached = OmitThisParameter<Bound>;
    type DetachedOf<T> = T extends (this:infer R, ...args:infer A)=>infer V ? (...args:A)=>V : never;
    export function supplied(callable:Detached, value:int32, label:string):string {return callable(value,label);}
    export function omitted(callable:DetachedOf<Bound>, value:int32):string {return callable(value);}
    export function ordinary(callable:(value:int32,label?:string)=>string, value:int32):string {return callable(value);}
    type OptionalInt = OmitThisParameter<(this:Receiver, value?:int32)=>string>;
    export function omittedInt(callable:OptionalInt):string {return callable();}
    export function presentDouble(callable:(value?:number)=>number, value:number):number {return callable(value);}
  `, ["supplied", "omitted", "ordinary", "omittedInt", "presentDouble"], (program, options, session) => session.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.text.includes("public static string supplied("));
  assert.ok(artifact);
  assert.equal(runNative(artifact, `int calls=0;
    string label=new string('x',3);
    string Observe(int value,string? observed){calls++;return $"{value}:{(observed is null ? "absent" : object.ReferenceEquals(label,observed))}";}
    string Report(int? value)=>value?.ToString() ?? "absent";
    double Number(double? value)=>value ?? -1;
    System.Console.Write($"{Module.supplied(Observe,int.MinValue,label)}|{Module.omitted(Observe,int.MaxValue)}|{Module.ordinary(Observe,0)}|{calls}|{Module.omittedInt(Report)}|{Module.presentDouble(Number,1.25)}");`, {nullable:true}),
    "-2147483648:True|2147483647:absent|0:absent|3|absent|1.25");
});
