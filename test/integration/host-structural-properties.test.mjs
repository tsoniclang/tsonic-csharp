import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

test("a contextual literal implements its applied authored interface on one native object", async () => {
  const source = `
import type { long as Wide } from "@tsonic/csharp/types.js";
interface Parent<T> { value: T; }
interface Box<T> extends Parent<T> { TStorage: string; }
let visits = "";
function label(text: string): string { visits += text; return text; }
function markWide(value: Wide): Wide { visits += "W"; return value; }
function markNumber(value: number): number { visits += "N"; return value; }
export function wide(value: Wide): Box<Wide> {
  const item: Box<Wide> = { TStorage: label("a"), value: markWide(value) };
  return item;
}
export function fraction(value: number): Box<number> {
  const item: Box<number> = { value: markNumber(value), TStorage: label("b") };
  return item;
}
export function trace(): string { return visits; }
`;
  const result = await compileReflectedSource(source, ["wide", "fraction", "trace"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.equal((artifact.text.match(/internal class \w+<\w+> : global::Box</gu) ?? []).length, 1);
  assert.equal(runNative(artifact, `
Box<long> first = Module.wide(9007199254740993L);
Box<double> second = Module.fraction(1.25);
Parent<long> alias = first;
long original = alias.value;
alias.value = 13L;
System.Console.Write($"{first.TStorage}:{original}:{first.value}:{second.TStorage}:{second.value}:{object.ReferenceEquals(alias, first)}:{Module.trace()}");
`), "a:9007199254740993:13:b:1.25:True:aWNb");
});

test("a contextual literal stops at a throwing initializer without evaluating its remaining slots", async () => {
  const source = `
interface Input { readonly first: string; readonly last: string; }
interface Item { readonly first: string; last: string; }
export function build(input: Input): Item {
  const item: Item = { first: input.first, last: input.last };
  return item;
}
`;
  const result = await compileReflectedSource(source, ["build"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.equal(runNative(artifact, `
var input = new Observed();
bool original = false;
try { Module.build(input); }
catch (System.Exception actual) { original = object.ReferenceEquals(input.Failure, actual); }
System.Console.Write($"{original}:{input.Visits}:");
input.Fail = false;
Item value = Module.build(input);
System.Console.Write($"{value.first}:{value.last}:{input.Visits}");
sealed class Observed : Input {
  public string Visits = "";
  public bool Fail = true;
  public readonly System.Exception Failure = new System.Exception("original");
  public string first { get { Visits += "F"; if (Fail) throw Failure; return "first"; } }
  public string last { get { Visits += "L"; return "last"; } }
}
`), "True:F:first:last:FFL");
  const invalid = source.replace(", last: input.last", "");
  const refused = await compileReflectedSource(invalid, ["build"],
    () => assert.fail("A missing required slot reached C#."));
  assert.equal(refused.kind, "refused");
  assert.deepEqual(refused.diagnostics.map(row => row.code.rendered), ["TS2741"]);
});

test("an initializer callback preserves the supplied exception and the module cell's actual value", async () => {
  const result = await compileReflectedSource(`
interface Item { readonly first: string; last: string; }
let visits = "";
function mark(): string { visits += "L"; return "last"; }
export function build(read: () => string): Item {
  const item: Item = { first: read(), last: mark() };
  return item;
}
export function trace(): string { return visits; }
`, ["build", "trace"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.equal(runNative(artifact, `
var failure = new System.Exception("original");
bool original = false;
try { Module.build(() => throw failure); }
catch (System.Exception actual) { original = object.ReferenceEquals(failure, actual); }
System.Console.Write($"{original}:{Module.trace()}:");
Item value = Module.build(() => "first");
System.Console.Write($"{value.first}:{value.last}:{Module.trace()}");
`), "True::first:last:L");
});

for (const library of ["native", "es5"]) test(`mapped readonly arguments preserve identity and independent copies (${library})`, { timeout: 300_000 }, async () => {
  const result = await compileReflectedSource(`
type Item = { count: number; label: string };
function read(value: Readonly<Item>): number { return value.count; }
function clone(value: Readonly<Item>): Item { return { ...value }; }
export function run(): boolean {
  const item: Item = { count: 1, label: "first" };
  const view: Readonly<Item> = item;
  const copy = clone(view);
  item.count = 7;
  copy.count = 9;
  return read(view) === 7 && copy.count === 9 && item.count === 7;
}`, ["run"], (program, options, target) => target.handoff(program, options), [], { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  const view = /interface (ObjectShape_\w+)<out Property0, out Property1>/u.exec(artifact.text);
  const writable = /interface ObjectShape_\w+<Property0, Property1> : global::(ObjectShape_\w+)<Property0, Property1>/u.exec(artifact.text);
  assert.ok(view && writable);
  assert.equal(writable[1], view[1]);
  assert.equal(runNative(artifact, "System.Console.Write(Module.run());"), "True");
});

for (const library of ["native", "es5"]) test(`object shorthand reads the lexical value at construction (${library})`, async () => {
  const source = `
type Item = { count: number };
export function formal(count: number): Item { return {count}; }
export function local(next: number): Item {
  let count: number = next;
  const item: Item = {count};
  count = 0;
  return item;
}`;
  const result = await compileReflectedSource(source, ["formal", "local"],
    (program, options, target) => target.handoff(program, options), [], { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.formal(7).count}:{Module.local(11).count}");'), "7:11");
});

for (const library of ["native", "es5"]) test(`inline structural arguments initialize the actual selected formal storage (${library})`, async () => {
  const result = await compileReflectedSource(`
type First = {count:number; label:string};
type Second = {count:number; label:string};
function read(first: First, second: Second): boolean {
  return first.label === "first" && second.label === "second" && first.count === 7 && second.count === 11;
}
export function run(count:number, other:number): boolean {
  return read({label:"first", count}, {count:other, label:"second"});
}`, ["run"], (program, options, target) => target.handoff(program, options), [], { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.equal(runNative(artifact, "System.Console.Write(Module.run(7, 11));"), "True");
});

for (const library of ["native", "es5"]) test(`a structural key loop visits the evaluated object's order (${library})`, async () => {
  const result = await compileReflectedSource(`
type Item = { a: string; z: string };
function keys(value: Item): string {
  let result = "";
  for (const key in value) result += key + ",";
  return result;
}
export function run(): string {
  return keys({z:"first", a:"second"}) + keys({a:"third", z:"fourth"});
}`, ["run"], (program, options, target) => target.handoff(program, options), [], { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.kind === "source" && row.path === "Module.cs");
  assert.ok(artifact);
  assert.equal(runNative(artifact, "System.Console.Write(Module.run());"), "z,a,a,z,");
  assert.equal((artifact.text.match(/private static readonly string\[\]/gu) ?? []).length, 2);
  assert.equal((artifact.text.match(/new string\[\]/gu) ?? []).length, 2);
});

for (const library of ["native", "es5"]) test(`inline structural construction retains own keys (${library})`, async () => {
  const result = await compileReflectedSource(`
function keys(value: { count: number; label: string }): string {
  let result = "";
  for (const key in value) result += key + ",";
  return result;
}
export function run(): boolean {
  const count = 1;
  return keys({ label: "first", count }) === "label,count,";
}`, ["run"], (program, options, target) => target.handoff(program, options), [], { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.kind === "source" && row.path === "Module.cs");
  assert.ok(artifact);
  assert.match(artifact.text, /\(double\)/u);
  assert.equal(runNative(artifact, "System.Console.Write(Module.run());"), "True");
});

test("object field conversion needs an exact immutable integer value, not an integer type or initializer alone", async () => {
  for (const declaration of ["const count = 9007199254740993;", "let count = 7;"]) {
    let handoffs = 0;
    const result = await compileReflectedSource(`
function read(value: { count: number }): number { return value.count; }
export function run(): number { ${declaration} return read({count}); }
`, ["run"], (program, options, target) => { handoffs += 1; return target.handoff(program, options); });
    assert.equal(result.kind, "refused", declaration);
    assert.deepEqual(result.diagnostics.map(diagnostic => diagnostic.code.rendered), ["TSONIC_CONSTRUCTION_PART_FIT"], declaration);
    assert.equal(handoffs, 0, declaration);
  }
});

test("a readonly structural key view observes the original object's order", async () => {
  const result = await compileReflectedSource(`
type Item = { a: string; z: string };
function keys(value: Readonly<Item>): string {
  let result = "";
  for (const key in value) result += key;
  return result;
}
export function run(): string {
  const item: Item = {z:"first", a:"second"};
  const view: Readonly<Item> = item;
  return keys(view);
}`, ["run"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.kind === "source" && row.path === "Module.cs");
  assert.ok(artifact);
  assert.equal(runNative(artifact, "System.Console.Write(Module.run());"), "za");
  assert.equal((artifact.text.match(/private static readonly string\[\]/gu) ?? []).length, 1);
});

test("each structural literal allocates its own native object with its selected property storage", async () => {
  const result = await compileReflectedSource(`
type Item = { count:number; label:string };
export function make():Item { return {label:"first", count:1.5}; }
export function local():Item { const item:Item = {count:2.5, label:"second"}; return item; }
`, ["make", "local"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.equal(runNative(artifact, `
var first = Module.make();
var second = Module.make();
var local = Module.local();
double original = first.count;
string label = second.label;
first.count = 7;
System.Console.Write($"{object.ReferenceEquals(first, second)}:{original}:{first.count}:{second.count}:{label}:{local.count}:{local.label}");
`), "False:1.5:7:1.5:first:2.5:second");
});

test("structural initialization reads each open property in source order and stops at the first throwing getter", async () => {
  const result = await compileReflectedSource(`
type Item = { count:number; label:string };
export function copy(view:Readonly<Item>):Item { return {label:view.label, count:view.count}; }
`, ["copy"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  const input = /copy\(global::(\w+)<double, string> view\)/u.exec(artifact.text);
  assert.ok(input);
  assert.equal(runNative(artifact, `
var slot = new Slot();
var copy = Module.copy(slot);
copy.count = 9;
System.Console.Write($"{slot.Log}:{copy.label}:{copy.count}:");
slot.Fail = true;
try { Module.copy(slot); } catch (System.Exception error) { System.Console.Write($"{slot.Log}:{object.ReferenceEquals(error, slot.Failure)}"); }
sealed class Slot : ${input[1]}<double, string> {
  public string Log = "";
  public bool Fail;
  public readonly System.Exception Failure = new System.Exception();
  public string label { get { Log += "L"; if (Fail) throw Failure; return "label"; } }
  public double count { get { Log += "C"; return 3.5; } }
}
`), "LC:label:9:LCL:True");
});

for (const library of ["native", "es5"]) test(`a returned spread copies in operand order and relays getter exceptions (${library})`, async () => {
  const result = await compileReflectedSource(`
type Item = { z:number; a:string };
function clone(view:Readonly<Item>):Item { return {...view}; }
export function copy(view:Readonly<Item>):Item { return clone(view); }
`, ["copy"], (program, options, target) => target.handoff(program, options), [], { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  const input = /copy\(global::(\w+)<string, double> view\)/u.exec(artifact.text);
  assert.ok(input);
  assert.equal(runNative(artifact, `
var source = new Source();
var first = Module.copy(source);
var second = Module.copy(source);
first.z = 9;
bool distinct = !object.ReferenceEquals(first, second) && !object.ReferenceEquals(source, first);
source.Fail = true;
bool original = false;
try { Module.copy(source); } catch (System.Exception error) { original = object.ReferenceEquals(error, source.Error); }
System.Console.Write($"{source.Order}:{first.z}:{second.z}:{second.a}:{distinct}:{original}");
sealed class Source : ${input[1]}<string, double> {
  public string Order = "";
  public bool Fail;
  public readonly System.Exception Error = new();
  public double z { get { Order += "Z"; if (Fail) throw Error; return 2.5; } }
  public string a { get { Order += "A"; return "label"; } }
}
`), "ZAZAZ:9:2.5:label:True:True");
});

test("a readonly view of a writable structural parameter retains the same native object", async () => {
  const result = await compileReflectedSource(`
type Item = { count: number; label: string };
export function view(value: Item): Readonly<Item> { return value; }
export function held(value: Item): Readonly<Item> { const view: Readonly<Item> = value; return view; }
`, ["view", "held"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  const writable = /public interface (ObjectShape_\w+)<Property0, Property1> :/u.exec(artifact.text);
  assert.ok(writable, "the reached conversion selects native interface inheritance");
  assert.equal(runNative(artifact, `
var original = new Item();
var view = Module.view(original);
var held = Module.held(original);
original.count = 7.5;
System.Console.Write($"{object.ReferenceEquals(original, view)}:{object.ReferenceEquals(original, held)}:{original.Reads}:{held.count}:{original.Reads}");
sealed class Item : ${writable[1]}<double, string> {
  private double stored;
  public int Reads;
  public double count { get { Reads++; return stored; } set => stored = value; }
  public string label { get; set; } = "";
}`, { nullable: true }), "True:True:0:7.5:1");
});

test("a declared writable structural slot invokes the external setter and reads back its value", async () => {
  const result = await compileReflectedSource(`
type Item = { count:number };
export function update(value:Item):number { value.count = 8.25; return value.count; }
`, ["update"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  const declaration = /update\(global::(ObjectShape_\w+)<double> value\)/u.exec(artifact.text);
  assert.ok(declaration);
  assert.equal(runNative(artifact, `
var item = new Item();
double received = Module.update(item);
item.Fail = true;
bool original = false;
try { Module.update(item); } catch (System.Exception error) { original = object.ReferenceEquals(error, item.Error); }
System.Console.Write($"{received}:{item.Accesses}:{original}");
sealed class Item : ${declaration[1]}<double> {
  public string Accesses = "";
  public readonly System.Exception Error = new();
  public bool Fail;
  private double stored;
  public double count {
    get { Accesses += "G"; return stored; }
    set { Accesses += "S"; if (Fail) throw Error; stored = value + 1; }
  }
}
`), "9.25:SGS:True");
});

test("mapped property parameters use the original native interface reference and selected slot types", async () => {
  const source = `
import type { int } from "@tsonic/csharp/types.js";
interface Counts { readonly count:int; readonly label?:string; }
interface Measures { readonly count:number; readonly label?:string; }
type CountView = Pick<Counts, "count" | "label">;
type MeasureView = Readonly<Measures>;
export function keep(first:CountView, second:CountView):CountView { return second; }
export function measure(input:MeasureView):MeasureView { return input; }
`;
  const result = await compileReflectedSource(source, ["keep", "measure"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  const [declaration] = [...artifact.text.matchAll(/public interface (ObjectShape_\w+)<out Property0, out Property1>/gu)];
  assert.ok(declaration, "the property contract is a covariant two-slot interface");
  const name = declaration[1];
  assert.equal(runNative(artifact, `
var first = new Counts(3);
var second = new Counts(7);
${name}<int, string?> count = Module.keep(first, second);
var measures = new Measures();
${name}<double, string?> measure = Module.measure(measures);
System.Console.Write($"{object.ReferenceEquals(count, second)}:{second.Reads}:{count.count}:{second.Reads}:{count.label is null}:{object.ReferenceEquals(measure, measures)}:{measure.count}");
sealed class Counts(int value) : ${name}<int, string?> {
  public int Reads;
  public int count { get { Reads++; return value; } }
  public string? label => null;
}
sealed class Measures : ${name}<double, string?> {
  public double count => 1.25;
  public string? label => "";
}`, { nullable: true }), "True:0:7:1:True:True:1.25");
});

test("a writable mapped contract keeps nullable native storage and the source property names", async () => {
  const source = `
import type { int } from "@tsonic/csharp/types.js";
type Writable = Record<"class" | "Property0", int | undefined>;
export function keep(input:Writable):Writable { return input; }
`;
  const result = await compileReflectedSource(source, ["keep"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  const name = /public interface (ObjectShape_\w+)</u.exec(artifact.text)?.[1];
  assert.ok(name);
  assert.equal(runNative(artifact, `
var cell = new Slots();
${name}<int?, int?> same = Module.keep(cell);
same.@class = null;
same.Property0 = 42;
System.Console.Write($"{object.ReferenceEquals(cell, same)}:{cell.Stored}:{cell.Sets}:{same.@class.HasValue}");
sealed class Slots : ${name}<int?, int?> {
  public int? Stored;
  public int Sets;
  public int? @class { get; set; }
  public int? Property0 { get => Stored; set { Stored = value; Sets++; } }
}`, { nullable: true }), "True:42:1:False");
});

test("translated mapped property reads and writes invoke the native receiver, including its original exception", async () => {
  const source = `
type Item = {count:number; label:string};
type Writable = Record<"count", number>;
export function read(value:Readonly<Item>):number { return value.count; }
export function visit(value:Readonly<Item>):void { value.count; }
export function write(value:Writable, next:number):void { value.count = next; }
`;
  const result = await compileReflectedSource(source, ["read", "visit", "write"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  const read = /public interface (ObjectShape_\w+)<out Property0, out Property1>/u.exec(artifact.text)?.[1];
  const write = /public interface (ObjectShape_\w+)<Property0>/u.exec(artifact.text)?.[1];
  assert.ok(read && write, "the caller implements the actual readonly and writable contracts");
  assert.equal(runNative(artifact, `
var slot = new Slot();
Module.write(slot, 8.25);
var observed = Module.read(slot);
Module.visit(slot);
slot.Fail = true;
bool setterThrew = false;
try { Module.write(slot, 4); } catch (System.Exception caught) { setterThrew = object.ReferenceEquals(caught, slot.Failure); }
try { Module.read(slot); } catch (System.Exception caught) {
  System.Console.Write($"{observed}:{slot.Reads}:{slot.Writes}:{setterThrew}:{object.ReferenceEquals(caught, slot.Failure)}");
}
sealed class Slot : ${read}<double,string>, ${write}<double> {
  public bool Fail;
  public int Reads, Writes;
  public readonly System.Exception Failure = new System.Exception();
  private double stored;
  public double count {
    get { Reads++; if (Fail) throw Failure; return stored; }
    set { Writes++; if (Fail) throw Failure; stored = value + 1; }
  }
  public string label => "";
}`), "9.25:3:2:True:True");
});
