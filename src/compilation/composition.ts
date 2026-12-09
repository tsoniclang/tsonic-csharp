import type {
  TargetProviderDescriptor,
  TargetSurfaceImplementation,
} from "@tsonic/target-api";
import type { CsharpRuntimeContributions } from "../target-model/project/runtime.js";
import { csharpTargetProviderId } from "../target-model/identities/source.js";
import {
  csharpJsSurfaceSourceProfileContributions,
} from "../source/profiles/js-source-profile-declarations.js";
import {
  createJsSourceSemanticsExtension,
  jsSourceSemanticsModules,
} from "@tsonic/js-source-profile";
import { csharpJsRuntimeSource, csharpRuntimeSourceContributions } from "../providers/runtime/source-projects.js";

export const csharpTargetProvider: TargetProviderDescriptor = Object.freeze({
  id: csharpTargetProviderId,
  displayName: "C# target provider",
  moduleOwnership: Object.freeze([
    Object.freeze({ specifierPrefix: "@tsonic/csharp/" }),
    Object.freeze({ specifierPrefix: "@tsonic/dotnet/" }),
  ]),
});

export const csharpTargetSurfaces: readonly TargetSurfaceImplementation[] = Object.freeze([
  Object.freeze({
    id: "js",
    displayName: "JavaScript surface",
    sourceProfileContributions: csharpJsSurfaceSourceProfileContributions,
    sourceCompilerContributions() {
      return Object.freeze({
        semanticsModules: jsSourceSemanticsModules(),
        extensions: Object.freeze([createJsSourceSemanticsExtension()]),
      });
    },
    runtimeContributions(): CsharpRuntimeContributions {
      return csharpRuntimeSourceContributions(csharpJsRuntimeSource);
    },
  }),
]);
