import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { analyzeHostProgram, createCheckerExtensions, prepareImports } from "@tsonic/host";
import { planScalarProgram } from "../../dist/backend/planner/host-program/scalar-program.js";
import { printCsharpCompilationUnit } from "../../dist/print/source/index.js";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const hostRoot = resolve(repoRoot, process.env.TSONIC_ROOT ?? "../tsonic");
const fixtureFiles = name => pathToFileURL(resolve(hostRoot, "test/host-units/fixtures", name)).href;

async function compileSource(source, entries) {
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const { nativeInt32Input } = await import(fixtureFiles("native-int32-input.mjs"));
  const frontend = await loadFrontFixture();
  const fixture = { ...frontend, front: { ...frontend.front, createCheckerExtensions } };
  const input = await nativeInt32Input(fixture, source, true, entries);
  const actual = prepareImports({ navigationCapture: input.limits.navigationCapture }, input.snapshot.source.input);
  assert.equal(actual.kind, "ok", actual.diagnostics[0]?.message);
  const previous = input.snapshot.nativeFacts;
  return analyzeHostProgram({ ...input, snapshot: { ...input.snapshot, source: actual.value, nativeFacts: {
    ...previous, integerOverflow: [
      { carrier: "int32", operation: "add", result: "int32", law: "wrap" },
      ...previous.integerOverflow.filter(row => row.carrier !== "int32" || row.operation !== "add"),
    ],
  } } });
}

test("the scalar C# planner consumes a genuine Host program and preserves integer laws in a checked project", async () => {
  const result = await compileSource(`
export const answer = 42;
export function add(left: Native, right: Native): Native { return left + right; }
export function total(): Native { return add(20, 22); }
export function count(limit: Native): Native {
  let current: Native = 0;
  while (current < limit) current = current + 1;
  return current;
}
export function readAnswer() { return answer; }`, ["total", "count", "add", "readAnswer"]);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const plan = planScalarProgram(result.value);
  assert.equal(plan.kind, "complete", plan.kind === "unsupported" ? plan.operation : "");
  const generated = printCsharpCompilationUnit(plan.syntax);
  assert.match(generated, /public static int add\(int \w+, int \w+\)/u);
  assert.match(generated, /public static long readAnswer\(\)/u);
  assert.match(generated, /unchecked\(/u);
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-scalar-emission-"));
  writeFileSync(resolve(project, "Generated.cs"), generated);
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
