import type {
  CsharpConstructorDeclaration,
  CsharpInterfaceMember,
  CsharpTypeDeclaration,
  CsharpTypeMember,
} from "../../target-ast/roslyn/index.js";
import {
  csharpTypeRequiresUnsafe,
} from "../types/target-type-unsafe.js";
import {
  argumentRequiresUnsafe,
  optionalExpressionRequiresUnsafe,
} from "./unsafe-expressions.js";
import {
  blockRequiresUnsafe,
  optionalBlockRequiresUnsafe,
} from "./unsafe-statements.js";
import {
  optionalTypeRequiresUnsafe,
  parameterRequiresUnsafe,
  typeParametersRequireUnsafe,
} from "./unsafe-type-members.js";

export function typeDeclarationHeaderRequiresUnsafe(
  declaration: CsharpTypeDeclaration,
): boolean {
  switch (declaration.kind) {
    case "ClassDeclaration":
      return optionalTypeRequiresUnsafe(declaration.baseType) ||
        (declaration.interfaces ?? []).some(csharpTypeRequiresUnsafe) ||
        typeParametersRequireUnsafe(declaration.typeParameters);
    case "StructDeclaration":
    case "InterfaceDeclaration":
      return (declaration.interfaces ?? []).some(csharpTypeRequiresUnsafe) ||
        typeParametersRequireUnsafe(declaration.typeParameters);
    case "UnionDeclaration":
    case "EnumDeclaration":
      return false;
  }
}

export function typeMemberRequiresUnsafe(member: CsharpTypeMember): boolean {
  switch (member.kind) {
    case "ConstructorDeclaration":
      return constructorRequiresUnsafe(member);
    case "StaticConstructorDeclaration":
      return blockRequiresUnsafe(member.body);
    case "MethodDeclaration":
      return csharpTypeRequiresUnsafe(member.returnType) ||
        (member.explicitInterface !== undefined && csharpTypeRequiresUnsafe(member.explicitInterface)) ||
        typeParametersRequireUnsafe(member.typeParameters) ||
        member.parameters.some((parameter) => parameterRequiresUnsafe(parameter, (expression) => optionalExpressionRequiresUnsafe(expression, blockRequiresUnsafe))) ||
        optionalBlockRequiresUnsafe(member.body);
    case "FieldDeclaration":
      return csharpTypeRequiresUnsafe(member.type) || optionalExpressionRequiresUnsafe(member.initializer, blockRequiresUnsafe);
    case "PropertyDeclaration":
      return csharpTypeRequiresUnsafe(member.type) ||
        (member.explicitInterface !== undefined && csharpTypeRequiresUnsafe(member.explicitInterface)) ||
        optionalBlockRequiresUnsafe(member.getter) ||
        optionalBlockRequiresUnsafe(member.setter);
  }
}

function constructorRequiresUnsafe(member: CsharpConstructorDeclaration): boolean {
  return member.parameters.some((parameter) => parameterRequiresUnsafe(parameter, (expression) => optionalExpressionRequiresUnsafe(expression, blockRequiresUnsafe))) ||
    (member.initializer?.arguments ?? []).some((argument) => argumentRequiresUnsafe(argument, blockRequiresUnsafe)) ||
    blockRequiresUnsafe(member.body);
}

export function interfaceMemberRequiresUnsafe(member: CsharpInterfaceMember): boolean {
  switch (member.kind) {
    case "MethodDeclaration":
      return csharpTypeRequiresUnsafe(member.returnType) ||
        typeParametersRequireUnsafe(member.typeParameters) ||
        member.parameters.some((parameter) => parameterRequiresUnsafe(parameter, (expression) => optionalExpressionRequiresUnsafe(expression, blockRequiresUnsafe)));
    case "PropertyDeclaration":
      return csharpTypeRequiresUnsafe(member.type);
    case "IndexerDeclaration":
      return csharpTypeRequiresUnsafe(member.keyType) || csharpTypeRequiresUnsafe(member.valueType);
  }
}
