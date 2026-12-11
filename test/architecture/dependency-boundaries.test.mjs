import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import manifest from "@tsonic/target-csharp/package.json" with { type: "json" };

const readPackageFile = relative => readFileSync(new URL(`../../${relative}`, import.meta.url), "utf8");

test("C# package exposes only approved audience entrypoints", async () => {
  assert.deepEqual(manifest.files, [
    "dist",
    "!dist/**/*.tsbuildinfo",
    "tools/dotnet-type-provider/**/*.cs",
    "tools/dotnet-type-provider/**/*.csproj",
    "!tools/dotnet-type-provider/**/bin/**",
    "!tools/dotnet-type-provider/**/obj/**",
    "!tools/dotnet-type-provider/**/.temp/**",
    "README.md",
    "LICENSE",
  ]);
  assert.deepEqual(Object.keys(manifest.exports).sort(), [".", "./package.json", "./provider", "./provider/dotnet", "./source"]);
  const [root, source, provider, dotnet] = await Promise.all([
    import("@tsonic/target-csharp"),
    import("@tsonic/target-csharp/source"),
    import("@tsonic/target-csharp/provider"),
    import("@tsonic/target-csharp/provider/dotnet"),
  ]);
  assert.deepEqual(Object.keys(root).sort(), [
    "createCsharpStarterProject",
    "createCsharpTargetPack",
    "createTsonicPlugin",
    "csharpTargetId",
  ]);
  assert.equal(typeof source.csharpSourceProfileContributions, "function");
  assert.equal(typeof provider.createCsharpProviderPackage, "function");
  assert.equal(typeof dotnet.createDotnetSourceDeclarationProvider, "function");
  assert.equal(Object.hasOwn(source, "createCsharpTargetPack"), false);
  for (const path of ["dist/public/index.d.ts", "dist/public/source.d.ts", "dist/public/provider.d.ts", "dist/public/provider-dotnet.d.ts"]) {
    assert.doesNotMatch(readPackageFile(path),
      /\b(?:CsharpPlanningContext|CsharpCompilationUnit|CsharpTargetProgram|analyzeCsharpTargetProgram|planScalarProgram|planCsharpOutput|printCsharpCompilationUnit|withSelectedCsharpTarget|createDotnetReflectionProviderBroker|csharpRuntimeCarrierFactKey)\b/u,
      path);
  }
  await assert.rejects(import("@tsonic/target-csharp/dist/analysis/program/index.js"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
  await assert.rejects(import("@tsonic/target-csharp/dist/backend/planner/host-program/scalar-program.js"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
});

test("C# runtime-reference construction has one owner and preserves core target requirements", () => {
  const helper = readPackageFile("src/providers/runtime/source-projects.ts");
  const session = readPackageFile("src/compilation/session.ts");
  assert.match(helper, /export function csharpRuntimeSourceContributions/u);
  assert.doesNotMatch(session, /function csharpRuntimeSourceContributions/u);
  assert.match(session, /csharpRuntimeSourceContributions\(selection\.surfaceIds\.includes\("js"\) \? csharpJsRuntimeSource : csharpCoreRuntimeSource\)/u);
  assert.match(helper, /TsonicCsharpRuntimeProject/u);
});

test("compiler-intrinsic value carriers belong to the core C# runtime", () => {
  const carriers = readPackageFile("src/target-model/types/runtime-carriers.ts");
  for (const typeName of ["TsValue", "TsUnion", "TsThrownValueException", "TsObject", "TsArray", "TsFunction"]) {
    assert.match(carriers, new RegExp(`Tsonic\\.CSharp\\.Runtime\\.${typeName}`, "u"));
    assert.doesNotMatch(carriers, new RegExp(`Tsonic\\.CSharp\\.Js\\.${typeName}`, "u"));
  }
});
