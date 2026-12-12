import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

async function compile(source, roots) {
  const result = await compileReflectedSource(source, roots, (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const module = result.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.ok(module);
  return module;
}

test("a named choice keeps its exact unsigned case through another alias and across the public ABI", async () => {
  const module = await compile(`
    import type { ulong } from "@tsonic/csharp/types.js";
    type Native = string | ulong;
    type Output = Native;
    export function run(input: ulong): Output { return input; }
  `, ["run"]);
  assert.match(module.text, /public union \w+\(string, ulong\);/u);
  assert.doesNotMatch(module.text, /\b(?:BigInteger|double)\b/u);
  assert.equal(runNative(module, `
    System.Console.Write(Module.run(ulong.MaxValue).Value is ulong exact && exact == ulong.MaxValue);
  `, { nullable: true }), "True");
});

test("typeof uses the checked numeric base of each actual arm, not its storage width", async () => {
  const module = await compile(`
    import type { int, long } from "@tsonic/csharp/types.js";
    type Input = int | long | string | undefined;
    export function run(value: Input): string { return typeof value; }
  `, ["run"]);
  assert.match(module.text, /public union Input\(string, int, long\);/u);
  assert.equal(runNative(module, `
    System.Console.WriteLine(Module.run(int.MaxValue));
    System.Console.WriteLine(Module.run(long.MinValue));
    System.Console.WriteLine(Module.run("text"));
    System.Console.Write(Module.run(default));
  `, { nullable: true }), "number\nbigint\nstring\nobject");
});

test("a selected overload forwards a single argument and projects only the observed normal result", async () => {
  const module = await compile(`
    function choose(value: number): number;
    function choose(value: string): string;
    function choose(value: number | string): number | string { return value; }
    export function run(): number { choose("ignored"); return choose(3); }
  `, ["run"]);
  assert.match(module.text, /internal union \w+\(string, double\);/u);
  assert.equal(module.text.match(/\.Value!/gu)?.length, 1);
  assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "3");
});

for (const distinct of [true, false]) {
  test(`a discriminated read preserves its real tag and only reads the selected value (${distinct ? "distinct" : "shared"} contracts)`, async () => {
    const module = await compile(`
      type Result = { kind: "ok"; value: string; ${distinct ? "id: number" : ""} }
        | { kind: "error"; value: string; ${distinct ? "reason: string" : ""} };
      export function read(result: Result): string { return result.kind === "ok" ? result.value : "failed"; }
    `, ["read"]);
    const names = [...module.text.matchAll(/public interface (\w+)<[^>]+>\s*\{([^}]+)\}/gu)];
    assert.equal(names.length, distinct ? 2 : 1);
    const left = distinct ? names.find(row => row[2].includes(" id ")) : names[0];
    const right = distinct ? names.find(row => row !== left) : names[0];
    assert.equal(module.text.includes("public union Result("), distinct);
    const good = left[1] + (distinct ? "<double, string, string>" : "<string, string>");
    const bad = right[1] + (distinct ? "<string, string, string>" : "<string, string>");
    assert.equal(runNative(module, `
      ${good} success = new Success();
      ${bad} failure = new Failure();
      System.Console.Write($"{Module.read(success)}:{Module.read(failure)}:{Success.Reads}:{Failure.Reads}");
      sealed class Success : ${good} {
        public static int Reads;
        public double id { get; set; }
        public string kind { get { Reads++; return "ok"; } set {} }
        public string value { get { Reads++; return "data"; } set {} }
      }
      sealed class Failure : ${bad} {
        public static int Reads;
        public string reason { get; set; } = "error";
        public string kind { get { Reads++; return "error"; } set {} }
        public string value { get => throw new System.Exception(); set {} }
      }
    `, { nullable: true }), "data:failed:2:1");
  });
}
