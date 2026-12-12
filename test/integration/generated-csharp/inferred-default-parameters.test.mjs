import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

const source = `
let evaluations: number = 0;
function next(): number { evaluations += 1; return evaluations + 2; }
class Counter {
  value: number;
  constructor(value = next()) { this.value = value; }
}
function options(enabled = false, label = "default"): string {
  return enabled ? label : "disabled";
}
export function run(): boolean {
  evaluations = 0;
  const first = new Counter();
  const second = new Counter(17);
  const third = new Counter();
  return first.value === 3 && second.value === 17 && third.value === 4 && evaluations === 2 &&
    options() === "disabled" &&
    options(true) === "default" && options(true, "chosen") === "chosen";
}
`;

for (const library of ["native", "es5"]) {
  test(`omitted inferred defaults retain native values and conditional effects in ${library}`, async () => {
    const compiled = await compileReflectedSource(source, ["run"], (program, options, target) =>
      target.handoff(program, options), [], { library });
    assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
    const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
    assert.ok(artifact);
    assert.equal(runNative(artifact, "System.Console.Write(Module.run());", { nullable: true }), "True");
  });

  test(`an omitted inferred value default does not make its native parameter nullable in ${library}`, async () => {
    const absent = "new Counter(undefined)";
    const supplied = source.replace("const third = new Counter();", `const third = ${absent};`);
    const compiled = await compileReflectedSource(supplied, ["run"], () =>
      assert.fail("An unrepresentable supplied absence reached C#."), [], { library });
    assert.equal(compiled.kind, "refused");
    assert.equal(Object.hasOwn(compiled, "value"), false);
    assert.deepEqual(compiled.diagnostics.map(row => [row.code.rendered, row.site.origin.start, row.site.origin.length]),
      [["TSONIC_NO_APPLICABLE_NATIVE_CANDIDATE", supplied.indexOf(absent), absent.length]]);
    assert.match(compiled.diagnostics[0].message, /absence.*required native value parameter/u);
  });
}
