import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, fixtureFiles, runNative } from "../../../helpers/native-source-package.mjs";

const emit = (program, options, target) => target.handoff(program, options);

function artifactOf(result) {
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  return artifact;
}

test("namespace-imported project functions reach their actual emitted owner", async () => {
  const source = `import * as Store from "./store.js";
export function read(): number { return Store.get(); }`;
  for (const [leaf, expected] of [
    ["export function get(): number { return 1; }", "1"],
    ["function actual(): number { return 2; } export { actual as get };", "2"],
  ]) {
    const result = await compileReflectedSource(source, ["read"], emit, [], { sources: { "store.ts": leaf } });
    const artifact = artifactOf(result);
    assert.doesNotMatch(artifact.text, /\bStore\b/u);
    assert.equal(runNative(artifact, "System.Console.Write(Module.read());"), expected);
  }
});

test("an exported class and its module function use the same native static storage", async () => {
  const result = await compileReflectedSource(`
let offset: number = 8;
export function top(value: number): number { return value + offset; }
export class Counter {
  value: number;
  constructor(value: number) { this.value = value; }
  shifted(): number {
    const local = this.value;
    return local + offset;
  }
  setOffset(value: number): void {
    offset = value;
  }
}`, ["top", "Counter"], emit);
  const output = runNative(artifactOf(result), `var counter = new Counter(2);
System.Console.Write($"{Module.top(1)}:{counter.shifted()}:");
counter.setOffset(17);
System.Console.Write($"{Module.top(1)}:{counter.shifted()}:{counter.value}");`);
  assert.equal(output, "9:10:18:19:2");
});

test("an effect-free module closure emits no startup method", async () => {
  const source = `import { read } from "./pure.js";
export function main(): number { return read(); }`;
  const artifact = artifactOf(await compileReflectedSource(source, ["main"], emit, [], { sources: {
    "pure.ts": "export function read(): number { return 7; }",
  } }));
  assert.doesNotMatch(artifact.text, /\b(?:ModuleInitializer|initializeModule)\b|\bstatic Module\(/u);
  assert.equal(runNative(artifact, "System.Console.Write(Module.main());"), "7");

  const uninitialized = await compileReflectedSource(source, ["main"], () =>
    assert.fail("An uninitialized read reached C# emission."), [], { sources: {
    "pure.ts": "export let pending: number;\nexport function read(): number { return pending; }",
  } });
  assert.equal(uninitialized.kind, "refused");
  assert.deepEqual(uninitialized.diagnostics.map(row => row.code.rendered), ["TSONIC_STATIC_READ_BEFORE_INITIALIZATION"]);
});

test("a three-module caller sees the changed leaf value and rejects incompatible leaf storage", async () => {
  const source = `import { read } from "./bridge.js";
export function main(): number { return read(); }`;
  const bridge = `import { value } from "./state.js";
export function read(): number { return value; }`;
  for (const value of [42, 81]) {
    const result = await compileReflectedSource(source, ["main"], emit, [], { sources: {
      "bridge.ts": bridge, "state.ts": `export const value: number = ${value};`,
    } });
    assert.equal(runNative(artifactOf(result), "System.Console.Write(Module.main());"), String(value));
  }

  const refused = await compileReflectedSource(source, ["main"], () =>
    assert.fail("An incompatible leaf reached C# emission."), [], { sources: {
    "bridge.ts": bridge, "state.ts": 'export const value: string = "wrong storage";',
  } });
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const fixture = await loadFrontFixture();
  const bridgeModule = fixture.moduleOf(fixture.packageOf("/project"), "src/bridge.ts");
  assert.equal(refused.kind, "refused");
  assert.deepEqual(refused.diagnostics.map(row => [row.code.rendered, row.site.origin.module, row.site.origin.start]),
    [["TS2322", bridgeModule, bridge.indexOf("return value")]]);
  assert.equal(Object.hasOwn(refused, "value"), false);
});
