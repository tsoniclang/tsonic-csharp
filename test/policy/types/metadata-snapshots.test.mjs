import assert from "node:assert/strict";
import test from "node:test";
import { snapshotCsharpMetadata } from "../../../dist/target-model/metadata/immutable.js";
import { snapshotCsharpTargetTypes } from "../../../dist/target-model/types/snapshot.js";

const integer = { kind: "source-primitive", name: "int32" };

test("immutable metadata rejects executable, cyclic and oversized data without evaluating it", () => {
  let reads = 0;
  const accessor = { get value() { reads += 1; return 1; } };
  const cyclic = {};
  cyclic.self = cyclic;
  for (const bad of [accessor, cyclic, [undefined, () => 0], new Array(0xffff_ffff), { [Symbol()]: 1 }]) {
    assert.throws(() => snapshotCsharpMetadata(bad), TypeError);
  }
  assert.equal(reads, 0);
  const shared = { value: 1 };
  const snapshot = snapshotCsharpMetadata([shared, shared]);
  assert.equal(snapshot[0], snapshot[1]);
  assert.notEqual(snapshot[0], shared);
  assert.ok(Object.isFrozen(snapshot[0]));
  assert.deepEqual(snapshotCsharpMetadata([NaN, Infinity]), [NaN, Infinity]);
});

test("type snapshots preserve exact source identities without executing nested metadata", () => {
  const identity = Object.create({ compilerOwned: true });
  identity.self = identity;
  let reads = 0;
  const carrier = { kind: "target-named", id: "test.Factory", csharpClassFactory: { declaration: identity, instance: integer } };
  const [snapshot] = snapshotCsharpTargetTypes([carrier]);
  assert.equal(snapshot.csharpClassFactory.declaration, identity);
  assert.notEqual(snapshot.csharpClassFactory, carrier.csharpClassFactory);
  assert.ok(Object.isFrozen(snapshot.csharpClassFactory));
  const accessor = { get declaration() { reads += 1; return identity; }, instance: integer };
  const deep = { ...carrier, csharpClassFactory: accessor };
  assert.throws(() => snapshotCsharpTargetTypes([deep]), TypeError);
  assert.equal(reads, 0);
  const cyclic = { ...carrier };
  cyclic.csharpBaseType = cyclic;
  assert.throws(() => snapshotCsharpTargetTypes([cyclic]), TypeError);
  let excessive = integer;
  for (let index = 0; index < 130; index += 1) excessive = { kind: "array", element: excessive };
  assert.throws(() => snapshotCsharpTargetTypes([excessive]), /budget/u);
});
