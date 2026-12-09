import type { TargetArtifacts } from "@tsonic/host";
import type { CsharpProjectReference } from "./references.js";

export interface CsharpRuntimeReference {
  readonly kind: CsharpProjectReference["kind"] | "csharp-source-project";
  readonly include: string;
  readonly version?: string;
  readonly attributes?: Readonly<Record<string, string>>;
}

export interface CsharpRuntimeContributions {
  readonly artifacts?: TargetArtifacts["artifacts"];
  readonly references?: readonly CsharpRuntimeReference[];
}

export interface CsharpRuntimeProjectSource {
  readonly projectPath: string;
  readonly propertiesPath: string;
  readonly dependencies?: Readonly<Record<string, CsharpRuntimeProjectSource>>;
}

export interface CsharpRuntimeSourceProject {
  readonly projectPath: string;
  readonly propertiesPath: string;
  readonly dependencies: Readonly<Record<string, string>>;
}
