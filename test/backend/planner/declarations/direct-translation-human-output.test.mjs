import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../../helpers/native-source-package.mjs";

async function compile(source, entries) {
  const result = await compileReflectedSource(source, entries, (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  return artifact;
}

test("authored multiline strings emit as exact readable C# raw literals", async () => {
  const artifact = await compile([
    "export function template(): string {",
    '  return `first """ line',
    "  \\${value} 😀",
    "`;",
    "}",
  ].join("\n"), ["template"]);
  assert.match(artifact.text, /""""\n([ \t]+)first """ line\n\1  \$\{value\} 😀\n\n\1""""/u);
  assert.equal(runNative(artifact, 'System.Console.Write("<" + Module.template() + ">");'), '<first """ line\n  ${value} 😀\n>');
});

test("C# delegate references bind globally without an unused System using", async () => {
  const identity = await compile("export function identity(value: number): number { return value; }", ["identity"]);
  assert.doesNotMatch(identity.text, /^using System;/mu);

  const invocation = "export function invoke(callback: (value: number) => number): number { return callback(1); }";
  for (const collision of [false, true]) {
    const artifact = await compile((collision ? "export class Func<TArgument, TResult> {}\n" : "") + invocation,
      collision ? ["Func", "invoke"] : ["invoke"]);
    assert.doesNotMatch(artifact.text, /^using System;/mu);
    assert.match(artifact.text, /invoke\(global::System\.Func<double, double> callback\)/u);
    if (collision) assert.match(artifact.text, /class Func<TArgument, TResult>/u);
    assert.equal(runNative(artifact, 'System.Console.Write(Module.invoke(value => value + 2.5) == 3.5);'), "True");
  }
});

test("authored interface literals use readable native backing names without unifying distinct owners", async () => {
  const artifact = await compile(`
    export interface TodoInput { id: number; title: string; }
    export interface TodoDraft { id: number; title: string; }
    export function create(): TodoInput { return { id: 1, title: "write tests" }; }
    export function draft(): TodoDraft { return { id: 2, title: "review tests" }; }
  `, ["create", "draft"]);
  assert.match(artifact.text, /class TodoInputStorage\s*:\s*(?:global::)?TodoInput/u);
  assert.match(artifact.text, /class TodoDraftStorage\s*:\s*(?:global::)?TodoDraft/u);
  assert.equal(runNative(artifact, `
TodoInput input = Module.create();
TodoInput next = Module.create();
TodoDraft draft = Module.draft();
input.title = "changed";
System.Console.Write($"{input.id == 1 && draft.id == 2}:{next.title}:{draft.title}:{object.ReferenceEquals(input, next)}:{input.GetType() == draft.GetType()}");`),
  "True:write tests:review tests:False:False");
});
