import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

const source = `
function selectHost(value: string | (() => string) | undefined): string | undefined {
  if (typeof value === "function") return value();
  return value;
}
function kind(value: string | undefined): string { return typeof value; }
function limit(value: string | number | undefined): number {
  if (value === undefined) return 10;
  if (typeof value === "number") return value;
  return value === "four" ? 4 : 0;
}
function selectText(value: string | number | undefined): string | undefined {
  if (typeof value === "number") return undefined;
  return value;
}
function exactInteger(value: number | bigint | undefined): bigint {
  if (value === undefined) return 0n;
  if (typeof value === "number") return 1n;
  return value;
}
class Counter { value = 0; }
function counted(value: string | undefined, calls: Counter): string | undefined { calls.value++; return value; }
function countedNumber(calls: Counter): number { calls.value++; return 3; }
export function run(): boolean {
  const calls = new Counter();
  const present = typeof counted("host", calls);
  const missing = typeof counted(undefined, calls);
  const direct = typeof countedNumber(calls);
  const compared = typeof countedNumber(calls) === "number";
  const inverse = typeof countedNumber(calls) !== "number";
  return selectHost("host") === "host" && selectHost(() => "callback") === "callback" &&
    selectHost(undefined) === undefined && kind("host") === "string" && kind(undefined) === "object" &&
    present === "string" && missing === "object" && direct === "number" && compared && !inverse && calls.value === 5 &&
    limit(undefined) === 10 && limit(8) === 8 && limit("four") === 4 &&
    selectText("kept") === "kept" && selectText(undefined) === undefined && selectText(3) === undefined &&
    exactInteger(undefined) === 0n && exactInteger(7) === 1n && exactInteger(9007199254740993n) === 9007199254740993n;
}
`;

const nullable = `
import type { int as int32 } from "@tsonic/csharp/types.js";
let reads: int32 = 0;
function read(value: int32 | undefined): int32 | undefined { reads++; return value; }
function widen(value: int32 | undefined): int32 | string | undefined { return read(value); }
function select(value: int32 | string | null | undefined): string {
  if (value === null || value === undefined) return "absent";
  return typeof value === "string" ? value : value === 7 ? "seven" : "zero";
}
function count(): int32 { return reads; }
export function run(): boolean {
  const missing = widen(undefined);
  const zero = widen(0);
  const seven = widen(7);
  return select(missing) === "absent" && select(null) === "absent" &&
    select(zero) === "zero" && select(seven) === "seven" && select("text") === "text" && count() === 3;
}
`;

for (const library of ["native", "es5"]) {
  test(`nullable union conversions retain values and effects on ${library}`, { timeout: 300_000 }, async () => {
    const compiled = await compileReflectedSource(nullable, ["run"], (program, options, target) => target.handoff(program, options), [], { library });
    assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
    const module = compiled.value.artifacts.find(artifact => artifact.path === "Module.cs");
    assert.ok(module);
    assert.doesNotMatch(module.text, /Runtime\.(?:Null|Undefined|Optional)</u);
    assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "True");
  });

  test(`optional union refinement retains absence on ${library}`, { timeout: 300_000 }, async () => {
    const compiled = await compileReflectedSource(source, ["run"], (program, options, target) => target.handoff(program, options), [], { library });
    assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
    const module = compiled.value.artifacts.find(artifact => artifact.path === "Module.cs");
    assert.ok(module);
    assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "True");
  });
}
