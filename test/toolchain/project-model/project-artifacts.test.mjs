import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { planCsharpProject, planCsharpProjectFile } from "../../../dist/backend/planner/project/project-artifacts.js";
import { materializeCsharpOutputPlan } from "../../../dist/backend/emission/project.js";
import { createTsonicPlugin } from "@tsonic/target-csharp";
import { compileReflectedSource, selectedPaths } from "../../helpers/native-source-package.mjs";
import { printCsharpProjectFile } from "../../../dist/print/project/csharp-project.js";
import {
  createCsharpTargetConfiguration,
  validateCsharpTargetOptions,
} from "../../../dist/options/csharp-target-options.js";
import {
  analyzeCsharpProject,
} from "../../../dist/analysis/project/index.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const fixtureProjectRoot = join(repoRoot, ".temp", "project-artifacts-installed-runtime");
mkdirSync(fixtureProjectRoot, { recursive: true });
writeFileSync(join(fixtureProjectRoot, "global.json"), readFileSync(join(repoRoot, "global.json")));

test("project artifact emits explicit target-owned .NET references", () => {
  const project = planCsharpProjectFile(fakeInput({
    references: {
      projects: ["../csharp-runtime/src/Tsonic.CSharp.Runtime/Tsonic.CSharp.Runtime.csproj"],
      packages: [
        {
          include: "Tsonic.CSharp.Runtime",
          version: "0.0.1",
          privateAssets: "all",
          includeAssets: "runtime; build; native; contentfiles; analyzers",
        },
      ],
      frameworks: ["Microsoft.AspNetCore.App"],
      assemblies: [
        {
          include: "Example.Assembly",
          hintPath: "../lib/Example.Assembly.dll",
        },
      ],
    },
  }));
  const text = printCsharpProjectFile(project);

  assert.equal(project.path, "TsonicGenerated.csproj");
  assert.match(text, /<ProjectReference Include="\.\.\/csharp-runtime\/src\/Tsonic\.CSharp\.Runtime\/Tsonic\.CSharp\.Runtime\.csproj" \/>/);
  assert.match(text, /<PackageReference Include="Tsonic\.CSharp\.Runtime" Version="0\.0\.1" PrivateAssets="all" IncludeAssets="runtime; build; native; contentfiles; analyzers" \/>/);
  assert.match(text, /<FrameworkReference Include="Microsoft\.AspNetCore\.App" \/>/);
  assert.match(text, /<Reference Include="Example\.Assembly" HintPath="\.\.\/lib\/Example\.Assembly\.dll" \/>/);
});

test("project artifact emits library output deterministically by default", () => {
  const text = printCsharpProjectFile(planCsharpProjectFile(fakeInput()));

  assert.match(text, /<OutputType>Library<\/OutputType>/);
  assert.doesNotMatch(text, /<ItemGroup>/);
  assert.doesNotMatch(text, /<PublishAot>/);
});

test("user-owned project mode plans source-only output and never emits a generated project artifact", () => {
  const userProjectFile = ensureUserProjectFile("UserOwned.csproj");
  const project = planCsharpProject(fakeInput({
    projectFile: "UserOwned.csproj",
    outputType: "Exe",
    references: {
      frameworks: ["Microsoft.AspNetCore.App"],
    },
  }));

  assert.deepEqual(project, {
    kind: "user-owned",
    projectFile: realpathSync(userProjectFile),
  });

  const artifacts = materializeCsharpOutputPlan({
    project,
    runtimeArtifacts: [],
    sources: [{
      path: "src/Index.cs",
      unit: { kind: "CompilationUnit", usings: [], members: [] },
    }],
  });
  assert.deepEqual(artifacts.artifacts.map((artifact) => artifact.kind), ["source"]);
  assert.equal(artifacts.artifacts[0].path, "src/Index.cs");
});

test("user-owned project mode reports deterministic diagnostics for invalid project files", () => {
  const notCsharpProject = ensureUserProjectFile("NotCsharpProject.txt");
  const generatedProject = ensureUserProjectFile("out/csharp/Generated.csproj");
  const directoryProjectPath = join(fixtureProjectRoot, "DirectoryProject.csproj");
  mkdirSync(directoryProjectPath, { recursive: true });

  assertUserProjectConfigurationError({ projectFile: "Missing.csproj" }, /does not exist/u);
  assertUserProjectConfigurationError({ projectFile: notCsharpProject }, /must point to a \.csproj file/u);
  assertUserProjectConfigurationError({ projectFile: directoryProjectPath }, /must point to a file/u);
  assertUserProjectConfigurationError({ projectFile: generatedProject }, /must not point inside generated target output root/u);
});

