import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../helpers/native-source-package.mjs";

async function compile(source, entries) {
  const result = await compileReflectedSource(source, entries, (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  return artifact;
}

test("a reflected named primitive call uses the selected native parameter and result", async () => {
  const artifact = await compile(`
    import type { Int128 } from "@tsonic/csharp/types.js";
    import { Int128 as NativeInt128 } from "@tsonic/dotnet/System.js";
    export function absolute(value: Int128): Int128 { return NativeInt128.Abs(value); }
  `, ["absolute"]);
  assert.match(artifact.text, /global::System\.Int128\.Abs\(/u);
  assert.equal(runNative(artifact, `
    System.Int128 result = Module.absolute((System.Int128)(-8));
    System.Console.Write(result == (System.Int128)8);
    try { Module.absolute(System.Int128.MinValue); }
    catch (System.OverflowException) { System.Console.Write(":overflow"); }
  `), "True:overflow");
});

test("lexical private fields retain their declaring cells across native inheritance and peer access", async () => {
  const artifact = await compile(`
    class Base {
      #value = "base";
      __tsonicPrivate = "public";
      readBase(): string { return this.#value; }
      writePeer(peer: Base, value: string): void { peer.#value = value; }
    }
    class Derived extends Base {
      #value = "derived";
      readDerived(): string { return this.#value; }
    }
    export function run(): string {
      const first = new Derived();
      const second = new Derived();
      first.writePeer(second, "peer");
      return first.readBase() + ":" + second.readBase() + ":" + second.readDerived() + ":" + second.__tsonicPrivate;
    }
  `, ["run"]);
  assert.match(artifact.text, /public string __tsonicPrivate\b/u);
  const privateFields = [...artifact.text.matchAll(/private string (__tsonicPrivate_\d+)\s*[=;]/gu)].map(match => match[1]);
  assert.equal(new Set(privateFields).size, 2);
  assert.equal(runNative(artifact, "System.Console.Write(Module.run());", { nullable: true }), "base:peer:derived:public");
});

test("an indirect callback returns its actual optional reference through the open native call", async () => {
  const result = await compileReflectedSource(`
    export interface User { readonly name: string; }
    export function retain(read: () => User | undefined): User | undefined { return read(); }
    export function guarded(read: () => User | undefined): string {
      try { return read()?.name ?? "absent"; }
      catch { return "caught"; }
    }
  `, ["retain", "guarded"], (program, options, target) => {
    for (const name of ["retain", "guarded"]) {
      const [owner] = program.index.initialization.external.find(row => row.name === name).definitions;
      const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === owner);
      const calls = body.mir.blocks.map(({ terminator }) => terminator)
        .filter(row => row.kind === "call" && row.callee.kind === "indirect");
      assert.equal(calls.length, 1, name);
      const [call] = calls;
      const type = body.mir.places[call.destination].storage;
      assert.equal(type, call.callee.resolution.decision.result);
      assert.equal(program.index.types.terms[type].kind, "optional");
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
    var item = new NativeUser();
    int calls = 0;
    User? Present() { calls++; return item; }
    User? Absent() { calls++; return null; }
    User? Throws() { calls++; throw new System.InvalidOperationException(); }
    var same = object.ReferenceEquals(Module.retain(Present), item);
    var absent = Module.retain(Absent) is null;
    var present = Module.guarded(Present);
    var skipped = Module.guarded(Absent);
    var callFailure = Module.guarded(Throws);
    item.Fail = true;
    var getterFailure = Module.guarded(Present);
    System.Console.Write($"{same}:{absent}:{present}:{skipped}:{callFailure}:{getterFailure}:{calls}:{item.Reads}");
    sealed class NativeUser : User {
      public bool Fail;
      public int Reads;
      public string name {get {Reads++; if (Fail) throw new System.InvalidOperationException(); return "present";}}
    }
  `, { nullable: true }), "True:True:present:absent:caught:caught:6:2");
});

test("a source-owned generic call consumes its applied native callable signature", async () => {
  const artifact = await compile(`
    import type { int } from "@tsonic/csharp/types.js";
    export function identity<T>(value: T): T { return value; }
    export function run(seed: int): int { return identity<int>(seed); }
  `, ["run"]);
  assert.equal(runNative(artifact, `
    System.Func<int,int> apply = Module.run;
    System.Console.Write($"{apply(int.MinValue)}:{apply(int.MaxValue)}");
  `), "-2147483648:2147483647");
});

test("a conditional numeric literal takes the actual native carrier from either value arm", async () => {
  const source = `
    import type { int } from "@tsonic/csharp/types.js";
    function peer(value: int): int { return value; }
    export function left(flag: boolean, value: int): int { return 1 + (flag ? (0) : peer(value)); }
    export function right(flag: boolean, value: int): int { return 1 + (flag ? peer(value) : 0); }
  `;
  const artifact = await compile(source, ["left", "right"]);
  assert.equal(runNative(artifact, `
    System.Console.Write($"{Module.left(true, 8)}:{Module.left(false, 8)}:{Module.right(true, 8)}:{Module.right(false, 8)}");
  `), "1:9:9:1");

  const denied = await compileReflectedSource(source.replace("flag ? (0)", "flag ? (2147483648)"), ["left"],
    () => assert.fail("an out-of-range conditional literal reached C#"));
  assert.equal(denied.kind, "refused");
  assert.deepEqual(denied.diagnostics.map(row => row.code.rendered), ["TSONIC_NATIVE_STORAGE_LITERAL_INEXACT"]);
});

test("ordinary optional and rest formals use one unambiguous public native signature", async () => {
  const artifact = await compile(`
    import type { int } from "@tsonic/csharp/types.js";
    export function sum(first: int, second?: int, ...rest: int[]): int {
      return first + (second ?? 0) + (rest.Length === 0 ? 0 : rest[0]);
    }
    export function sourceCall(): int { return sum(3) + sum(3, 4, 5, 6); }
  `, ["sum", "sourceCall"]);
  assert.equal((artifact.text.match(/public static int sum\(/gu) ?? []).length, 1);
  assert.match(artifact.text, /sum\(int first, int\? second = null, params int\[\] rest\)/u);
  assert.equal(runNative(artifact, `
    System.Console.Write($"{Module.sum(10)}:{Module.sum(10, null, 3, 4)}:{Module.sum(10, 20, 30, 40)}:{Module.sourceCall()}");
  `, { nullable: true }), "10:13:60:15");
});

test("written type arguments select a native callback for a literal actual without value inference", async () => {
  const source = `
    import type { int } from "@tsonic/csharp/types.js";
    function transform<T, U>(value: T, fn: (input: T) => U): U { return fn(value); }
    export function main(): string { return transform<int, string>(7, (value) => \`N=\${value}\`); }
  `;
  const result = await compileReflectedSource(source, ["main"], (program, options, target) => {
    for (const module of program.modules) for (const body of module.bodies) {
      if (body.kind === "template") continue;
      for (const block of body.mir.blocks) {
        const call = block.terminator;
        if (call.kind !== "call" || call.callee.kind !== "direct") continue;
        const mapping = call.callee.resolution.decision.parameters[0];
        if (mapping?.kind !== "converted-argument" || mapping.conversion.kind !== "literal-fit") continue;
        const argument = call.arguments[0];
        assert.equal(argument?.kind, "value");
        assert.equal(argument.operand.kind, "constant");
        const row = body.mir.constants[argument.operand.constant];
        assert.equal(row.type, mapping.conversion.to);
        assert.deepEqual(program.index.types.terms[row.type], { kind: "primitive", primitive: "int32" });
        assert.deepEqual(row.value, { kind: "literal", value: { kind: "number", token: "7",
          value: { numerator: 7n, denominator: 1n, negativeZero: false } } });
        return target.handoff(program, options);
      }
    }
    assert.fail("the actual native literal did not reach its completed call");
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.match(artifact.text, /global::System\.Func<int, string>/u);
  assert.equal(runNative(artifact, "System.Console.Write(Module.main());"), "N=7");

  const original = source.replace("`N=${value}`", '"N=" + value');
  const denied = await compileReflectedSource(original, ["main"], () => assert.fail("implicit numeric formatting reached C#"));
  assert.equal(denied.kind, "refused");
  assert.deepEqual(denied.diagnostics.map(row => row.code.rendered), ["TSONIC_NATIVE_STRING_OPERANDS"]);

  const tooWide = source.replace("(7,", "(2147483648,");
  const outside = await compileReflectedSource(tooWide, ["main"], () => assert.fail("an out-of-range literal reached C#"));
  assert.equal(outside.kind, "refused");
  assert.deepEqual(outside.diagnostics.map(row => row.code.rendered), ["TSONIC_NO_APPLICABLE_NATIVE_CANDIDATE"]);
});

test("an interface call uses the selected native slot and the actual supplied receiver", async () => {
  const artifact = await compile(`
    import type { int } from "@tsonic/csharp/types.js";
    export interface Reader { read(value: int): string; }
    export function call(reader: Reader, value: int): string { return reader.read(value); }
  `, ["call"]);
  assert.equal(runNative(artifact, `
    System.Func<Reader,int,string> apply = Module.call;
    var baseline = new Baseline(); var other = new Other();
    System.Console.Write($"{apply(baseline,17)}:{apply(other,17)}:{baseline.Received}");
    sealed class Baseline : Reader {
      public int Received;
      public string read(int value) { Received = value; return "first"; }
    }
    sealed class Other : Reader { public string read(int value) => "other"; }
  `), "first:other:17");
});

test("a void expression evaluates its actual call before returning native absence", async () => {
  const source = `
    import type { ulong } from "@tsonic/csharp/types.js";
    export function complete(observe: () => boolean): ulong | undefined { return void observe(); }
  `;
  const artifact = await compile(source, ["complete"]);
  assert.equal(runNative(artifact, `
    int calls = 0;
    System.Func<System.Func<bool>, ulong?> complete = Module.complete;
    var failure = new System.InvalidOperationException();
    var absent = complete(() => { calls++; return false; });
    bool original = false;
    try { complete(() => { calls++; throw failure; }); }
    catch (System.InvalidOperationException actual) { original = object.ReferenceEquals(actual, failure); }
    System.Console.Write($"{absent is null}:{original}:{calls}");
  `, { nullable: true }), "True:True:2");

  const required = source.replace("ulong | undefined", "ulong");
  const refused = await compileReflectedSource(required, ["complete"], () => assert.fail("an absent required value reached C#"));
  assert.equal(refused.kind, "refused");
  assert.deepEqual(refused.diagnostics.map(row => [row.code.rendered, row.site.origin.start]),
    [["TS2322", required.indexOf("return void")]]);
});
