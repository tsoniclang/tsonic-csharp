import type { Node } from "@tsonic/tsts";
import type { TargetDiagnostic } from "@tsonic/target-api/artifacts";
import type { CsharpObjectShapeFact, TargetTypeRef } from "../../../../target-model/types/model.js";
import type { CsharpExpression, CsharpObjectInitializerAssignment } from "../../../target-ast/roslyn/index.js";
import type { CsharpPlanningContext } from "../../context.js";
import { requireCsharpIdentifier, unsupportedNodeDiagnostic } from "../../diagnostics.js";
import type { DestructuringPlannerState } from "../../bindings/binding-state.js";
import { getCsharpLocalBindingName } from "../../bindings/binding-state.js";
import { csharpCapturedBindingExpression, csharpCaptureFrameExpression } from "../../bindings/capture-storage.js";

interface ObjectCaptureField {
  readonly name: string;
  readonly type: TargetTypeRef;
  readonly declarations: readonly { readonly declaration: Node; readonly member?: string }[];
  readonly frameScope?: Node;
}

function objectCaptureFields(shape: CsharpObjectShapeFact, input: CsharpPlanningContext): readonly ObjectCaptureField[] {
  const fields: ObjectCaptureField[] = [];
  const frames = new Map<Node, number>();
  for (const capture of shape.methodImplementation?.captures ?? []) {
    const selected = input.program.captureStorage.binding(capture.declaration);
    if (selected === undefined) {
      fields.push({ name: capture.fieldName, type: input.program.captureStorage.physicalType(capture.declaration, capture.type),
        declarations: [{ declaration: capture.declaration }] });
      continue;
    }
    const index = frames.get(selected.frame.scope);
    const binding = { declaration: capture.declaration, member: selected.fieldName };
    if (index !== undefined) {
      const field = fields[index]!;
      fields[index] = { ...field, declarations: [...field.declarations, binding] };
    } else {
      frames.set(selected.frame.scope, fields.length);
      fields.push({ name: capture.fieldName, type: selected.frame.shape.targetType,
        frameScope: selected.frame.scope, declarations: [binding] });
    }
  }
  return fields;
}

export function planCsharpObjectCaptureAssignments(
  shape: CsharpObjectShapeFact, input: CsharpPlanningContext, diagnostics: TargetDiagnostic[], state?: DestructuringPlannerState,
): readonly CsharpObjectInitializerAssignment[] | undefined {
  const assignments: CsharpObjectInitializerAssignment[] = [];
  for (const field of objectCaptureFields(shape, input)) {
    const declaration = field.declarations[0]!.declaration;
    let expression: CsharpExpression | undefined;
    if (field.frameScope !== undefined) {
      const forwarded = input.scope.capturedBindings?.get(declaration);
      expression = input.scope.captureFrames?.get(field.frameScope) ?? (forwarded?.kind === "SimpleMemberAccessExpression"
        ? forwarded.receiver : csharpCaptureFrameExpression(field.frameScope, input, state));
    } else {
      const name = input.program.source.ast.name(declaration);
      expression = csharpCapturedBindingExpression(declaration, input, state) ?? (name === undefined ? undefined : {
        kind: "IdentifierName", name: getCsharpLocalBindingName(name, input, state) ??
          requireCsharpIdentifier(input.program.source.ast.text(name), diagnostics, "Captured binding"),
      });
    }
    if (expression === undefined) {
      diagnostics.push(unsupportedNodeDiagnostic(declaration, "A captured object method binding has no sealed native storage access."));
      return undefined;
    }
    assignments.push({ kind: "AssignmentExpression", name: field.name, expression });
  }
  return assignments;
}
