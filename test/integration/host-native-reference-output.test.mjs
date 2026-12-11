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
