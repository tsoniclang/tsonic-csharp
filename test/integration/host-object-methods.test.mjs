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
