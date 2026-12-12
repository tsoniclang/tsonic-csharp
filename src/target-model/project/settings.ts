import type { CsharpTargetConfiguration } from "../configuration/model.js";
import type { CsharpProjectProperty } from "./model.js";

const targetOwnedProperties = new Set([
  "allowunsafeblocks", "features", "implicitusings", "langversion", "nullable", "outputtype", "publishaot", "startupobject", "targetframework",
]);

export function csharpAssemblyName(value: string): string | undefined {
  return /^[A-Za-z_][A-Za-z0-9_.-]*$/u.test(value) ? value : undefined;
}

export function csharpProjectAddressWidth(properties: readonly CsharpProjectProperty[]): 32 | 64 | null {
  let platform: string | null = null;
  for (const property of properties) {
    if (property.name.toLowerCase() !== "platformtarget") continue;
    if (platform !== null) return null;
    platform = property.value.toLowerCase();
  }
  if (platform === "x64" || platform === "arm64") return 64;
  return platform === "x86" || platform === "arm" ? 32 : null;
}

export function csharpProjectProperties(configuration: Omit<CsharpTargetConfiguration, "reflectionReferencePaths">,
  reject: (name: string) => void): readonly CsharpProjectProperty[] {
  const properties = new Map<string, string>();
  properties.set("TargetFramework", configuration.targetFramework);
  properties.set("Nullable", configuration.nullable === false ? "disable" : "enable");
  properties.set("ImplicitUsings", configuration.implicitUsings === true ? "enable" : "disable");
  properties.set("LangVersion", configuration.languageDialect === "csharp15" ? "15.0" : "preview");
  properties.set("OutputType", configuration.outputType);
  if (configuration.memorySafetyRules === "preview") properties.set("Features", "updated-memory-safety-rules");
  if (configuration.publishAot !== undefined) properties.set("PublishAot", configuration.publishAot ? "true" : "false");
  for (const [name, value] of Object.entries(configuration.properties).sort(
    ([left], [right]) => left.localeCompare(right, "en"),
  )) {
    if (targetOwnedProperties.has(name.toLowerCase())) reject(name);
    else properties.set(name, String(value));
  }
  return Object.freeze([...properties.entries()].map(([name, value]) => Object.freeze({ name, value })));
}
