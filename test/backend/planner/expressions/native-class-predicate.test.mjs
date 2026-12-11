import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../../helpers/native-source-package.mjs";

test("an authored class predicate tests the evaluated reference against its actual native class", async () => {
  const source = `
export class Base {}
class Chosen extends Base {}
export class Derived extends Chosen {}
export class Other extends Base {}
class Marker extends Base {}
let reached: boolean = false;
function observe(value: Base | undefined): Base | undefined { reached = !reached; return value; }
export function matches(value: Base | undefined): boolean { return observe(value) instanceof Chosen; }
export function marker(value: Base | undefined): boolean { return value instanceof Marker; }
export function read(): boolean { return reached; }`;
  const result = await compileReflectedSource(source, ["Base", "Derived", "Other", "matches", "marker", "read"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
System.Console.Write($"{Module.matches(new Derived())}:{Module.read()}:{Module.matches(new Other())}:{Module.read()}:{Module.matches(null)}:{Module.read()}:{Module.marker(new Marker())}");`,
  { nullable: true }), "True:True:False:False:False:True:True");
});
