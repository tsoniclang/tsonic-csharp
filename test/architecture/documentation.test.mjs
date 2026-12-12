import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { createCsharpSourceVirtualModulesProvider } from "@tsonic/target-csharp/source";

const repositoryRoot = resolve(new URL("../..", import.meta.url).pathname);
const tsonicRoot = resolve(repositoryRoot, "../tsonic");
const referenceRoot = resolve(tsonicRoot, "docs/reference/targets/csharp");

test("C# package delegates product documentation to the canonical Tsonic tree", () => {
  const readme = readFileSync(resolve(repositoryRoot, "README.md"), "utf8");
  assert.match(readme, /tsonic\/tree\/main\/docs\/manual\/targets\/csharp/u);
  assert.match(readme, /tsonic\/tree\/main\/docs\/reference\/targets\/csharp/u);
  assert.equal(existsSync(resolve(repositoryRoot, "docs")), false);
});

test("canonical C# configuration lists every accepted option", () => {
  const source = readFileSync(resolve(repositoryRoot, "src/options/csharp-target-options.ts"), "utf8");
  const reference = readFileSync(resolve(referenceRoot, "configuration.md"), "utf8");
  for (const option of extractFrozenStringList(source, "supportedCsharpTargetOptionKeys")) {
    assert.ok(reference.includes("| `" + option + "` |"), option);
  }
});

test("canonical C# source-module reference lists every public source alias", () => {
  const reference = readFileSync(resolve(referenceRoot, "source-modules.md"), "utf8");
  const provider = createCsharpSourceVirtualModulesProvider();
  const ranks = [];
  for (const specifier of ["@tsonic/csharp/types.js", "@tsonic/csharp/lang.js"]) {
    const section = reference.split(/^## /mu).find(part => part.startsWith("`" + specifier + "`\n"));
    assert.ok(section, specifier);
    const documentedAliases = new Set(section.split("\n").filter(line => line.startsWith("| `"))
      .flatMap(line => [...line.split("|")[1].matchAll(/`([A-Za-z][A-Za-z0-9]*)(?:`|<|\()/gu)].map(match => match[1])));
    const resolution = provider.resolveModule(specifier);
    assert.equal(resolution.kind, "virtual", specifier);
    const model = provider.getDeclarationModel(resolution);
    assert.equal(model.moduleSpecifier, specifier);
    assert.ok(model.exports.length > 0, specifier);
    for (const { name } of model.exports) {
      if (name.startsWith("__")) continue;
      const ranked = /^array(\d+)$/u.exec(name);
      if (ranked === null) assert.ok(documentedAliases.has(name), `${specifier}: ${name}`);
      else ranks.push(Number(ranked[1]));
    }
  }

  ranks.sort((left, right) => left - right);
  const firstRank = ranks[0];
  const lastRank = ranks.at(-1);
  assert.ok(ranks.length > 1);
  assert.deepEqual(ranks, Array.from({ length: lastRank - firstRank + 1 }, (_, offset) => firstRank + offset));
  assert.ok(reference.includes(
    "`array" + firstRank + "<T>` … `array" + lastRank + "<T>`",
  ));
  assert.match(reference, new RegExp(`ranks ${firstRank} through ${lastRank}`, "u"));
});

function extractFrozenStringList(source, name) {
  const match = source.match(new RegExp(`${name}\\s*=\\s*Object\\.freeze\\(\\[([\\s\\S]*?)\\]\\)`, "u"));
  assert.ok(match?.[1] !== undefined, name);
  return [...match[1].matchAll(/"([^"]+)"/gu)].map((entry) => entry[1]);
}
