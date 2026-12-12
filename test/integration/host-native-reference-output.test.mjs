import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

test("selected nullable target output passes the exact managed-reference local", async () => {
  const source = `
    import { Dictionary } from "@tsonic/dotnet/System.Collections.Generic.js";
    import { defaultof, out } from "@tsonic/csharp/lang.js";
    import type { int } from "@tsonic/csharp/types.js";

    export interface Todo { id: int; }
    const todos = new Dictionary<int, Todo>();

    export function getById(id: int): Todo | undefined {
      let value = defaultof<Todo>();
      if (todos.TryGetValue(id, out(value))) return value;
      return undefined;
    }
  `;
  const result = await compileReflectedSource(source, ["getById"], (program, options, target) => {
    const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected"
      && row.tir.owner.endsWith(";getById]"));
    assert.ok(body);
    const outputs = body.mir.blocks.flatMap(block => block.terminator.kind === "call"
      ? block.terminator.arguments.filter(argument => argument.kind === "place" && argument.passing === "byref-writeonly-must-init") : []);
    assert.equal(outputs.length, 1);
    const place = body.mir.places[outputs[0].place];
    assert.equal(place.base.kind, "local");
    assert.equal(body.mir.locals[place.base.local].role.kind, "user");
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  const local = /\bglobal::Todo\?\s+(\w+);/.exec(artifact.text)?.[1];
  assert.ok(local);
  assert.equal(artifact.text.includes(`TryGetValue(id, out ${local})`), true);
  assert.equal(runNative(artifact, `
    var missing = Module.getById(7);
    var target = new Row { id = 7 };
    var table = System.Linq.Enumerable.Single(typeof(Module).GetFields(
      System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic));
    ((System.Collections.Generic.Dictionary<int, Todo>)table.GetValue(null)!).Add(7, target);
    System.Console.Write($"{missing is null}:{object.ReferenceEquals(Module.getById(7), target)}");
    public sealed class Row : Todo { public int id { get; set; } }
  `, { nullable: true }), "True:True");
});

test("an inferred reference result crosses the selected foreign callable", async () => {
  const source = `
    import { read } from "./reader.js";
    export function forward() { return read(); }
  `;
  const result = await compileReflectedSource(source, ["forward"], (program, options, target) => target.handoff(program, options), [], {
    sources: {
      "reader.ts": 'import { current } from "./state.js"; export function read() { return current; }',
      "state.ts": `
        import { defaultof } from "@tsonic/csharp/lang.js";
        export interface Todo { id: boolean; }
        export let current = defaultof<Todo>();
      `,
    },
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, "System.Console.Write(Module.forward() is null);", { nullable: true }), "True");
});

const reader = 'import { current } from "./state.js"; export function read() { return current; }';
const forward = 'import { read } from "./reader.js"; export function forward() { return read(); }';
const outputImports = `
  import { Dictionary } from "@tsonic/dotnet/System.Collections.Generic.js";
  import { defaultof, out } from "@tsonic/csharp/lang.js";
  import type { int } from "@tsonic/csharp/types.js";
`;
const state = `
  export interface Todo { id: int; }
  const values = new Dictionary<int, Todo>();
  export let current = defaultof<Todo>();
`;

test("a native module output uses the actual writable cell and preserves absence across callers", async () => {
  const result = await compileReflectedSource(forward, ["forward"], (program, options, target) => {
    const outputs = program.modules.flatMap(module => module.bodies).flatMap(body =>
      body.kind === "template" ? [] : body.mir.blocks.flatMap(({ terminator }) => terminator.kind !== "call" ? []
        : terminator.arguments.flatMap(argument => argument.kind !== "place" || argument.passing !== "byref-writeonly-must-init" ? []
          : [body.mir.places[argument.place].base])));
    assert.equal(outputs.length, 1);
    assert.equal(outputs[0].kind, "static");
    assert.match(outputs[0].definition, /;current\]$/u);
    assert.deepEqual(program.index.nativeStaticOutputs, [outputs[0].definition]);
    const nullable = program.modules.flatMap(module => module.bodies)
      .filter(body => body.kind !== "template" && body.inferredResultMayBeAbsent === true);
    assert.equal(nullable.length, 2);
    assert.equal(nullable.some(({ tir }) => tir.owner.endsWith(";read]")), true);
    assert.equal(nullable.some(({ tir }) => tir.owner.endsWith(";forward]")), true);
    return target.handoff(program, options);
  }, [], { sources: { "reader.ts": reader, "state.ts": outputImports + state + "values.TryGetValue(1, out(current));" } });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  const holder = /static global::Todo\?\s+(\w+);/u.exec(artifact.text)?.[1];
  assert.ok(holder);
  assert.equal(artifact.text.includes(`TryGetValue(1, out global::Module.${holder})`), true);
  assert.match(artifact.text, /public static global::Todo\? forward\(/u);
  assert.equal(runNative(artifact, "System.Console.Write(Module.forward() is null);", { nullable: true }), "True");
});

test("native output selection cannot make a constant or an imported binding writable", async () => {
  const call = "values.TryGetValue(1, out(current));";
  for (const [source, files] of [
    [forward, { "reader.ts": reader, "state.ts": outputImports + state.replace("export let", "export const") + call }],
    [outputImports + forward + `
      import { current, type Todo } from "./state.js";
      const values = new Dictionary<int, Todo>();
      ${call}
    `, { "reader.ts": reader, "state.ts": outputImports + state }],
  ]) {
    let called = false;
    const result = await compileReflectedSource(source, ["forward"], () => { called = true; }, [], { sources: files });
    assert.equal(called, false);
    assert.equal(result.kind, "refused");
    assert.deepEqual(result.diagnostics.map(diagnostic => diagnostic.code.rendered), ["TSONIC_NO_APPLICABLE_NATIVE_CANDIDATE"]);
  }
});
