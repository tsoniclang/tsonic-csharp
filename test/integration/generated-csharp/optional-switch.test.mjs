import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

const optionalSwitchSource = `
import type { int as int32, long as int64, ulong as uint64 } from "@tsonic/csharp/types.js";
let reads: int32 = 0;
function observed(value: string | null | undefined): string | null | undefined { reads++; return value; }
function count(): int32 { return reads; }
function selected(value: string | null | undefined): int32 {
  switch (observed(value)) {
    case observed("one"): return 1;
    default: return 0;
    case observed(undefined): return -1;
    case observed("two"): return 2;
  }
}
export function literal(value: string | undefined): int32 {
  switch (value) {
    case "one": return 1;
    case "two": return 2;
    case "": return 3;
    default: return 0;
  }
}
function grouped(value: string | null | undefined): int32 {
  let total: int32 = 0;
  switch (value) {
    case undefined: total += 1;
    case "": total += 2; break;
    default: total = -1;
  }
  return total;
}
function nullable(value: string | null | undefined): boolean {
  switch (value) { case null: return true; default: return false; }
}
function boolean(value: boolean | undefined): int32 {
  switch (value) { case false: return 1; case true: return 2; default: return 0; }
}
function throughdefault(value: boolean | undefined): int32 {
  let total: int32 = 0;
  switch (value) { case false: total += 1; default: total += 2; case true: total += 4; }
  return total;
}
function signed(value: int64 | undefined): int32 {
  switch (value) { case 9007199254740993n: return 1; case undefined: return 2; default: return 0; }
}
function unsigned(value: uint64 | undefined): int32 {
  switch (value) { case 18446744073709551615n: return 1; case undefined: return 2; default: return 0; }
}
function quotient(numerator: number, denominator: number): number { return numerator / denominator; }
function floating(value: number | undefined): int32 {
  switch (value) { case quotient(0, 0): return 1; case 0: return 2; default: return 3; }
}
export function run(): boolean {
  if (selected("one") !== 1 || count() !== 2 || selected("two") !== 2 || count() !== 6 ||
      selected(undefined) !== -1 || count() !== 9 || selected(null) !== -1 || count() !== 12 ||
      selected("missing") !== 0 || count() !== 16) return false;
  const exact: int64 = 9007199254740993n;
  const maximum: uint64 = 18446744073709551615n;
  return literal("one") === 1 && literal("two") === 2 && literal("") === 3 && literal(undefined) === 0 &&
    grouped(undefined) === 3 && grouped(null) === 3 && grouped("") === 2 && grouped("missing") === -1 &&
    nullable(null) && nullable(undefined) && !nullable("") &&
    boolean(false) === 1 && boolean(true) === 2 && boolean(undefined) === 0 &&
    throughdefault(false) === 7 && throughdefault(undefined) === 6 && throughdefault(true) === 4 &&
    signed(exact) === 1 && signed(exact - 1n) === 0 && signed(undefined) === 2 &&
    unsigned(maximum) === 1 && unsigned(maximum - 1n) === 0 && unsigned(undefined) === 2 &&
    floating(quotient(0, 0)) === 3 && floating(-0) === 2 && floating(undefined) === 3;
}
`;

const handoff = (program, options, target) => target.handoff(program, options);

for (const library of ["native", "es5"]) {
  test(`optional switch preserves native equality and ordered effects on ${library}`, { timeout: 300_000 }, async () => {
    const result = await compileReflectedSource(optionalSwitchSource, ["run", "literal"], handoff, [], { library });
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const module = result.value.artifacts.find(artifact => artifact.path === "Module.cs");
    assert.ok(module);
    assert.equal(runNative(module, `
      System.Func<string?, int> selected = Module.literal;
      System.Console.Write($"{Module.run()}:{selected(null)}:{selected("")}:{selected("two")}");
    `, { nullable: true }), "True:0:3:2");
  });
}

test("authored exact integer operands wrap only in the selected fixed-width domain", async () => {
  const source = `import type { uint, ulong } from "@tsonic/csharp/types.js";
    export function add32(value: uint): uint { return value + 1; }
    export function times32(value: uint): uint { return value * 2; }
    export function subtract32(value: uint): uint { return value - 1; }
    export function add64(value: ulong): ulong { return value + 1n; }
    export function times64(value: ulong): ulong { return value * 2n; }
    export function subtract64(value: ulong): ulong { return value - 1n; }
  `;
  const result = await compileReflectedSource(source, ["add32", "times32", "subtract32", "add64", "times64", "subtract64"], handoff);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const module = result.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.ok(module);
  assert.equal(runNative(module, `
    System.Console.Write($"{Module.add32(uint.MaxValue)}:{Module.times32(2147483649U)}:{Module.subtract32(0U)}:");
    System.Console.Write($"{Module.add64(ulong.MaxValue)}:{Module.times64(9223372036854775809UL)}:{Module.subtract64(0UL)}");
  `), "0:2:4294967295:0:2:18446744073709551615");
});

test("a selected native use fits the literal before applying its authored sign", async () => {
  const source = `import type { int } from "@tsonic/csharp/types.js";
    function saved(value: number | undefined): number | undefined { return value; }
    export function negativeZero(): number | undefined { return saved(-(0)); }
    export function negativeOne(value: int): int { value = -(1); return value; }
    export function initialized(): int { const value: int = -1; return value; }
  `;
  const result = await compileReflectedSource(source, ["negativeZero", "negativeOne", "initialized"], handoff);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const module = result.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.ok(module);
  assert.equal(runNative(module, `
    System.Console.Write($"{System.BitConverter.DoubleToUInt64Bits(Module.negativeZero() ?? 1D):X16}:{Module.negativeOne(9)}:{Module.initialized()}");
  `, { nullable: true }), "8000000000000000:-1:-1");

  for (const [carrier, expression, code, token] of [
    ["long", "value - 9223372036854775808n", "TSONIC_NATIVE_STORAGE_LITERAL_INEXACT", "9223372036854775808n"],
    ["ulong", "value - 18446744073709551616n", "TSONIC_NATIVE_STORAGE_LITERAL_INEXACT", "18446744073709551616n"],
    ["int", "-value", "TSONIC_INCOMPATIBLE_NATIVE_FLOW", "-value"],
  ]) {
    const parameter = carrier === "int" ? "number" : carrier;
    const authored = `import type { ${carrier} } from "@tsonic/csharp/types.js";
      export function invalid(value: ${parameter}): ${carrier} { return ${expression}; }`;
    const refused = await compileReflectedSource(authored, ["invalid"], () => assert.fail("A refused source cannot reach native emission."));
    assert.equal(refused.kind, "refused");
    assert.deepEqual(refused.diagnostics.map(row => [row.code.rendered, row.site.origin.start, row.site.origin.length]),
      [[code, authored.indexOf(token), token.length]]);
  }
});
