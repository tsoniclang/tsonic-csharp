import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";
import { classMemberVisibilityFiles } from "../../fixtures/class-member-visibility.mjs";

const { "index.ts": main, ...sources } = classMemberVisibilityFiles;
for (const library of ["native", "es5"]) {
  test(`checked member visibility retains native subclass and lexical dispatch (${library})`, { timeout: 300_000 }, async () => {
    const compiled = await compileReflectedSource(main, ["run"], (program, options, target) => target.handoff(program, options), [], { library, sources });
    assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
    const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
    const source = artifact.text;
    assert.match(source, /private double bump\(/);
    assert.match(source, /protected virtual double read\(/);
    assert.match(source, /protected override double read\(/);
    assert.match(source, /protected Base\(/);
    assert.equal(runNative(artifact, "System.Console.Write(Module.run());"), "True");
  });
}

test("checked private and protected members remain unavailable outside their owner", async () => {
  const source = 'import { Child } from "./child.js"; const child = new Child(); child.bump(); child.read(); child.count;';
  const compiled = await compileReflectedSource(source,
    [], () => assert.fail("Invalid accesses must not reach the target."), [], { sources });
  assert.equal(compiled.kind, "refused");
  assert.deepEqual(compiled.diagnostics.map(row => [row.code.rendered, row.site.origin.start]), [
    ["TS2341", source.indexOf("bump")], ["TS2445", source.indexOf("read")], ["TS2445", source.indexOf("count")],
  ]);
  const diagnostics = compiled.diagnostics.map(row => row.message).join("\n");
  assert.match(diagnostics, /private/);
  assert.match(diagnostics, /protected/);
});
