import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { compilePreparedTarget } from "@tsonic/host";
import assert from "node:assert/strict";
import { loadSelectedCsharpTarget } from "../../dist/backend/selected-program.js";
import manifest from "@tsonic/target-csharp/package.json" with { type: "json" };

export const csharpPackageRoot = dirname(fileURLToPath(import.meta.resolve("@tsonic/target-csharp/package.json")));
const selected = await loadSelectedCsharpTarget([]);
assert.equal(selected.kind, "ok", selected.diagnostics[0]?.message);
export const withSelectedCsharpTarget = selected.value.open;

export function csharpPackageInput(declarations) {
  return { root: csharpPackageRoot, name: manifest.name, version: manifest.version, declarations,
    pluginEntry: fileURLToPath(import.meta.resolve("@tsonic/target-csharp")) };
}

export function compileCsharpSession(request, paths, prepare, receive, pack = selected.value) {
  return compilePreparedTarget(request, { package: pack.package, capabilityModules: pack.capabilityModules, withSession: (selection, compile) =>
    pack.open(selection, paths, target => compile({
      prepareSource: () => ({ kind: "ok", diagnostics: [], value: prepare(target) }),
      handoff: (program, options) => receive(program, options, target),
    })) });
}

export function compileCsharpInput(fixture, paths, input, receive) {
  return compileCsharpSession({ limits: input.limits, selection: input.snapshot.selection,
    targetModule: fixture.packageOf(csharpPackageRoot), capabilityModules: [] }, paths, () => input, receive);
}
