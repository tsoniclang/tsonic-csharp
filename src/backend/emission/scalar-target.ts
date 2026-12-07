import type { TargetArtifacts } from "@tsonic/host";
import { printCsharpCompilationUnit } from "../../print/source/index.js";
import type { CsharpOutputSourceFile } from "../artifact-model/output.js";

export function materializeSelectedSource({ path, unit }: CsharpOutputSourceFile): TargetArtifacts {
  const artifact: TargetArtifacts["artifacts"][number] = {
    kind: "source", path, text: printCsharpCompilationUnit(unit),
  };
  return {
    artifacts: [artifact], roots: [path], contracts: [{
      owner: path, contract: { facets: [] }, dependencies: [], artifact,
    }],
  };
}
