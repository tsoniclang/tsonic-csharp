import assert from "node:assert/strict";
import { prepareImports } from "@tsonic/host";
import { csharpSourceProfileContributions } from "../../dist/source/profiles/source-profile-declarations.js";

export function prepareNativeProfile(fixture, snapshot, packageRoot, navigationCapture) {
  const owner = fixture.packageOf(packageRoot);
  const modules = [];
  const files = [];
  for (const { fileName, text } of csharpSourceProfileContributions([]).declarations) {
    const id = fixture.moduleOf(owner, fileName);
    const path = `${packageRoot}/${fileName}`;
    modules.push({ id, path, role: "declaration", package: owner });
    files.push({ kind: "virtual", path, text, owner });
  }
  const from = snapshot.source.input;
  const by = key => (left, right) => left[key] < right[key] ? -1 : left[key] > right[key] ? 1 : 0;
  const result = prepareImports({ navigationCapture }, { ...from,
    declarationModules: [...from.declarationModules, ...modules.map(row => row.id)].sort(),
    packages: { ...from.packages, files: [...from.packages.files, ...files].sort(by("path")),
      modules: [...from.packages.modules, ...modules].sort(by("id")) } });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  return result.value;
}
