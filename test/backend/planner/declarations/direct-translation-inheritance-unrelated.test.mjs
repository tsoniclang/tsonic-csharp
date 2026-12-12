import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../../helpers/native-source-package.mjs";

test("same-shaped classes do not acquire a native base view without actual inheritance", async () => {
  const source = `
    export class Left {}
    export class Right {}
    export function consume(value: Left): void {}
    export function run(): void { consume(new Right()); }
  `;
  const entries = ["Left", "Right", "consume", "run"];
  const refused = await compileReflectedSource(source, entries, () =>
    assert.fail("An unrelated class must not reach native emission as a Left."));
  assert.equal(refused.kind, "refused");
  assert.equal(refused.diagnostics.length, 1);
  assert.equal(Object.hasOwn(refused, "value"), false);
  const [diagnostic] = refused.diagnostics;
  assert.equal(diagnostic.code.rendered, "TSONIC_NO_APPLICABLE_NATIVE_CANDIDATE");
  assert.equal(diagnostic.site.kind, "source");
  assert.equal(diagnostic.site.origin.start, source.indexOf("consume(new Right())"));
  assert.equal(diagnostic.site.origin.length, "consume(new Right())".length);
  assert.equal(diagnostic.message, "The supplied value has no native reference view to the selected parameter.");

  const derived = await compileReflectedSource(source.replace("class Right {}", "class Right extends Left {}"), entries,
    (program, options, target) => target.handoff(program, options));
  assert.equal(derived.kind, "ok", derived.diagnostics[0]?.message);
  const artifact = derived.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.equal(runNative(artifact, `
var right = new Right();
Left actual = right;
Module.consume(value: actual);
Module.run();
System.Console.Write(object.ReferenceEquals(right, actual));`), "True");
});
