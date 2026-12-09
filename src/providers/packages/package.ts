import type { CsharpProviderPackageDefinition } from "./model.js";
import { createCsharpPackageSourceProvider } from "./source-provider.js";
import { snapshotCsharpProviderPackage } from "./validation.js";

export function createCsharpProviderPackage(
  definition: CsharpProviderPackageDefinition,
) {
  const snapshot = snapshotCsharpProviderPackage(definition);
  const moduleOwnership = Object.freeze(snapshot.moduleSpecifiers.map((entry) => Object.freeze({
    specifierPrefix: entry.moduleSpecifier,
    ...(entry.message === undefined ? {} : { message: entry.message }),
  })));
  return Object.freeze({
    kind: "target-capability",
    id: snapshot.id,
    targetId: "csharp",
    displayName: snapshot.displayName,
    moduleOwnership,
    sourceCompilerContributions(context: { readonly selectedSurfaceIds: readonly string[] }) {
      const selectedSurfaceIds = Object.freeze([...context.selectedSurfaceIds]);
      return {
        declarationProviders: [createCsharpPackageSourceProvider(snapshot, selectedSurfaceIds)],
      };
    },
    createTargetContributions(context: { readonly selectedSurfaceIds: readonly string[] }) {
      return Object.freeze([snapshot.createPolicy(context.selectedSurfaceIds)]);
    },
    runtimeContributions() {
      return snapshot.runtime;
    },
  });
}
