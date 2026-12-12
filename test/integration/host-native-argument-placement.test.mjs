import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

const provider = String.raw`
  import { Double } from "@tsonic/dotnet/System.js";
  import { Interlocked } from "@tsonic/dotnet/System.Threading.js";
`;
const markers = 'import { out, ref } from "@tsonic/csharp/lang.js";';

const selectedCalls = (program, name) => {
  const entry = program.index.initialization.external.find(row => row.name === name);
  const body = program.modules.flatMap(module => module.bodies)
    .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
  return { tir: body.tir, mir: body.mir, calls: body.mir.blocks.map(row => row.terminator).filter(row => row.kind === "call") };
};

test("explicit output and reference arguments pass the original cell directly and do not call the marker", async () => {
  const source = `${provider}
    import { out as write, ref } from "@tsonic/csharp/lang.js";
    export function parse(text: string): number {
      let value: number = 1.5;
      Double.TryParse(text, (write(value)));
      return value;
    }
    export function replace(start: number, next: number): number {
      let value: number = start;
      Interlocked.Exchange(ref(value), next);
      return value;
    }
  `;
  const result = await compileReflectedSource(source, ["parse", "replace"], (program, options, target) => {
    for (const [name, slot, passing] of [["parse", 1, "byref-writeonly-must-init"], ["replace", 0, "byref-readwrite"]]) {
      const { mir, tir, calls } = selectedCalls(program, name);
      const authored = tir.root.statements.nodes[1].expression;
      let marker = authored.arguments.nodes[slot];
      while (marker.kind === "ParenthesizedExpression") marker = marker.expression;
      assert.equal(calls.some(row => row.tir.node === marker.id), false);
      const selected = calls.filter(row => row.tir.node === authored.id);
      assert.equal(selected.length, 1);
      const argument = selected[0].arguments[slot];
      assert.equal(argument.kind, "place");
      assert.equal(argument.passing, passing);
      assert.equal(mir.places[argument.place].base.kind, "local");
      const returned = mir.blocks.find(row => row.terminator.kind === "return").terminator;
      assert.deepEqual(returned.value, { kind: "place", place: argument.place });
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /System\.Double\.TryParse\([^,]+, out \(?local\d+\)?\)/u);
  assert.match(artifact.text, /System\.Threading\.Interlocked\.Exchange\(ref \(?local\d+\)?,/u);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.parse("42.5")}:{Module.parse("invalid")}:{Module.replace(3.5, 6.5)}");'),
    "42.5:0:6.5");
});

test("a native marker requires a matching selected formal and a real storage operand", async () => {
  const program = (argument, imports = markers) => `${provider}${imports}
    export function run(text: string): number {
      let value: number = 1.5;
      Double.TryParse(text, ${argument});
      return value;
    }
  `;
  for (const [source, diagnostic, message] of [
    [program("ref(value)"), "TSONIC_NO_APPLICABLE_NATIVE_CANDIDATE", /passing mode/u],
    [program("out(1.5)"), "TSONIC_NO_APPLICABLE_NATIVE_CANDIDATE", /storage type|storage operand/u],
    [program("out(value)").replace("let value:", "const value:"), "TSONIC_NO_APPLICABLE_NATIVE_CANDIDATE", /mutable storage/u],
    [program("value").replace("return value;", "return out(value);"), "TSONIC_ARGUMENT_PLACEMENT_REQUIRED", /call argument/u],
    [program("out(value)", "function out(value: number): number { return value + 1; }"),
      "TSONIC_NO_APPLICABLE_NATIVE_CANDIDATE", /storage operand/u],
  ]) {
    const denied = await compileReflectedSource(source, ["run"], () => assert.fail("An invalid location must not reach handoff."));
    assert.equal(denied.kind, "refused");
    assert.deepEqual(denied.diagnostics.map(row => row.code.rendered), [diagnostic]);
    assert.match(denied.diagnostics[0].message, message);
  }
  const ordinary = await compileReflectedSource(
    "function out(value: number): number { return value + 1; } export function run(value: number): number { return out(value); }",
    ["run"], (program, options, target) => target.handoff(program, options));
  assert.equal(ordinary.kind, "ok", ordinary.diagnostics[0]?.message);
  const artifact = ordinary.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, 'System.Console.Write(Module.run(1.5));'), "2.5");
});
