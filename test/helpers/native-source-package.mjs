import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compilePreparedTarget } from "@tsonic/host";
import assert from "node:assert/strict";
import { createCsharpTargetPack } from "@tsonic/target-csharp";
import manifest from "@tsonic/target-csharp/package.json" with { type: "json" };

export const csharpPackageRoot = dirname(fileURLToPath(import.meta.resolve("@tsonic/target-csharp/package.json")));
export const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
export const hostRoot = resolve(repoRoot, process.env.TSONIC_ROOT ?? "../tsonic");
export const fixtureFiles = name => pathToFileURL(resolve(hostRoot, "test/host-units/fixtures", name)).href;

export const defaultOptions = { kind: "record", fields: [] };
export const selectedPaths = { projectDirectory: repoRoot, targetOutputRoot: resolve(repoRoot, ".temp", "selected-output"),
  cacheRoot: resolve(repoRoot, ".temp", "selected-cache") };
const selected = await createCsharpTargetPack([]);
assert.equal(selected.kind, "ok", selected.diagnostics[0]?.message);
export const withSelectedCsharpTarget = (selection, paths, use) => selected.value(paths).withSession(selection, use);

export async function checkNativeSource(source, { surfaceIds = [], libraries = [] } = {}) {
  const { loadFrontFixture, navigationCapture } = await import(fixtureFiles("front/checked-module.mjs"));
  const { analysisLimits } = await import(fixtureFiles("front/analysis-input.mjs"));
  const { openProgram } = await import(pathToFileURL(resolve(hostRoot, "packages/host/dist/front/checker.js")).href);
  const { OpenedProgram } = await import(pathToFileURL(resolve(hostRoot, "packages/host/dist/front/handles.js")).href);
  const fixture = await loadFrontFixture();
  const result = withSelectedCsharpTarget({ providerId: "csharp-provider", capabilityIds: [], surfaceIds,
    target: { id: "csharp", surfaces: surfaceIds, options: defaultOptions } }, selectedPaths, target => {
    const supplied = target.supplySource();
    if (supplied.kind === "refused") return supplied;
    const { extensions, declarations, contributions, nativeFacts } = supplied.value;
    const captured = fixture.projectSnapshot({ sourceFiles: { "main.ts": source }, libraries: fixture.sdk.getBundledLibraryClosure(libraries),
      providerPackages: [{ ...csharpPackageInput(), declarations }], ...contributions });
    return openProgram({ extensions, navigationCapture, literalCapture: analysisLimits().evaluation }, { ...captured, nativeFacts });
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  return OpenedProgram.checked(result.value);
}

export function csharpPackageInput() {
  return { root: csharpPackageRoot, name: manifest.name, version: manifest.version,
    pluginEntry: fileURLToPath(import.meta.resolve("@tsonic/target-csharp")) };
}

export function compileCsharpSession(request, paths, project, receive, prepare = selected.value, supply = target => target.supplySource()) {
  const pack = prepare(paths);
  return compilePreparedTarget({ ...request, get source() {
    const captured = project();
    return { input: captured.source.input, entryPoint: captured.entryPoint, externalEntries: captured.contributions.externalEntries };
  } }, { package: pack.package, capabilityModules: pack.capabilityModules, withSession: (selection, compile) =>
    pack.withSession(selection, target => compile({
      supplySource: () => supply(target),
      handoff: (program, options) => receive(program, options, target),
    })) });
}

export function compileCsharpInput(fixture, paths, input, receive) {
  return compileCsharpSession({ limits: input.limits, selection: input.snapshot.selection,
    targetModule: fixture.packageOf(csharpPackageRoot), capabilityModules: [] }, paths, () => input.snapshot, receive, selected.value, () => ({
      kind: "ok", diagnostics: [], value: { declarations: [], extensions: input.extensions,
        contributions: input.snapshot.contributions, nativeFacts: input.snapshot.nativeFacts },
    }));
}

export function runNative(artifact, driver, { allowUnsafe = false, nullable = false, reference = null, platform = null } = {}) {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-scalar-emission-"));
  writeFileSync(resolve(project, artifact.path), artifact.text);
  writeFileSync(resolve(project, "Test.csproj"), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>
<OutputType>Exe</OutputType><TargetFramework>net11.0</TargetFramework><CheckForOverflowUnderflow>true</CheckForOverflowUnderflow>
<AllowUnsafeBlocks>${allowUnsafe}</AllowUnsafeBlocks>
${nullable ? "<Nullable>enable</Nullable>" : ""}
${platform === null ? "" : `<PlatformTarget>${platform}</PlatformTarget>`}
<TreatWarningsAsErrors>true</TreatWarningsAsErrors></PropertyGroup>
${reference === null ? "" : `<ItemGroup><Reference Include="ScopedProvider"><HintPath>${reference}</HintPath></Reference></ItemGroup>`}
</Project>`);
  writeFileSync(resolve(project, "Program.cs"), driver);
  return execFileSync("dotnet", ["run", "--configuration", "Release", "--nologo", "--disable-build-servers"], {
    cwd: project, encoding: "utf8", env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" },
  }).trim();
}

export async function compileReflectedSource(source, names, handoff, references = [], {
  options = defaultOptions, sources = {}, paths = selectedPaths, packages = {}, library = "native", selectNativeFacts = null,
} = {}) {
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const { analysisLimits } = await import(fixtureFiles("front/analysis-input.mjs"));
  const fixture = await loadFrontFixture();
  const providerPackage = fixture.packageOf(csharpPackageRoot);
  const limits = analysisLimits();
  const fields = references.length === 0 ? options.fields : [...options.fields,
    ["providerReferences", { kind: "record", fields: [["assemblies", references.map(path => relative(paths.projectDirectory, path))]] }]];
  const surfaceIds = library === "es5" ? ["js"] : [];
  const selection = { providerId: "csharp-provider", capabilityIds: [], surfaceIds,
    target: { id: "csharp", surfaces: surfaceIds, options: { kind: "record", fields } } };
  return compileCsharpSession({ limits, selection, targetModule: providerPackage, capabilityModules: [] }, paths, () =>
    fixture.captureProject({
      sourceFiles: { "main.ts": source, ...sources }, libraries: library === "es5" ? fixture.sdk.getBundledLibraryClosure(["lib.es5.d.ts"]) : [],
      providerPackages: [csharpPackageInput()],
      otherPackages: Object.entries(packages).map(([name, text]) => ({
        root: `/project/node_modules/${name}`, name, modules: { "index.ts": ["source", text, false] },
      })),
      extraFiles: Object.fromEntries(Object.keys(packages).map(name => [
        `/project/node_modules/${name}/package.json`, JSON.stringify({ name, version: "1.0.0", types: "index.ts" }),
      ])),
      externalEntries: names.map(entry => ({
        module: fixture.moduleOf(fixture.packageOf("/project"), typeof entry === "string" ? "src/main.ts" : entry.path),
        name: typeof entry === "string" ? entry : entry.name,
      })),
    }), (program, options, target) => handoff(program, options, target, providerPackage, fixture.ids.decodeModuleId), undefined,
  selectNativeFacts === null ? undefined : target => {
    const supplied = target.supplySource();
    assert.equal(supplied.kind, "ok", supplied.diagnostics[0]?.message);
    return { ...supplied, value: { ...supplied.value, nativeFacts: selectNativeFacts(supplied.value.nativeFacts) } };
  });
}
