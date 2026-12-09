import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { compilePreparedTarget } from "@tsonic/host";
import assert from "node:assert/strict";
import { loadSelectedCsharpTarget } from "../../dist/backend/selected-program.js";
import manifest from "@tsonic/target-csharp/package.json" with { type: "json" };

export const csharpPackageRoot = dirname(fileURLToPath(import.meta.resolve("@tsonic/target-csharp/package.json")));
const selected = await loadSelectedCsharpTarget([]);
assert.equal(selected.kind, "ok", selected.diagnostics[0]?.message);
export const withSelectedCsharpTarget = (selection, paths, use) => selected.value(paths).withSession(selection, use);

export function csharpPackageInput() {
  return { root: csharpPackageRoot, name: manifest.name, version: manifest.version,
    pluginEntry: fileURLToPath(import.meta.resolve("@tsonic/target-csharp")) };
}

export function compileCsharpSession(request, paths, project, receive, prepare = selected.value, supply = target => target.supplySource()) {
  const pack = prepare(paths);
  return compilePreparedTarget({ ...request, get source() {
    const captured = project();
    return { input: captured.source.input, entryPoint: captured.entryPoint, externalEntries: captured.contributions.externalEntries };
  } }, { package: pack.package, capabilityModules: pack.capabilityModules, withSession: (selection, compile) =>
    pack.withSession(selection, target => compile({
      supplySource: () => supply(target),
      handoff: (program, options) => receive(program, options, target),
    })) });
}

export function compileCsharpInput(fixture, paths, input, receive) {
  return compileCsharpSession({ limits: input.limits, selection: input.snapshot.selection,
    targetModule: fixture.packageOf(csharpPackageRoot), capabilityModules: [] }, paths, () => input.snapshot, receive, selected.value, () => ({
      kind: "ok", diagnostics: [], value: { declarations: [], extensions: input.extensions,
        contributions: input.snapshot.contributions, nativeFacts: input.snapshot.nativeFacts },
    }));
}
