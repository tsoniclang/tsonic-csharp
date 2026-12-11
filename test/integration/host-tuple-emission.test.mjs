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

test("an unused tuple formal needs no field origins and forwarding a copy keeps its contained reference", async () => {
  const source = `import type { int } from "@tsonic/csharp/types.js";
    type Pair = [id:int, items?:int[]];
    export function ignores(input:Pair):boolean { return true; }
    export function forwards(input:Pair):Pair { return input; }`;
  const result = await compileReflectedSource(source, ["ignores", "forwards"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
int[] items = { 7 };
(int, int[]?) original = (3, items);
var copy = Module.forwards(original);
copy.Item1 = 42;
copy.Item2![0] = 9;
System.Console.Write($"{Module.ignores((1, null))}:{Module.forwards((1, null)).Item2 is null}:{original.Item1}:{items[0]}");`,
  { nullable: true }), "True:True:3:9");
});

test("fixed tuple indices use the selected field, preserve writes on a copy, and retain optional storage", async () => {
  const source = `import type { int, long } from "@tsonic/csharp/types.js";
    type Pair = Parameters<(first:long, second:long)=>void>;
    export function exchange(pair:Pair):Pair { const first = pair[0]; pair[0] = pair[1]; pair[1] = first; return pair; }
    export function chosen(pair:[int, string?]):int { return pair[0]; }
    export function fallback(pair:[int?]):int { return pair[0] ?? (17 as int); }`;
  const result = await compileReflectedSource(source, ["exchange", "chosen", "fallback"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
(long, long) original = (9007199254740993L, -17);
var exchanged = Module.exchange(original);
System.Console.Write($"{exchanged.Item1}:{exchanged.Item2}:{original.Item1}:{Module.chosen((8, null))}:{Module.fallback(new System.ValueTuple<int?>(null))}:{Module.fallback(new System.ValueTuple<int?>(0))}");`,
  { nullable: true }), "-17:9007199254740993:9007199254740993:8:17:0");
});

test("native coalescing preserves empty text and a present false tuple slot with singleton fallbacks", async () => {
  const source = `export function label(value:string|undefined):string {return value ?? "none";}
    export function enabled(values:[boolean?]):boolean {return values[0] ?? true;}`;
  const result = await compileReflectedSource(source, ["label", "enabled"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
System.Console.Write($"{Module.label(null)}:[{Module.label("")}]:{Module.enabled(new System.ValueTuple<bool?>(null))}:{Module.enabled(new System.ValueTuple<bool?>(false))}");`,
  { nullable: true }), "none:[]:True:False");
});

test("checked parameter tuples materialize only their omitted trailing native slots", async () => {
  const source = `
    import type { int as int32 } from "@tsonic/csharp/types.js";
    type OptionalTuple = (value: int32, label?: string, enabled?: boolean) => string;
    type OptionalTupleParameters = Parameters<OptionalTuple>;
    function optionalTuple(values: OptionalTupleParameters): string {
      return \`\${values[0]}:\${values[1] ?? "none"}:\${values[2] ?? false}\`;
    }
    type SingleOptional = (value?: int32) => int32;
    type SingleOptionalParameters = Parameters<SingleOptional>;
    function singleOptional(values: SingleOptionalParameters): int32 {
      return values[0] ?? (0 as int32);
    }
    export function optionalTupleSummary(): string {
      return \`\${optionalTuple([1 as int32])}:\${singleOptional([])}\`;
    }
    export function presentTupleSummary(): string {
      return \`\${optionalTuple([7 as int32, "", false])}:\${singleOptional([8 as int32])}\`;
    }
  `;
  const entries = ["optionalTupleSummary", "presentTupleSummary"];
  const result = await compileReflectedSource(source, entries, (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.optionalTupleSummary()}|{Module.presentTupleSummary()}");',
    { nullable: true }), "1:none:False:0|7::False:8");

  const missing = source.replace("optionalTuple([1 as int32])", "optionalTuple([])");
  const refused = await compileReflectedSource(missing, entries, () => assert.fail("an omitted required tuple slot reached C#"));
  assert.equal(refused.kind, "refused");
  assert.deepEqual(refused.diagnostics.map(row => row.code.rendered), ["TS2345"]);
});

test("fixed string slots preserve the selected reference, optional presence and the value before replacement", async () => {
  const source = [
    'type Pair = [string,string]; function second(values:Pair):string {return values[1];}',
    'export function fromValues(first:string, last:string):string {return second([first,last]);}',
    'export function snapshot(values:[string,string]):string {const old=values[0]; values[0]=values[1]; return old;}',
    'export function replace(pair:Pair, value:string):Pair { pair[1]=value; return pair; }',
    'export function display(values:[string,string?,boolean?]):string {return `${values[0]}:${values[1] ?? "none"}:${values[2] ?? false}`;}',
  ].join("\n");
  const result = await compileReflectedSource(source, ["fromValues", "snapshot", "replace", "display"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
string first = new string('x', 3), second = new string('x', 3);
var pair = (first, second);
var changed = Module.replace(pair, first);
if (!object.ReferenceEquals(changed.Item2, first) || !object.ReferenceEquals(pair.Item2, second)) throw new System.Exception("value copy");
System.Console.Write($"{object.ReferenceEquals(second, Module.fromValues(first, second))}|{object.ReferenceEquals(first, Module.snapshot(pair))}|{object.ReferenceEquals(first, pair.Item1)}|{Module.display(("a", null, null))}|{Module.display(("a", "", false))}");`,
  { nullable: true }), "True|True|True|a:none:False|a::False");
});

test("rejected tuple indices and readonly writes retain the original checker diagnostic", async () => {
  const checked = async source => compileReflectedSource(source, ["read"],
    () => assert.fail("An unknown or illegal tuple slot reached native emission."));
  const outside = "export function read(pair:[boolean,boolean]):boolean {return pair[2];}";
  const result = await checked(outside);
  assert.equal(result.kind, "refused");
  assert.ok(result.diagnostics.some(row => row.code.rendered === "TS2493" && row.site.origin.start === outside.indexOf("2]")));
  const readonly = "export function read(pair:readonly [boolean,boolean]):boolean {pair[0] = true; return false;}";
  const write = await checked(readonly);
  assert.equal(write.kind, "refused");
  assert.ok(write.diagnostics.some(row => row.code.rendered === "TS2540"));
});

test("a fixed native tuple initializes only its omitted trailing optional slots to absence", async () => {
  const source = `import type { int } from "@tsonic/csharp/types.js";
    type Product = Parameters<(first:int, label?:string, enabled?:boolean)=>void>;
    type Single = Parameters<(value?:int)=>void>;
    function take(values:Product):Product { return values; }
    function takeSingle(values:Single):Single { return values; }
    export function prefix(id:int):Product { return take([id]); }
    export function supplied(id:int, label:string, enabled:boolean):Product { return take([id,label,enabled]); }
    export function empty():Single { return takeSingle([]); }`;
  const result = await compileReflectedSource(source, ["prefix", "supplied", "empty"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
(int, string?, bool?) prefix = Module.prefix(7);
(int, string?, bool?) supplied = Module.supplied(8, "", false);
System.ValueTuple<int?> empty = Module.empty();
System.Console.Write($"{prefix.Item1}:{prefix.Item2 is null}:{prefix.Item3 is null}:{supplied.Item2 == ""}:{supplied.Item3 == false}:{empty.Item1 is null}");`,
  { nullable: true }), "7:True:True:True:True:True");
});
