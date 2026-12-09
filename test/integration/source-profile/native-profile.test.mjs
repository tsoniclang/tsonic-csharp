import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { createCheckerExtensions } from "@tsonic/host";
import { createCompilerSessionFromFiles, formatDiagnostics } from "@tsonic/tsts";
import { csharpNativeFacts } from "../../../dist/compilation/native-facts.js";
import { csharpSourceProfileContributions } from "@tsonic/target-csharp/source";
import { compileCsharpInput, compileCsharpSession, csharpPackageInput, csharpPackageRoot, csharpRegistrations } from "../../helpers/native-source-package.mjs";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const paths = { projectDirectory: repoRoot, targetOutputRoot: resolve(repoRoot, ".temp/selected-output"), cacheRoot: resolve(repoRoot, ".temp/selected-cache") };
const receive = (program, options, target) => target.handoff(program, options);
const profile = csharpSourceProfileContributions([]).declarations;

test("C# source profile accepts CLR names and rejects JS names under noLib", () => {
  const check = source => {
    const files = new Map(profile.map(row => [`${csharpPackageRoot}/${row.fileName}`, row.text]));
    files.set("/project/main.ts", source);
    const session = createCompilerSessionFromFiles({ currentDirectory: "/project", files,
      compilerOptions: { noLib: true, module: "esnext", moduleResolution: "bundler", strict: true } });
    const checked = session.checkSource();
    assert.deepEqual(checked.sourceFiles.map(file => checked.ast.getFileName(file)).filter(Boolean).sort(), [...files.keys()].sort());
    return formatDiagnostics(session.getDiagnostics("all"));
  };
  const accepted = check('const path: string = "a/b"; const parts = path.Split("/"); const count = parts.Length; export const result = `${count}`;');
  assert.equal(accepted, "");
  const rejected = check('declare const template: TemplateStringsArray; const path: string = "a/b"; const parts = path.split("/");'
    + ' const count = [1, 2, 3].length; export const result = `${parts}:${count}:${template}`;');
  assert.match(rejected, /Property 'split' does not exist on type 'string'\. Did you mean 'Split'\?/u);
  assert.match(rejected, /Property 'length' does not exist on type 'number\[\]'\. Did you mean 'Length'\?/u);
  assert.match(rejected, /Cannot find name 'TemplateStringsArray'/u);
  assert.deepEqual(csharpSourceProfileContributions(["js"]).declarations, []);
});

test("Host checks with the selected pack's contributed native declarations, not a bundled JS library", async () => {
  const fixtureRoot = resolve(repoRoot, process.env.TSONIC_ROOT ?? "../tsonic", "test/host-units/fixtures/front");
  const { loadFrontFixture } = await import(pathToFileURL(resolve(fixtureRoot, "checked-module.mjs")).href);
  const { analysisLimits } = await import(pathToFileURL(resolve(fixtureRoot, "analysis-input.mjs")).href);
  const fixture = await loadFrontFixture();
  const owner = fixture.packageOf(csharpPackageRoot);
  const run = (source, receive, surfaceIds = []) => {
    const limits = analysisLimits();
    const selection = { target: { id: "csharp", surfaces: surfaceIds, options: { kind: "record", fields: [] } },
      providerId: "csharp-provider", surfaceIds, capabilityIds: [] };
    return compileCsharpSession({ limits, selection, targetModule: owner }, paths, target => {
      const native = surfaceIds.length === 0;
      assert.deepEqual(target.declarations.map(row => row.fileName), native ? profile.map(row => row.fileName) : []);
      const snapshot = fixture.projectSnapshot({ sourceFiles: { "main.ts": source },
        libraries: native ? [] : fixture.sdk.getBundledLibraryClosure(["lib.es5.d.ts"]),
        providerPackages: [csharpPackageInput(target.declarations)],
        externalEntries: [{ module: fixture.moduleOf(fixture.packageOf("/project"), "src/main.ts"), name: "answer" }] });
      return { snapshot: { ...snapshot, nativeFacts: target.nativeFacts }, extensions: createCheckerExtensions([]) };
    }, receive);
  };
  const accepted = run("export function answer(value: boolean): boolean { return value; }", (program, options, target) => {
    assert.equal(program.index.modules.filter(row => row.package === owner).length, profile.length);
    return receive(program, options, target);
  });
  assert.equal(accepted.kind, "ok", accepted.diagnostics[0]?.message);
  assert.ok(accepted.value.artifacts.some(row => row.path === "Module.cs"));
  const refused = run("export function answer(value: string): number { return value.length; }",
    () => assert.fail("The rejected lower-case JS member cannot enter native emission."));
  assert.equal(refused.kind, "refused");
  assert.equal(refused.diagnostics.some(row => row.code.rendered === "TS2551" && row.message.includes("Length")), true);
  const jsDeclarations = run("export function answer(value: boolean): boolean { return value; }", (program, options, target) => {
    assert.equal(program.index.modules.some(row => row.package === owner), false);
    return receive(program, options, target);
  }, ["js"]);
  assert.equal(jsDeclarations.kind, "ok", jsDeclarations.diagnostics[0]?.message);
});

