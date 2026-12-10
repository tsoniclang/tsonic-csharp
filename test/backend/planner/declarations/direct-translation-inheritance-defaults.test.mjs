import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../../helpers/native-source-package.mjs";

test("selected source defaults close every emitted C# generic type use", async () => {
  const source = `
    export class DefaultBase<T = string> {}
    export class DefaultStringBox extends DefaultBase {}
    export function consume(value: DefaultBase<string>): void {}
    export function echo(value: DefaultBase): DefaultBase { return value; }
    export function run(): void { consume(new DefaultStringBox()); }
  `;
  for (const exposeClass of [false, true]) {
    const entries = ["consume", "echo", "run"];
    if (exposeClass) entries.push("DefaultStringBox");
    const result = await compileReflectedSource(source, entries, (program, options, session) => session.handoff(program, options));
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
    const output = runNative(artifact, `
DefaultStringBox item = new DefaultStringBox();
DefaultBase<string> answer = Module.echo(value: item);
Module.consume(value: answer);
Module.run();
System.Console.Write($"{typeof(DefaultStringBox).IsPublic}:{typeof(DefaultBase<>).IsPublic}:{object.ReferenceEquals(answer, item)}");`);
    assert.equal(output, exposeClass ? "True:True:True" : "False:True:True");
  }
});

test("a class-only external entry retains its open declaration without inventing a source invocation", async () => {
  const source = `export class Box<T> {
    constructor(public value:T){}
    original():T{return this.value;}
  }
  export class Peer { uncalled():boolean { return false; } }`;
  const result = await compileReflectedSource(source, ["Box"], (program, options, session) => {
    assert.deepEqual(program.index.initialization.external.map(row => row.name), ["Box"]);
    const chapter = program.modules.find(row => row.module === program.index.initialization.entry);
    const declarations = chapter.bodies.filter(row => row.kind === "declaration");
    assert.equal(declarations.length, 2);
    for (const row of declarations)
      assert.ok(!program.index.initialization.entries.some(entry => entry.instance.body === row.instance.body));
    return session.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.doesNotMatch(artifact.text, /\bPeer\b/u);
  assert.equal(runNative(artifact, 'System.Console.Write($"{typeof(Box<>).IsPublic}:{new Box<long>(9007199254740993L).original()}");'),
    "True:9007199254740993");
});
