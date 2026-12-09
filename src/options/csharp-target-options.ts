import type { TargetOptions } from "@tsonic/host";
import type {
  CsharpLanguageDialect,
  CsharpMemorySafetyRules,
  CsharpOutputType,
  CsharpTargetConfiguration,
} from "../target-model/configuration/model.js";
import type { CsharpProjectReference } from "../target-model/project/references.js";
import {
  existsSync,
  readdirSync,
  statSync,
} from "node:fs";
import {
  isAbsolute,
  join,
  resolve,
} from "node:path";
import {
  resolveDotnetFrameworkReferenceAssemblies,
} from "./dotnet-framework-reference-packs.js";
import {
  resolveCsharpProjectConfiguration,
} from "./csharp-user-project.js";
import { defaultCsharpTargetFramework, parseCsharpTargetFramework } from "../target-model/configuration/framework.js";

export type {
  CsharpLanguageDialect,
  CsharpMemorySafetyRules,
  CsharpOutputType,
  CsharpTargetConfiguration,
} from "../target-model/configuration/model.js";
export type { CsharpProjectReference } from "../target-model/project/references.js";

type TargetSelection = { readonly options?: Readonly<Record<string, unknown>> };
type TargetOptionValue = TargetOptions["fields"][number][1];
type CsharpOutputConfiguration = Omit<CsharpTargetConfiguration, "reflectionReferencePaths">;

const supportedCsharpTargetOptionKeys = Object.freeze([
  "assemblyName",
  "implicitUsings",
  "languageDialect",
  "memorySafetyRules",
  "namespace",
  "nullable",
  "outputType",
  "providerReferences",
  "projectFile",
  "properties",
  "publishAot",
  "references",
  "targetFramework",
]);

export function isCsharpTargetOption(key: string): boolean {
  return supportedCsharpTargetOptionKeys.some(option => option === key);
}

function optionRecord(value: TargetOptionValue | undefined): Record<string, TargetOptionValue> | null {
  return value !== null && typeof value === "object" && "fields" in value && value.kind === "record"
    ? Object.fromEntries(value.fields) : null;
}

function referenceOptions(value: TargetOptionValue | undefined): unknown {
  const record = optionRecord(value);
  if (record === null) return value;
  return Object.fromEntries(Object.entries(record).map(([name, row]) => [
    name, (name === "assemblies" || name === "packages") && Array.isArray(row)
      ? row.map((reference: TargetOptionValue) => optionRecord(reference) ?? reference) : row,
  ]));
}

export function selectedCsharpTargetConfiguration(
  selected: TargetOptions, projectDirectory: string, targetOutputRoot: string,
): CsharpTargetConfiguration {
  const fields = Object.fromEntries(selected.fields);
  const target: TargetSelection = { options: {
    ...fields, references: referenceOptions(fields.references),
    providerReferences: optionRecord(fields.providerReferences) ?? fields.providerReferences,
    properties: optionRecord(fields.properties) ?? fields.properties,
  } };
  return createCsharpTargetConfiguration(target, projectDirectory, targetOutputRoot);
}

export function validateCsharpTargetOptions(target: TargetSelection): void {
  validateCsharpTargetOptionKeys(target);
  readCsharpTargetFramework(target);
  validateCsharpSafetyConfiguration(
    readCsharpLanguageDialect(target),
    readCsharpMemorySafetyRules(target),
  );
}

function validateCsharpTargetOptionKeys(target: TargetSelection): void {
  const options = target.options;
  if (options === undefined) {
    return;
  }
  rejectUnknownKeys(options, "options", supportedCsharpTargetOptionKeys);
}

function validateCsharpSafetyConfiguration(
  languageDialect: CsharpLanguageDialect,
  memorySafetyRules: CsharpMemorySafetyRules,
): void {
  if (memorySafetyRules === "preview" && languageDialect !== "csharp15-preview") {
    throw new Error(
      "C# target option memorySafetyRules='preview' requires languageDialect='csharp15-preview'.",
    );
  }
}

