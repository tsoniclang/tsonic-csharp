import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { compilePreparedTarget } from "@tsonic/host";
import { withSelectedCsharpTarget } from "../../dist/backend/selected-program.js";
import manifest from "@tsonic/target-csharp/package.json" with { type: "json" };
import * as source from "@tsonic/target-csharp/source";
import * as dotnet from "@tsonic/target-csharp/provider/dotnet";

export const csharpPackageRoot = dirname(fileURLToPath(import.meta.resolve("@tsonic/target-csharp/package.json")));

export function csharpPackageInput(declarations = source.csharpSourceProfileContributions([]).declarations) {
  return { root: csharpPackageRoot, name: manifest.name, version: manifest.version, declarations,
    pluginEntry: fileURLToPath(import.meta.resolve("@tsonic/target-csharp")) };
}

export function csharpRegistrations(fixture, native = null) {
  const owner = fixture.packageOf(csharpPackageRoot);
  function registration(moduleSpecifier, module, exportId, kind, ...args) {
    return { reference: { package: owner, moduleSpecifier, exportId, version: manifest.version },
      value: { kind, value: module[exportId](...args) } };
  }
  const language = registration("./source", source, "createCsharpSourceVirtualModulesProvider", "declaration-provider");
  const primitives = registration("./source", source, "createCsharpPrimitiveSemantics", "semantics-module");
  const markers = registration("./source", source, "createCsharpLanguageSemantics", "semantics-module");
  const providers = [language];
  if (native !== null) {
    const { reflection, targetFramework } = native;
    const declared = registration("./provider/dotnet", dotnet, "createDotnetSourceDeclarationProvider", "declaration-provider",
      { provider: reflection, targetFramework });
    providers.push({ ...declared, nominalHoldingOf: reflection.nominalHoldingOf, resultLocationOf: reflection.resultLocationOf });
  }
  return { language, primitives, registrations: [...providers, primitives, markers], safetyProviders: [source.csharpSourceSafetyProvider],
    declarationProviders: providers.map(row => row.reference), semanticModules: [primitives.reference, markers.reference] };
}

export function compileCsharpSession(request, paths, prepare, receive) {
  return compilePreparedTarget(request, (selection, compile) =>
    withSelectedCsharpTarget(selection.target.options, paths, target => compile({
      prepareSource: () => ({ kind: "ok", diagnostics: [], value: prepare(target) }),
      handoff: (program, options) => receive(program, options, target),
    })));
}

export function compileCsharpInput(fixture, paths, input, receive) {
  return compileCsharpSession({ limits: input.limits, selection: input.snapshot.selection,
    targetModule: fixture.packageOf(csharpPackageRoot) }, paths, () => input, receive);
}
