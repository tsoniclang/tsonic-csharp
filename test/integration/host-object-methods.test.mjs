import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

test("literal methods keep their constructed receiver and distinct implementations", async () => {
  const source = `
interface Contract { flag: boolean; read(): boolean; unused(): boolean; }
let reached = false;
export function run(next: boolean): boolean {
  const first: Contract = { read(): boolean { return this.flag; }, flag: !next, unused(): boolean { reached = true; return false; } };
  const peer: Contract = { flag: false, read(): boolean { reached = true; return true; }, unused(): boolean { reached = true; return false; } };
  if (reached) return !next;
  const alias: Contract = first;
  first.flag = next;
  return alias.read() === peer.read();
}
export function state(): boolean { return reached; }
`;
  const result = await compileReflectedSource(source, ["run", "state"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.state()}:{Module.run(false)}:{Module.state()}");'), "False:False:True");
});

test("one private literal receiver implements the applied interface slots without a contextual marker", async () => {
  const source = `
import type { int as int32 } from "@tsonic/csharp/types.js";
interface Data { value: int32; }
interface Methods { read(): int32; }
type Context = Data & Methods & ThisType<Data & Methods>;
export function contextualRead(): int32 {
  const value: Context = { value: 9 as int32, read(): int32 { return this.value; } };
  return value.read();
}
export function mutated(next: int32): int32 {
  const first: Context = { value: 9 as int32, read(): int32 { return this.value; } };
  const peer: Context = { value: 0 as int32, read(): int32 { return 2 as int32; } };
  const alias: Context = first;
  first.value = next;
  return alias.read() + peer.read();
}
export function plain(): int32 {
  const value: Data & Methods = { value: 4 as int32, read(): int32 { return this.value; } };
  return value.read();
}
`;
  const result = await compileReflectedSource(source, ["contextualRead", "mutated", "plain"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.doesNotMatch(artifact.text, /ThisType|Func<|Delegate|public interface|\bobject\b/u);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.contextualRead()}:{Module.mutated(31)}:{Module.plain()}");'), "9:33:4");
});

test("a same-shape contextual peer does not supply the constructed receiver", async () => {
  const source = `
interface Data { flag: boolean; }
interface Peer { flag: boolean; }
interface Methods { read(): boolean; }
export function run(): boolean {
  const value: Data & Methods & ThisType<Peer> = { flag: true, read(): boolean { return this.flag; } };
  return value.read();
}
`;
  const result = await compileReflectedSource(source, ["run"], () => assert.fail("An unrelated receiver must not reach emission."));
  assert.equal(result.kind, "refused");
  assert.deepEqual(result.diagnostics.map(row => row.code.name), ["TSONIC_INCOMPATIBLE_NATIVE_FLOW"]);
  assert.equal(result.diagnostics[0].site.origin.start, source.indexOf("this.flag"));
});

test("the private literal interface is never promoted to a public intersection ABI", async () => {
  const source = `
interface Data { flag: boolean; }
interface Methods { read(): boolean; }
export function run(): Data & Methods {
  const value: Data & Methods = { flag: true, read(): boolean { return this.flag; } };
  return value;
}
`;
  const result = await compileReflectedSource(source, ["run"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "refused");
  assert.match(result.diagnostics[0].message, /a public signature exposing a private literal intersection/u);
});
