import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { buildDotnetFixture } from "../helpers/dotnet-fixtures.mjs";
import { compileReflectedSource, repoRoot, runNative } from "../helpers/native-source-package.mjs";

test("a checked reflection reference cannot change before or during the selected C# handoff", async () => {
  const [original, peer] = ["Acme.Contracts", "Contoso.Contracts"].map(name => {
    const fixture = resolve(repoRoot, "test/fixtures/dotnet-provider/assembly-identity", name);
    const output = resolve(repoRoot, ".temp/dotnet-provider-fixtures", name);
    return buildDotnetFixture({ project: resolve(fixture, name + ".csproj"), projectDirectory: fixture,
      outputDirectory: output, intermediateDirectory: resolve(output, "obj"), outputAssemblyName: name + ".dll" });
  });
  const directory = mkdtempSync(resolve(repoRoot, ".temp/reference-handoff-"));
  const reference = resolve(directory, "Acme.Contracts.dll");
  const source = 'import type { Widget } from "@tsonic/dotnet/Shared.js"; export function count(widget:Widget){return widget.Count();}';
  try {
    for (const change of ["unchanged", "before", "during"]) {
      copyFileSync(original, reference);
      let read = false;
      const result = await compileReflectedSource(source, ["count"], (program, options, target) => {
        if (change === "before") copyFileSync(peer, reference);
        return target.handoff({ ...program, get modules() {
          if (!read && change === "during") copyFileSync(peer, reference);
          read = true;
          return program.modules;
        } }, options);
      }, [reference]);
      if (change === "unchanged") {
        assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
        const code = result.value.artifacts.find(row => row.kind === "source");
        assert.ok(code);
        const caller = "System.Console.Write(Module.count(new Shared.Widget()));";
        assert.equal(runNative(code, caller, { reference: original }), "101");
        assert.equal(runNative(code, caller, { reference: peer }), "202");
      } else {
        assert.equal(result.kind, "refused", change);
        assert.deepEqual(result.diagnostics.map(issue => issue.code.extensionCode), ["DOTNET_REFLECTION_REFERENCES_MUTATED"]);
        assert.equal(Object.hasOwn(result, "value"), false);
      }
      assert.equal(read, change !== "before", change);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
