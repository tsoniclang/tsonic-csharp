import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import {
  createDotnetModuleSpecifierPolicy,
  createDotnetReflectionTypeDataProvider,
  createDotnetSourceDeclarationProviderSet,
} from "@tsonic/target-csharp/provider/dotnet";

function registration(id, packageName) {
  const moduleSpecifierPolicy = createDotnetModuleSpecifierPolicy(packageName);
  const projectDirectory = resolve(import.meta.dirname, "../../../..");
  const provider = createDotnetReflectionTypeDataProvider({
    moduleSpecifierPolicy,
    projectDirectory,
    storage: { toolBuildRoot: resolve(projectDirectory, ".temp/registration-tool"), cacheRoot: resolve(projectDirectory, ".temp/registration-cache") },
    providerIdentity: { id, version: "1.2.3", target: "csharp", displayName: id },
    disablePersistentCache: true,
  });
  return { provider, moduleSpecifierPolicy };
}

const primary = registration("fixture.primary", "@fixture/primary");

test("distinct .NET source providers resolve their own native module selection", () => {
  const peer = registration("fixture.peer", "@fixture/peer");
  for (const entries of [[primary, peer], [peer, primary]]) {
    const providers = createDotnetSourceDeclarationProviderSet(entries);
    for (const [index, provider] of providers.entries()) {
      const entry = entries[index];
      const own = entry.moduleSpecifierPolicy.modulePrefix + "System.js";
      const other = entries[1 - index].moduleSpecifierPolicy.modulePrefix + "System.js";
      assert.equal(provider.identity.id, entry.provider.identity.id);
      assert.equal(provider.resolveModule(own, { requestedExports: ["Console"] }).kind, "virtual");
      assert.equal(provider.ownsModule(other, {}).kind, "unowned");
    }
  }
});

for (const [role, peer, message] of [
  ["identity", registration("fixture.primary", "@fixture/different"), "duplicates 'fixture.primary@1.2.3'"],
  ["module prefix", registration("fixture.different", "@fixture/primary"), "duplicates module prefix '@fixture/primary/'"],
]) {
  test(`a duplicate .NET source provider ${role} is refused at registration`, () => {
    for (const entries of [[primary, peer], [peer, primary]]) {
      assert.throws(() => createDotnetSourceDeclarationProviderSet(entries),
        { message: `.NET source provider registration ${message}.` });
    }
  });
}
