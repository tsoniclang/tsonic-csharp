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
export function echo(value?: string): string | undefined {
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

for (const library of ["native", "es5"]) test(`fresh class fields retain native absence through placement and stores on ${library}`, async () => {
  const source = `
export class Holder { value?: string; explicit: string | undefined; }
export function placed(): string | undefined { const holder = new Holder(); return holder.value; }
export function direct(): string | undefined { return new Holder().explicit; }
export function choose(write: boolean, value: string): string | undefined {
  const holder = new Holder();
  if (write) holder.value = value;
  return holder.value;
}
function create(update: (holder: Holder) => void): Holder {
  const holder = new Holder();
  update(holder);
  return holder;
}
export function opened(update: (holder: Holder) => void): string | undefined {
  const holder = create(update);
  return holder.value;
}`;
  const compiled = await compileReflectedSource(source, ["Holder", "placed", "direct", "choose", "opened"], emit, [], { library });
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.match(artifact.text, /public string\? value;/u);
  assert.match(artifact.text, /public string\? @explicit;/u);
  assert.doesNotMatch(artifact.text, /\.(?:value|@explicit) = (?:null|default)\b/u);
  assert.equal(runNative(artifact, `
    var value = new string(new[] { 's', 'a', 'v', 'e', 'd' });
    System.Console.Write($"{Module.placed() is null}:{Module.direct() is null}:{Module.choose(false, value) is null}:" +
      $"{object.ReferenceEquals(Module.choose(true, value), value)}:{Module.opened(holder => {}) is null}:" +
      $"{object.ReferenceEquals(Module.opened(holder => holder.value = value), value)}");`, { nullable: true }), "True:True:True:True:True:True");

  const required = `export class Holder { value: string; }
    export function read(): string { const holder = new Holder(); return holder.value; }`;
  const refused = await compileReflectedSource(required, ["Holder", "read"], () => assert.fail("uninitialized required storage reached C#"), [], { library });
  assert.equal(refused.kind, "refused");
  assert.deepEqual(refused.diagnostics.map(row => [row.code.rendered, required.slice(row.site.origin.start, row.site.origin.start + row.site.origin.length)]),
    [["TSONIC_READ_BEFORE_INITIALIZATION", "holder.value"]]);
});
