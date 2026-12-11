import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

const source = `
class Leaf { marker: string = "nested"; }
class Holder {
  value?: string;
  child?: Leaf;
  seed?: string = "seed";
  readonly original?: string;
  constructor(value?: string) { this.value = value; this.original = value; this.child = undefined; }
  replace(value?: string): void { this.value = value; }
}
export function echo(value: string | undefined): string | undefined {
  const holder = new Holder(value);
  return holder.value;
}
export function clear(value: string): string | undefined {
  const holder = new Holder(value);
  holder.replace();
  return holder.value;
}
export function seed(): string | undefined { return new Holder().seed; }
export function nested(holder: Holder): string | undefined { return holder.child?.marker; }
export function create(): Holder {
  const holder = new Holder();
  holder.child = new Leaf();
  return holder;
}
export function empty(): Holder { return new Holder(); }`;
const entries = ["echo", "clear", "seed", "nested", "create", "empty"];
const emit = (program, options, target) => target.handoff(program, options);

for (const library of ["native", "es5"]) test(`authored optional fields use their selected native storage on ${library}`, async () => {
  const result = await compileReflectedSource(source, entries, emit, [], { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.match(artifact.text, /public string\? value\b/u);
  assert.match(artifact.text, /public readonly string\? original\b/u);
  assert.doesNotMatch(artifact.text, /FailFast|GetValueOrDefault|\.HasValue/u);
  assert.equal(runNative(artifact, `
    var text = new string(new[] { 's', 'a', 'v', 'e', 'd' });
    System.Console.Write($"{Module.echo(null) is null}:{object.ReferenceEquals(text, Module.echo(text))}:" +
      $"{Module.clear(text) is null}:{Module.seed()}:{Module.nested(Module.empty()) is null}:{Module.nested(Module.create())}");`,
  { nullable: true }), "True:True:True:seed:True:nested");
});

test("a readonly optional field keeps its original outside-constructor diagnostic", async () => {
  const invalid = source.replace("holder.replace();", "holder.original = value;");
  const refused = await compileReflectedSource(invalid, entries, () => assert.fail("A forbidden write reached C#."));
  assert.equal(refused.kind, "refused");
  assert.deepEqual(refused.diagnostics.map(row => [row.code.rendered, row.site.origin.start, row.site.origin.length]),
    [["TS2540", invalid.indexOf("original = value", invalid.indexOf("export function clear")), "original".length]]);
});
