import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

for (const [library, member] of [["native", "Length"], ["es5", "length"]]) {
  test(`the selected ${library} extent name applies only to actual strings and managed arrays`, async () => {
    const input = `
      export function text(value: string): number { return value.${member}; }
      export function array(value: string[]): number { return value.${member}; }
      class Ordinary { readonly ${member}: number = 9; }
      export function field(): number { return new Ordinary().${member}; }`;
    const result = await compileReflectedSource(input, ["text", "array", "field"], (program, options, target) => {
      const operations = program.modules.flatMap(module => module.bodies.flatMap(body => body.kind !== "selected" ? []
        : body.mir.blocks.flatMap(block => block.statements.flatMap(row => row.kind === "assign" && row.value.kind === "unary"
          ? [row.value.operation.decision.operation.kind] : []))));
      assert.deepEqual(operations.filter(kind => kind === "array-extent" || kind === "string-extent").sort(),
        ["array-extent", "string-extent"]);
      return target.handoff(program, options);
    }, [], { library });
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
    assert.equal(runNative(artifact, 'System.Console.Write($"{Module.text(\"a😀b\")}:{Module.array(new string[] { \"a\", \"b\" })}:{Module.field()}");'),
      "4:2:9");
  });
}
