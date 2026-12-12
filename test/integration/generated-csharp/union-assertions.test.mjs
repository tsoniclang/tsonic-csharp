import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

const unchecked = `
type Values = string | string[];
type Pair = string | number;
type Wide = Pair | boolean;
function array(value: Values): string[] { return value as string[]; }
function text(value: Values): string { return value as string; }
function subset(value: Wide): Pair { return value as Pair; }
function choose(value: Pair): string { return typeof value === "string" ? value : "number"; }
function invoke(value: string | (() => string)): string { return (value as () => string)(); }
class Counter { calls = 0; }
function counted(counter: Counter): Wide { counter.calls++; return "once"; }
export function run(): boolean {
  const counter = new Counter();
  const selected = choose(counted(counter) as Pair);
  const elements = array(["first", "second"]);
  return elements[0] === "first" && elements[1] === "second" && text("text") === "text" &&
    choose(subset(7)) === "number" && selected === "once" && counter.calls === 1 &&
    invoke(() => "called") === "called";
}
`;

const guarded = `
type Values = string | string[];
type Pair = string | number;
type Wide = Pair | boolean;
function array(value: Values): string[] { if (typeof value === "string") return [value]; return value as string[]; }
function text(value: Values): string { if (typeof value !== "string") return ""; return value as string; }
function subset(value: Wide): Pair { if (typeof value === "boolean") return "bool"; return value as Pair; }
function choose(value: Pair): string { return typeof value === "string" ? value : "number"; }
function invoke(value: string | (() => string)): string { if (typeof value === "string") return value; return (value as () => string)(); }
class Counter { calls = 0; }
function counted(counter: Counter): Wide { counter.calls++; return "once"; }
export function run(): boolean {
  const counter = new Counter();
  const selected = choose(subset(counted(counter) as Pair));
  const elements = array(["first", "second"]);
  return elements[0] === "first" && elements[1] === "second" && text("text") === "text" &&
    choose(subset(7)) === "number" && selected === "once" && counter.calls === 1 &&
    invoke(() => "called") === "called";
}
`;

const erased = `
type Values = string | string[];
class Counter { calls = 0; }
function next(counter: Counter, value: Values): Values { counter.calls++; return value; }
function pass(value: Values): Values { return value as string; }
function angle(value: Values): Values { return <string>value; }
function category(value: Values): string { return typeof (value as string); }
function text(value: Values): string { if (typeof value === "string") return value as string; return ""; }
function widen(value: string): Values { return value as Values; }
function checked(value: string): string { return value satisfies Values; }
export function run(): boolean {
  const counter = new Counter();
  const items: string[] = ["one", "two"];
  next(counter, items) as string;
  return counter.calls === 1 && category(pass(items)) === "object" && category(angle(items)) === "object"
    && text(pass(items)) === "" && text(widen("two")) === "two" && checked("ok") === "ok";
}
`;

for (const library of ["native", "es5"]) {
  for (const [description, source] of [
    ["real guards select string, array, subset and callable alternatives", guarded],
    ["erased assertions retain the other alternative and evaluate their operand once", erased],
  ]) {
    test(`${description} on ${library}`, { timeout: 300_000 }, async () => {
      const result = await compileReflectedSource(source, ["run"], (program, options, target) => target.handoff(program, options),
        [], { library });
      assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
      const module = result.value.artifacts.find(artifact => artifact.path === "Module.cs");
      assert.ok(module);
      assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "True");
    });
  }

  test(`assertions cannot supply narrower required returns, invocations or arguments on ${library}`, async () => {
    const result = await compileReflectedSource(unchecked, ["run"], () => assert.fail("unproved narrowing reached C#"),
      [], { library });
    assert.equal(result.kind, "refused");
    assert.deepEqual(result.diagnostics.map(({ code, site }) => {
      assert.equal(site.kind, "source");
      return [code.name, unchecked.slice(site.origin.start, site.origin.start + site.origin.length)];
    }), [
      ["TSONIC_INCOMPATIBLE_NATIVE_FLOW", "value as string[]"],
      ["TSONIC_INCOMPATIBLE_NATIVE_FLOW", "value as string"],
      ["TSONIC_INCOMPATIBLE_NATIVE_FLOW", "value as Pair"],
      ["TSONIC_NO_APPLICABLE_NATIVE_CANDIDATE", "(value as () => string)()"],
      ["TSONIC_NO_APPLICABLE_NATIVE_CANDIDATE", "choose(counted(counter) as Pair)"],
    ]);
  });
}
