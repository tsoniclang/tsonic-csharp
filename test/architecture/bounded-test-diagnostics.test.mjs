import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

test("direct compiler tests compare bounded target diagnostic projections", () => {
  const testRoot = new URL("../", import.meta.url);
  const files = readdirSync(testRoot, {
    encoding: "utf8",
    recursive: true,
  }).filter((path) => path.endsWith(".mjs"));
  for (const path of files) {
    assert.doesNotMatch(
      readFileSync(new URL(path, testRoot), "utf8"),
      /assert\.deepEqual\([ \t]*[A-Za-z_$][\w$]*\.result\.diagnostics(?:[ \t]*[,)]|\b(?!\.))/u,
      `${path} must project away compiler-owned source nodes before assertion formatting.`,
    );
  }
});
