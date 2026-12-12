import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { TstsSourceProviderContractVersion } from "@tsonic/tsts";
import { createCsharpTargetPack } from "@tsonic/target-csharp";
import { compileCsharpSession, csharpPackageInput, csharpPackageRoot } from "../helpers/native-source-package.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const host = resolve(repo, process.env.TSONIC_ROOT ?? "../tsonic");

test("installed policy selects the actual checked signature, not a peer with the same ABI", async () => {
  const { loadFrontFixture } = await import(pathToFileURL(resolve(host, "test/host-units/fixtures/front/checked-module.mjs")));
  const { analysisLimits } = await import(pathToFileURL(resolve(host, "test/host-units/fixtures/front/analysis-input.mjs")));
  const fixture = await loadFrontFixture();
  const root = mkdtempSync(resolve(repo, ".temp/selected-policy-"));
  try {
    const packageName = "@fixture/policy";
    const packageRoot = resolve(root, "node_modules", packageName);
    const entry = resolve(packageRoot, "entry.js");
    mkdirSync(packageRoot, { recursive: true });
    writeFileSync(resolve(packageRoot, "package.json"), JSON.stringify({ name: packageName, version: "1.0.0", type: "module",
      exports: "./entry.js", tsonic: { kind: "plugin", contractVersion: 1, entry: "." } }));
    writeFileSync(entry, `import { createCsharpProviderPackage, csharpProviderPolicyContribution } from ${JSON.stringify(import.meta.resolve("@tsonic/target-csharp/provider"))};
      const providerId = "fixture.policy";
      const providerVersion = "1.0.0";
      const moduleSpecifier = "@fixture/policy";
      const providerModuleId = "policy-model";
      const identity = (exportId, exportName = exportId) => ({
        kind: "signature", providerId, providerVersion, providerModuleId, moduleSpecifier, exportId, exportName, signatureId: exportId + ".call"
      });
      const booleanFormal = name => ({ name, type: { kind: "boolean" } });
      const declaration = name => ({ id: name, name, kind: "function",
        signatures: [{ id: name + ".call", returnType: { kind: "boolean" }, parameters: name === "permute"
          ? [booleanFormal("left"), booleanFormal("right")] : [booleanFormal("value")] }] });
      const staticMethod = name => ({ id: name + ".member", name, kind: "method", static: true, signatures: declaration(name).signatures });
      const staticOwner = { id: "Operations", name: "Operations", kind: "class",
        members: ["keep", "flip", "refused"].map(staticMethod) };
      const staticIdentity = name => ({ ...identity(staticOwner.id), signatureId: name + ".call",
        memberId: name + ".member", memberStatic: true, memberKey: { kind: "property-key", name } });
      const declaringType = { kind: "target-named", id: "PolicyFixture.Ops", csharpRender: { kind: "named", namespace: ["PolicyFixture"], name: "Ops" } };
      const nativeBool = { kind: "source-primitive", name: "bool" };
      const parameter = name => ({ name, type: nativeBool, passingMode: "by-value" });
      const transport = (sourceParameterIndex, targetParameterIndex) => ({ sourceParameterIndex, targetParameterIndex,
        sourcePassingMode: "by-value", targetPassingMode: "by-value", sourceAcceptsOmission: false,
        targetAcceptsOmission: false, sourceRest: false, targetParamsArray: false });
      const relation = (name, targetName) => ({ kind: "signature", source: identity(name),
        targetBinding: { target: "csharp", kind: "class", id: declaringType.id, sourceName: "Ops", targetName: "Ops", csharpType: declaringType },
        targetMember: { kind: "method", id: declaringType.id + "." + targetName, declaringType, static: true, sourceName: name, targetName,
          parameters: name === "permute" ? [parameter("one"), parameter("two")] : [parameter("value")], returnType: nativeBool },
        receiver: { kind: "none" }, parameters: name === "permute" ? [transport(1, 0), transport(0, 1)] : [transport(0, 0)],
        bindingTypeParameters: [], methodTypeParameters: [], invocationTypeParameters: [],
        bindingTypeArgumentSource: "selected-operation-type-arguments", selectedTypeParameterCount: 0 });
      const diagnostic = { extensionId: providerId, extensionCode: "POLICY_OPERATION_REFUSED", numericCode: 9380123, category: "error", message: "The selected policy refuses this operation." };
      export function createTsonicPlugin() {
        return createCsharpProviderPackage({ id: moduleSpecifier, displayName: "Selected policy", providerIdentity: { id: providerId, version: providerVersion,
          extensionContractVersion: ${JSON.stringify(TstsSourceProviderContractVersion)} },
          modules: [{ moduleSpecifier, providerModuleId, getExports: () => [...["keep", "flip", "refused", "permute"].map(declaration), staticOwner] }],
          moduleSpecifiers: [{ moduleSpecifier, canonicalModuleSpecifier: moduleSpecifier }],
          virtualDeclarationFileName: () => "tsts-provider://policy/operations.d.ts", moduleDiagnostic: () => diagnostic,
          createPolicy: () => csharpProviderPolicyContribution(providerId, providerVersion, [
            relation("keep", "Same"), relation("flip", "Opposite"), relation("permute", "Permute"),
            { ...relation("keep", "Opposite"), source: staticIdentity("keep") },
            { ...relation("flip", "Same"), source: staticIdentity("flip") },
          ], [
            { source: identity("refused"), diagnostic }, { source: identity("flip", "not_the_issued_name"), diagnostic },
            { source: staticIdentity("refused"), diagnostic },
            { source: { ...staticIdentity("flip"), memberKey: { kind: "property-key", name: "keep" } }, diagnostic },
          ], { id: "fixture.driver", declaringType, runMethodName: "Run", runWithEntrypointMethodName: "RunEntrypoint" }),
          runtime: { artifacts: [{ kind: "source", path: "PolicyOps.cs", text: 'namespace PolicyFixture; public static class Ops { public static bool Same(bool x) => x; public static bool Opposite(bool x) => !x; public static bool Permute(bool one, bool two) => one && !two; public static void Run() => System.Console.Write(":driver"); public static void RunEntrypoint(System.Threading.Tasks.Task entry) { entry.GetAwaiter().GetResult(); System.Console.Write(":driver completed entry"); } }' }] }
        });
      }`);
    const request = { package: fixture.packageOf(packageRoot), packageName, packageRoot, entry };
    const loaded = await createCsharpTargetPack([request]);
    assert.equal(loaded.kind, "ok", loaded.diagnostics[0]?.message);
    const selection = { providerId: "csharp-provider", capabilityIds: [packageName], surfaceIds: [],
      target: { id: "csharp", surfaces: [], options: { kind: "record", fields: [["assemblyName", "Policy"]] } } };
    const paths = { projectDirectory: repo, targetOutputRoot: resolve(root, "generated"), cacheRoot: resolve(repo, ".temp/selected-cache") };
    const compile = (source, entries, { libraries = [], executable = false } = {}) => compileCsharpSession({ limits: analysisLimits(),
      targetModule: fixture.packageOf(csharpPackageRoot), capabilityModules: [request.package], selection: executable
        ? { ...selection, target: { ...selection.target, options: { kind: "record", fields: [["assemblyName", "Policy"], ["outputType", "Exe"]] } } }
        : selection }, paths, () =>
      fixture.captureProject({ libraries, sourceFiles: { "main.ts": source },
        providerPackages: [csharpPackageInput(), { root: packageRoot, name: packageName, version: "1.0.0", pluginEntry: entry }],
        externalEntries: entries.map(name => ({ module: fixture.moduleOf(fixture.packageOf("/project"), "src/main.ts"), name })) }),
    (program, options, target) => target.handoff(program, options), loaded.value);
    const wrong = 'import { refused } from "@fixture/policy"; export function test(value:boolean) { return refused(value); }';
    const refusal = compile(wrong, ["test"]);
    assert.equal(refusal.kind, "refused");
    assert.equal(refusal.diagnostics[0].code.extensionCode, "POLICY_OPERATION_REFUSED", refusal.diagnostics[0].message);
    assert.equal(refusal.diagnostics[0].source, "fixture.policy");
    assert.equal(refusal.diagnostics[0].site.origin.start, wrong.indexOf("refused(value)"));
    const badMember = 'import { Operations } from "@fixture/policy"; export function test(value:boolean) { return Operations.refused(value); }';
    const refusedMember = compile(badMember, ["test"]);
    assert.equal(refusedMember.kind, "refused");
    assert.equal(refusedMember.diagnostics[0].code.extensionCode, "POLICY_OPERATION_REFUSED", refusedMember.diagnostics[0].message);
    assert.equal(refusedMember.diagnostics[0].site.origin.start, badMember.indexOf("Operations.refused(value)"));
    const source = `import { keep, flip, Operations } from "@fixture/policy";
export function first(value:boolean) { return keep(value); }
export function second(value:boolean) { return flip(value); }
export function firstMember(value:boolean) { return Operations.keep(value); }
export function secondMember(value:boolean) { return Operations.flip(value); }`;
    const entries = ["first", "second", "firstMember", "secondMember"];
    const noRuntimeInitialization = compile(source, entries);
    assert.equal(noRuntimeInitialization.kind, "ok", noRuntimeInitialization.diagnostics[0]?.message);
    const inert = noRuntimeInitialization.value.artifacts.find(row => row.path === "Module.cs").text;
    assert.doesNotMatch(inert, /ModuleInitializerAttribute|static Module\(\)/u);
    assert.match(inert, /global::PolicyFixture\.Ops\.Same\(/u);
    assert.match(inert, /global::PolicyFixture\.Ops\.Opposite\(/u);
    const accepted = compile(source + `
import { Console } from "@tsonic/dotnet/System.js";
import { permute } from "@fixture/policy";
Console.Write("initialized:");
function left(value:boolean):boolean { Console.Write("left:"); return value; }
function right(value:boolean):boolean { Console.Write("right:"); return !value; }
export function ordered(value:boolean):boolean { return permute(left(value), right(value)); }`, [...entries, "ordered"]);
    assert.equal(accepted.kind, "ok", accepted.diagnostics[0]?.message);
    const generated = accepted.value.artifacts.find(row => row.path === "Module.cs").text;
    assert.match(generated, /\[global::System\.Runtime\.CompilerServices\.ModuleInitializerAttribute\]/u);
    assert.doesNotMatch(generated, /static Module\(\)/u);
    const emitted = resolve(root, "emitted");
    for (const artifact of accepted.value.artifacts) {
      const path = resolve(emitted, artifact.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, artifact.text);
    }
    const runner = resolve(root, "runner");
    mkdirSync(runner);
    writeFileSync(resolve(runner, "Runner.csproj"), '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework><OutputType>Exe</OutputType></PropertyGroup><ItemGroup><ProjectReference Include="../emitted/Policy.csproj" /></ItemGroup></Project>');
    writeFileSync(resolve(runner, "Program.cs"), 'System.Console.Write($"{PolicyFixture.Ops.Same(true)}:"); System.Console.Write($"{Module.first(true)}:{Module.second(true)}:{Module.firstMember(true)}:{Module.secondMember(true)}:"); System.Console.Write(Module.ordered(true));');
    assert.equal(execFileSync("dotnet", ["run", "--project", "Runner.csproj", "--disable-build-servers"],
      { cwd: runner, encoding: "utf8" }), "initialized:True:True:False:False:True:left:right:False");

    const startup = `import { Console } from "@tsonic/dotnet/System.js";
async function read():Promise<boolean> { return true; }
const flag:boolean = await read();
if (flag) Console.Write("selected store");`;
    const libraries = fixture.sdk.getBundledLibraryClosure(["lib.es5.d.ts"]);
    for (const [text, invocation, expected] of [
      [startup, /global::PolicyFixture\.Ops\.RunEntrypoint\(runSelectedModules\(\)\)/u, "selected store:driver completed entry"],
      [startup.replace("await read()", "true"), /global::PolicyFixture\.Ops\.Run\(\)/u, "selected store:driver"],
    ]) {
      const executable = compile(text, [], { libraries, executable: true });
      assert.equal(executable.kind, "ok", executable.diagnostics[0]?.message);
      assert.match(executable.value.artifacts.find(row => row.path === "Module.cs").text, invocation);
      const directory = mkdtempSync(resolve(root, "driver-"));
      for (const artifact of executable.value.artifacts) {
        const path = resolve(directory, artifact.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, artifact.text);
      }
      assert.equal(execFileSync("dotnet", ["run", "--project", "Policy.csproj", "--disable-build-servers"],
        { cwd: directory, encoding: "utf8" }), expected);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
