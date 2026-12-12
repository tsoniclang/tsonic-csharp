import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../../helpers/native-source-package.mjs";

test("native integer updates wrap and preserve the selected value and storage write", async () => {
  const source = `
import type { int, long } from "@tsonic/csharp/types.js";
class Counter { static total: int = 0; }
export function post(value: int): int { Counter.total = value; return Counter.total++; }
export function pre(): int { return --Counter.total; }
export function read(): int { return Counter.total; }
export function up(value: long): long { return ++value; }
export function down(value: long): long { return --value; }`;
  const result = await compileReflectedSource(source, ["post", "pre", "read", "up", "down"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
int previous = Module.post(int.MaxValue);
int after = Module.read();
int current = Module.pre();
long up = Module.up(long.MaxValue);
long down = Module.down(long.MinValue);
System.Console.Write($"{previous}:{after}:{current}:{Module.read()}:{up}:{down}");`),
  "2147483647:-2147483648:2147483647:2147483647:-9223372036854775808:9223372036854775807");
});