export function createCsharpTargetConfiguration(
  target: TargetSelection,
  projectDirectory: string,
  targetOutputRoot: string,
): CsharpTargetConfiguration {
  const configuration = readCsharpOutputConfiguration(target, projectDirectory, targetOutputRoot);
  return Object.freeze({
    ...configuration,
    reflectionReferencePaths: Object.freeze(resolveCsharpReflectionReferencePaths(
      configuration.references, readCsharpProviderReferencePaths(target, projectDirectory), configuration.targetFramework, projectDirectory,
    )),
  });
}

function readCsharpOutputConfiguration(
  target: TargetSelection, projectDirectory: string, targetOutputRoot: string,
): CsharpOutputConfiguration {
  validateCsharpTargetOptionKeys(target);
  const languageDialect = readCsharpLanguageDialect(target);
  const memorySafetyRules = readCsharpMemorySafetyRules(target);
  const references = readCsharpReferences(target);
  const targetFramework = readCsharpTargetFramework(target);
  validateCsharpSafetyConfiguration(languageDialect, memorySafetyRules);
  return Object.freeze({
    assemblyName: readOptionalStringOption(target, "assemblyName"),
    implicitUsings: readOptionalBooleanOption(target, "implicitUsings"),
    languageDialect,
    memorySafetyRules,
    namespace: readOptionalStringOption(target, "namespace"),
    nullable: readOptionalBooleanOption(target, "nullable"),
    outputType: readCsharpOutputType(target),
    project: resolveCsharpProjectConfiguration(
      readCsharpUserProjectFile(target),
      projectDirectory,
      targetOutputRoot,
    ),
    properties: readCsharpProperties(target),
    publishAot: readOptionalBooleanOption(target, "publishAot"),
    references: Object.freeze(
      references.map((reference) => Object.freeze(reference)),
    ),
    targetFramework,
  });
}

export function readCsharpTargetFramework(target: TargetSelection): string {
  const value = readStringOption(target, "targetFramework", defaultCsharpTargetFramework);
  parseCsharpTargetFramework(value);
  return value;
}

export function readCsharpLanguageDialect(
  target: TargetSelection,
): CsharpLanguageDialect {
  const value = readOptionalStringOption(target, "languageDialect");
  if (value === undefined) {
    return "csharp14";
  }
  if (value !== "csharp14" && value !== "csharp15-preview") {
    throw new Error(
      "C# target option 'languageDialect' must be either 'csharp14' or 'csharp15-preview'.",
    );
  }
  return value;
}

export function readCsharpMemorySafetyRules(
  target: TargetSelection,
): CsharpMemorySafetyRules {
  const value = readOptionalStringOption(target, "memorySafetyRules");
  if (value === undefined) {
    return "csharp14";
  }
  if (value !== "csharp14" && value !== "preview") {
    throw new Error(
      "C# target option 'memorySafetyRules' must be either 'csharp14' or 'preview'.",
    );
  }
  return value;
}

export function readCsharpOutputType(target: TargetSelection): CsharpOutputType {
  const value = readOptionalStringOption(target, "outputType");
  if (value === undefined) {
    return "Library";
  }
  if (value !== "Exe" && value !== "Library") {
    throw new Error("C# target option 'outputType' must be either 'Exe' or 'Library'.");
  }
  return value;
}

export function readCsharpUserProjectFile(target: TargetSelection): string | undefined {
  return readOptionalStringOption(target, "projectFile");
}

export function readCsharpReferences(target: TargetSelection): readonly CsharpProjectReference[] {
  const raw = target.options?.references;
  if (raw === undefined) {
    return [];
  }
  if (!isRecord(raw)) {
    throw new Error("C# target option 'references' must be an object.");
  }
  rejectUnknownKeys(raw, "references", ["projects", "packages", "frameworks", "assemblies"]);
  return rejectDuplicateReferences([
    ...readStringArrayProperty(raw, "references", "projects").map((include) => ({ kind: "project", include }) satisfies CsharpProjectReference),
    ...readPackageReferences(raw),
    ...readStringArrayProperty(raw, "references", "frameworks").map((include) => ({ kind: "framework", include }) satisfies CsharpProjectReference),
    ...readAssemblyReferences(raw),
  ]);
}

