import assert from "node:assert/strict";
import test from "node:test";
import { csharpSourcePrimitiveTargetType } from "../../../dist/target-model/types/scalar-types.js";
import { snapshotCsharpTargetTypes } from "../../../dist/target-model/types/snapshot.js";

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
