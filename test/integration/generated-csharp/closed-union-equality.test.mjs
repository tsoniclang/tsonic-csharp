import test from "node:test";
import assert from "node:assert/strict";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

const source = `
import type { int as int32, long as int64 } from "@tsonic/csharp/types.js";
class Token { value: int32 = 3; }
type TextOrToken = string | Token;
type Intermediate = TextOrToken;
type Choice = Intermediate | boolean;
type RangeResult = Token | number;
let effects: int32 = 0;
function observed(value: Choice): Choice { effects++; return value; }
function equal(left: Choice, right: Choice): boolean { return left === right; }
function unequal(left: Choice, right: Choice): boolean { return left !== right; }
function path(value: TextOrToken): boolean { return value === "/" && "/" === value; }
function accepted(value: Choice): boolean {
  const forward = value !== false;
  const reverse = false !== value;
  return forward && reverse;
}
function failed(value: RangeResult): boolean { return value === -1 || -1 === value; }
function wide(value: Token | int64, expected: int64): boolean { return value === expected && expected === value; }
function floating(left: RangeResult, right: RangeResult): boolean { return left === right; }
function arrays(left: string[] | boolean, right: string[] | boolean): boolean { return left === right; }
function evaluation(): boolean {
  let current: Choice = "a";
  const replace = (): Choice => { current = "b"; return "a"; };
  const compared = current === replace();
  return compared && equal(current, "b");
}
export function run(): boolean {
  const token = new Token();
  const other = new Token();
  const exact: int64 = 9007199254740993n;
  const values = ["a"];
  const same = observed(token) === observed(token);
  return same && effects === 2 && equal(token, token) && unequal(token, other) &&
    equal("a", "a") && unequal("a", "b") && equal(false, false) && unequal(false, true) &&
    unequal(token, false) && unequal("a", token) && path("/") && !path(token) &&
    accepted(token) && accepted("a") && !accepted(false) && failed(-1) && !failed(token) &&
    wide(exact, exact) && !wide(token, exact) && !wide(exact, 9007199254740992n) &&
    !floating(Number.NaN, Number.NaN) && floating(0, -0) &&
    arrays(values, values) && !arrays(values, ["a"]) && !arrays(values, true) && evaluation();
}
`;

async function execute(program, sources = {}) {
  const compiled = await compileReflectedSource(program, ["run"], (input, options, target) => target.handoff(input, options),
    [], { library: "es5", sources });
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const module = compiled.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.ok(module);
  assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "True");
  return module.text;
}

test("closed union equality borrows exact payloads and preserves identity", { timeout: 300_000 }, async () => {
  const generated = await execute(source);
  const path = generated.split(/(?=^    (?:internal|public) static )/mu)
    .find(method => method.includes("(global::TextOrToken value)") && method.includes('"/"'));
  assert.ok(path !== undefined);
  assert.match(path, /switch/u);
  assert.doesNotMatch(path, /EqualityComparer|\.Equals\(|Func<|new |\.Match\(/u);
  assert.match(generated, /new global::System\.Func<global::Choice>\(\(\) => global::Module\.body_\d+\(ref local\d+\)\)/u);
});

test("closed union comparison preserves imported alias and callable identities", { timeout: 300_000 }, async () => {
  await execute('import { run as imported } from "./values.js"; export function run(): boolean { return imported(); }', { "values.ts": source });
});

test("a callback writes the shared variable even when the placed call does not read it", { timeout: 300_000 }, async () => {
  await execute(`
export function run(): boolean {
  let current: boolean = true;
  const replace = (): boolean => { current = false; return true; };
  const another = replace;
  const compared = another();
  return compared && !current;
}
`);
});

test("successive calls see the same captured variable", { timeout: 300_000 }, async () => {
  await execute(`
export function run(): boolean {
  let current: boolean = true;
  const update = (): boolean => { current = !current; return current; };
  if (update()) return false;
  if (current) return false;
  return update();
}
`);
});
