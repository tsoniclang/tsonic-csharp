import assert from "node:assert/strict";
import test from "node:test";
import { csharpBindingDefaultCarrier } from "../../../dist/target-model/types/binding-normalization.js";
import { csharpNullableTargetType } from "../../../dist/target-model/types/nullable.js";
import { csharpSourcePrimitiveTargetType, csharpStringTargetType } from "../../../dist/target-model/types/index.js";
import { snapshotCsharpTargetTypes } from "../../../dist/target-model/types/snapshot.js";

test("binding defaults preserve nullable fallback storage and native generic payloads", () => {
  for (const value of [csharpSourcePrimitiveTargetType("int64"), csharpStringTargetType(),
    { kind: "type-parameter", name: "Value", identity: "source:Value" }]) {
    const nullable = csharpNullableTargetType(value);
    assert.deepEqual(csharpBindingDefaultCarrier(nullable, value), value);
    assert.deepEqual(csharpBindingDefaultCarrier(nullable, nullable), nullable);
    assert.deepEqual(csharpBindingDefaultCarrier(value, nullable), nullable);
  }
});

test("C# type metadata accepts a native pointer and refuses lifetime and associated-type carriers", () => {
  const integer = csharpSourcePrimitiveTargetType("int32");
  const pointer = { kind: "pointer", pointee: integer, mutability: "target-defined" };
  assert.deepEqual(snapshotCsharpTargetTypes([pointer]), [pointer]);
  for (const unsupported of [{ kind: "lifetime", name: "scope" }, { kind: "associated-type", name: "Item", owner: integer }]) {
    const expected = /requires bounded valid carriers/;
    assert.throws(() => snapshotCsharpTargetTypes([unsupported]), expected);
    assert.throws(() => snapshotCsharpTargetTypes([{ ...pointer, pointee: unsupported }]), expected);
  }
});
