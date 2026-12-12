export const defaultCsharpTargetFramework = "net11.0";

export function parseCsharpTargetFramework(value: string): {
  readonly major: number;
  readonly minor: number;
  readonly runtimeVersion: string;
} {
  const match = /^net([1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[a-z][a-z0-9]*(?:\.[0-9]+)*)?$/u.exec(value);
  const major = Number(match?.[1]);
  const minor = Number(match?.[2]);
  if (match === null || !Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || major < 11) {
    throw new Error(`C# target framework '${value}' must be a .NET 11-or-later framework, such as 'net11.0' or 'net12.0'.`);
  }
  return Object.freeze({ major, minor, runtimeVersion: `${major}.${minor}` });
}
