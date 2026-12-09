import type { CsharpCompilationUnit } from "../target-ast/roslyn/index.js";
import type { CsharpProjectPlan } from "./project/model.js";
import type { TargetArtifacts } from "@tsonic/host";

export interface CsharpOutputPlan {
  readonly project: CsharpProjectPlan;
  readonly sources: readonly CsharpOutputSourceFile[];
  readonly runtimeArtifacts: TargetArtifacts["artifacts"];
}

export interface CsharpOutputSourceFile {
  readonly path: string;
  readonly unit: CsharpCompilationUnit;
}
