import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

const closedRuntimeCategoriesSource = `
class First { value = "first"; }
class Second { value = 2; }
type Entry = First | Second | string;
type Action = (() => string) | ((value: number) => number) | string;
let calls = 0;
function entry(value: Entry | null | undefined): Entry | null | undefined { calls++; return value; }
function action(value: Action): Action { calls++; return value; }
function isObject(value: Entry | null | undefined): boolean { return typeof entry(value) === "object"; }
function isNotObject(value: Entry | null | undefined): boolean { return typeof entry(value) !== "object"; }
function isString(value: Entry | null | undefined): boolean { return typeof entry(value) === "string"; }
function isFunction(value: Action): boolean { return typeof action(value) === "function"; }
function isNotFunction(value: Action): boolean { return typeof action(value) !== "function"; }
function absentFunction(value: Action): boolean { return typeof action(value) === "boolean"; }
export function run(): boolean {
  calls = 0;
  if (!isObject(new First()) || !isObject(new Second()) || isObject("text")) return false;
  if (!isObject(undefined) || !isObject(null)) return false;
  if (isNotObject(new First()) || !isNotObject("text") || isNotObject(undefined)) return false;
  if (!isString("text") || isString(new Second()) || isString(undefined)) return false;
  if (!isFunction(() => "text") || !isFunction(value => value + 1) || isFunction("text")) return false;
  if (isNotFunction(() => "text") || !isNotFunction("text") || absentFunction(() => "text")) return false;
  return calls === 17;
}
`;

const compile = (source, library) => compileReflectedSource(source, ["run"],
  (program, options, target) => target.handoff(program, options), [], { library });

for (const library of ["native", "es5"]) {
  test(`closed runtime category comparisons retain repeated arms and one evaluation (${library})`, { timeout: 300_000 }, async () => {
    const compiled = await compile(closedRuntimeCategoriesSource, library);
    assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
    const module = compiled.value.artifacts.find(artifact => artifact.path === "Module.cs");
    assert.ok(module);
    assert.match(module.text, /public static bool run\(\)/u);
    assert.match(module.text, /internal union Entry\(/u);
    assert.match(module.text, /internal union Action\(/u);
    assert.equal(module.text.match(/\bunion /gu)?.length, 2);
    assert.doesNotMatch(module.text, /internal static object|Entry\?|Action\?/u);
    assert.match(module.text, / is string/u);
    assert.match(module.text, /global::System\.Delegate/u);
    assert.doesNotMatch(module.text, /System\.Reflection|GetType\(|\bdynamic\b|\(object\)|\.Invoke\(|public static object/u);
    assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "True");
  });
}

test("a public native union exposes its cases and shares one declaration with the optional form", async () => {
  const source = `
    class First { value = "first"; }
    class Second { value = "second"; }
    type Entry = First | Second | string;
    export function pass(input: Entry): Entry { return input; }
    export function run(input: Entry | undefined): string { return typeof input; }
    export function create(): Entry { return new First(); }
    export function empty(): Entry | undefined { return undefined; }
  `;
  const result = await compileReflectedSource(source, ["run", "create", "empty", "pass"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const module = result.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.ok(module);
  assert.match(module.text, /public union Entry\(/u);
  assert.equal(module.text.match(/\bunion /gu)?.length, 1);
  assert.match(module.text, /public class First/u);
  assert.match(module.text, /public class Second/u);
  assert.doesNotMatch(module.text, /Entry\?|public static object/u);
  const output = runNative(module, `
    Entry value = Module.create();
    System.Console.WriteLine(object.ReferenceEquals(value.Value, Module.pass(value).Value));
    System.Console.WriteLine(Module.run(Module.empty()));
    System.Console.WriteLine(Module.run("text"));
    System.Console.Write(Module.run(new Second()));
  `, { nullable: true });
  assert.equal(output, "True\nobject\nstring\nobject");
});

test("internal type patterns distinguish classes, strings, delegates and absence without reevaluating a call", async () => {
  const source = `
    class Entry { value = "sample"; }
    type Value = Entry | string | (() => string) | undefined;
    let calls = 0;
    function observe(value: Value): Value { calls++; return value; }
    function category(value: Value): string { return typeof observe(value); }
    export function run(): boolean {
      calls = 0;
      return category(new Entry()) === "object" && category("ok") === "string"
        && category(() => "ok") === "function" && category(undefined) === "object" && calls === 4;
    }
  `;
  const result = await compile(source, "native");
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const module = result.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.ok(module);
  assert.match(module.text, /internal union Value_1\(/u);
  assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "True");
});

test("contextual integer selection retains the exact width and runs only the chosen operand", async () => {
  const result = await compile(`
    import type { int } from "@tsonic/csharp/types.js";
    export function run(flag: boolean, other: () => string): int | string { return flag ? 1 : other(); }
  `, "native");
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const module = result.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.match(module.text, /public union Choice\(string, int\);/u);
  assert.equal(runNative(module, `
    int calls = 0;
    string Next() { calls++; return "text"; }
    bool ok = Module.run(true, Next).Value is int number && number == 1 && calls == 0
      && Module.run(false, Next).Value is string text && text == "text" && calls == 1;
    System.Console.Write(ok);
  `, { nullable: true }), "True");
});

test("nine distinct cases cross a public array and delegate boundary without changing identity", async () => {
  const names = Array.from({ length: 9 }, (_, position) => "Example" + position);
  const result = await compile(`
    ${names.map((name, position) => "class " + name + " { key" + position + " = 1; }").join("\n")}
    type Entry = ${names.join(" | ")};
    export function run(input: Entry[], transform: (value: Entry) => Entry): Entry[] { return input; }
  `, "native");
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const module = result.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.equal(module.text.match(/\bunion /gu)?.length, 1);
  assert.ok(module.text.includes("public union Entry(" + names.map(name => "global::" + name).join(", ") + ");"));
  assert.equal(runNative(module, `
    var first = new Example0();
    var last = new Example8();
    Entry[] data = [first, last];
    var output = Module.run(data, element => element);
    System.Console.Write(object.ReferenceEquals(data, output) && object.ReferenceEquals(first, output[0].Value)
      && object.ReferenceEquals(last, output[1].Value));
  `, { nullable: true }), "True");
});

test("indistinguishable callable cases cannot acquire a tag or an object fallback", async () => {
  const result = await compile(`
    type Choice = ((input: string) => string) | ((input: string) => "a");
    export function run(input: Choice): string { return typeof input; }
  `, "native");
  assert.equal(result.kind, "refused");
  assert.deepEqual(result.diagnostics.map(row => row.code.rendered), ["CSHARP_UNSUPPORTED_SELECTED_OPERATION"]);
});
