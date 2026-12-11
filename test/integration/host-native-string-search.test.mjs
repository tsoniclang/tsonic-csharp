import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

test("the selected bundled string search preserves ordinal positions and operand order", async () => {
  const source = `
    import type { uint } from "@tsonic/csharp/types.js";
    let visited = "";
    function subject(value: string): string { visited = visited + "r"; return value; }
    function needle(value: string): string { visited = visited + "n"; return value; }
    function offset(value: number | undefined): number | undefined { visited = visited + "p"; return value; }
    export function search(value: string, match: string): number { return subject(value).indexOf(needle(match)); }
    export function searchFrom(value: string, match: string, position: number | undefined): number {
      return subject(value).indexOf(needle(match), offset(position));
    }
    export function searchFromUInt(value: string, match: string, position: uint): number {
      return value.indexOf(match, position);
    }
    export function absent(value: string | undefined, match: string): number { return value!.indexOf(needle(match)); }
    export function asserted(value: string | undefined): string | undefined { return value!; }
    export function order(): string { const result = visited; visited = ""; return result; }
    class Other { indexOf(needle: string): number { return needle.length + 90; } }
    export function peer(needle: string): number { return new Other().indexOf(needle); }
  `;
  const compiled = await compileReflectedSource(source, ["search", "searchFrom", "searchFromUInt", "absent", "asserted", "order", "peer"],
    (program, options, target) => {
      const uses = program.modules.flatMap(module => module.bodies.flatMap(body => body.kind !== "selected" ? []
        : body.mir.blocks.map(block => block.terminator).filter(end => end.kind === "invoke" && end.operation.decision.operation.kind === "string-search")));
      assert.deepEqual(uses.map(row => row.operands.length).sort(), [2, 2, 3, 3]);
      for (const use of uses)
        assert.deepEqual(program.index.types.terms[use.operation.decision.result], { kind: "primitive", primitive: "int32" });
      return target.handoff(program, options);
    }, [], { library: "es5" });
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal((artifact.text.match(/StringComparison\.Ordinal/gu) ?? []).length, 4);
  assert.doesNotMatch(artifact.text, /Substring|ToCharArray|Convert\.ToDouble/u);
  const output = runNative(artifact, `
    System.Console.Write($"{Module.search(\"a😀b\", \"b\")}:{Module.order()};");
    System.Console.Write($"{Module.searchFrom(\"banana\", \"na\", 2.9)}:{Module.order()};");
    System.Console.Write($"{Module.searchFrom(\"banana\", \"na\", null)}:{Module.order()};");
    System.Console.Write($"{Module.searchFrom(\"banana\", \"\", double.PositiveInfinity)}:{Module.order()};");
    System.Console.Write($"{Module.searchFrom(\"banana\", \"na\", double.NaN)}:{Module.order()};");
    System.Console.Write($"{Module.searchFrom(\"é\", \"e\\u0301\", double.NegativeInfinity)}:{Module.order()};");
    System.Console.Write($"{Module.searchFromUInt(\"ab\", \"\", uint.MaxValue)}:{Module.peer(\"x\")};");
    if (Module.asserted(null) != null) throw new System.Exception("A type-only assertion changed the value.");
    try { Module.absent(null, "a"); throw new System.Exception("Missing receiver failure."); }
    catch (System.NullReferenceException) { System.Console.Write($"null:{Module.order()}"); }
  `);
  assert.equal(output, "3:rn;2:rnp;2:rnp;6:rnp;2:rnp;-1:rnp;2:91;null:");
});

test("an invalid string search retains its checker diagnostic without native handoff", async () => {
  const source = `export function wrong(value: string): number { return value.indexOf(12); }`;
  const result = await compileReflectedSource(source, ["wrong"], () => assert.fail("An invalid argument reached C#."), [], { library: "es5" });
  assert.equal(result.kind, "refused");
  assert.deepEqual(result.diagnostics.map(row => [row.code.rendered, row.site.origin.start, row.site.origin.length]),
    [["TS2345", source.indexOf("12"), 2]]);
});

test("a numeric assertion in a placed initializer retains the actual captured native value", async () => {
  const source = `
    import type { int } from "@tsonic/csharp/types.js";
    export function declared(value: int): int { const copy: int = value as int; return copy; }
    export function inferred(value: string): number {
      const index = value.indexOf(":");
      const copy: number = index as number;
      return copy;
    }
    export function absent(value: string | undefined): string | undefined {
      const copy: string | undefined = value!;
      return copy;
    }
  `;
  const compiled = await compileReflectedSource(source, ["declared", "inferred", "absent"], (program, options, target) =>
    target.handoff(program, options), [], { library: "es5" });
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal((artifact.text.match(/StringComparison\.Ordinal/gu) ?? []).length, 1);
  assert.doesNotMatch(artifact.text, /throw |HasValue|GetValueOrDefault/u);
  assert.equal(runNative(artifact, `
    System.Console.Write($"{Module.declared(-9)}:{Module.inferred("ab:c")}:{Module.inferred("abc")}:{Module.absent(null) is null}");
  `), "-9:2:-1:True");
});

test("asserting an unsigned return does not convert an evaluated signed search position", async () => {
  for (const value of ["index", "index as nuint"]) {
    const source = `
      import type { nuint } from "@tsonic/csharp/types.js";
      export function wrong(text: string): nuint {
        const index = text.indexOf(":");
        const copy: nuint = ${value};
        return copy;
      }
    `;
    const compiled = await compileReflectedSource(source, ["wrong"], () => assert.fail("A lossy signed-to-unsigned flow reached C#."),
      [], { library: "es5" });
    assert.equal(compiled.kind, "refused");
    assert.deepEqual(compiled.diagnostics.map(row => [row.code.rendered, row.site.origin.start, row.site.origin.length]),
      [["TSONIC_INCOMPATIBLE_NATIVE_FLOW", source.indexOf(`= ${value};`) + 2, value.length]]);
  }
});
