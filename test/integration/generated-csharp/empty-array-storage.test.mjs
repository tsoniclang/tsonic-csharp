import assert from "node:assert/strict";
import test from "node:test";
import { compileCsharpSource } from "../../helpers/direct-csharp-session.mjs";
import { executeCsharpConstruction } from "../../helpers/native-construction.mjs";
import { emptyNativeArrayStorageFiles } from "../../../../tsonic/test/fixtures/empty-array-storage.mjs";

test("empty array storage retains its uninhabited element on native", { timeout: 300_000 }, () => {
  const compiled = compileCsharpSource({ surface: "native", sourceText: emptyNativeArrayStorageFiles["index.ts"] });
  executeCsharpConstruction(compiled, "empty-array-storage-native");
  const source = [...compiled.artifacts.values()].join("\n");
  assert.match(source, /Never/u);
  assert.doesNotMatch(source, /TsValue|ToArray\(|\.Clone\(/u);
});
