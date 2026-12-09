import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createCompilerSessionFromFiles,
  createSourceSemanticsExtension,
  formatDiagnostics,
} from "@tsonic/tsts";
import {
  csharpJsSourceProfileOwnerId,
  csharpSourceProfileContributions,
  csharpSourceProfileOwnerId,
} from "../../../dist/source/profiles/source-profile-declarations.js";
import { csharpJsSurfaceSourceProfileContributions } from "../../../dist/source/profiles/js-source-profile-declarations.js";
import {
  createJsSourceSemanticsExtension,
  jsRegExpSourceProfileDeclarations,
  jsSourceSemanticsModules,
} from "@tsonic/js-source-profile";
import {
  createTsonicCoreSourceExtension,
  tsonicCoreSourceSemanticsModules,
} from "@tsonic/source-core";

test("only the JS surface composes the canonical RegExp declaration contract", () => {
  const nativeText = sourceProfileFiles("csharp").map((file) => file.text).join("\n");
  const jsText = sourceProfileFiles("js").map((file) => file.text).join("\n");

  assert.equal(nativeText.includes(jsRegExpSourceProfileDeclarations), false);
  assert.equal((nativeText.match(/interface RegExp \{\}/gu) ?? []).length, 1);
  assert.equal(nativeText.includes("interface RegExpConstructor"), false);
  assert.equal(jsText.split(jsRegExpSourceProfileDeclarations).length - 1, 1);
  assert.equal((jsText.match(/interface RegExp \{/gu) ?? []).length, 2);
  assert.equal((jsText.match(/interface RegExpConstructor \{/gu) ?? []).length, 1);
});

test("JS surface profile accepts JS names and rejects CLR names under noLib", () => {
  const valid = createSourceProfileSession({
    profile: "js",
    sourceText: [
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
    ].join("\n"),
  });
  assertNoBundledTypeScriptLibraries(valid);
  assert.equal(formatDiagnostics(valid.getDiagnostics("all")), "");

  const invalid = createSourceProfileSession({
    profile: "js",
    sourceText: [
      "const path: string = \"a/b\";",
      "const parts = path.Split(\"/\");",
      "const count = [1, 2, 3].Length;",
      "export const result = `${parts}:${count}`;",
      "",
    ].join("\n"),
  });
  assertNoBundledTypeScriptLibraries(invalid);
  const diagnosticsText = formatDiagnostics(invalid.getDiagnostics("all"));
  assert.match(diagnosticsText, /Property 'Split' does not exist on type 'string'\. Did you mean 'split'\?/u);
  assert.match(diagnosticsText, /Property 'Length' does not exist on type 'number\[\]'\. Did you mean 'length'\?/u);
});

test("JS surface Map and iterator types are iterable with for-of under noLib", () => {
  const session = createSourceProfileSession({
    profile: "js",
    sourceText: [
      "const map = new Map<string, number>();",
      "map.set(\"a\", 1);",
      "let total = 0;",
      "for (const value of map.values()) total += value;",
      "for (const key of map.keys()) total += key.length;",
      "const set = new Set<number>();",
      "for (const item of set) total += item;",
      "export const result = total;",
      "",
    ].join("\n"),
  });
  assertNoBundledTypeScriptLibraries(session);
  assert.equal(formatDiagnostics(session.getDiagnostics("all")), "");
});

test("ECMAScript string iteration remains available in both source profiles", () => {
  for (const profile of ["csharp", "js"]) {
    const session = createSourceProfileSession({
      profile,
      sourceText: [
        "let result = \"\";",
        "for (const character of \"A😀\") result += character;",
        "export { result };",
        "",
      ].join("\n"),
    });
    assertNoBundledTypeScriptLibraries(session);
    assert.equal(
      formatDiagnostics(session.getDiagnostics("all")),
      "",
      `${profile} profile must retain standard ECMAScript string iteration`,
    );
  }
});

function createSourceProfileSession(options) {
  const files = new Map([
    ["/src/index.ts", options.sourceText],
  ]);
  for (const file of sourceProfileFiles(options.profile)) {
    files.set(file.path, file.text);
  }
  return createCompilerSessionFromFiles({
    currentDirectory: "/src",
    files,
    compilerOptions: {
      noLib: true,
      module: "esnext",
      moduleResolution: "bundler",
      strict: true,
    },
    extensionHostOptions: {
      extensions: [
        createSourceSemanticsExtension({
          modules: [
            ...tsonicCoreSourceSemanticsModules(),
            ...(options.profile === "js" ? jsSourceSemanticsModules() : []),
          ],
        }),
        createTsonicCoreSourceExtension(),
        ...(options.profile === "js" ? [createJsSourceSemanticsExtension()] : []),
      ],
    },
  });
}

function sourceProfileFiles(profile) {
  if (profile === "csharp") {
    const declarations = csharpSourceProfileContributions([]).declarations;
    return declarationFiles(csharpSourceProfileOwnerId, declarations);
  }
  const csharpDeclarations = csharpSourceProfileContributions([csharpJsSourceProfileOwnerId]).declarations;
  assert.deepEqual(csharpDeclarations, []);
  const jsDeclarations = csharpJsSurfaceSourceProfileContributions().declarations ?? [];
  return declarationFiles(csharpJsSourceProfileOwnerId, jsDeclarations);
}

function declarationFiles(ownerId, declarations) {
  return declarations.map((declaration) => ({
    path: `/src/.tsonic/source-profiles/${ownerId}/${declaration.fileName}`,
    text: declaration.text,
  }));
}

function assertNoBundledTypeScriptLibraries(session) {
  const checked = session.checkSource();
  const fileNames = checked.sourceFiles
    .map((sourceFile) => checked.ast.getFileName(sourceFile))
    .filter((fileName) => fileName !== "");
  assert.equal(fileNames.some((fileName) => /\/lib\.[^/]*\.d\.ts$/u.test(fileName)), false, `bundled TypeScript lib leaked into source profile program: ${fileNames.join("\n")}`);
}
