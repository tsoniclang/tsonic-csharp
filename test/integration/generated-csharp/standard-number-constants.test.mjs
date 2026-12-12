import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

test("standard number constants bind to the bundled declaration, not a same-named object", { timeout: 300_000 }, async () => {
  const source = `
    function shadow(Number: { NaN: number }): number { return Number.NaN; }
    export function run(): boolean {
      const notNumber = Number.NaN;
      return notNumber !== notNumber && Number.NEGATIVE_INFINITY < 0 && Number.POSITIVE_INFINITY > Number.MAX_VALUE &&
        Number.MIN_VALUE > 0 && Number.MIN_VALUE < 1 && shadow({ NaN: 3 }) === 3;
    }
  `;
  const compiled = await compileReflectedSource(source, ["run"], (program, options, target) => target.handoff(program, options), [], { library: "es5" });
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const module = compiled.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.ok(module);
  for (const name of ["NaN", "NegativeInfinity", "PositiveInfinity", "MaxValue", "Epsilon"])
    assert.ok(module.text.includes("double." + name), name);
  assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "True");
});
