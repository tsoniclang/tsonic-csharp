import assert from "node:assert/strict";
import { test } from "node:test";

test("the public C# source entry supplies checker inputs, not a second compiler", async () => {
  const { default: manifest } = await import("@tsonic/target-csharp/package.json", { with: { type: "json" } });
  assert.deepEqual(Object.keys(manifest.exports).sort(), [
    ".",
    "./package.json",
    "./provider",
    "./provider/dotnet",
    "./source",
  ]);
  const source = await import("@tsonic/target-csharp/source");
  assert.deepEqual(Object.keys(source).sort(), [
    "createCsharpLanguageSemantics", "createCsharpPrimitiveSemantics", "createCsharpSourceVirtualModulesProvider",
    "csharpSourceProfileContributions", "csharpSourceSafetyProvider",
  ]);
  assert.equal(source.createCsharpSourceVirtualModulesProvider().identity.id, source.csharpSourceSafetyProvider.providerId);
  await assert.rejects(import("@tsonic/target-csharp/dist/backend/selected-program.js"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
});

test("C# target entrypoints expose one API per audience", async () => {
  const root = await import("@tsonic/target-csharp");
  assert.deepEqual(Object.keys(root).sort(), [
    "createCsharpStarterProject",
    "createCsharpTargetPack",
    "createTsonicPlugin",
    "csharpTargetId",
  ]);
  assert.equal("printCsharpCompilationUnit" in root, false);
  assert.equal("createDotnetReflectionTypeDataProvider" in root, false);
  assert.equal("csharpProviderPolicyContribution" in root, false);

  const provider = await import("@tsonic/target-csharp/provider");
  assert.equal(typeof provider.csharpProviderPolicyContribution, "function");
  assert.equal(typeof provider.csharpTargetNamedType, "function");
  assert.equal(typeof provider.targetParameter, "function");
  assert.equal("createCsharpTargetPack" in provider, false);
  assert.equal("createDotnetReflectionTypeDataProvider" in provider, false);

  const dotnet = await import("@tsonic/target-csharp/provider/dotnet");
  assert.equal(typeof dotnet.createDotnetReflectionTypeDataProvider, "function");
  assert.equal(typeof dotnet.createDotnetSourceDeclarationProvider, "function");
  assert.equal("createCsharpTargetPack" in dotnet, false);
  assert.throws(
    () => dotnet.createDotnetReflectionTypeDataProvider(),
    /requires explicit caller-owned storage/u,
  );
  assert.throws(
    () => dotnet.createDotnetReflectionTypeDataProvider({
      storage: { toolBuildRoot: "relative/tool", cacheRoot: "relative/cache" },
    }),
    /storage\.toolBuildRoot must be an absolute path/u,
  );
  assert.throws(
    () => dotnet.createDotnetReflectionTypeDataProvider({
      storage: { toolBuildRoot: process.cwd(), cacheRoot: "relative/cache" },
    }),
    /storage\.cacheRoot must be an absolute path/u,
  );
});
