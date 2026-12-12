import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

test("optional interface properties carry absence through the selected native accessor", async () => {
  const source = `
import type { int } from "@tsonic/csharp/types.js";
interface Model { readonly label?:string; flag?:boolean; count?:int; }
export function keep(input:Model):Model { return input; }
export function label(input:Model):string { return input.label ?? "none"; }
export function write(input:Model, flag:boolean):void { input.flag = flag; }
`;
  const result = await compileReflectedSource(source, ["keep", "label", "write"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var cell = new Cell();
Model same = Module.keep(cell);
var absent = Module.label(same);
cell.Text = "";
var empty = Module.label(same);
cell.Text = "present";
var present = Module.label(same);
Module.write(same, false);
bool? stored = same.flag;
int? count = same.count;
cell.Throws = true;
try { Module.label(same); } catch (System.ArgumentException) { cell.Trace += "!"; }
System.Console.Write($"{object.ReferenceEquals(cell, same)}:{absent}:{empty.Length}:{present}:{stored}:{count.HasValue}:{cell.Trace}");
sealed class Cell : Model {
  public string? Text;
  public bool Throws;
  public string Trace = "";
  public string? label { get { Trace += "G"; if (Throws) throw new System.ArgumentException(); return Text; } }
  private bool? stored;
  public bool? flag { get => stored; set { Trace += "S"; stored = value; } }
  public int? count { get; set; }
}`, { nullable: true }), "True:none:0:present:False:False:GGGSG!");
  const invalid = "interface Model { readonly label?:Missing; } export function keep(input:Model):Model {return input;}";
  const refused = await compileReflectedSource(invalid, ["keep"], () => assert.fail("An invalid property annotation reached emission."));
  assert.equal(refused.kind, "refused");
  assert.deepEqual(refused.diagnostics.map(row => [row.code.rendered, row.site.origin.start]), [["TS2304", invalid.indexOf("Missing")]]);
});

test("an optional native receiver preserves absence even when its selected string field is required", async () => {
  const source = `
class Cell { constructor(readonly label: string) {} }
export function read(input: Cell | undefined): string | undefined { return input?.label; }
export function coalesce(input: Cell | undefined): string { return input?.label ?? "none"; }
`;
  const entries = ["read", "coalesce"];
  const result = await compileReflectedSource(source, entries, (program, options, target) => {
    const bodies = program.modules.flatMap(row => row.bodies);
    for (const name of entries) {
      const owner = program.index.initialization.external.find(row => row.name === name).definitions[0];
      const body = bodies.find(row => row.kind === "selected" && row.tir.owner === owner);
      assert.ok(body, name);
      const absent = body.mir.constants.find(row => row.value.kind === "literal" && row.value.value.kind === "absence");
      const storage = program.index.types.terms[absent.type];
      assert.equal(storage.kind, "optional", name);
      assert.equal(program.index.types.terms[storage.value].kind, "string", name);
      assert.equal(body.mir.blocks.some(row => row.terminator.kind === "check"), false, name);
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var text = new string('x', 3);
var cell = new Cell(text);
System.Console.Write($"{Module.read(null) is null}:{Module.coalesce(null)}:{object.ReferenceEquals(text, Module.read(cell))}:[{Module.coalesce(new Cell(""))}]");
`, { nullable: true }), "True:none:True:[]");
});

test("authored optional access keeps the native absence of a required structural reference", async () => {
  const source = `
type Keys = { readonly key: "chosen"; };
export function make(key: "chosen"): Keys { return { key }; }
export function field(keys: Keys): "chosen" { return keys?.key; }
let called = false;
function fallback(): string { called = !called; return "none"; }
export function state(): boolean { return called; }
export function coalesce(keys: Keys): string { return keys?.key ?? fallback(); }
export function literal(keys: Keys): string { return keys?.key ?? "other"; }
`;
  const result = await compileReflectedSource(source, ["make", "field", "state", "coalesce", "literal"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var text = new string("chosen".ToCharArray());
var present = Module.make(text);
System.Console.Write($"{Module.field(null!) is null}:{Module.field(present)}:");
System.Console.Write($"{object.ReferenceEquals(text, Module.coalesce(present))}:{Module.state()}:");
System.Console.Write($"{Module.coalesce(null!)}:{Module.state()}:{Module.literal(present)}:{Module.literal(null!)}");`,
    { nullable: true }), "True:chosen:True:False:none:True:chosen:other");

  const value = 'export function field(keys: { readonly key: boolean }): boolean { return keys?.key; }';
  const refused = await compileReflectedSource(value, ["field"], () => assert.fail("possible absence reached a required native Boolean"));
  assert.equal(refused.kind, "refused");
  assert.deepEqual(refused.diagnostics.map(row => [row.code.rendered, row.site.origin.start]),
    [["TSONIC_INCOMPATIBLE_NATIVE_FLOW", value.indexOf("keys?.key")]]);
});

test("optional access on required native objects retains the actual field or getter", async () => {
  const source = `
interface Model { readonly label: string; }
class Cell { constructor(readonly label: string) {} }
export function get(model: Model): string { return model?.label ?? "none"; }
export function field(cell: Cell): string | undefined { return cell?.label; }
`;
  const result = await compileReflectedSource(source, ["get", "field"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var text = new string('w', 3);
var probe = new Probe(text);
System.Console.Write($"{Module.get(null!)}:{object.ReferenceEquals(Module.get(probe), text)}:{probe.Reads}:");
System.Console.Write($"{Module.field(null!) is null}:{object.ReferenceEquals(Module.field(new Cell(text)), text)}");
sealed class Probe(string text) : Model {
  public int Reads;
  public string label { get { Reads++; return text; } }
}`, { nullable: true }), "none:True:1:True:True");
});
