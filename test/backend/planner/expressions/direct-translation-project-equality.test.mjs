import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { selectDotnetPlatformDirectory } from "../../../../dist/providers/native/reflection/tool/toolchain.js";
import { compileReflectedSource, runNative } from "../../../helpers/native-source-package.mjs";

const emit = (program, options, target) => target.handoff(program, options);

test("strict equality preserves reference identity for one project class", async () => {
  const compiled = await compileReflectedSource(`
    export class Page {}
    export function same(left: Page, right: Page): boolean { return left === right; }
    export function different(left: Page, right: Page): boolean { return left !== right; }
  `, ["Page", "same", "different"], emit);
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var page = new Page();
var peer = new Page();
System.Console.Write($"{Module.same(page, page)}:{Module.same(page, peer)}:{Module.different(page, page)}:{Module.different(page, peer)}");
`), "True:False:False:True");
});

test("strict equality does not select an overloaded operator on an actual provider reference", async () => {
  const runtimes = execFileSync("dotnet", ["--list-runtimes"], { encoding: "utf8" });
  const platform = selectDotnetPlatformDirectory(runtimes, "net10.0");
  const compiled = await compileReflectedSource(`
    import { Uri } from "@tsonic/dotnet/System.js";
    export function same(left: Uri, right: Uri): boolean { return left === right; }
  `, ["same"], emit, [join(platform, "System.Private.Uri.dll")]);
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var left = new System.Uri("https://example.com/path");
var right = new System.Uri("https://example.com/path");
System.Console.Write($"{left == right}:{Module.same(left, left)}:{Module.same(left, right)}");
`), "True:True:False");
});
