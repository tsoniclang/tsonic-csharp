import type { CsharpObjectShapeProjection } from "../../../target-model/types/index.js";
import { targetTypeRefKey } from "../../../target-model/types/index.js";

export function objectShapeProjectionKey(
  projection: CsharpObjectShapeProjection,
): string {
  return encodeContractParts(objectShapeProjectionContractParts(projection));
}

function objectShapeProjectionContractParts(
  projection: CsharpObjectShapeProjection,
): readonly string[] {
  return [
    projection.kind,
    targetTypeRefKey(projection.resultType),
    ...projection.propertyOrder,
    ...(projection.kind === "assign"
      ? [
          targetTypeRefKey(projection.sourceShape.targetType),
          ...projection.assignments.flatMap((assignment) => [
            assignment.sourceName,
            assignment.targetName,
          ]),
        ]
      : []),
  ];
}

function encodeContractParts(parts: readonly string[]): string {
  return parts.map((part) => `${part.length}:${part}`).join("");
}
