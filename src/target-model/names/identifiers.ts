export function sanitizeIdentifier(value: string): string {
  const identifier = tryCsharpIdentifier(value);
  if (identifier === undefined) {
    throw new Error(`Invalid C# identifier '${value}'. C# backend names must come from source/provider facts with explicit valid target names.`);
  }
  return identifier;
}

export function tryCsharpIdentifier(value: string): string | undefined {
  if (!/^[_\p{L}\p{Nl}][_\p{L}\p{Nl}\p{Nd}\p{Pc}\p{Mn}\p{Mc}]*$/u.test(value)) {
    return undefined;
  }
  return csharpReservedIdentifiers.has(value) ? `@${value}` : value;
}

export function isPlainCsharpIdentifier(value: string): boolean {
  return tryCsharpIdentifier(value) === value;
}

export function tryCsharpNamespace(value: string): string | undefined {
  const segments: string[] = [];
  for (const segment of value.split(".")) {
    const name = tryCsharpIdentifier(segment);
    if (name === undefined) return undefined;
    segments.push(name);
  }
  return segments.join(".");
}

export function sanitizePathSegment(value: string): string {
  const identifier = tryCsharpIdentifier(value);
  if (identifier === undefined || identifier.startsWith("@")) {
    throw new Error(`Invalid C# path segment '${value}'. C# output paths must use canonical generated identities.`);
  }
  return identifier;
}

export function toPascalCase(value: string): string {
  const words = value.split(/[^A-Za-z0-9]+/).filter((word) => word.length > 0);
  const name = words.map((word) => `${word[0]!.toUpperCase()}${word.slice(1)}`).join("");
  return sanitizeIdentifier(name.length === 0 ? "Module" : name);
}

const csharpReservedIdentifiers = new Set([
  "abstract",
  "as",
  "base",
  "bool",
  "break",
  "byte",
  "case",
  "catch",
  "char",
  "checked",
  "class",
  "const",
  "continue",
  "decimal",
  "default",
  "delegate",
  "do",
  "double",
  "else",
  "enum",
  "event",
  "explicit",
  "extern",
  "false",
  "finally",
  "fixed",
  "float",
  "for",
  "foreach",
  "goto",
  "if",
  "implicit",
  "in",
  "int",
  "interface",
  "internal",
  "is",
  "lock",
  "long",
  "namespace",
  "new",
  "null",
  "object",
  "operator",
  "out",
  "override",
  "params",
  "private",
  "protected",
  "public",
  "readonly",
  "ref",
  "return",
  "sbyte",
  "sealed",
  "short",
  "sizeof",
  "stackalloc",
  "static",
  "string",
  "struct",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "uint",
  "ulong",
  "unchecked",
  "unsafe",
  "ushort",
  "using",
  "virtual",
  "void",
  "volatile",
  "while",
]);
