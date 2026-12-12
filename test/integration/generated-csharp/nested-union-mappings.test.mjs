import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

for (const library of ["native", "es5"]) {
  test(`nested union regrouping retains exact payloads on ${library}`, { timeout: 300_000 }, async () => {
    const source = `
import type { ulong as uint64 } from "@tsonic/csharp/types.js";
type TextOrValues = string | uint64[];
type FlagOrAction = boolean | (() => uint64);
type Grouped = TextOrValues | FlagOrAction;
type Flat = string | uint64[] | boolean | (() => uint64);
type Generic<T> = string | T[];
function readGeneric(value: Generic<uint64>): uint64 {
  return typeof value === "string" ? 0n : value[0];
}
function group(value: Flat): Grouped { return value; }
function flatten(value: Grouped): Flat { return value; }
function read(value: Flat): uint64 {
  if (typeof value === "boolean") return value ? 1n : 0n;
  if (typeof value === "string") return 2n;
  if (typeof value === "function") return value();
  return value[0];
}
export function run(): boolean {
  const wide: uint64 = 9007199254740993n;
  const values = [wide];
  if (readGeneric(values) !== wide) return false;
  const grouped = group(values);
  ${library === "native" ? "" : "values[0] = wide + 1n;"}
  return read(flatten(grouped)) === ${library === "native" ? "wide" : "wide + 1n"} && read(flatten(group("text"))) === 2n &&
    read(flatten(group(true))) === 1n && read(flatten(group(() => wide))) === wide;
}
`;
    const compiled = await compileReflectedSource(source, ["run"], (program, options, target) => target.handoff(program, options), [], { library });
    assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
    const module = compiled.value.artifacts.find(artifact => artifact.path === "Module.cs");
    assert.ok(module);
    assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "True");
  });
}
