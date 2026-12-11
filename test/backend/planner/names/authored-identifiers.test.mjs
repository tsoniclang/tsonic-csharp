import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../../helpers/native-source-package.mjs";

const handoff = (program, options, target) => target.handoff(program, options);

test("C# authored declarations and cross-file aliases retain exact spelling", async () => {
  const source = `
      import type { int as int32 } from "@tsonic/csharp/types.js";
      import { publicValue as localValue, http_response } from "./barrel.js";
      export function readValue(): int32 { return localValue(new http_response(7).makeValue(0)); }
    `;
  const entries = ["readValue", ...["http_response", "makeValue", "moduleValue"].map(name => ({ path: "src/MixedCase.ts", name }))];
  const compiled = await compileReflectedSource(source, entries, handoff, [], {
    sources: {
      "MixedCase.ts": `
        import type { int as int32 } from "@tsonic/csharp/types.js";
        export class http_response {
          URLValue: int32;
          constructor(inputValue: int32) { this.URLValue = inputValue; }
          makeValue(unusedValue: int32): int32 { return this.URLValue; }
        }
        export function makeValue(inputValue: int32): int32 { return inputValue; }
        export const moduleValue: int32 = 7;
        export enum http_status { inProgress = 1, HTTP_OK = 2 }
      `,
      "barrel.ts": 'export { makeValue as publicValue, http_response } from "./MixedCase.js";',
    },
  });
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  assert.deepEqual(compiled.diagnostics, []);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  for (const name of ["http_response", "URLValue", "inputValue", "unusedValue", "makeValue", "moduleValue", "readValue"]) {
    assert.match(artifact.text, new RegExp(`\\b${name}\\b`, "u"));
  }
  assert.doesNotMatch(artifact.text, /\b(?:HttpResponse|MakeValue|make_value|_unusedValue|MODULE_VALUE|localValue|publicValue)\b/u);
  assert.equal(runNative(artifact, `
    var response = new http_response(inputValue: 31);
    System.Console.Write($"{Module.readValue()}:{Src_MixedCase.moduleValue}:{Src_MixedCase.makeValue(inputValue: 19)}:{response.URLValue}:{response.makeValue(unusedValue: 0)}");
  `), "7:7:19:31:31");
});

test("C# keyword escaping and generated module collisions never rename authored declarations", async () => {
  for (const [name, holder] of [["Index", "Module"], ["Module", "Module_1"]]) {
    const source = `
      export class ${name} { event: string = "ready"; }
      export function makeValue(event: string): string { return event; }
    `;
    const compiled = await compileReflectedSource(source, [name, "makeValue"], handoff);
    assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
    assert.deepEqual(compiled.diagnostics, []);
    const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
    assert.ok(artifact);
    assert.match(artifact.text, new RegExp(`public class ${name}\\b`, "u"));
    assert.match(artifact.text, new RegExp(`public static class ${holder}\\b`, "u"));
    assert.match(artifact.text, /string @event/u);
    assert.match(artifact.text, /makeValue\(string @event\)/u);
    assert.doesNotMatch(artifact.text, /\bmake_value\b|\bMakeValue\b/u);
    assert.equal(runNative(artifact, `System.Console.Write(new ${name}().@event + ":" + ${holder}.makeValue(@event: "sent"));`), "ready:sent");
  }
});
