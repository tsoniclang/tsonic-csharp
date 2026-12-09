import type { TargetArtifacts } from "@tsonic/host";
import type { CsharpOutputPlan } from "../artifact-model/output.js";
import { renderCsharpProject, renderCsharpRuntimeProject, renderCsharpSource } from "./materialize.js";

export function materializeCsharpOutputPlan(plan: CsharpOutputPlan): TargetArtifacts {
  const artifacts: TargetArtifacts["artifacts"][number][] = plan.sources.map(source => ({
    kind: "source", path: source.path, text: renderCsharpSource(source.unit),
  }));
  if (plan.project.kind === "generated") {
    const { project } = plan.project;
    artifacts.push({ kind: "project", path: project.path, text: renderCsharpProject(project) });
    for (const runtime of project.runtimeProjects)
      artifacts.push({ kind: "project", path: runtime.path, text: renderCsharpRuntimeProject(runtime) });
    for (const artifact of plan.runtimeArtifacts) artifacts.push(artifact);
  }
  return { artifacts, roots: artifacts.map(artifact => artifact.path), contracts: artifacts.map(artifact => ({
    owner: artifact.path, contract: { facets: [] }, dependencies: [], artifact,
  })) };
}
