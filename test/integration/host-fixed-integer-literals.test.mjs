import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

const integer = 'import type { long } from "@tsonic/csharp/types.js";';

for (const library of ["native", "es5"]) test(`fixed signed bigint tokens keep their exact native operations on ${library}`, async () => {
  const source = `${integer}
    export function minimum(): long { return -9223372036854775808n; }
    export function withPeer(divisor: long): long { return -7n / divisor; }
    export function quotient(): long { const result: long = -7n / 2n; return result; }
    export function remainder(): long { return -7n % 3n; }
    export function caughtZero(): long { try { return -7n / 0n; } catch { return 22n; } }
    export function overflow(): long { return -9223372036854775808n / -1n; }
    export function negate(value: long): long { return -value; }
  `;
  const roots = ["minimum", "withPeer", "quotient", "remainder", "caughtZero", "overflow", "negate"];
  const compiled = await compileReflectedSource(source, roots, (program, options, target) => {
    const divisions = program.modules.flatMap(module => module.bodies.flatMap(body => body.kind === "selected"
      ? body.mir.blocks.flatMap(block => block.terminator.kind === "invoke"
        && block.terminator.operation.decision.operation.kind === "integer-division"
        ? [block.terminator] : []) : []));
    assert.equal(divisions.length, 5);
    assert.deepEqual(divisions.map(row => row.operation.decision.operation.law.operator).sort(), ["%", "/", "/", "/", "/"]);
    assert.equal(divisions.filter(row => row.unwind.kind === "handler").length, 1);
    for (const row of divisions) assert.equal(row.operation.decision.operation.law.carrier, "int64");
    return target.handoff(program, options);
  }, [], { library });
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.doesNotMatch(artifact.text, /BigInteger|\(double\)|throw /u);
  assert.equal(runNative(artifact, `
    System.Console.Write($"{Module.minimum()}:{Module.withPeer(2)}:{Module.quotient()}:{Module.remainder()}:{Module.caughtZero()}:{Module.negate(7)}");
    try { Module.overflow(); } catch (System.OverflowException) { System.Console.Write(":overflow"); }
  `), "-9223372036854775808:-3:-3:-1:22:-7:overflow");
});

test("a signed bigint token still needs exact fit in the written native carrier", async () => {
  for (const expression of ["-9223372036854775809n", "-9223372036854775809n / 2n"]) {
    const compiled = await compileReflectedSource(`${integer}
      export function refused(): long { return ${expression}; }
    `, ["refused"], () => assert.fail("An out-of-range token reached native handoff."), [], { library: "es5" });
    assert.equal(compiled.kind, "refused");
    assert.deepEqual(compiled.diagnostics.map(row => row.code.rendered), ["TSONIC_NATIVE_STORAGE_LITERAL_INEXACT"]);
  }
});
