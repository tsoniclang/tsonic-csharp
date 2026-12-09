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

function install(root, packageOf, referenceDirectory, packageName, assemblies) {
  const packageRoot = resolve(root, "node_modules", packageName);
  const entry = resolve(packageRoot, "entry.js");
  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(resolve(packageRoot, "package.json"), JSON.stringify({ name: packageName, version: "1.0.0", type: "module",
    exports: "./entry.js", tsonic: { kind: "plugin", contractVersion: 1, entry: "." } }));
  writeFileSync(entry, `import { createDotnetModuleSpecifierPolicy, csharpDotnetProviderContributionKind } from ${JSON.stringify(import.meta.resolve("@tsonic/target-csharp/provider/dotnet"))};
    export function createTsonicPlugin() {
      const id = ${JSON.stringify(packageName)};
      const moduleSpecifierPolicy = createDotnetModuleSpecifierPolicy(id);
      return { kind: "target-capability", id, targetId: "csharp", moduleOwnership: [{ specifierPrefix: moduleSpecifierPolicy.modulePrefix }],
        createTargetContributions: () => [{ kind: csharpDotnetProviderContributionKind,
          providerIdentity: { id, version: "1.0.0", target: "csharp", displayName: id },
          moduleSpecifierPolicy, referenceDirectoryUrl: ${JSON.stringify(pathToFileURL(referenceDirectory + "/").href)},
          assemblySourcePackages: ${JSON.stringify(assemblies)}, targetFramework: "net10.0" }] };
    }`);
  return { package: packageOf(packageRoot), packageName, packageRoot, entry };
}

test("an installed declaration needs the actual cross-package CLR base owner, not a same-named peer", async () => {
  const { loadFrontFixture } = await import(pathToFileURL(resolve(host, "test/host-units/fixtures/front/checked-module.mjs")));
  const { analysisLimits } = await import(pathToFileURL(resolve(host, "test/host-units/fixtures/front/analysis-input.mjs")));
  const fixture = await loadFrontFixture();
  const projectDirectory = resolve(repo, "test/fixtures/dotnet-provider/missing-reference-dependency");
  const outputDirectory = resolve(repo, ".temp/dotnet-provider-fixtures/missing-reference-dependency/source");
  const consumerAssembly = buildDotnetFixture({ project: resolve(projectDirectory, "MissingReference.Consumer/MissingReference.Consumer.csproj"),
    projectDirectory, outputDirectory, intermediateDirectory: resolve(outputDirectory, "../obj"), outputAssemblyName: "MissingReference.Consumer.dll" });
  const dependencyAssembly = resolve(outputDirectory, "MissingReference.Dependency.dll");
  const root = mkdtempSync(resolve(repo, ".temp/selected-dotnet-dependency-"));
  try {
    const consumerMapping = { assemblyName: "MissingReference.Consumer", packageName: "@fixture/consumer" };
    const dependencyMapping = { assemblyName: "MissingReference.Dependency", packageName: "@fixture/dependency" };
    const consumer = install(root, fixture.packageOf, outputDirectory, consumerMapping.packageName, [consumerMapping, dependencyMapping]);
    const dependency = install(root, fixture.packageOf, outputDirectory, dependencyMapping.packageName, [consumerMapping, dependencyMapping]);
    const peer = install(root, fixture.packageOf, outputDirectory, "@fixture/peer",
      [consumerMapping, { ...dependencyMapping, packageName: "@fixture/peer" }]);
    const projectFile = resolve(root, "Example.csproj");
    writeFileSync(projectFile, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework><OutputType>Exe</OutputType></PropertyGroup><ItemGroup><Reference Include="MissingReference.Consumer"><HintPath>${consumerAssembly}</HintPath></Reference><Reference Include="MissingReference.Dependency"><HintPath>${dependencyAssembly}</HintPath></Reference></ItemGroup></Project>`);
    const paths = { projectDirectory: repo, targetOutputRoot: resolve(root, "generated"), cacheRoot: resolve(repo, ".temp/selected-cache") };
    const specifier = "@fixture/consumer/MissingReference.Consumer.js";
    const source = `import type { BrokenConsumer } from "${specifier}";
export function preserve(value: BrokenConsumer) { return value; }`;
    const compile = async (packages, receive) => {
      const loaded = await loadSelectedCsharpTarget(packages);
      assert.equal(loaded.kind, "ok", loaded.diagnostics[0]?.message);
      const selection = { providerId: "csharp-provider", capabilityIds: packages.map(row => row.packageName), surfaceIds: [],
        target: { id: "csharp", surfaces: [], options: { kind: "record", fields: [["projectFile", projectFile]] } } };
      return compileCsharpSession({ limits: analysisLimits(), targetModule: fixture.packageOf(csharpPackageRoot),
        capabilityModules: packages.map(row => row.package), selection }, paths, target => {
        const { declarationProviders, semanticModules, requiredProviderModules, extensions } = target.checker;
        const snapshot = fixture.projectSnapshot({ libraries: [], sourceFiles: { "main.ts": source },
          providerPackages: [csharpPackageInput(target.declarations), ...packages.map(row => ({
            root: row.packageRoot, name: row.packageName, version: "1.0.0", pluginEntry: row.entry,
          }))], declarationProviders, semanticModules, requiredProviderModules, safetyProviders: target.safetyProviders,
          externalEntries: [{ module: fixture.moduleOf(fixture.packageOf("/project"), "src/main.ts"), name: "preserve" }] });
        return { snapshot: { ...snapshot, nativeFacts: target.nativeFacts }, extensions };
      }, receive, loaded.value);
    };
    const accepted = await compile([consumer, dependency], (program, options, target) => {
      assert.ok(program.index.nativeNominals.some(row => row.provider.module.providerId === consumer.packageName));
      assert.ok(program.index.nativeNominals.some(row => row.provider.module.providerId === dependency.packageName));
      return target.handoff(program, options);
    });
    assert.equal(accepted.kind, "ok", accepted.diagnostics.map(issue => issue.message).join("; "));
    assert.deepEqual(accepted.value.artifacts.map(row => row.kind), ["source"]);
    writeFileSync(resolve(root, "Module.cs"), accepted.value.artifacts[0].text);
    writeFileSync(resolve(root, "Program.cs"), `var value = new MissingReference.Consumer.BrokenConsumer();
      System.Console.Write(object.ReferenceEquals(value, Module.preserve(value)));`);
    execFileSync("dotnet", ["build", projectFile, "--nologo", "--disable-build-servers"], { cwd: root, encoding: "utf8" });
    assert.equal(execFileSync("dotnet", [resolve(root, "bin/Debug/net10.0/Example.dll")], { cwd: root, encoding: "utf8" }), "True");
    for (const packages of [[consumer], [consumer, peer]]) {
      const refused = await compile(packages, () => assert.fail("A missing checked dependency reached emission."));
      assert.equal(refused.kind, "refused", packages.map(row => row.packageName).join(", "));
      const diagnostic = refused.diagnostics[0];
      assert.match(diagnostic.message, /@fixture\/dependency\/MissingReference\.Dependency\.js/u, JSON.stringify(diagnostic).slice(0, 2200));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
