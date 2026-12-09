import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { compilePreparedTarget, createCheckerExtensions } from "@tsonic/host";
import { createCompilerSessionFromFiles, formatDiagnostics } from "@tsonic/tsts";
import { createSelectedCsharpReceiver } from "../../../dist/backend/selected-program.js";
import { csharpNativeFacts } from "../../../dist/compilation/native-facts.js";
import { csharpSourceProfileContributions } from "../../../dist/source/profiles/source-profile-declarations.js";
import { prepareNativeProfile } from "../../helpers/native-source-profile.mjs";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const ownerRoot = "/project/node_modules/@tsonic/target-csharp";
const profile = csharpSourceProfileContributions([]).declarations;

test("C# source profile accepts CLR names and rejects JS names under noLib", () => {
  const check = source => {
    const files = new Map(profile.map(row => [`${ownerRoot}/${row.fileName}`, row.text]));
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
  const owner = fixture.packageOf(ownerRoot);
  const run = (source, receive) => {
    const limits = analysisLimits();
    const snapshot = fixture.projectSnapshot({ sourceFiles: { "main.ts": source }, libraries: [],
      providerPackages: [{ root: ownerRoot, name: "@tsonic/target-csharp" }],
      externalEntries: [{ module: fixture.moduleOf(fixture.packageOf("/project"), "src/main.ts"), name: "answer" }] });
    const prepared = prepareNativeProfile(fixture, snapshot, ownerRoot, limits.navigationCapture);
    const selection = { ...snapshot.selection, providerId: "csharp-provider", target: { ...snapshot.selection.target, id: "csharp" } };
    return compilePreparedTarget({ snapshot: { ...snapshot, selection, source: prepared, nativeFacts: csharpNativeFacts() },
      limits, extensions: createCheckerExtensions([]) }, receive);
  };
  const receive = createSelectedCsharpReceiver(null, { projectDirectory: "/project", targetOutputRoot: "/project/out" });
  const accepted = run("export function answer(value: boolean): boolean { return value; }", (program, options) => {
    assert.equal(program.index.modules.filter(row => row.package === owner).length, profile.length);
    return receive(program, options);
  });
  assert.equal(accepted.kind, "ok", accepted.diagnostics[0]?.message);
  assert.ok(accepted.value.artifacts.some(row => row.path === "Module.cs"));
  const refused = run("export function answer(value: string): number { return value.length; }",
    () => assert.fail("The rejected lower-case JS member cannot enter native emission."));
  assert.equal(refused.kind, "refused");
  assert.equal(refused.diagnostics.some(row => row.code.rendered === "TS2551" && row.message.includes("Length")), true);
});
