import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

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
