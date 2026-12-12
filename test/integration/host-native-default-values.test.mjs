import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

test("a registered native default has no callable target and preserves the selected C# carrier", async () => {
  const source = `
    import { defaultof as zero } from "@tsonic/csharp/lang.js";
    import type { int } from "@tsonic/csharp/types.js";
    import type { Guid } from "@tsonic/dotnet/System.js";
    export interface Payload { readonly value: int; }
    function defaultof(): boolean { return true; }
    function generic<Value>(): Value { return zero<Value>(); }
    export function integer(): int { return zero<int>(); }
    export function floating(): number { return zero<number>(); }
    export function flag(): boolean { return zero<boolean>(); }
    export function text(): string | undefined { return zero<string>(); }
    export function retained(): Payload | undefined {
      let result = zero<Payload>();
      return result;
    }
    export function structure(): Guid { return zero<Guid>(); }
    export function selected(): int { return generic<int>(); }
    export function ordinary(): boolean { return defaultof(); }
  `;
  const roots = ["integer", "floating", "flag", "text", "retained", "structure", "selected", "ordinary"];
  const result = await compileReflectedSource(source, roots, (program, options, target) => {
    const bodies = program.modules.flatMap(module => module.bodies).filter(body => body.kind === "selected");
    const defaults = bodies.flatMap(body => body.mir.constants.filter(row => row.value.kind === "native-default").map(row => [body, row]));
    assert.equal(defaults.length, 7);
    for (const [body, row] of defaults) {
      assert.equal(body.mir.blocks.some(block => block.terminator.kind === "call" && block.terminator.callee.kind === "direct"), false);
      const refers = operand => operand?.kind === "constant" && operand.constant === row.id;
      assert.equal(body.mir.blocks.some(block => block.terminator.kind === "return" && refers(block.terminator.value)
        || block.statements.some(statement => statement.kind === "assign"
          && (statement.value.kind === "use" || statement.value.kind === "convert") && refers(statement.value.operand))), true);
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /\bdefault\(int\)/u);
  assert.match(artifact.text, /\bdefault\(global::System\.Guid\)/u);
  assert.match(artifact.text, /\bdefault\(global::Payload\)!/u);
  assert.equal(runNative(artifact, `
    System.Console.Write($"{Module.integer()}:{System.BitConverter.DoubleToInt64Bits(Module.floating())}:{Module.flag()}:" +
      $"{Module.text() is null}:{Module.retained() is null}:{Module.structure() == System.Guid.Empty}:{Module.selected()}:{Module.ordinary()}");
  `, { nullable: true }), "0:0:False:True:True:True:0:True");
});
