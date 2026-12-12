import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

test("a nominal pattern after typeof tests the original native cases without a second index", async () => {
  const result = await compileReflectedSource(`
    class Pattern { label = "match"; }
    type Input = string | Pattern | string[];
    export function run(value: Input): boolean {
      if (typeof value === "string") return false;
      return value instanceof Pattern;
    }
  `, ["run"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const module = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(module.text, /value is global::Pattern/u);
  assert.equal(runNative(module, `
    System.Console.Write(Module.run(new Pattern()) && !Module.run("text") && !Module.run(new string[0]));
  `, { nullable: true }), "True");
});
