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

for (const library of ["native", "es5"]) test(`fixed 128-bit integers retain both native words on ${library}`, async () => {
  const result = await compileReflectedSource(`
    import type { Int128, UInt128 } from "@tsonic/csharp/types.js";
    export function minimum(): Int128 { return -170141183460469231731687303715884105728n; }
    export function maximum(): UInt128 { return 340282366920938463463374607431768211455n; }
    export function words(): UInt128 { return 18446744073709551619n; }
    export function optional(present: boolean): Int128 | undefined {
      if (present) return -2n;
      return undefined;
    }
    export function retain(value: Int128): Int128 { return value; }
  `, ["minimum", "maximum", "words", "optional", "retain"], (program, options, target) => {
    const carriers = program.modules.flatMap(({ bodies }) => bodies.flatMap(body => body.kind !== "selected" ? []
      : body.mir.constants.map(constant => program.index.types.terms[constant.type]).flatMap(term =>
        term?.kind === "primitive" && (term.primitive === "int128" || term.primitive === "uint128") ? [term.primitive] : [])));
    assert.equal(carriers.includes("int128"), true);
    assert.equal(carriers.includes("uint128"), true);
    return target.handoff(program, options);
  }, [], { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.match(artifact.text, /new global::System\.UInt128\(1UL, 3UL\)/u);
  assert.match(artifact.text, /new global::System\.Int128\(9223372036854775808UL, 0UL\)/u);
  assert.doesNotMatch(artifact.text, /BigInteger|\.Parse\(|\(double\)/u);
  assert.equal(runNative(artifact, `
    System.Int128 kept = Module.retain(System.Int128.MaxValue);
    System.Console.Write(kept == System.Int128.MaxValue && Module.minimum() == System.Int128.MinValue
      && Module.maximum() == System.UInt128.MaxValue && Module.words() == new System.UInt128(1UL, 3UL)
      && Module.optional(false) is null && Module.optional(true) == (System.Int128)(-2));
  `, { nullable: true }), "True");
});

test("128-bit native literal admission rejects overflows before the C# receiver", async () => {
  for (const [carrier, expression, code] of [
    ["Int128", "-170141183460469231731687303715884105729n", "TSONIC_NATIVE_STORAGE_LITERAL_INEXACT"],
    ["Int128", "170141183460469231731687303715884105728n", "TSONIC_INCOMPATIBLE_NATIVE_FLOW"],
    ["UInt128", "340282366920938463463374607431768211456n", "TSONIC_INCOMPATIBLE_NATIVE_FLOW"],
    ["UInt128", "-1n", "TSONIC_NATIVE_STORAGE_LITERAL_INEXACT"],
  ]) {
    const result = await compileReflectedSource(`
      import type { ${carrier} } from "@tsonic/csharp/types.js";
      export function refused(): ${carrier} { return ${expression}; }
    `, ["refused"], () => assert.fail("an out-of-range native literal reached C#"));
    assert.equal(result.kind, "refused");
    assert.deepEqual(result.diagnostics.map(row => row.code.rendered), [code], `${carrier}: ${expression}`);
  }
});
