import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { TstsSourceProviderContractVersion } from "@tsonic/tsts";
import { loadSelectedCsharpTarget } from "../../dist/backend/selected-program.js";
import { compileCsharpSession, csharpPackageInput, csharpPackageRoot } from "../helpers/native-source-package.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const host = resolve(repo, process.env.TSONIC_ROOT ?? "../tsonic");

test("a selected installed capability owns its source declaration and runtime contribution", async () => {
  const { loadFrontFixture } = await import(pathToFileURL(resolve(host, "test/host-units/fixtures/front/checked-module.mjs")));
  const { analysisLimits } = await import(pathToFileURL(resolve(host, "test/host-units/fixtures/front/analysis-input.mjs")));
  const fixture = await loadFrontFixture();
  mkdirSync(resolve(repo, ".temp"), { recursive: true });
  const directory = mkdtempSync(resolve(repo, ".temp/selected-capability-"));
  const id = "measurement-units";
  const moduleSpecifier = "measure/units";
  function install(name, kind, driver = null) {
    const packageRoot = resolve(directory, name);
    mkdirSync(packageRoot);
    writeFileSync(resolve(packageRoot, "package.json"), JSON.stringify({ name, type: "module", version: "2.0.0",
      exports: "./index.js", tsonic: { kind: "plugin", contractVersion: 1, entry: "." } }));
    const entry = resolve(packageRoot, "index.js");
    writeFileSync(entry, `import { createCsharpProviderPackage, csharpProviderPolicyContribution } from ${JSON.stringify(import.meta.resolve("@tsonic/target-csharp/provider"))};
      export function createTsonicPlugin() {
        const owner = ${JSON.stringify(name)};
        const provider = createCsharpProviderPackage({ id: "measurement-units", displayName: owner,
          providerIdentity: { id: owner, version: "2.0.0", extensionContractVersion: ${JSON.stringify(TstsSourceProviderContractVersion)} },
          modules: [{ moduleSpecifier: "measure/units", providerModuleId: "units", getExports: () =>
            [{ kind: "type", id: "flag", name: "Flag", type: { kind: ${JSON.stringify(kind)} } }] }],
          moduleSpecifiers: [{ moduleSpecifier: "measure/units", canonicalModuleSpecifier: "measure/units" }],
          virtualDeclarationFileName: () => "tsts-provider://measure/units.d.ts",
          moduleDiagnostic: kind => ({ extensionId: owner, extensionCode: kind, numericCode: 9380001, category: "error", message: kind }),
          createPolicy: () => csharpProviderPolicyContribution(owner, "2.0.0", [], [], ${JSON.stringify(driver)} ?? undefined),
          runtime: { artifacts: ${JSON.stringify(driver === null ? [{ kind: "asset", path: "measure.txt", text: name }] : [
            { kind: "source", path: "StartupDriver.cs", text: 'namespace StartupFixture; public static class Driver { public static void Run() => System.Console.Write("driver"); }' },
          ])} }
        });
        return { ...provider,
          createTargetContributions(context) {
            const contributions = provider.createTargetContributions(context);
            context.selectedSurfaceIds.push("not-a-selected-surface");
            return contributions;
          },
          sourceCompilerContributions(context) {
            if (context.selectedSurfaceIds.includes("not-a-selected-surface")) throw new Error("Crossed provider selection");
            return provider.sourceCompilerContributions(context);
          },
        };
      }`);
    return { packageRoot, entry, packageName: name, package: fixture.packageOf(packageRoot) };
  }
  try {
    const first = install("boolean-measures", "boolean");
    const second = install("string-measures", "string");
    const paths = { projectDirectory: repo, targetOutputRoot: resolve(directory, "out"), cacheRoot: resolve(repo, ".temp/selected-cache") };
    let preparations = 0;
    const compile = (pack, requested, ids, fields = [], entry = "") => compileCsharpSession({ limits: analysisLimits(), targetModule: fixture.packageOf(csharpPackageRoot),
      capabilityModules: requested.map(row => row.package), selection: { providerId: "csharp-provider", capabilityIds: ids,
        surfaceIds: [], target: { id: "csharp", surfaces: [], options: { kind: "record", fields } } } }, paths, () => {
      preparations++;
      return fixture.captureProject({ libraries: [], sourceFiles: { "main.ts":
        `import type { Flag } from "${moduleSpecifier}"; export function keep(value: Flag): Flag { return value; }${entry}` },
        providerPackages: [csharpPackageInput(), ...requested.map(row => ({
          root: row.packageRoot, name: row.packageName, version: "2.0.0", pluginEntry: row.entry,
        }))],
        externalEntries: [{ module: fixture.moduleOf(fixture.packageOf("/project"), "src/main.ts"), name: "keep" }] });
    }, (program, options, target) => target.handoff(program, options), pack);
    const native = await loadSelectedCsharpTarget([]);
    assert.equal(native.kind, "ok");
    const missing = compile(native.value, [], [id]);
    assert.equal(missing.kind, "refused");
    assert.equal(missing.diagnostics[0].code.rendered, "TSONIC_CAPABILITY_PACKAGE_MISMATCH");
    assert.equal(preparations, 0);
    const unprovided = compile(native.value, [], []);
    assert.equal(unprovided.kind, "refused");
    assert.deepEqual(unprovided.diagnostics.map(issue => issue.code.rendered), ["TS2307"]);
    assert.equal(Object.hasOwn(unprovided, "value"), false);
    const duplicated = await loadSelectedCsharpTarget([first, second]);
    assert.equal(duplicated.kind, "refused");
    assert.match(duplicated.diagnostics[0].message, /Multiple installed packages supply/u);
    for (const [owner, peer, expected] of [[first, second, "bool"], [second, first, "string"]]) {
      const loaded = await loadSelectedCsharpTarget([owner]);
      assert.equal(loaded.kind, "ok", loaded.diagnostics[0]?.message);
      const pack = loaded.value(paths);
      const callerCopy = pack.capabilityModules;
      callerCopy[0] = peer.package;
      assert.deepEqual(pack.capabilityModules, [owner.package]);
      const before = preparations;
      for (const [requested, ids, code] of [
        [[peer], [id], "TSONIC_CAPABILITY_PACKAGE_MISMATCH"],
        [[], [id], "TSONIC_CAPABILITY_PACKAGE_MISMATCH"],
        [[owner], ["different-capability"], "CSHARP_CAPABILITY_INPUT_INVALID"],
      ]) {
        const denied = compile(loaded.value, requested, ids);
        assert.equal(denied.kind, "refused");
        assert.equal(denied.diagnostics[0].code.rendered, code);
        assert.equal(preparations, before);
      }
      const result = compile(loaded.value, [owner], [id]);
      assert.equal(result.kind, "ok", result.diagnostics.map(row => row.message).join("; "));
      assert.ok(result.value.artifacts.find(row => row.kind === "source").text.includes(`${expected} keep(${expected} `));
      assert.equal(result.value.artifacts.find(row => row.path === "measure.txt")?.text, owner.packageName);
      assert.equal(result.value.contracts.find(row => row.owner === "measure.txt")?.artifact.text, owner.packageName);
      const userProject = resolve(owner.packageRoot, "Owned.csproj");
      const original = '<Project Sdk="Microsoft.NET.Sdk" />';
      writeFileSync(userProject, original);
      const user = compile(loaded.value, [owner], [id], [["projectFile", userProject]]);
      assert.equal(user.kind, "ok", user.diagnostics[0]?.message);
      assert.deepEqual(user.value.artifacts.map(row => row.kind), ["source"]);
      assert.ok(user.value.artifacts[0].text.includes(`${expected} keep(${expected} `));
      assert.equal(readFileSync(userProject, "utf8"), original);
    }
    const driven = install("driver-measures", "boolean", { id: "driver", declaringType: {
      kind: "target-named", id: "StartupFixture.Driver", csharpRender: { kind: "named", namespace: ["StartupFixture"], name: "Driver" },
    }, runMethodName: "Run", runWithEntrypointMethodName: "RunWithEntrypoint" });
    const loaded = await loadSelectedCsharpTarget([driven]);
    assert.equal(loaded.kind, "ok", loaded.diagnostics[0]?.message);
    const entry = '\nimport { Console } from "@tsonic/dotnet/System.js"; Console.Write("entry:");';
    const executable = compile(loaded.value, [driven], [id], [["assemblyName", "Driven"], ["outputType", "Exe"]], entry);
    assert.equal(executable.kind, "ok", executable.diagnostics[0]?.message);
    const emitted = resolve(directory, "emitted");
    for (const artifact of executable.value.artifacts) {
      const target = resolve(emitted, artifact.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, artifact.text);
    }
    assert.equal(execFileSync("dotnet", ["run", "--project", "Driven.csproj", "--disable-build-servers"],
      { cwd: emitted, encoding: "utf8" }), "entry:driver");
    const projectFile = resolve(directory, "Own.csproj");
    writeFileSync(projectFile, '<Project Sdk="Microsoft.NET.Sdk" />');
    const userOwned = compile(loaded.value, [driven], [id], [["projectFile", projectFile]], entry);
    assert.equal(userOwned.kind, "ok", userOwned.diagnostics[0]?.message);
    assert.deepEqual(userOwned.value.artifacts.map(row => row.kind), ["source"]);
    assert.doesNotMatch(userOwned.value.artifacts[0].text, /StartupFixture|TsonicEntrypoint/u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
