import assert from "node:assert/strict";
import test from "node:test";
import { compileCsharpSource } from "../../helpers/direct-csharp-session.mjs";
import { executeCsharpConstruction } from "../../helpers/native-construction.mjs";
import { recursiveSourceUnionFiles, recursiveCollectionUnionFiles, recursiveCollectionUnionIdentitySource,
  recursiveGenericCollectionUnionFiles, recursiveOptionalCollectionUnionFiles, recursiveOptionalCollectionUnionJsFiles } from "../../../../tsonic/test/fixtures/recursive-source-unions.mjs";

for (const surface of [undefined, "js"]) {
  test(`recursive collection unions retain one absence state on ${surface ?? "native"} profile`, { timeout: 300_000 }, () => {
    const files = surface === undefined ? recursiveOptionalCollectionUnionFiles : recursiveOptionalCollectionUnionJsFiles;
    executeCsharpConstruction(compileCsharpSource({ surface, sourceText: files["index.ts"],
      files: { "tree.ts": files["tree.ts"] },
    }), `recursive-optional-collection-unions-${surface ?? "native"}`);
  });
  test(`recursive collection union templates preserve exact instantiations on ${surface ?? "native"} profile`, { timeout: 300_000 }, () => {
    executeCsharpConstruction(compileCsharpSource({ surface, sourceText: recursiveGenericCollectionUnionFiles["index.ts"],
      files: { "tree.ts": recursiveGenericCollectionUnionFiles["tree.ts"] },
    }), `recursive-generic-collection-unions-${surface ?? "native"}`);
  });
  test(`recursive generic and mutually recursive unions execute on ${surface ?? "native"} profile`, { timeout: 300_000 }, () => {
    executeCsharpConstruction(compileCsharpSource({ surface, sourceText: recursiveSourceUnionFiles["index.ts"],
      files: Object.fromEntries(Object.entries(recursiveSourceUnionFiles).filter(([name]) => name !== "index.ts")),
    }), `recursive-source-unions-${surface ?? "native"}`);
  });
}

for (const surface of [undefined, "js"]) {
  test(`recursive collection unions preserve native payloads on ${surface ?? "native"} profile`, { timeout: 300_000 }, () => {
    const sourceText = recursiveCollectionUnionFiles["index.ts"];
    executeCsharpConstruction(compileCsharpSource({ surface,
      sourceText: surface === undefined ? sourceText : `${sourceText.replace("export function run()", "function values()")}
${recursiveCollectionUnionIdentitySource}
export function run(): boolean { return values() && aliases(); }`,
      files: { "tree.ts": recursiveCollectionUnionFiles["tree.ts"] },
    }), `recursive-collection-unions-${surface ?? "native"}`);
  });
}
