import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("C# contributes lexical safety to Host and renders selected pointer operations", () => {
  const session = product("src/compilation/session.ts");
  const planner = product("src/backend/planner/host-program/scalar-body.ts");
  assert.match(session, /safetyProviders: csharpSourceSafetyProviders/u);
  assert.match(planner, /terminator\.operation\.decision\.operation/u);
  assert.match(planner, /operation\.kind === "pointer-read"/u);
  assert.match(planner, /kind: "AsteriskToken"/u);
  assert.doesNotMatch(planner, /sourceFacts|FactKey|getSymbolAtLocation|getTypeAtLocation|getResolvedSymbol|getResolvedSignature|\.TypeArguments\b/u);
});

test("C# places syntax on the selected body without deciding project permission", () => {
  const planner = product("src/backend/planner/host-program/scalar-body.ts");
  const program = product("src/backend/planner/host-program/scalar-program.ts");
  assert.match(planner, /unsafe \|\|= csharpTypeRequiresUnsafe\(type\)/u);
  assert.match(planner, /unsafe \|\|= kind === "pointer-read" \|\| kind === "pointer-write"/u);
  assert.doesNotMatch(`${planner}\n${program}`, /AllowUnsafeBlocks|RequiresUnsafePermission|compilationUnitRequiresUnsafe|markCompilationUnitUnsafe/u);
});

test("C# language, memory rules, and unsafe permission remain separate controls", () => {
  const options = product("src/options/csharp-target-options.ts");
  const settings = product("src/target-model/project/settings.ts");
  const project = product("src/backend/planner/project/project-artifacts.ts");
  const planner = product("src/backend/planner/host-program/scalar-body.ts");

  assert.match(options, /readCsharpLanguageDialect/u);
  assert.match(options, /readCsharpMemorySafetyRules/u);
  assert.match(settings, /configuration\.languageDialect/u);
  assert.match(settings, /configuration\.memorySafetyRules/u);
  assert.match(project, /options\.allowUnsafeBlocks === true/u);
  assert.doesNotMatch(`${settings}\n${project}\n${planner}`, /readCsharpLanguageDialect|readCsharpMemorySafetyRules/u);
  assert.doesNotMatch(planner, /languageDialect|memorySafetyRules|allowUnsafeBlocks/u);
});

function product(path) {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}
