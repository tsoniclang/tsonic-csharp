import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { compilePreparedTarget, createCheckerExtensions, prepareImports } from "@tsonic/host";
import { emitScalarTarget } from "../../dist/backend/compile.js";
import { csharpSourceSemanticsModules } from "../../dist/source/profiles/source-modules.js";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const hostRoot = resolve(repoRoot, process.env.TSONIC_ROOT ?? "../tsonic");
const fixtureFiles = name => pathToFileURL(resolve(hostRoot, "test/host-units/fixtures", name)).href;

async function compileSource(text, entries, handoff, options = { kind: "record", fields: [] }) {
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const { analysisInput } = await import(fixtureFiles("front/analysis-input.mjs"));
  const fixture = await loadFrontFixture();
  const semantics = csharpSourceSemanticsModules().find(row => row.moduleSpecifier === "@tsonic/csharp/types.js");
  assert.ok(semantics);
  const source = `import type { int } from "${semantics.moduleSpecifier}";\n${text}`;
  const { limits } = analysisInput(fixture, "sdk-minimal", source, entries);
  const provider = "/project/node_modules/@tsonic/target-csharp";
  const types = "/project/node_modules/@tsonic/csharp";
  const reference = { package: fixture.packageOf(provider), version: "1.0.0", moduleSpecifier: "./plugin.js", exportId: "primitive-types" };
  const snapshot = fixture.projectSnapshot({
    sourceFiles: { "main.ts": source },
    libraries: [{ name: "lib.es5.d.ts", text: fixture.sdk.barebonesLibContent }],
    externalEntries: entries.map(name => ({ module: fixture.moduleOf(fixture.packageOf("/project"), "src/main.ts"), name })),
    providerPackages: [{ root: provider, name: "@tsonic/target-csharp" }],
    semanticModules: [reference],
    otherPackages: [{ root: types, name: semantics.packageName, modules: { "types.d.ts": ["declaration", "export type int = number;", true] } }],
    extraFiles: { [`${types}/package.json`]: JSON.stringify({ name: semantics.packageName, version: "1.0.0", exports: {
      ["./types.js"]: "./types.d.ts",
    } }) },
  });
  const extensions = createCheckerExtensions([{ reference, value: { kind: "semantics-module", value: semantics } }]);
  const actual = prepareImports({ navigationCapture: limits.navigationCapture }, snapshot.source.input);
  assert.equal(actual.kind, "ok", actual.diagnostics[0]?.message);
  const previous = snapshot.nativeFacts;
  const carrierHolding = [...previous.carrierHolding, { carrier: "int32", holding: "in-place" }]
    .sort((left, right) => left.carrier < right.carrier ? -1 : 1);
  return compilePreparedTarget({ extensions, limits, snapshot: { ...snapshot, source: actual.value, nativeFacts: {
    carrierHolding,
    ...previous, integerOverflow: [
      { carrier: "int32", operation: "add", result: "int32", law: "wrap" },
      ...previous.integerOverflow.filter(row => row.carrier !== "int32" || row.operation !== "add"),
    ],
  } } }, options, handoff);
}

test("the scalar C# planner consumes a genuine Host program and preserves integer laws in a checked project", async () => {
  const result = await compileSource(`
export const answer = 42;
export function add(left: int, right: int): int { return left + right; }
export function total(): int { return add(20, 22); }
export function count(limit: int): int {
  let current: int = 0;
  while (current < limit) current = current + 1;
  return current;
}
export function readAnswer() { return answer; }`, ["total", "count", "add", "readAnswer"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal(result.value.artifacts.length, 1);
  assert.equal(artifact.kind, "source");
  assert.equal(result.value.roots[0], result.value.contracts[0].owner);
  assert.equal(artifact === result.value.contracts[0].artifact, true);
  const generated = artifact.text;
  assert.match(generated, /public static int add\(int \w+, int \w+\)/u);
  assert.match(generated, /public static long readAnswer\(\)/u);
  assert.match(generated, /unchecked\(/u);
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-scalar-emission-"));
  writeFileSync(resolve(project, artifact.path), generated);
  writeFileSync(resolve(project, "Test.csproj"), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>
<OutputType>Exe</OutputType><TargetFramework>net10.0</TargetFramework><CheckForOverflowUnderflow>true</CheckForOverflowUnderflow>
<TreatWarningsAsErrors>true</TreatWarningsAsErrors></PropertyGroup></Project>`);
  writeFileSync(resolve(project, "Program.cs"), `
System.Console.WriteLine($"{Module.total()}:{Module.readAnswer()}:{Module.count(3)}:{Module.count(0)}:{Module.add(int.MaxValue, 1)}");`);
  const output = execFileSync("dotnet", ["run", "--configuration", "Release", "--nologo", "--disable-build-servers"], {
    cwd: project, encoding: "utf8", env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" },
  });
  assert.equal(output.trim(), "42:42:3:0:-2147483648");
});

test("source refusal never invokes the receiver and unsupported scalar target inputs never emit", async () => {
  const source = await compileSource("export function total(): int { return missing; }", ["total"], () =>
    assert.fail("a source refusal must not call the C# receiver"));
  assert.equal(source.kind, "refused");
  assert.deepEqual(source.diagnostics.map(row => row.code.rendered), ["TS2304"]);

  const unsupported = await compileSource("export function total(): int { return 42; }", ["total"], emitScalarTarget,
    { kind: "record", fields: [["namespace", "Selected"]] });
  assert.equal(unsupported.kind, "refused");
  assert.deepEqual(unsupported.diagnostics.map(row => row.code.rendered), ["CSHARP_UNSUPPORTED_SELECTED_OPERATION"]);
  assert.match(unsupported.diagnostics[0].message, /explicit target options/u);
  assert.equal(Object.hasOwn(unsupported, "value"), false);
});
