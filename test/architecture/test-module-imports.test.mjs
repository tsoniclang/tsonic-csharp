import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import test from "node:test";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const hostRoot = resolve(repositoryRoot, process.env.TSONIC_ROOT ?? "../tsonic");
const { parseSources, readImportGraph } = await import(pathToFileURL(resolve(hostRoot, "test/architecture/host/import-graph.mjs")));

test("C# test modules resolve their authored relative imports", () => {
  const sources = new Map(readdirSync(new URL("../", import.meta.url), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith(".mjs"))
    .map(entry => {
      const path = resolve(entry.parentPath, entry.name);
      return [path.slice(repositoryRoot.length), readFileSync(path, "utf8")];
    }));
  assert.deepEqual(unresolvedImports(sources), []);
});

test("test module import checks distinguish conditional imports from quoted source", () => {
  const source = "test/architecture/test-module-imports.test.mjs";
  const sources = new Map([[source, [
    'import "./dependency-boundaries.test.mjs";',
    'const fixture = `import "./quoted-source";`;',
    'export const open = () => import("./missing-test-module.mjs");',
  ].join("\n")]]);
  assert.deepEqual(unresolvedImports(sources), [`${source}:3 -> ./missing-test-module.mjs`]);
});

function unresolvedImports(sources) {
  return readImportGraph(parseSources(sources), sources).flatMap(({ source, specifier, line }) => {
    if (specifier === null || !specifier.startsWith(".")) return [];
    const url = new URL(specifier, pathToFileURL(resolve(repositoryRoot, source)));
    return statSync(url, { throwIfNoEntry: false })?.isFile() ? [] : [`${source}:${line} -> ${specifier}`];
  });
}