test("project artifact emits executable output only from explicit C# target option", () => {
  const text = printCsharpProjectFile(planCsharpProjectFile(fakeInput({
    outputType: "Exe",
  })));

  assert.match(text, /<OutputType>Exe<\/OutputType>/);
});

test("project artifact emits NativeAOT only as an explicit C# target project property", () => {
  const text = printCsharpProjectFile(planCsharpProjectFile(fakeInput({
    publishAot: true,
    outputType: "Exe",
  })));

  assert.match(text, /<OutputType>Exe<\/OutputType>/);
  assert.match(text, /<PublishAot>true<\/PublishAot>/);
});

test("project artifact keeps language syntax and memory-safety rules independent", () => {
  const stable = printCsharpProjectFile(planCsharpProjectFile(fakeInput({})));
  assert.match(stable, /<TargetFramework>net11\.0<\/TargetFramework>/u);
  assert.match(stable, /<LangVersion>15\.0<\/LangVersion>/u);
  assert.doesNotMatch(stable, /<Features>|<LangVersion>preview/u);
  const syntaxOnly = printCsharpProjectFile(planCsharpProjectFile(fakeInput({
    languageDialect: "preview",
  })));
  const updatedRules = printCsharpProjectFile(planCsharpProjectFile(fakeInput({
    languageDialect: "preview",
    memorySafetyRules: "preview",
  })));

  assert.match(syntaxOnly, /<LangVersion>preview<\/LangVersion>/);
  assert.doesNotMatch(syntaxOnly, /<Features>/);
  assert.match(updatedRules, /<LangVersion>preview<\/LangVersion>/);
  assert.match(
    updatedRules,
    /<Features>updated-memory-safety-rules<\/Features>/,
  );
  assert.throws(() => planCsharpProjectFile(fakeInput({
    memorySafetyRules: "preview",
  })), /requires languageDialect='preview'/u);
  assert.throws(() => planCsharpProjectFile(fakeInput({
    languageDialect: "preview",
    memorySafetyRules: "latest",
  })), /memorySafetyRules/u);
});

test("C# target options reject retired compatibility controls", () => {
  for (const languageDialect of ["csharp14", "csharp15-preview"]) {
    assert.throws(() => validateCsharpTargetOptions({ id: "csharp", options: { languageDialect } }), /languageDialect/u);
  }
  assert.throws(() => validateCsharpTargetOptions({ id: "csharp", options: { memorySafetyRules: "csharp14" } }), /memorySafetyRules/u);
  assert.throws(
    () => validateCsharpTargetOptions({
      id: "csharp",
      options: { typescriptCompatibility: "compat" },
    }),
    /option 'options\.typescriptCompatibility' is not supported/u,
  );
  assert.throws(
    () => validateCsharpTargetOptions({
      id: "csharp",
      options: { memorySafetyRules: "legacy" },
    }),
    /must be either 'csharp15' or 'preview'/u,
  );
});

test("project artifact rejects invalid executable/library output shapes", () => {
  assert.throws(() => planCsharpProjectFile(fakeInput({
    outputType: "WinExe",
  })), /outputType/);
  assert.throws(() => planCsharpProjectFile(fakeInput({
    outputType: true,
  })), /outputType/);
});

test("project artifact rejects invalid NativeAOT option shapes", () => {
  assert.throws(() => planCsharpProjectFile(fakeInput({
    publishAot: "true",
  })), /publishAot/);
});

test("project artifact rejects unknown C# target options instead of ignoring them", () => {
  assert.throws(() => planCsharpProjectFile(fakeInput({
    rootNamespace: "Legacy.Generated",
  })), /options\.rootNamespace/);
});

test("project artifact escapes explicit reference values", () => {
  const text = printCsharpProjectFile(planCsharpProjectFile(fakeInput({
    references: {
      packages: [{ include: "Example&Package", version: "1.0.0<beta>" }],
    },
  })));

  assert.match(text, /Include="Example&amp;Package"/);
  assert.match(text, /Version="1\.0\.0&lt;beta&gt;"/);
});

test("project artifact rejects unsupported custom project property shapes", () => {
  assert.throws(() => planCsharpProjectFile(fakeInput({
    properties: ["PublishTrimmed"],
  })), /properties/);
  assert.throws(() => planCsharpProjectFile(fakeInput({
    properties: {
      "Bad Property": true,
    },
  })), /Bad Property/);
  assert.throws(() => planCsharpProjectFile(fakeInput({
    properties: {
      DefineConstants: ["AOT"],
    },
  })), /DefineConstants/);
  assert.throws(() => planCsharpProjectFile(fakeInput({
    properties: {
      PublishAot: true,
    },
  })), /target-owned/);
  assert.throws(() => planCsharpProjectFile(fakeInput({
    properties: {
      Features: "updated-memory-safety-rules",
    },
  })), /target-owned/);
});

