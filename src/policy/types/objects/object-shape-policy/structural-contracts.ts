import type { CsharpObjectShapeFact, CsharpObjectShapeMemberFact, CsharpTargetNamedTypeRef } from "../../../../target-model/types/model.js";
import { csharpSourceMemberKeyParts } from "../../../../target-model/types/source-member-keys.js";
import { createStructuralObjectShapeTarget } from "./construction.js";

type PropertyHeader = Omit<CsharpObjectShapeMemberFact, "type">;

export function structuralPropertyTemplate<Value>(values: readonly Value[], header: (value: Value) => PropertyHeader) {
  const ordered = values.map(value => {
    const member = header(value);
    return { value, member, key: JSON.stringify(csharpSourceMemberKeyParts(member.sourceKey)) };
  }).sort((left, right) => left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
  const members = ordered.map(row => row.member);
  const declaration = JSON.stringify(members.map(member => [member.sourceKey, member.optional === true,
    member.readonly === true, member.accessor ?? null]));
  const names = new Set(members.map(member => member.targetName));
  const templateMembers: CsharpObjectShapeMemberFact[] = members.map((member, index) => {
    const stem = `Property${index}`;
    let name = stem;
    for (let suffix = 1; names.has(name); ++suffix) name = `${stem}_${suffix}`;
    names.add(name);
    return { ...member, type: { kind: "type-parameter", identity: JSON.stringify(["structural-property", declaration, index]), name } };
  });
  const targetType = createStructuralObjectShapeTarget(templateMembers, undefined, true);
  if (targetType.kind !== "target-named") throw new Error("A nonempty structural contract lost its native interface identity.");
  const covariantTypeParameterIdentities = templateMembers.flatMap(member =>
    (member.readonly === true || member.accessor?.setter === false) && member.type.kind === "type-parameter"
      ? [member.type.identity] : []);
  return { targetType, members: templateMembers, covariantTypeParameterIdentities, values: ordered.map(row => row.value) };
}

export function parameterizeCsharpStructuralContract(shape: CsharpObjectShapeFact): CsharpObjectShapeFact {
  if (shape.targetType.kind !== "target-named" || (shape.targetType as CsharpTargetNamedTypeRef).csharpStructuralContract !== true || shape.members.length === 0 ||
    shape.members.some(member => member.memberKind !== "property" || member.bound === true) ||
    (shape.implements?.length ?? 0) !== 0) return shape;
  const { targetType, members, covariantTypeParameterIdentities, values } = structuralPropertyTemplate(shape.members, member => member);
  return { ...shape, targetType: { ...targetType, typeArguments: values.map(member => member.type) },
    covariantTypeParameterIdentities, declarationTemplate: { targetType, members, covariantTypeParameterIdentities } };
}
