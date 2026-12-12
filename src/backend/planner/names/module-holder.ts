export function sourceFileModuleClassName(relativeName: string): string {
  return sanitizePascalIdentifier(
    stripFinalExtension(relativeName).split("/").join("_"),
    "Module",
  );
}

function stripFinalExtension(value: string): string {
  const lastDot = value.lastIndexOf(".");
  return lastDot < 0 ? value : value.slice(0, lastDot);
}

function sanitizePascalIdentifier(
  value: string,
  replacementName: string,
): string {
  const parts = value.split(/[^A-Za-z0-9_]+/).filter(
    (part) => part.length > 0,
  );
  const candidate = parts.map(
    (part) => `${part[0]!.toUpperCase()}${part.slice(1)}`,
  ).join("");
  const prefixed = /^[A-Za-z_]/.test(candidate)
    ? candidate
    : `_${candidate}`;
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(prefixed)
    ? prefixed
    : replacementName;
}
