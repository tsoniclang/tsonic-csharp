import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, fixtureFiles, runNative } from "../../helpers/native-source-package.mjs";

const entry = `import { first } from "./first.js";
import { second } from "./second.js";
export function combined(): number { return first() + second(); }`;

const sources = {
  "first.ts": `function defaultValue(): number { return 1; }
export function first(value: number = defaultValue()): number { return value; }`,
  "second.ts": `function defaultValue(): number { return 2; }
export function second(value: number = defaultValue()): number { return value; }`,
};

const emit = (program, options, target) => target.handoff(program, options);

test("calls in defaults remain executable across source files", async () => {
  const compiled = await compileReflectedSource(entry, ["combined"], emit, [], { library: "es5", sources });
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.equal(runNative(artifact, "System.Console.Write(Module.combined());"), "3");
});

test("two independently invalid source files report both original diagnostics before target handoff", async () => {
  const broken = {
    "first.ts": sources["first.ts"].replace("= defaultValue()", "= missingFirst()"),
    "second.ts": sources["second.ts"].replace("= defaultValue()", "= missingSecond()"),
  };
  const compiled = await compileReflectedSource(entry, ["combined"], () =>
    assert.fail("Invalid source reached C# emission."), [], { library: "es5", sources: broken });
  assert.equal(compiled.kind, "refused");
  assert.equal(Object.hasOwn(compiled, "value"), false);
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const fixture = await loadFrontFixture();
  const project = fixture.packageOf("/project");
  const expected = [["first.ts", "missingFirst"], ["second.ts", "missingSecond"]].map(([file, name]) =>
    ["TS2304", fixture.moduleOf(project, `src/${file}`), broken[file].indexOf(name)]);
  assert.deepEqual(compiled.diagnostics.map(row => [row.code.rendered, row.site.origin.module, row.site.origin.start]), expected);
});

test("a valid multi-file build executes the imported routine from module initialization", async () => {
  const compiled = await compileReflectedSource(`import { greet } from "./valid.js";
export const message = greet("tsonic");`, ["message"], emit, [], { library: "es5", sources: {
    "valid.ts": `export function greet(name: string): string { return "hello " + name; }`,
  } });
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.equal(runNative(artifact, "System.Console.Write(Module.message);"), "hello tsonic");
});
