import assert from "node:assert/strict";
import test from "node:test";
import { compileCsharpSource } from "../../helpers/direct-csharp-session.mjs";
import { executeCsharpConstruction } from "../../helpers/native-construction.mjs";
import { nativeWordConversionsSource } from "../../../../tsonic/test/fixtures/native-word-conversions.mjs";

test("native-word conversions preserve exact values, absence and evaluation count", { timeout: 300_000 }, () => {
  const compiled = compileCsharpSource({ surface: "js", sourceText: nativeWordConversionsSource });
  executeCsharpConstruction(compiled, "native-word-conversions");
  const output = [...compiled.artifacts.values()].join("\n");
  assert.match(output, /nuint/u);
  assert.doesNotMatch(output, /Convert\.ToDouble|\(double\)/u);
});