test("project artifact rejects unsupported reference keys", () => {
  assert.throws(() => planCsharpProjectFile(fakeInput({
    references: {
      runtime: ["Tsonic.CSharp.Runtime"],
    },
  })), /references\.runtime/);
});

test("project artifact rejects duplicate references", () => {
  assert.throws(() => planCsharpProjectFile(fakeInput({
    references: {
      projects: ["../runtime.csproj", "../runtime.csproj"],
    },
  })), /duplicate project reference/);
});

test("project artifact includes runtime references only from selected target or surface contributions", () => {
  const withoutRuntimeReferences = printCsharpProjectFile(planCsharpProjectFile(fakeInput()));
  const withRuntimeReferences = printCsharpProjectFile(planCsharpProjectFile(fakeInput({}, [
    { kind: "project", include: "../csharp-js/src/Tsonic.CSharp.Js/Tsonic.CSharp.Js.csproj" },
    {
      kind: "package",
      include: "Tsonic.CSharp.Runtime",
      version: "0.0.1",
      attributes: { PrivateAssets: "all" },
    },
    { kind: "framework", include: "Microsoft.AspNetCore.App" },
    { kind: "assembly", include: "Example.Assembly", attributes: { HintPath: "../lib/Example.Assembly.dll" } },
  ])));

  assert.doesNotMatch(withoutRuntimeReferences, /Tsonic\.CSharp\.Js/);
  assert.match(withRuntimeReferences, /<ProjectReference Include="\.\.\/csharp-js\/src\/Tsonic\.CSharp\.Js\/Tsonic\.CSharp\.Js\.csproj" \/>/);
  assert.match(withRuntimeReferences, /<PackageReference Include="Tsonic\.CSharp\.Runtime" Version="0\.0\.1" PrivateAssets="all" \/>/);
  assert.match(withRuntimeReferences, /<FrameworkReference Include="Microsoft\.AspNetCore\.App" \/>/);
  assert.match(withRuntimeReferences, /<Reference Include="Example\.Assembly" HintPath="\.\.\/lib\/Example\.Assembly\.dll" \/>/);
});

test("the JS surface adds its runtime exactly once; emission returns paths without publishing", async () => {
  const plugin = createTsonicPlugin();
  assert.equal(plugin.provider.id, "csharp-provider");
  assert.deepEqual(plugin.surfaces.map(surface => surface.id), ["js"]);
  const outputPath = join(fixtureProjectRoot, "unpublished-runtime");
  for (const library of ["native", "es5"]) {
    const result = await compileReflectedSource("export function value():boolean {return true;}", ["value"],
      (program, options, session) => session.handoff(program, options), [], {
        library, paths: { ...selectedPaths, targetOutputRoot: outputPath },
      });
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const { artifacts } = result.value;
    assert.equal(new Set(artifacts.map(artifact => artifact.path)).size, artifacts.length);
    const project = artifacts.find(artifact => artifact.kind === "project" && !artifact.path.includes("/"));
    assert.ok(project);
    for (const [suffix, count] of [["Runtime", 1], ["Js", library === "native" ? 0 : 1]]) {
      const references = artifacts.filter(row => row.kind === "project" && row.path.endsWith(`/Tsonic.CSharp.${suffix}.csproj`));
      assert.equal(references.length, count);
      for (const reference of references) assert.equal(project.text.split(`<ProjectReference Include="${reference.path}"`).length, 2);
    }
    assert.equal(existsSync(outputPath), false);
  }
});

function fakeInput(options = {}, runtimeReferences = []) {
  const target = { id: "csharp", options };
  const paths = {
    projectFilePath: join(fixtureProjectRoot, "tsonic.json"),
    projectRoot: fixtureProjectRoot,
    outputRoot: join(fixtureProjectRoot, "out"),
    targetOutputRoot: join(fixtureProjectRoot, "out/csharp"),
    cacheRoot: join(fixtureProjectRoot, ".tsonic/cache"),
  };
  const configuration = createCsharpTargetConfiguration(
    target,
    fixtureProjectRoot,
    paths.targetOutputRoot,
  );
  const project = analyzeCsharpProject(configuration, runtimeReferences);
  if (project.kind === "rejected") {
    throw new Error(project.diagnostics.map((diagnostic) =>
      diagnostic.message).join("\n"));
  }
  return { configuration, project: project.value };
}

function ensureUserProjectFile(relativePath) {
  const projectFile = resolve(fixtureProjectRoot, relativePath);
  mkdirSync(dirname(projectFile), { recursive: true });
  writeFileSync(projectFile, "<Project Sdk=\"Microsoft.NET.Sdk\" />\n");
  return projectFile;
}

function assertUserProjectConfigurationError(options, messagePattern) {
  assert.throws(() => fakeInput(options), messagePattern);
}
