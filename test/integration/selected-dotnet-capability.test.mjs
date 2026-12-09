import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { loadSelectedCsharpTarget } from "../../dist/backend/selected-program.js";
import { buildDotnetFixture } from "../helpers/dotnet-fixtures.mjs";
import { compileCsharpSession, csharpPackageInput, csharpPackageRoot } from "../helpers/native-source-package.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const host = resolve(repo, process.env.TSONIC_ROOT ?? "../tsonic");

test("an installed .NET capability supplies the selected external nominal and method to the same C# session", async () => {
  const { loadFrontFixture } = await import(pathToFileURL(resolve(host, "test/host-units/fixtures/front/checked-module.mjs")));
  const { analysisLimits } = await import(pathToFileURL(resolve(host, "test/host-units/fixtures/front/analysis-input.mjs")));
  const fixture = await loadFrontFixture();
  const projectDirectory = resolve(repo, "test/fixtures/dotnet-provider/capability-source-provider");
  const outputDirectory = resolve(repo, ".temp/dotnet-provider-fixtures/capability-source-provider");
  const assembly = buildDotnetFixture({ project: resolve(projectDirectory, "CapabilitySourceProvider.csproj"), projectDirectory, outputDirectory,
    intermediateDirectory: resolve(outputDirectory, "obj"), outputAssemblyName: "Acme.CapabilityContracts.dll" });
  const root = mkdtempSync(resolve(repo, ".temp/selected-dotnet-capability-"));
  try {
    const packageName = "@acme/contracts";
    const packageRoot = resolve(root, "node_modules/@acme/contracts");
    mkdirSync(packageRoot, { recursive: true });
    const entry = resolve(packageRoot, "entry.js");
    writeFileSync(resolve(packageRoot, "package.json"), JSON.stringify({ name: packageName, version: "1.0.0", type: "module",
      exports: "./entry.js", tsonic: { kind: "plugin", contractVersion: 1, entry: "." } }));
    writeFileSync(entry, `import { createDotnetModuleSpecifierPolicy, csharpDotnetProviderContributionKind } from ${JSON.stringify(import.meta.resolve("@tsonic/target-csharp/provider/dotnet"))};
      let issued;
      const once = value => {
        let captured = false;
        return () => {
          if (captured) throw Error("The external provider identity was read again.");
          captured = true;
          return value;
        };
      };
      export function replacePackageFields() {
        issued.id = "another";
        issued.moduleOwnership[0].specifierPrefix = "another/";
        issued.createTargetContributions = () => { throw Error("The selected provider factory was replaced."); };
      }
      export function createTsonicPlugin() {
        const policies = ["@acme/contracts", "@acme/peer"].map(createDotnetModuleSpecifierPolicy);
        return issued = { kind: "target-capability", id: "@acme/contracts", targetId: "csharp", displayName: "Actual contracts",
          moduleOwnership: policies.map(policy => ({ specifierPrefix: policy.modulePrefix })),
          createTargetContributions: context => {
            if (Reflect.set(context.selectedSurfaceIds, 0, "js")) throw Error("A capability can change the selected surfaces.");
            return policies.map((moduleSpecifierPolicy, index) => ({ kind: csharpDotnetProviderContributionKind,
            providerIdentity: Object.defineProperty({ version: "1.0.0", target: "csharp", displayName: "Contracts" }, "id",
              { enumerable: true, get: once(index === 0 ? "acme.contracts.provider" : "acme.peer.provider") }),
            moduleSpecifierPolicy, referenceDirectoryUrl: ${JSON.stringify(pathToFileURL(outputDirectory + "/").href)},
            assemblySourcePackages: [{ assemblyName: "Acme.CapabilityContracts", packageName: moduleSpecifierPolicy.packageName }], targetFramework: "net10.0" }));
          }
        };
      }`);
    const request = { package: fixture.packageOf(packageRoot), packageName, packageRoot, entry };
    const loaded = await loadSelectedCsharpTarget([request]);
    assert.equal(loaded.kind, "ok", loaded.diagnostics[0]?.message);
    (await import(pathToFileURL(entry).href)).replacePackageFields();
    const projectFile = resolve(root, "Example.csproj");
    writeFileSync(projectFile, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework><OutputType>Exe</OutputType></PropertyGroup><ItemGroup><Reference Include="Acme.CapabilityContracts"><HintPath>${assembly}</HintPath></Reference></ItemGroup></Project>`);
    const selection = { providerId: "csharp-provider", capabilityIds: [packageName], surfaceIds: [],
      target: { id: "csharp", surfaces: [], options: { kind: "record", fields: [["projectFile", projectFile]] } } };
    const paths = { projectDirectory: repo, targetOutputRoot: resolve(root, "generated"), cacheRoot: resolve(repo, ".temp/selected-cache") };
    const result = compileCsharpSession({ limits: analysisLimits(), targetModule: fixture.packageOf(csharpPackageRoot),
      capabilityModules: [request.package], selection }, paths, target => {
      const { declarationProviders, semanticModules, requiredProviderModules, extensions } = target.checker;
      assert.equal(declarationProviders.filter(row => row.package === request.package).length, 1);
      const snapshot = fixture.projectSnapshot({ libraries: [], sourceFiles: { "main.ts":
        'import type { Widget } from "@acme/contracts/Shared.js"; import type { Widget as Peer } from "@acme/peer/Shared.js";'
        + 'export function count(value: Widget) { return value.Count(); } export function other(value: Peer) { return value.Count(); }' },
        providerPackages: [csharpPackageInput(target.declarations), { root: packageRoot, name: packageName, version: "1.0.0", pluginEntry: entry }],
        declarationProviders, semanticModules, requiredProviderModules, safetyProviders: target.safetyProviders,
        externalEntries: ["count", "other"].map(name => ({ module: fixture.moduleOf(fixture.packageOf("/project"), "src/main.ts"), name })) });
      return { snapshot: { ...snapshot, nativeFacts: target.nativeFacts }, extensions };
    }, (program, options, target) => {
      for (const [providerId, specifier] of [["acme.contracts.provider", "@acme/contracts/Shared.js"], ["acme.peer.provider", "@acme/peer/Shared.js"]]) {
        const selected = program.index.nativeNominals.find(row => row.provider.module.providerId === providerId);
        assert.equal(selected?.provider.module.moduleSpecifier, specifier);
        assert.ok(program.index.signatures.some(row => row.provider?.module.providerId === providerId));
      }
      return target.handoff(program, options);
    }, loaded.value);
    assert.equal(result.kind, "ok", result.diagnostics.map(issue => issue.message).join("; "));
    assert.deepEqual(result.value.artifacts.map(row => row.kind), ["source"]);
    writeFileSync(resolve(root, "Module.cs"), result.value.artifacts[0].text);
    writeFileSync(resolve(root, "Program.cs"), 'System.Console.Write($"{Module.count(new Shared.Widget())}:{Module.other(new Shared.Widget())}");');
    execFileSync("dotnet", ["build", projectFile, "--nologo", "--disable-build-servers"], { cwd: root, encoding: "utf8" });
    assert.equal(execFileSync("dotnet", [resolve(root, "bin/Debug/net10.0/Example.dll")], { cwd: root, encoding: "utf8" }), "101:101");
    for (const [conflict, message] of [["prefix", /duplicates module prefix/u], ["identity", /duplicates 'acme\.contracts\.provider@1\.0\.0'/u]]) {
      const conflictingRoot = resolve(root, "node_modules", conflict);
      mkdirSync(conflictingRoot, { recursive: true });
      writeFileSync(resolve(conflictingRoot, "package.json"), JSON.stringify({ name: conflict, version: "1.0.0", type: "module" }));
      const conflictingEntry = resolve(conflictingRoot, "entry.js");
      writeFileSync(conflictingEntry, `import { createTsonicPlugin as installed } from ${JSON.stringify(pathToFileURL(entry).href)};
        import { createDotnetModuleSpecifierPolicy } from ${JSON.stringify(import.meta.resolve("@tsonic/target-csharp/provider/dotnet"))};
        export function createTsonicPlugin() {
          const original = installed();
          const policy = createDotnetModuleSpecifierPolicy(${JSON.stringify(conflict === "prefix" ? packageName : "identity")});
          return { ...original, id: ${JSON.stringify(conflict)}, moduleOwnership: [{specifierPrefix: policy.modulePrefix}],
            createTargetContributions: context => {
              const { providerIdentity: { id, ...identity }, ...row } = original.createTargetContributions(context)[0];
              return [{ ...row, providerIdentity: { ...identity, id: ${conflict === "prefix" ? '"other.provider"' : 'id'} },
                moduleSpecifierPolicy: policy, assemblySourcePackages: [{ assemblyName: "Acme.CapabilityContracts", packageName: policy.packageName }] }];
            } };
        }`);
      const conflicting = { package: fixture.packageOf(conflictingRoot), packageRoot: conflictingRoot, packageName: conflict, entry: conflictingEntry };
      for (const pair of [[request, conflicting], [conflicting, request]]) {
        const both = await loadSelectedCsharpTarget(pair);
        assert.equal(both.kind, "ok");
        const refused = both.value.open({ ...selection, capabilityIds: pair.map(item => item.packageName) }, paths,
          () => assert.fail("Overlapping .NET sources started checking."));
        assert.equal(refused.kind, "refused");
        assert.equal(refused.diagnostics[0].code.rendered, "CSHARP_CAPABILITY_INPUT_INVALID");
        assert.match(refused.diagnostics[0].message, message);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
