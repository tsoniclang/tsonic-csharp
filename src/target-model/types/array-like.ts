import type { CsharpTargetNamedTypeRef, TargetTypeRef } from "./model.js";
import { csharpTargetNamedType } from "./factories.js";
import { csharpQualifiedTypeRenderShape } from "./render-shapes.js";

export function csharpArrayLikeTargetType(element: TargetTypeRef): CsharpTargetNamedTypeRef {
  return csharpTargetNamedType("Tsonic.CSharp.Js.IArrayLike`1", [element],
    csharpQualifiedTypeRenderShape("Tsonic.CSharp.Js", "IArrayLike"));
}
