import type {
  SourcePrimitiveKind,
} from "@tsonic/tsts";
import type {
  CsharpTargetNamedTypeRef,
  TargetTypeRef,
} from "./model.js";
import {
  csharpQualifiedTypeRenderShape,
} from "./render-shapes.js";
import {
  csharpTargetNamedType,
} from "./factories.js";
import type { CsharpSourceErrorName } from "../identities/source-errors.js";

export function csharpStringTargetType(): CsharpTargetNamedTypeRef {
  const type = csharpTargetNamedType("System.String", undefined, { kind: "predefined", name: "string" }, {
    specialType: "string",
    typeofRuntimeKind: "string",
  });
  const charType = csharpTargetNamedType(
    "System.Char",
    undefined,
    { kind: "predefined", name: "char" },
    { valueType: true },
  );
  return {
    ...type,
    csharpStringIteration: {
      lengthMemberName: "Length",
      substringMemberName: "Substring",
      highSurrogateMethod: {
        declaringType: charType,
        memberName: "IsHighSurrogate",
      },
      lowSurrogateMethod: {
        declaringType: charType,
        memberName: "IsLowSurrogate",
      },
    },
    csharpPropertyKeyIteration: {
      kind: "index",
      lengthMemberName: "Length",
      keyConversion: "invariant-string",
    },
  };
}

export function csharpJsStringTargetType(): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType(
    "Tsonic.CSharp.Js.JsString",
    undefined,
    { kind: "predefined", name: "string" },
    { jsStringCarrier: true, typeofRuntimeKind: "string" },
  );
}

export function csharpObjectTargetType(): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType(
    "System.Object",
    undefined,
    { kind: "predefined", name: "object" },
  );
}

export function csharpVoidTargetType(): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType("System.Void", undefined, { kind: "predefined", name: "void" }, {
    specialType: "void",
  });
}

export function csharpUnitTargetType(): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType(
    "System.ValueTuple",
    undefined,
    csharpQualifiedTypeRenderShape("System", "ValueTuple"),
    { valueType: true },
  );
}

export function csharpNeverTargetType(): TargetTypeRef {
  return { kind: "opaque", id: "never" };
}

export function isCsharpNeverTargetType(
  type: TargetTypeRef | undefined,
): boolean {
  return type?.kind === "opaque" && type.id === "never";
}

export function csharpBooleanTargetType(): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType("System.Boolean", undefined, { kind: "predefined", name: "bool" }, {
    typeofRuntimeKind: "boolean",
    valueType: true,
  });
}

export function csharpBigIntegerTargetType(): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType("System.Numerics.BigInteger", undefined, csharpQualifiedTypeRenderShape("System.Numerics", "BigInteger"), {
    typeofRuntimeKind: "bigint",
    valueType: true,
  });
}

export function csharpExceptionTargetType(): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType("System.Exception", undefined, csharpQualifiedTypeRenderShape("System", "Exception"), {
    throwable: true,
    typeofRuntimeKind: "object",
  });
}

export function csharpRuntimeErrorTargetType(name: CsharpSourceErrorName = "Error"): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType(
    `Tsonic.CSharp.Runtime.${name}`,
    undefined,
    csharpQualifiedTypeRenderShape("Tsonic.CSharp.Runtime", name),
    { throwable: true, typeofRuntimeKind: "object", baseType: name === "Error" ? csharpExceptionTargetType() : csharpRuntimeErrorTargetType() },
  );
}

export function csharpSourcePrimitiveTargetType(kind: SourcePrimitiveKind): TargetTypeRef {
  return { kind: "source-primitive", name: kind };
}

export function isCsharpIntegralTargetType(
  type: TargetTypeRef,
): boolean {
  if (type.kind !== "source-primitive") {
    return false;
  }
  switch (type.name) {
    case "char":
    case "int8":
    case "uint8":
    case "int16":
    case "uint16":
    case "int32":
    case "uint32":
    case "int64":
    case "uint64":
    case "native-int":
    case "native-uint":
    case "int128":
    case "uint128":
      return true;
    default:
      return false;
  }
}

export function isCsharpArrayIndexTargetType(
  type: TargetTypeRef,
): boolean {
  return isCsharpIntegralTargetType(type) &&
    !(
      type.kind === "source-primitive" &&
      (type.name === "int128" || type.name === "uint128")
    );
}

export function csharpSourcePrimitiveRuntimeKind(
  kind: SourcePrimitiveKind,
): "string" | "number" | "boolean" | "bigint" {
  switch (kind) {
    case "bool":
      return "boolean";
    case "char":
      return "string";
    case "int64":
    case "uint64":
    case "int128":
    case "uint128":
      return "bigint";
    default:
      return "number";
  }
}
