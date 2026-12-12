import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

test("native union reads require the current edge and the unchanged subject", async () => {
  const source = `
    function lookup(value: string | string[] | undefined): string {
      if (value === undefined) return "";
      return typeof value === "string" ? value : value[0]!;
    }
    function reversed(value: string | (() => string) | undefined): string {
      return "string" !== typeof value ? "other" : value;
    }
    function replaced(value: string | string[]): string {
      if (typeof value === "string") {
        value = ["next"];
        return typeof value;
      }
      return "unchanged";
    }
    export function run(): boolean {
      return lookup("left") === "left" && lookup(undefined) === "" && lookup(["right"]) === "right"
        && reversed("text") === "text" && reversed(undefined) === "other" && reversed(() => "no") === "other"
        && replaced("before") === "object" && replaced(["after"]) === "unchanged";
    }
  `;
  const result = await compileReflectedSource(source, ["run"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const module = result.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.ok(module);
  assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "True");
});

test("category observations preserve the inferred or annotated storage on field updates", async () => {
  const source = `
    class Counter {
      calls = 0;
      amount: number = 1.5;
      next() { return this.calls++; }
    }
    export function run(): boolean {
      const counter = new Counter();
      counter.calls = 2;
      const old = counter["calls"]++;
      const before = counter.amount++;
      const after = --counter.amount;
      return old === 2 && counter.next() === 3 && counter.calls === 4 && before === 1.5 && after === 1.5 && counter.amount === 1.5;
    }
  `;
  const result = await compileReflectedSource(source, ["run"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const module = result.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.ok(module);
  assert.match(module.text, /\blong calls\b/u);
  assert.match(module.text, /\bdouble amount\b/u);
  assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "True");
});
