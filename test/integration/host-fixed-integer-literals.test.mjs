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

test("a checked bigint assertion selects only the actual lexical value", async () => {
  const source = `
    import type { Int128, long } from "@tsonic/csharp/types.js";
    export const asserted = 3n as long;
    export const asserted128 = -170141183460469231731687303715884105728n as Int128;
    export function stored(value: long): long { return value as Int128; }
    export function sequenced(value: long): long {
      const result = ((value = -2n), 7n) as long;
      return value + result;
    }
  `;
  const result = await compileReflectedSource(source, ["asserted", "asserted128", "stored", "sequenced"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.equal(runNative(artifact, `
    long stored = Module.stored(long.MaxValue);
    System.Console.Write(Module.asserted == 3 && Module.asserted128 == System.Int128.MinValue
      && stored == long.MaxValue && Module.sequenced(100) == 5);
  `), "True");

  const literal = "-170141183460469231731687303715884105729n";
  const outside = source.replace("-170141183460469231731687303715884105728n", literal);
  const denied = await compileReflectedSource(outside, ["asserted128"],
    () => assert.fail("an out-of-range signed bigint assertion reached the C# receiver"));
  assert.equal(denied.kind, "refused");
  assert.deepEqual(denied.diagnostics.map(row => [row.code.rendered, row.site.origin.start]),
    [["TSONIC_NATIVE_STORAGE_LITERAL_INEXACT", outside.indexOf(literal)]]);
});

test("exported fixed integers and their array stay fixed alongside an explicit arbitrary-precision value", async () => {
  const source = `
    import type { Int128, UInt128, long, ulong } from "@tsonic/csharp/types.js";
    export const signed: long = 1n;
    export const negative: long = -2n;
    export const minimum: long = -9223372036854775808n;
    export const unsigned: ulong = 18446744073709551615n;
    export const signed128: Int128 = -170141183460469231731687303715884105728n;
    export const unsigned128: UInt128 = 340282366920938463463374607431768211455n;
    export const asserted = 3n as long;
    export const asserted128 = -170141183460469231731687303715884105728n as Int128;
    export const values: long[] = [4n, 5n];
    export const broad: bigint = 6n;
  `;
  const entries = ["signed", "negative", "minimum", "unsigned", "signed128", "unsigned128", "asserted", "asserted128", "values", "broad"];
  const result = await compileReflectedSource(source, entries, (program, options, target) => {
    const placed = program.modules.flatMap(module => module.bodies).some(body => body.kind === "selected" &&
      body.mir.blocks.some(({ terminator }) => {
        if (terminator.kind !== "call" || terminator.destination === null || terminator.callee.kind !== "body") return false;
        const place = body.mir.places[terminator.destination];
        const term = program.index.types.terms[place.storage];
        return place.base.kind === "static" && place.base.definition.endsWith(";values]")
          && term?.kind === "array" && program.index.types.terms[term.element]?.primitive === "int64";
      }));
    assert.equal(placed, true);
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.match(artifact.text, /public static global::System\.Numerics\.BigInteger broad\b/u);
  assert.match(artifact.text, /new global::System\.Numerics\.BigInteger\(6L\)/u);
  assert.doesNotMatch(artifact.text, /\.Parse\(|\(double\)/u);
  assert.equal(runNative(artifact, `
    long[] values = Module.values;
    long signed = Module.signed, negative = Module.negative, minimum = Module.minimum, asserted = Module.asserted;
    ulong unsigned = Module.unsigned;
    System.Int128 signed128 = Module.signed128, asserted128 = Module.asserted128;
    System.UInt128 unsigned128 = Module.unsigned128;
    System.Numerics.BigInteger broad = Module.broad;
    System.Console.Write(signed == 1 && negative == -2 && minimum == long.MinValue
      && unsigned == ulong.MaxValue && signed128 == System.Int128.MinValue
      && unsigned128 == System.UInt128.MaxValue && asserted == 3 && asserted128 == System.Int128.MinValue && broad == 6
      && object.ReferenceEquals(values, Module.values) && values.Length == 2 && values[0] == 4 && values[1] == 5);
  `, { nullable: true }), "True");
});

for (const library of ["native", "es5"]) test(`bigint literals, storage and comparisons keep every bit on ${library}`, async () => {
  const source = `
    const saved = 9n;
    class Counter {
      static exact(value = 9007199254740993n): bigint { return value; }
    }
    export function defaults(): boolean {
      return Counter.exact() === 9007199254740993n && Counter.exact(7n) === 7n && 7n < saved;
    }
    export function positive(): bigint { return 340282366920938463463374607431768211456123n; }
    export function negative(): bigint { return -340282366920938463463374607431768211456123n; }
    export function boundary(): bigint { return -18446744073709551616n; }
    export function word(): bigint { return 18446744073709551615n; }
    export function distinguish(value: bigint): boolean { return value > 9007199254740992n; }
    export function category(value: bigint): string { return typeof value; }
  `;
  const result = await compileReflectedSource(source,
    ["defaults", "positive", "negative", "boundary", "word", "distinguish", "category"],
    (program, options, target) => target.handoff(program, options), [], { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.doesNotMatch(artifact.text, /\.Parse\(|\bdouble\b|new byte\[|\bobject\b/u);
  assert.match(artifact.text, /new global::System\.Numerics\.BigInteger\(18446744073709551615UL\)/u);
  assert.equal(runNative(artifact, `
    var wide = (System.Numerics.BigInteger.One << 128) * 1000 + 123;
    System.Console.Write(Module.defaults() && Module.positive() == wide && Module.negative() == -wide
      && Module.boundary() == -(System.Numerics.BigInteger.One << 64) && Module.word() == ulong.MaxValue
      && Module.distinguish(9007199254740993L) && !Module.distinguish(9007199254740992L)
      && Module.category(wide) == "bigint");
  `, { nullable: true }), "True");
});

test("a supplied absence is not an omitted bigint initializer or representable as a required bigint", async () => {
  const result = await compileReflectedSource(`
    class Counter { static exact(value = 9007199254740993n): bigint { return value; } }
    export function run(): bigint { return Counter.exact(undefined); }
  `, ["run"], () => assert.fail("No legal native value crossed the boundary."));
  assert.equal(result.kind, "refused");
  assert.deepEqual(result.diagnostics.map(row => row.code.rendered), ["TSONIC_NO_APPLICABLE_NATIVE_CANDIDATE"]);
});