export function readCsharpProperties(
  target: TargetSelection,
): Readonly<Record<string, string | number | boolean>> {
  const raw = target.options?.properties;
  if (raw === undefined) {
    return Object.freeze({});
  }
  if (!isRecord(raw)) {
    throw new Error("C# target option 'properties' must be an object.");
  }
  const properties: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isXmlElementName(key) || !isScalarPropertyValue(value)) {
      throw new Error(`C# target option 'properties.${key}' must be an XML property name with a scalar value.`);
    }
    properties[key] = value;
  }
  return Object.freeze(properties);
}

export function readCsharpReflectionReferencePaths(
  target: TargetSelection,
  projectDirectory: string,
): readonly string[] {
  return resolveCsharpReflectionReferencePaths(
    readCsharpReferences(target),
    readCsharpProviderReferencePaths(target, projectDirectory),
    readCsharpTargetFramework(target),
    projectDirectory,
  );
}

function resolveCsharpReflectionReferencePaths(
  references: readonly CsharpProjectReference[],
  providerReferences: readonly string[],
  targetFramework: string,
  projectDirectory: string,
): readonly string[] {
  return rejectDuplicateReflectionReferencePaths([
    ...references
      .filter((reference): reference is Extract<CsharpProjectReference, { readonly kind: "assembly" }> => reference.kind === "assembly")
      .map((reference) => resolveProjectPath(projectDirectory, reference.hintPath ?? reference.include)),
    ...resolveDotnetFrameworkReferenceAssemblies(
      references
        .filter((reference): reference is Extract<CsharpProjectReference, { readonly kind: "framework" }> => reference.kind === "framework")
        .map((reference) => reference.include),
      targetFramework,
      projectDirectory,
    ),
    ...providerReferences,
  ]);
}

export function readStringOption(target: TargetSelection, key: string, defaultValue: string): string {
  return readOptionalStringOption(target, key) ?? defaultValue;
}

export function readOptionalStringOption(target: TargetSelection, key: string): string | undefined {
  const value = target.options?.[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`C# target option '${key}' must be a non-empty string.`);
  }
  return value;
}

export function readOptionalBooleanOption(target: TargetSelection, key: string): boolean | undefined {
  const value = target.options?.[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new Error(`C# target option '${key}' must be a boolean.`);
  }
  return value;
}

function readStringArrayProperty(raw: Readonly<Record<string, unknown>>, owner: string, key: string): readonly string[] {
  const value = raw[key];
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error(`C# target option '${owner}.${key}' must be an array.`);
  }
  return value.map((entry, index) => {
    if (typeof entry !== "string" || entry.length === 0) {
      throw new Error(`C# target option '${owner}.${key}[${index}]' must be a non-empty string.`);
    }
    return entry;
  });
}

export function readObjectArrayProperty(raw: Readonly<Record<string, unknown>>, key: string): readonly Readonly<Record<string, unknown>>[] {
  const value = raw[key];
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error(`C# target option 'references.${key}' must be an array.`);
  }
  return value.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new Error(`C# target option 'references.${key}[${index}]' must be an object.`);
    }
    return entry;
  });
}

export function readRequiredString(raw: Readonly<Record<string, unknown>>, key: string, path: string): string {
  const value = raw[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`C# target option '${path}.${key}' must be a non-empty string.`);
  }
  return value;
}

export function readOptionalString(raw: Readonly<Record<string, unknown>>, key: string, path: string): string | undefined {
  const value = raw[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`C# target option '${path}.${key}' must be a non-empty string.`);
  }
  return value;
}

