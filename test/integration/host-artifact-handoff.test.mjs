import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

test("the completed Host program supplies transitive implementation and signature changes to the same native caller", async () => {
  const source = 'import { through } from "./middle.js"; export function read(value:boolean):boolean { return through(value); }';
  const middle = 'import { leaf } from "./leaf.js"; export function through(value:boolean):boolean { return leaf(value); }';
  const compile = async leaf => {
    let handoffs = 0;
    const result = await compileReflectedSource(source, ["read"], (program, options, target) => {
      handoffs += 1;
      return target.handoff(program, options);
    }, [], { sources: { "middle.ts": middle, "leaf.ts": leaf } });
    return { result, handoffs };
  };
  const original = "export function leaf(value:boolean):boolean { return value; }";
  const changed = "export function leaf(value:boolean):boolean { return !value; }";
  const outputs = [];
  for (const [leaf, expected] of [[original, "True"], [changed, "False"]]) {
    const { result, handoffs } = await compile(leaf);
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    assert.equal(handoffs, 1);
    const artifact = result.value.artifacts.find(row => row.kind === "source");
    assert.ok(artifact);
    assert.equal(runNative(artifact, "System.Console.Write(Module.read(value: true));"), expected);
    outputs.push(result.value.artifacts);
  }
  assert.notDeepEqual(outputs[0], outputs[1]);
  const repeat = await compile(original);
  assert.equal(repeat.result.kind, "ok", repeat.result.diagnostics[0]?.message);
  assert.deepEqual(repeat.result.value.artifacts, outputs[0]);
  const crossed = await compile("export function leaf(value:string):boolean { return true; }");
  assert.equal(crossed.handoffs, 0);
  assert.equal(crossed.result.kind, "refused");
  assert.deepEqual(crossed.result.diagnostics.map(row => row.code.rendered), ["TS2345"]);
  assert.equal("value" in crossed.result, false);
});
