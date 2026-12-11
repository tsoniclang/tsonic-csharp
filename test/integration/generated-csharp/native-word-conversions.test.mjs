import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource } from "../../helpers/native-source-package.mjs";

test("the combined native-word source cannot use type assertions as checked integer conversions", async () => {
  const original = `
import type { short as int16, int as int32, long as int64, nint as nativeInt, nuint as nativeUint,
  byte as uint8, ushort as uint16, ulong as uint64 } from "@tsonic/csharp/types.js";
let reads: int32 = 0;
function read(): int32 { reads += 1; return 7; }
function unsigned(value: int32): nativeUint { return value as nativeUint; }
function signed(value: nativeUint): nativeInt { return value as nativeInt; }
function fromNumber(value: number): nativeUint { return value as nativeUint; }
function signedNumber(value: number): nativeInt { return value as nativeInt; }
function fromByte(value: uint8): nativeUint { return value; }
function fromWord(value: uint16): nativeUint { return value; }
function fromSigned(value: int16): nativeInt { return value; }
function optional(value: uint16 | undefined): nativeUint | undefined { return value; }
export function run(): boolean {
  const selected = unsigned(read());
  const index = "prefix:suffix".indexOf(":");
  const end: nativeUint = index as nativeUint;
  const start: nativeUint = end + 1;
  const length: uint16 = 65535;
  const scaled: nativeUint = (64 * 1024) * 1024;
  const scaledWide: uint64 = 64n * 1024n * 1024n;
  const exactWide: nativeUint = 9007199254740993 + 2;
  const quotient: int64 = -7n / 2n;
  let cursor: nativeUint = 2;
  cursor += fromWord(length);
  return selected === 7 && reads === 1 && signed(selected) === 7 &&
    fromNumber(0) === 0 && fromNumber(65535) === 65535 && signedNumber(-32768) === -32768 &&
    fromByte(255) === 255 && fromWord(length) === 65535 && fromSigned(-32768) === -32768 &&
    cursor === 65537 && end === 6 && start === 7 && scaled === 67108864 &&
    scaledWide === 67108864n && exactWide === 9007199254740995 && quotient === -3n &&
    optional(undefined) === undefined && optional(65535) === 65535;
}
`;
  const options = { kind: "record", fields: [["properties", { kind: "record", fields: [["PlatformTarget", "x64"]] }]] };
  const compiled = await compileReflectedSource(original, ["run"], () => assert.fail("A type assertion generated a native conversion."),
    [], { library: "es5", options });
  assert.equal(compiled.kind, "refused");
  const assertions = [...original.matchAll(/(?:index|value) as native(?:Int|Uint)/gu)];
  assert.equal(assertions.length, 5);
  assert.deepEqual(compiled.diagnostics.map(row => [row.code.rendered, row.site.origin.start, row.site.origin.length]),
    assertions.map(row => ["TSONIC_INCOMPATIBLE_NATIVE_FLOW", row.index, row[0].length]));
});
