import type { CsharpTypeNode } from "../../../target-ast/roslyn/index.js";
import { qualifiedCsharpType } from "../../types/csharp-type-primitives.js";

export function csharpReferenceIdentityInterfaceType(): CsharpTypeNode {
  return qualifiedCsharpType("Tsonic.CSharp.Runtime", "ITsClosedValueCarrier");
}
