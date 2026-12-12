import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const sourceRoot = join(repositoryRoot, "src");
const architectureTestPath = fileURLToPath(import.meta.url);

const neutralFactNames = [
  "argumentPassingFactKey",
  "defaultValueFactKey",
  "fieldFactKey",
  "flowStateFactKey",
  "tsonicKeepAliveFactKey",
  "functionPointerFactKey",
  "pointerFactKey",
  "rawPointerFactKey",
  "rawPointerOperationFactKey",
  "pointerOperationFactKey",
  "structFactKey",
  "tsonicNativePointerOperationFactKey",
  "tsonicSafetyBuilderFactKey",
  "tsonicUnsafeContextFactKey",
  "createTsonicAttributeApplicationFactIndex",
];

test("C# backend consumes target-owned marker models only", () => {
  const forbidden = [
    ...neutralFactNames,
    "ArgumentPassingFact",
    "DefaultValueFact",
    "FieldFact",
    "FunctionPointerFact",
    "PointerFact",
    "StructFact",
    "TsonicAttributeApplicationFact",
    "TsonicAttributeBuilderFact",
    "tsonicAttributeBuilderFactKey",
    "TsonicNativePointerOperationFact",
    "TsonicSafetyApplicationFact",
    "TsonicSafetyBuilderFact",
    "TsonicUnsafeContextFact",
  ];
  const failures = authoredFiles(join(sourceRoot, "backend"))
    .flatMap((path) => {
      const text = readFileSync(path, "utf8");
      return forbidden
        .filter((name) => text.includes(name))
        .map((name) => `${path.slice(repositoryRoot.length + 1)}: ${name}`);
    });
  assert.deepEqual(failures, []);
});

test("the receiver uses storage and passing from the completed Host operation", () => {
  const planner = readFileSync(join(sourceRoot, "backend/planner/host-program/scalar-body.ts"), "utf8");
  assert.match(planner, /body\.places\[id\]/u);
  assert.match(planner, /placeOf\(body, types, names, argument\.place, "location"\)/u);
  assert.match(planner, /csharpArgumentPassing\(argument\.passing\)/u);
  assert.doesNotMatch(planner, /getResolvedStorageInfo|getResolvedPropertyAccessInfo|getResolvedElementAccessInfo|getTypeAtLocation|getSymbolAtLocation|\.TypeArguments\b/u);
});

test("C#-flavoured aliases are never imported from the neutral module", () => {
  const failures = [
    ...authoredFiles(sourceRoot),
    ...authoredFiles(join(repositoryRoot, "test")),
  ]
    .filter((path) => path !== architectureTestPath)
    .flatMap((path) => forbiddenNeutralAliasImports(path));
  assert.deepEqual(failures, []);
});

function authoredFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return authoredFiles(path);
    }
    return entry.isFile() && /\.(?:mjs|ts)$/u.test(path) ? [path] : [];
  });
}

function forbiddenNeutralAliasImports(path) {
  const text = readFileSync(path, "utf8");
  const failures = [];
  const imports = text.matchAll(
    /(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s+from\s+["']@tsonic\/core\/(lang|types)\.js["']/gu,
  );
  for (const match of imports) {
    const forbidden = match[2] === "lang"
      ? new Set(["out", "ref", "inref", "borrow", "borrowMut", "defaultof"])
      : new Set(["ptr", "fnptr"]);
    for (const binding of match[1].split(",")) {
      const importedName = binding
        .trim()
        .replace(/^type\s+/u, "")
        .split(/\s+as\s+/u)[0];
      if (forbidden.has(importedName)) {
        failures.push(
          `${path.slice(repositoryRoot.length + 1)}: ${importedName}`,
        );
      }
    }
  }
  return failures;
}