export function rejectUnknownKeys(raw: Readonly<Record<string, unknown>>, path: string, allowed: readonly string[]): void {
  const allowedKeys = new Set(allowed);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`C# target option '${path}.${key}' is not supported.`);
    }
  }
}

export function isXmlElementName(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(value);
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isScalarPropertyValue(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function readPackageReferences(raw: Readonly<Record<string, unknown>>): readonly CsharpProjectReference[] {
  return readObjectArrayProperty(raw, "packages").map((entry, index) => {
    rejectUnknownKeys(entry, `references.packages[${index}]`, ["include", "version", "privateAssets", "includeAssets"]);
    return {
      kind: "package",
      include: readRequiredString(entry, "include", `references.packages[${index}]`),
      version: readOptionalString(entry, "version", `references.packages[${index}]`),
      privateAssets: readOptionalString(entry, "privateAssets", `references.packages[${index}]`),
      includeAssets: readOptionalString(entry, "includeAssets", `references.packages[${index}]`),
    };
  });
}

function readAssemblyReferences(raw: Readonly<Record<string, unknown>>): readonly CsharpProjectReference[] {
  return readObjectArrayProperty(raw, "assemblies").map((entry, index) => {
    rejectUnknownKeys(entry, `references.assemblies[${index}]`, ["include", "hintPath"]);
    return {
      kind: "assembly",
      include: readRequiredString(entry, "include", `references.assemblies[${index}]`),
      hintPath: readOptionalString(entry, "hintPath", `references.assemblies[${index}]`),
    };
  });
}

function readCsharpProviderReferencePaths(
  target: TargetSelection,
  projectDirectory: string,
): readonly string[] {
  const raw = target.options?.providerReferences;
  if (raw === undefined) {
    return [];
  }
  if (!isRecord(raw)) {
    throw new Error("C# target option 'providerReferences' must be an object.");
  }
  rejectUnknownKeys(raw, "providerReferences", ["assemblies", "directories"]);
  return [
    ...readStringArrayProperty(raw, "providerReferences", "assemblies").map((reference) =>
      resolveProjectPath(projectDirectory, reference)
    ),
    ...readStringArrayProperty(raw, "providerReferences", "directories").flatMap((directory, index) =>
      readProviderReferenceDirectory(
        resolveProjectPath(projectDirectory, directory),
        `providerReferences.directories[${index}]`,
      )
    ),
  ];
}

function readProviderReferenceDirectory(directory: string, path: string): readonly string[] {
  if (!existsSync(directory) || !statSync(directory).isDirectory()) {
    throw new Error(`C# target option '${path}' directory does not exist: ${directory}`);
  }
  const references = readdirSync(directory)
    .filter((entry) => entry.endsWith(".dll"))
    .sort((left, right) => left.localeCompare(right))
    .map((entry) => join(directory, entry));
  if (references.length === 0) {
    throw new Error(`C# target option '${path}' directory contains no .NET assemblies: ${directory}`);
  }
  return references;
}

function resolveProjectPath(projectDirectory: string, path: string): string {
  return isAbsolute(path) ? resolve(path) : resolve(projectDirectory, path);
}

function rejectDuplicateReferences(references: readonly CsharpProjectReference[]): readonly CsharpProjectReference[] {
  const seen = new Set<string>();
  for (const reference of references) {
    const key = `${reference.kind}:${reference.include}`;
    if (seen.has(key)) {
      throw new Error(`C# target option 'references' contains duplicate ${reference.kind} reference '${reference.include}'.`);
    }
    seen.add(key);
  }
  return references;
}

function rejectDuplicateReflectionReferencePaths(references: readonly string[]): readonly string[] {
  const seen = new Map<string, string>();
  for (const reference of references) {
    const resolved = resolve(reference);
    const duplicate = seen.get(resolved);
    if (duplicate !== undefined) {
      throw new Error(`C# provider references contain duplicate assembly path '${duplicate}' and '${reference}'.`);
    }
    seen.set(resolved, reference);
  }
  return [...seen.values()];
}
