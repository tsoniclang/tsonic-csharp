import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

test("native module cells preserve allocated reference identity and native absence", async () => {
  const source = `
    import { Dictionary } from "@tsonic/dotnet/System.Collections.Generic.js";
    import { defaultof } from "@tsonic/csharp/lang.js";
    import type { int } from "@tsonic/csharp/types.js";
    export interface Item { readonly id: int; }
    const table = new Dictionary<int, int>();
    const absent = defaultof<Item>();
    export function retain(): Dictionary<int, int> { return table; }
    export function read(): Item | undefined { return absent; }
  `;
  const result = await compileReflectedSource(source, ["retain", "read"], (program, options, target) => {
    const selected = program.modules.flatMap(module => module.bodies).filter(body => body.kind === "selected");
    const initializers = selected.find(body => body.tir.root.kind === "SourceFile"
      && body.mir.places.filter(place => place.base.kind === "static").length === 2);
    assert.ok(initializers);
    const storage = initializers.mir.places.filter(place => place.base.kind === "static").map(place => place.base.definition);
    for (const definition of storage) {
      const reader = selected.find(body => body.tir.root.kind === "Block"
        && body.mir.places.some(place => place.base.kind === "static" && place.base.definition === definition));
      assert.ok(reader);
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /\bModuleInitializerAttribute\b/u);
  assert.equal(runNative(artifact, `
    var first = Module.retain();
    first.Add(7, 9);
    var second = Module.retain();
    System.Console.Write($"{object.ReferenceEquals(first, second)}:{second[7]}:{Module.read() is null}:" +
      $"{typeof(Module).TypeInitializer is null}");
  `, { nullable: true }), "True:9:True:True");
});
