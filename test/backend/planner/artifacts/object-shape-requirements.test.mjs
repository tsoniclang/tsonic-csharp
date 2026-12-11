import assert from "node:assert/strict";
import test from "node:test";

import {
  csharpDelegateTargetType,
  csharpObjectShapeMemberContractKey,
  csharpPropertySourceMemberKey,
  targetTypeRefKey,
} from "../../../../dist/target-model/types/index.js";
import {
  createCsharpArtifactGraph,
} from "../../../../dist/backend/planner/artifacts/index.js";

test("nested target-owned object shapes retain the required JSON capability", () => {
  const innerType = { kind: "target-named", id: "Example.Inner" };
  const outerType = { kind: "target-named", id: "Example.Outer" };
  const inner = {
    targetType: innerType,
    members: [{
      sourceKey: csharpPropertySourceMemberKey("value"),
      sourceName: "value",
      targetName: "value",
      memberKind: "property",
      type: { kind: "source-primitive", name: "string" },
    }],
  };
  const outer = {
    targetType: outerType,
    members: [{
      sourceKey: csharpPropertySourceMemberKey("inner"),
      sourceName: "inner",
      targetName: "inner",
      memberKind: "property",
      type: innerType,
    }],
  };
  const shapes = new Map([
    [targetTypeRefKey(innerType), inner],
    [targetTypeRefKey(outerType), outer],
  ]);
  const artifacts = createCsharpArtifactGraph({
    ast: {},
    navigation: {},
    objectShapes: {
      resolveTarget(type) {
        return type === undefined
          ? undefined
          : shapes.get(targetTypeRefKey(type));
      },
    },
  });

  assert.deepEqual(artifacts.registerObjectShape(outer, "synthetic"), {
    kind: "accepted",
  });
  assert.deepEqual(
    artifacts.requireObjectShapeCapability(
      undefined,
      outerType,
      {},
      "json-serialization",
      "object-shape",
    ),
    { kind: "accepted" },
  );

  const shapesByType = artifacts.objectShapeArtifacts();
  assert.equal(shapesByType.length, 2);
  for (const fact of [inner, outer]) {
    const row = shapesByType.find(candidate => candidate.fact === fact);
    assert.ok(row);
    assert.deepEqual(row.capabilities, ["json-serialization"]);
  }
});

test("object-shape receiver requirements strengthen one exact generated type surface monotonically", () => {
  const method = {
    sourceKey: csharpPropertySourceMemberKey("read"),
    sourceName: "read",
    targetName: "read",
    memberKind: "method",
    type: csharpDelegateTargetType(
      "System.Func",
      [],
      { kind: "source-primitive", name: "int32" },
    ),
  };
  const shape = {
    targetType: { kind: "target-named", id: "Example.Counter" },
    members: [method],
  };
  const artifacts = createCsharpArtifactGraph({
    ast: {},
    navigation: {},
    objectShapes: { resolveTarget() { return shape; } },
  });

  assert.deepEqual(artifacts.registerObjectShape(shape, "synthetic"), {
    kind: "accepted",
  });
  assert.equal(artifacts.objectShapeMethodUsesReceiver(shape, method), false);

  assert.deepEqual(
    artifacts.requireObjectShapeMethodReceiver(shape, method),
    { kind: "accepted" },
  );
  assert.equal(artifacts.objectShapeMethodUsesReceiver(shape, method), true);
  assert.deepEqual(
    artifacts.requireObjectShapeMethodReceiver(shape, method),
    { kind: "accepted" },
  );
  assert.equal(artifacts.objectShapeArtifacts().length, 1);
  assert.deepEqual(
    artifacts.objectShapeArtifacts()[0]?.receiverBoundMethodKeys,
    [csharpObjectShapeMemberContractKey(method)],
  );

  assert.match(
    artifacts.requireObjectShapeMethodReceiver(shape, {
      ...method,
      sourceKey: csharpPropertySourceMemberKey("other"),
      sourceName: "other",
    }).reason,
    /exact method member/u,
  );
});
