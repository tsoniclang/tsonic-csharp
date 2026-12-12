import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { createCsharpTargetPack, createTsonicPlugin } from "@tsonic/target-csharp";
import { compileCsharpSession, csharpPackageInput, defaultOptions, fixtureFiles, repoRoot, selectedPaths } from "../helpers/native-source-package.mjs";

const selection = { providerId: "csharp-provider", capabilityIds: [], surfaceIds: [],
  target: { id: "csharp", surfaces: [], options: defaultOptions } };

test("the public C# plugin supplies one scoped Host handoff and never receives refused source", async () => {
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const { analysisLimits } = await import(fixtureFiles("front/analysis-input.mjs"));
  const fixture = await loadFrontFixture();
  const plugin = createTsonicPlugin();
  assert.equal(plugin.createTargetPack, createCsharpTargetPack);
  const opened = await plugin.createTargetPack([]);
  assert.equal(opened.kind, "ok", opened.diagnostics[0]?.message);
  const pack = opened.value(selectedPaths);
  assert.equal("createCompilationSession" in pack, false);
  for (const [expression, expected] of [["true", "ok"], ["missing", "refused"]]) {
    const steps = [];
    let session;
    const result = compileCsharpSession({ selection, targetModule: pack.package, capabilityModules: [], limits: analysisLimits() },
      selectedPaths, () => {
        steps.push("source");
        return fixture.captureProject({ libraries: [], sourceFiles: { "main.ts": `export function read():boolean { return ${expression}; }` },
          externalEntries: [{ module: fixture.moduleOf(fixture.packageOf("/project"), "src/main.ts"), name: "read" }],
          providerPackages: [csharpPackageInput()] });
      }, (program, options, current) => {
        steps.push("handoff");
        assert.equal(current, session);
        return current.handoff(program, options);
      }, opened.value, current => {
        steps.push("contributions");
        session = current;
        assert.equal("compile" in current, false);
        return current.supplySource();
      });
    assert.equal(result.kind, expected, result.diagnostics[0]?.message);
    assert.deepEqual(steps, expected === "ok" ? ["contributions", "source", "handoff"] : ["contributions", "source"]);
    if (expected === "ok") assert.ok(result.value.artifacts.some(row => row.kind === "source" && row.text.includes("bool read()")));
    else assert.deepEqual(result.diagnostics.map(row => row.code.rendered), ["TS2304"]);
    assert.equal(session.supplySource().diagnostics[0]?.message, "The C# session is closed.");
    assert.equal(session.handoff({ get index() { assert.fail("A closed session read the program."); } },
      defaultOptions).diagnostics[0]?.message, "The C# session is closed.");
  }
});

test("an installed capability's foreign payload refuses before source is opened", async () => {
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const fixture = await loadFrontFixture();
  mkdirSync(resolve(repoRoot, ".temp"), { recursive: true });
  const root = mkdtempSync(resolve(repoRoot, ".temp/foreign-capability-"));
  try {
    const name = "foreign-capability";
    const entry = resolve(root, "index.js");
    writeFileSync(resolve(root, "package.json"), JSON.stringify({ name, version: "1.0.0", type: "module", exports: "./index.js" }));
    writeFileSync(entry, `export function createTsonicPlugin(){return {
      kind:"target-capability",id:"foreign",targetId:"csharp",moduleOwnership:[],
      createTargetContributions(){return [{kind:"foreign-policy"}];}
    }}`);
    const loaded = await createCsharpTargetPack([{ package: fixture.packageOf(root), packageRoot: root, packageName: name, entry }]);
    assert.equal(loaded.kind, "ok", loaded.diagnostics[0]?.message);
    const result = loaded.value(selectedPaths).withSession({ ...selection, capabilityIds: ["foreign"] },
      () => assert.fail("Invalid target contributions opened source."));
    assert.equal(result.kind, "refused");
    assert.deepEqual(result.diagnostics.map(row => row.code.rendered), ["CSHARP_CAPABILITY_INPUT_INVALID"]);
    assert.match(result.diagnostics[0].message, /unsupported target contribution kind 'foreign-policy'/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
