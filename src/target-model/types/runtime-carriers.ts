import type { CsharpTargetNamedTypeRef, TargetTypeRef } from "./model.js";
import { csharpQualifiedTypeRenderShape } from "./render-shapes.js";
import { csharpTargetNamedType } from "./factories.js";
import { csharpNullableReferenceTargetType, getCsharpNullableElementTargetType } from "./nullable.js";
import { getCsharpGenericOptionalParts } from "./projections.js";

export function csharpAnyTargetType(): CsharpTargetNamedTypeRef {
  return csharpTsValueTargetType();
}

export function csharpEmptyObjectTargetType(): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType("Tsonic.CSharp.Runtime.EmptyObject", undefined,
    csharpQualifiedTypeRenderShape("Tsonic.CSharp.Runtime", "EmptyObject"));
}

export function isCsharpEmptyObjectTargetType(type: TargetTypeRef): boolean {
  return type.kind === "target-named" && type.id === "Tsonic.CSharp.Runtime.EmptyObject" &&
    (type.typeArguments?.length ?? 0) === 0;
}

export function csharpTsValueTargetType(): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType(
    "Tsonic.CSharp.Runtime.TsValue",
    undefined,
    csharpQualifiedTypeRenderShape("Tsonic.CSharp.Runtime", "TsValue"),
    {
      valueType: true,
      absorbsNullish: true,
      jsValueCarrier: true,
    },
  );
}

export function csharpTsThrownValueExceptionTargetType(): TargetTypeRef {
  return csharpTargetNamedType("Tsonic.CSharp.Runtime.TsThrownValueException", undefined, csharpQualifiedTypeRenderShape("Tsonic.CSharp.Runtime", "TsThrownValueException"), {
    throwable: true,
  });
}

export function csharpAbsenceTargetType(): TargetTypeRef {
  return csharpNullableReferenceTargetType(csharpTargetNamedType(
    "csharp.native.absence", undefined, { kind: "predefined", name: "object" },
    { absorbsNullish: true },
  ));
}

export function csharpRuntimeLocationTargetType(
  pointee: TargetTypeRef,
): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType(
    "Tsonic.CSharp.Runtime.Location`1",
    [pointee],
    csharpQualifiedTypeRenderShape("Tsonic.CSharp.Runtime", "Location"),
  );
}

export function csharpRuntimeRecordFieldTargetType(pointee: TargetTypeRef): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType("Tsonic.CSharp.Runtime.RecordField`1", [pointee],
    csharpQualifiedTypeRenderShape("Tsonic.CSharp.Runtime", "RecordField"), { valueType: true });
}

export function csharpRuntimeRawPointerTargetType(): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType(
    "Tsonic.CSharp.Runtime.RawPointer",
    undefined,
    csharpQualifiedTypeRenderShape("Tsonic.CSharp.Runtime", "RawPointer"),
  );
}

export function csharpRuntimeNativeLocationTargetType(): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType("Tsonic.CSharp.Runtime.NativeLocation", undefined,
    csharpQualifiedTypeRenderShape("Tsonic.CSharp.Runtime", "NativeLocation"));
}

export function csharpRuntimeNativeLayoutTargetType(pointee?: TargetTypeRef): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType(pointee === undefined ? "Tsonic.CSharp.Runtime.NativeLayout" : "Tsonic.CSharp.Runtime.NativeLayout`1",
    pointee === undefined ? undefined : [pointee], csharpQualifiedTypeRenderShape("Tsonic.CSharp.Runtime", "NativeLayout"));
}

export function csharpRuntimeNativeArrayTargetType(pointee: TargetTypeRef): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType("Tsonic.CSharp.Runtime.NativeArray`1", [pointee],
    csharpQualifiedTypeRenderShape("Tsonic.CSharp.Runtime", "NativeArray"));
}

export function csharpRuntimeLocationPointee(
  type: TargetTypeRef | undefined,
): TargetTypeRef | undefined {
  return type?.kind === "target-named" &&
      type.id === "Tsonic.CSharp.Runtime.Location`1" &&
      type.typeArguments?.length === 1
    ? type.typeArguments[0]
    : undefined;
}

export function isCsharpJsValueTargetType(
  type: TargetTypeRef | undefined,
): boolean {
  return type?.kind === "target-named" &&
    (type as CsharpTargetNamedTypeRef).csharpJsValueCarrier === true;
}

export function isCsharpClosedJsonRuntimeLeaf(
  type: TargetTypeRef | undefined,
): boolean {
  return isCsharpJsValueTargetType(type) ||
    type?.kind === "target-named" &&
      type.id === "Tsonic.CSharp.Js.JSObject";
}

export function isCsharpClosedJsRuntimeCarrier(type: TargetTypeRef | undefined): boolean {
  return isCsharpJsValueTargetType(type) ||
    type?.kind === "target-named" &&
    (
      type.id === "Tsonic.CSharp.Runtime.TsObject" ||
      type.id === "Tsonic.CSharp.Runtime.TsArray" ||
      type.id === "Tsonic.CSharp.Runtime.TsFunction"
    );
}

export function isCsharpAbsenceTargetType(type: TargetTypeRef | undefined): boolean {
  return type?.kind === "target-named" && type.id === "csharp.native.absence";
}

export function csharpCarrierAdmitsSourceAbsence(type: TargetTypeRef | undefined): boolean {
  return type?.kind === "target-named" && (type as CsharpTargetNamedTypeRef).csharpAbsorbsNullish === true ||
    getCsharpNullableElementTargetType(type) !== undefined || getCsharpGenericOptionalParts(type) !== undefined;
}
