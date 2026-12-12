import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

test("C# packaged-provider model is a provider model, not a source/provider implementation", () => {
  const model = readFileSync(new URL("../../src/providers/packages/model.ts", import.meta.url), "utf8");
  assert.deepEqual([...model.matchAll(/\bimport\s+type\b[^;]*?\bfrom\s+"([^"]+)"/gu)].map(match => match[1]).sort(), [
    "../../target-model/project/runtime.js",
    "../model/provider-policy-contribution.js",
    "@tsonic/tsts",
  ]);
  assert.doesNotMatch(model, /\bimport\s*(?!\s*type\b)(?:["'{(]|[\w$]+\s+from\b)/u);
});

test("the public C# SDK exposes one package factory, not its source-provider machinery", async () => {
  const sdk = await import("@tsonic/target-csharp/provider");
  assert.equal(typeof sdk.createCsharpProviderPackage, "function");
  for (const name of ["createCsharpPackageSourceProvider", "snapshotCsharpProviderPackage", "rebaseProviderExport", "providerImportsForExports"]) {
    assert.equal(Object.hasOwn(sdk, name), false, name);
  }
  const facade = readFileSync(new URL("../../src/public/provider.ts", import.meta.url), "utf8");
  for (const name of ["CsharpProviderPackageDefinition", "CsharpProviderModuleDefinition", "CsharpProviderModuleSpecifier"]) {
    assert.match(facade, new RegExp(`\\b${name}\\b`, "u"));
  }
});

test("C# package transport contains no capability-specific module, surface or runtime data", () => {
  const root = new URL("../../src/providers/packages/", import.meta.url);
  for (const file of readdirSync(root).filter((entry) => entry.endsWith(".ts"))) {
    const source = readFileSync(new URL(file, root), "utf8");
    assert.doesNotMatch(source, /@tsonic\/(?:csharp-nodejs|rust-nodejs)|Tsonic\.CSharp\.Node|["']node:|includeJsSurfaceMembers|\.includes\(["']js["']\)/u, file);
  }
});
