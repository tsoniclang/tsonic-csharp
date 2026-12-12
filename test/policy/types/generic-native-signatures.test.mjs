import assert from "node:assert/strict";
import test from "node:test";
import { inferCsharpTargetTypeParameterBindings, substituteObjectShapeFactTargetTypeParameters } from "../../../dist/target-model/types/substitution.js";

const byte = { kind: "source-primitive", name: "uint8" };
const integer = { kind: "source-primitive", name: "int32" };
const parameter = { kind: "type-parameter", identity: "Element", name: "Element" };
const arm = (name, argument) => ({ kind: "target-named", id: name, typeArguments: [argument] });

test("generic native signatures must agree on the exact carrier of repeated parameters", () => {
  const parameters = new Set(["Element"]);
  const pair = (left, right) => ({ kind: "target-named", id: "Pair", typeArguments: [left, right] });
  const pattern = pair(arm("Value", parameter), arm("Pointer", parameter));
  const match = actual => inferCsharpTargetTypeParameterBindings(pattern, actual, parameters);
  assert.deepEqual(match(pair(arm("Value", byte), arm("Pointer", byte))), new Map([["Element", byte]]));
  assert.equal(match(pair(arm("Value", byte), arm("Pointer", integer))), undefined);
  assert.equal(match(pair(arm("Foreign", byte), arm("Pointer", byte))), undefined);
});

test("shape substitution keeps one symbolic declaration through multiple instantiations", () => {
  const declaration = {};
  const original = { targetType: arm("Value", parameter), members: [{
    sourceName: "value", sourceKey: { kind: "property", name: "value" },
    sourceDeclarations: [declaration], targetName: "value", memberKind: "property", type: parameter,
  }] };
  const renamed = substituteObjectShapeFactTargetTypeParameters(original, new Map([["Element", { kind: "type-parameter", identity: "Item", name: "Item" }]]));
  const selected = substituteObjectShapeFactTargetTypeParameters(renamed, new Map([["Item", byte]]));
  assert.equal(selected.declarationTemplate, original);
  assert.deepEqual(selected.targetType, arm("Value", byte));
  assert.deepEqual(selected.members[0].type, byte);
  assert.equal(selected.members[0].sourceDeclarations[0], declaration);
  assert.deepEqual(original.members[0].type, parameter);
});
