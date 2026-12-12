import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { loadPackageSourceModule } from "@tsonic/host";
import { createCompilerSessionFromFiles, formatDiagnostics } from "@tsonic/tsts";
import { createCsharpLanguageSemantics, createCsharpPrimitiveSemantics, csharpSourceProfileContributions } from "@tsonic/target-csharp/source";
import { checkNativeSource, compileCsharpSession, csharpPackageInput, csharpPackageRoot } from "../../helpers/native-source-package.mjs";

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
    const native = surfaceIds.length === 0;
    return compileCsharpSession({ limits, selection, targetModule: owner, capabilityModules: [] }, paths, () =>
      fixture.captureProject({ sourceFiles: { "main.ts": source },
        libraries: native ? [] : fixture.sdk.getBundledLibraryClosure(["lib.es5.d.ts"]),
        providerPackages: [csharpPackageInput()],
        externalEntries: [{ module: fixture.moduleOf(fixture.packageOf("/project"), "src/main.ts"), name: "answer" }] }), receive, undefined, target => {
      const supplied = target.supplySource();
      assert.equal(supplied.kind, "ok", supplied.diagnostics[0]?.message);
      assert.deepEqual(supplied.value.declarations.map(row => row.fileName), native ? profile.map(row => row.fileName) : []);
      return supplied;
    });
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

test("JavaScript capability globals remain absent from the native C# source profile", async () => {
  const checked = await checkNativeSource(`
      export const symbol = Symbol("state");
      export const weak = new WeakMap<object, number>();
      export const buffer = new ArrayBuffer(8);
      export const formatter = new Intl.NumberFormat("en-US");
      export const timer = setTimeout(() => {}, 0);
  `);
  const diagnostics = formatDiagnostics(checked.diagnostics);
  for (const name of ["WeakMap", "ArrayBuffer", "Intl", "setTimeout"])
    assert.ok(diagnostics.includes(`Cannot find name '${name}'`), name);
});

test("a package reference cannot borrow an equal primitive registration from another package root", async () => {
  const fixtureRoot = resolve(repoRoot, process.env.TSONIC_ROOT ?? "../tsonic", "test/host-units/fixtures/front");
  const { loadFrontFixture } = await import(pathToFileURL(resolve(fixtureRoot, "checked-module.mjs")).href);
  const { analysisLimits } = await import(pathToFileURL(resolve(fixtureRoot, "analysis-input.mjs")).href);
  const fixture = await loadFrontFixture();
  const pack = csharpPackageInput();
  const peer = { ...pack, root: "/isolated/node_modules/@tsonic/target-csharp",
    pluginEntry: "/isolated/node_modules/@tsonic/target-csharp/dist/index.js" };
  const loaded = await loadPackageSourceModule(pack.root, import.meta.resolve("@tsonic/target-csharp/source"));
  assert.equal(loaded.kind, "ok", loaded.diagnostics[0]?.message);
  const swapped = loaded.value.instantiate("semantics-module", "createCsharpPrimitiveSemantics", createCsharpLanguageSemantics);
  assert.equal(swapped.kind, "refused");
  assert.equal(swapped.diagnostics[0].code.rendered, "TSONIC_PACKAGE_SOURCE_INVALID");
  const issued = loaded.value.instantiate("semantics-module", "createCsharpPrimitiveSemantics", createCsharpPrimitiveSemantics);
  assert.equal(issued.kind, "ok", issued.diagnostics[0]?.message);
  assert.equal(issued.value.reference.version, pack.version);
  const source = 'import type { int } from "@tsonic/csharp/types.js"; type Ordinary = number;'
    + ' export function narrow(value: int): int { return value; } export function wide(value: Ordinary): Ordinary { return value; }';
  const selection = { target: { id: "csharp", surfaces: [], options: { kind: "record", fields: [] } },
    providerId: "csharp-provider", surfaceIds: [], capabilityIds: [] };
  const run = (cross, emit) => compileCsharpSession({ limits: analysisLimits(), selection, targetModule: loaded.value.package, capabilityModules: [] }, paths, () =>
    fixture.captureProject({ sourceFiles: { "main.ts": source }, libraries: [], providerPackages: [pack, peer],
      externalEntries: ["narrow", "wide"].map(name => ({ name, module: fixture.moduleOf(fixture.packageOf("/project"), "src/main.ts") })) }),
  emit, undefined, target => {
    const supplied = target.supplySource();
    assert.equal(supplied.kind, "ok", supplied.diagnostics[0]?.message);
    const { contributions } = supplied.value;
    const { semanticModules } = contributions;
    assert.deepEqual(semanticModules.find(row => row.exportId === "createCsharpPrimitiveSemantics"), issued.value.reference);
    const expected = semanticModules.map(row => cross && row.exportId === "createCsharpPrimitiveSemantics"
      ? { ...row, package: fixture.packageOf(peer.root) } : row);
    return { ...supplied, value: { ...supplied.value, contributions: { ...contributions, semanticModules: expected } } };
  });
  const accepted = run(false, receive);
  assert.equal(accepted.kind, "ok", accepted.diagnostics[0]?.message);
  const emitted = accepted.value.artifacts.find(row => row.path === "Module.cs").text;
  assert.match(emitted, /int narrow\(int /u);
  assert.match(emitted, /double wide\(double /u);
  const refused = run(true,
    () => assert.fail("Another package's registration cannot enter emission."));
  assert.equal(refused.kind, "refused");
  assert.equal(refused.diagnostics[0].message, "Invalid project snapshot: extension-table-equality.");
});
