import type {
  ProviderExportDeclaration, ProviderMemberDeclaration, ProviderParameterDeclaration,
  ProviderSignatureDeclaration, ProviderTypeExpression,
} from "@tsonic/tsts";
import { csharpLangModule, csharpNativePointerExport, csharpSafetyProviderNames } from "../../target-model/identities/source.js";
import type { CsharpSourceAlias } from "./source-modules.js";

export const attributeBuilderModule = "@tsonic/core/lang.js";
export const attributeBuilderName = "__TsonicAttributeBuilder";
export const attributeMemberBuilderName = "__TsonicAttributeMemberBuilder";
export const csharpUnsafeSignatures = { block: "unsafecontext()", expression: "unsafecontext<T>(expression)" } as const;

const typeParameter = (name: string): ProviderTypeExpression => Object.freeze({ kind: "type-parameter", name });
const voidType: ProviderTypeExpression = Object.freeze({ kind: "void" });
const value = typeParameter("T");
const owner = typeParameter("TOwner");

function callable(name: string, signatures: readonly ProviderSignatureDeclaration[]): ProviderExportDeclaration {
  return { id: name, name, kind: "function", signatures };
}

function genericValue(name: string, id: string, parameters: readonly ProviderParameterDeclaration[],
  returnType: ProviderTypeExpression): ProviderExportDeclaration {
  return callable(name, [{ id, typeParameters: [{ name: "T" }], parameters, returnType }]);
}

function callableProperty(ownerName: string, name: string, parameter: ProviderTypeExpression, returnType: ProviderTypeExpression): ProviderMemberDeclaration {
  const id = `${ownerName}.${name}`;
  return { id, name, kind: "property", readonly: true,
    type: { kind: "function", id, parameters: [{ name: "value", type: parameter }], returnType } };
}

export function csharpAliasDeclaration(alias: CsharpSourceAlias): ProviderExportDeclaration {
  const name = alias.exportName;
  if (alias.kind === "source-primitive") return { id: name, name, kind: "type", type: { kind: "source-primitive", name: alias.primitive } };
  if (alias.kind === "type-marker") return { id: name, name, kind: "interface", typeParameters: [{ name: "TArgs" }, { name: "TReturn" }],
    members: [callableProperty(name, "__tsonicSourceType", typeParameter("TArgs"), typeParameter("TReturn"))] };
  switch (alias.marker) {
    case "write-only-reference":
    case "read-write-reference":
    case "read-only-reference":
    case "struct": return genericValue(name, `${name}(value)`, [{ name: "value", type: value }], value);
    case "field": return genericValue(name, "field<T>()", [], value);
    case "default-value": return genericValue(name, "defaultvalue<T>()", [], value);
    case "attribute": return genericValue(name, "attribute<T>()", [], { kind: "provider-ref", moduleSpecifier: attributeBuilderModule,
      exportName: attributeBuilderName, typeArguments: [value] });
  }
}

export function csharpPointerDeclaration(): ProviderExportDeclaration {
  const name = csharpNativePointerExport;
  return { id: name, name, kind: "interface", typeParameters: [{ name: "T" }],
    members: [callableProperty(name, "__tsonicNativePointer", value, value)] };
}

function safetyBuilderRef(exportName: string): ProviderTypeExpression {
  return { kind: "provider-ref", moduleSpecifier: csharpLangModule, exportName, typeArguments: [owner] };
}

function method(ownerName: string, name: string, parameters: readonly ProviderParameterDeclaration[],
  returnType: ProviderTypeExpression): ProviderMemberDeclaration {
  const id = `${ownerName}.${name}`;
  return { id, name, kind: "method", signatures: [{ id, name, parameters, returnType }] };
}

function selector(name: string, result: ProviderTypeExpression): ProviderMemberDeclaration {
  return method("__TsonicSafetyBuilder", name, [{ name: "selector", type: { kind: "function", id: `__TsonicSafetyBuilder.${name}.selector`,
    parameters: [{ name: "target", type: owner }], returnType: { kind: "unknown" } } }], result);
}

export function csharpSafetyDeclarations(): readonly ProviderExportDeclaration[] {
  const { unsafeContextExport, safetyExport, safetyBuilderExport, safetyMemberBuilderExport } = csharpSafetyProviderNames;
  const builder = safetyBuilderRef(safetyBuilderExport);
  const member = safetyBuilderRef(safetyMemberBuilderExport);
  const constructorId = "__TsonicSafetyBuilder.constructor";
  return [
    callable(unsafeContextExport, [
      { id: csharpUnsafeSignatures.block, parameters: [], returnType: voidType },
      { id: csharpUnsafeSignatures.expression, typeParameters: [{ name: "T" }], parameters: [{ name: "expression", type: value }], returnType: value },
    ]),
    callable(safetyExport, [
      { id: "safety(target)", typeParameters: [{ name: "TOwner" }], parameters: [{ name: "target", type: owner }], returnType: builder },
      { id: "safety<T>()", typeParameters: [{ name: "TOwner" }], parameters: [], returnType: builder },
    ]),
    { id: safetyBuilderExport, name: safetyBuilderExport, kind: "interface", typeParameters: [{ name: "TOwner" }], members: [
      method("__TsonicSafetyBuilder", "requiresunsafe", [], voidType),
      method("__TsonicSafetyBuilder", "safe", [], voidType),
      selector("method", member), selector("property", member), selector("indexer", member),
      { id: constructorId, name: "constructor", kind: "property", readonly: true,
        type: { kind: "function", id: constructorId, parameters: [], returnType: member } },
    ] },
    { id: safetyMemberBuilderExport, name: safetyMemberBuilderExport, kind: "interface", typeParameters: [{ name: "TOwner" }], members: [
      method("__TsonicSafetyMemberBuilder", "requiresunsafe", [], voidType),
      method("__TsonicSafetyMemberBuilder", "safe", [], voidType),
      method("__TsonicSafetyMemberBuilder", "getter", [], member),
      method("__TsonicSafetyMemberBuilder", "setter", [], member),
    ] },
  ];
}