test("a package reference cannot borrow an equal primitive registration from another package root", async () => {
  const fixtureRoot = resolve(repoRoot, process.env.TSONIC_ROOT ?? "../tsonic", "test/host-units/fixtures/front");
  const { loadFrontFixture } = await import(pathToFileURL(resolve(fixtureRoot, "checked-module.mjs")).href);
  const { analysisLimits } = await import(pathToFileURL(resolve(fixtureRoot, "analysis-input.mjs")).href);
  const fixture = await loadFrontFixture();
  const pack = csharpPackageInput();
  const peer = { ...pack, root: "/isolated/node_modules/@tsonic/target-csharp", declarations: [],
    pluginEntry: "/isolated/node_modules/@tsonic/target-csharp/dist/index.js" };
  const loaded = csharpRegistrations(fixture);
  const source = 'import type { int } from "@tsonic/csharp/types.js"; type Ordinary = number;'
    + ' export function narrow(value: int): int { return value; } export function wide(value: Ordinary): Ordinary { return value; }';
  const snapshot = fixture.projectSnapshot({ sourceFiles: { "main.ts": source }, libraries: [], providerPackages: [pack, peer],
    declarationProviders: loaded.declarationProviders, semanticModules: loaded.semanticModules,
    externalEntries: ["narrow", "wide"].map(name => ({ name, module: fixture.moduleOf(fixture.packageOf("/project"), "src/main.ts") })) });
  const selection = { ...snapshot.selection, providerId: "csharp-provider", target: { ...snapshot.selection.target, id: "csharp" } };
  const input = { snapshot: { ...snapshot, selection, nativeFacts: csharpNativeFacts() }, limits: analysisLimits() };
  const accepted = compileCsharpInput(fixture, paths, { ...input, extensions: createCheckerExtensions(loaded.registrations) }, receive);
  assert.equal(accepted.kind, "ok", accepted.diagnostics[0]?.message);
  const emitted = accepted.value.artifacts.find(row => row.path === "Module.cs").text;
  assert.match(emitted, /int narrow\(int /u);
  assert.match(emitted, /double wide\(double /u);
  const crossed = loaded.registrations.map(entry => entry === loaded.primitives
    ? { ...entry, reference: { ...entry.reference, package: fixture.packageOf(peer.root) } } : entry);
  const refused = compileCsharpInput(fixture, paths, { ...input, extensions: createCheckerExtensions(crossed) },
    () => assert.fail("Another package's registration cannot enter emission."));
  assert.equal(refused.kind, "refused");
  assert.equal(refused.diagnostics[0].message, "Invalid project snapshot: extension-table-equality.");
});
