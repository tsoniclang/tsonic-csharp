import { test } from "node:test";
import assert from "node:assert/strict";
import { formatDiagnostics } from "@tsonic/tsts";
import { csharpSourceProfileContributions } from "@tsonic/target-csharp/source";
import { checkNativeSource, compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

const jsProfile = { surfaceIds: ["js"], libraries: ["lib.es2024.d.ts"] };

test("only the JS surface with the explicit SDK library has standard RegExp operations", async () => {
  const nativeText = csharpSourceProfileContributions([]).declarations.map(file => file.text).join("\n");
  assert.equal((nativeText.match(/interface RegExp \{\}/gu) ?? []).length, 1);
  assert.equal(nativeText.includes("interface RegExpConstructor"), false);
  assert.deepEqual(csharpSourceProfileContributions(jsProfile.surfaceIds).declarations, []);
  const source = 'export const matches = new RegExp("a").test("a");';
  const native = await checkNativeSource(source);
  assert.deepEqual(native.diagnostics.map(diagnostic => diagnostic.code), [2693]);
  assert.equal(sourceFiles(native).some(name => /\/lib\.[^/]*\.d\.ts$/u.test(name)), false);
  const js = await checkNativeSource(source, jsProfile);
  assert.equal(formatDiagnostics(js.diagnostics), "");
  assert.equal(sourceFiles(js).filter(name => name.endsWith("/lib.es5.d.ts")).length, 1);
  assert.equal(sourceFiles(js).some(name => name.endsWith("/csharp-globals.d.ts")), false);
});

test("JS surface profile accepts JS names and rejects CLR names", async () => {
  const valid = await checkNativeSource([
      "declare const template: TemplateStringsArray;",
      "const path: string = \"a/b\";",
      "const parts = path.split(\"/\");",
      "const count = parts.length;",
      "const raw = String.raw(template, path);",
      "class NamedError extends Error { constructor(message: string) { super(message); this.name = \"NamedError\"; } }",
      "const encoded = encodeURIComponent(path);",
      "const decoded = decodeURIComponent(encoded);",
      "export const result = `${count}:${raw}:${decoded}:${new NamedError(path).name}`;",
      "",
    ].join("\n"), jsProfile);
  assert.equal(formatDiagnostics(valid.diagnostics), "");

  const invalid = await checkNativeSource([
      "const path: string = \"a/b\";",
      "const parts = path.Split(\"/\");",
      "const count = [1, 2, 3].Length;",
      "export const result = `${parts}:${count}`;",
      "",
    ].join("\n"), jsProfile);
  const diagnosticsText = formatDiagnostics(invalid.diagnostics);
  assert.match(diagnosticsText, /Property 'Split' does not exist on type 'string'\. Did you mean 'split'\?/u);
  assert.match(diagnosticsText, /Property 'Length' does not exist on type 'number\[\]'\. Did you mean 'length'\?/u);
  const native = await checkNativeSource(`export const count = "a/b".Split("/").Length;`);
  assert.equal(formatDiagnostics(native.diagnostics), "");
});

test("JS surface Map and iterator types are iterable with for-of", async () => {
  const checked = await checkNativeSource([
      "const map = new Map<string, number>();",
      "map.set(\"a\", 1);",
      "let total = 0;",
      "for (const value of map.values()) total += value;",
      "for (const key of map.keys()) total += key.length;",
      "const set = new Set<number>();",
      "for (const item of set) total += item;",
      "export const result = total;",
      "",
    ].join("\n"), jsProfile);
  assert.equal(formatDiagnostics(checked.diagnostics), "");
});

test("ECMAScript string iteration remains available in both source profiles", async () => {
  for (const [profile, options] of [["csharp", {}], ["js", jsProfile]]) {
    const checked = await checkNativeSource([
        "let result = \"\";",
        "for (const character of \"A😀\") result += character;",
        "export { result };",
        "",
      ].join("\n"), options);
    assert.equal(
      formatDiagnostics(checked.diagnostics),
      "",
      `${profile} profile must retain standard ECMAScript string iteration`,
    );
  }
});

for (const library of ["native", "es5"]) {
  test(`authored numeric literals retain the same native ABI on ${library}`, async () => {
    const source = `
      export function integral() { return 0; }
      export function fractional() { return 0.5; }
      export function signed() { return -2147483649; }
      export function wide() { return 9007199254740993; }
    `;
    const result = await compileReflectedSource(source, ["integral", "fractional", "signed", "wide"],
      (program, options, target) => target.handoff(program, options), [], { library });
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const module = result.value.artifacts.find(artifact => artifact.path === "Module.cs");
    assert.ok(module);
    assert.equal(runNative(module, `
      System.Func<long> integral = Module.integral, signed = Module.signed, wide = Module.wide;
      System.Func<double> fractional = Module.fractional;
      System.Console.Write($"{integral()}:{fractional().ToString(System.Globalization.CultureInfo.InvariantCulture)}:{signed()}:{wide()}");
    `), "0:0.5:-2147483649:9007199254740993");
  });
}

function sourceFiles(checked) {
  return checked.programSourceFiles.map(file => checked.ast.getFileName(file));
}
