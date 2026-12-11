import type { PluginLoadRequest, PreparedTargetPack, Result } from "@tsonic/host";
import { loadCsharpProviderPackages } from "../compilation/capability-inputs.js";
import { loadCsharpSourceModules } from "../compilation/source-registrations.js";
import { withCsharpSession } from "../compilation/session.js";
import type { CsharpSessionPaths } from "../compilation/session.js";

type OpenCsharpPack = (paths: CsharpSessionPaths) => PreparedTargetPack;

export async function createCsharpTargetPack(requests: readonly PluginLoadRequest[]): Promise<Result<OpenCsharpPack>> {
  const modules = await loadCsharpSourceModules();
  if (modules.kind === "refused") return modules;
  const capabilities = await loadCsharpProviderPackages(requests);
  if (capabilities.kind === "refused") return capabilities;
  return { kind: "ok", diagnostics: [], value: paths => ({
    package: modules.value.language.package,
    get capabilityModules() { return capabilities.value.map(row => row.reference.package); },
    withSession: (selection, compile) => withCsharpSession(modules.value, capabilities.value, selection, paths, compile),
  }) };
}
