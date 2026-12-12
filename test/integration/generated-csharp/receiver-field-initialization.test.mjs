import assert from "node:assert/strict";
import test from "node:test";
import { receiverFieldInitializationSource } from "../../fixtures/receiver-field-initialization.mjs";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

for (const library of ["native", "es5"]) {
  test(`derived initializers cannot read base storage before its initializer runs (${library})`, async () => {
    const result = await compileReflectedSource(receiverFieldInitializationSource, ["run"],
      () => assert.fail("A read before base initialization must not reach the emitter."), [], { library });
    assert.equal(result.kind, "refused");
    const reads = [...receiverFieldInitializationSource.matchAll(/this\.base/gu)];
    assert.equal(reads.length, 2);
    assert.deepEqual(result.diagnostics.map(row => [row.code.rendered, row.site.kind, row.site.origin.start, row.site.origin.length]),
      reads.map(match => ["TSONIC_READ_BEFORE_INITIALIZATION", "source", match.index, match[0].length]));
  });

  test(`the same inherited field is readable after base initialization (${library})`, async () => {
    const result = await compileReflectedSource(`
class Base {base:boolean=true;}
class Child extends Base {read():boolean{return this.base;}}
export function run():boolean {return new Child().read();}`, ["run"],
    (program, options, target) => target.handoff(program, options), [], { library });
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
    assert.equal(runNative(artifact, "System.Console.Write(Module.run());"), "True");
  });

  test(`a callable field initializer stores the delegate bound to that object (${library})`, async () => {
    const result = await compileReflectedSource(`
class Holder {value:boolean=false; read:()=>boolean=()=>this.value;}
export function held(value:boolean):()=>boolean {
  const holder=new Holder(); const saved=holder.read; holder.value=value; return saved;
}
function forward(value:boolean):()=>boolean {return held(value);}
export function twice(value:boolean):()=>boolean {return forward(value);}`,
    ["held", "twice"], (program, options, target) => target.handoff(program, options), [], { library });
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
    assert.equal(runNative(artifact, `
var first=Module.twice(false); var second=Module.held(true);
var before=first(); ((Holder)first.Target!).value=true;
System.Console.Write($"{before}:{first()}:{second()}:{object.ReferenceEquals(first.Target,second.Target)}");`),
    "False:True:True:False");
  });

  test(`invoking saved local delegates uses their own code and selected results (${library})`, async () => {
    const result = await compileReflectedSource(`
export function run(flag:boolean):boolean {
  const first=(value:boolean):boolean=>value;
  const second=(value:boolean):boolean=>!value;
  const truth=()=>true;
  return first(flag) && second(false) && truth();
}`, ["run"], (program, options, target) => target.handoff(program, options), [], { library });
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
    assert.equal(runNative(artifact, 'System.Console.Write($"{Module.run(false)}:{Module.run(true)}");'), "False:True");
  });

  test(`two factories return distinct callable bodies with the same native signature (${library})`, async () => {
    const result = await compileReflectedSource(`
function identity():(value:boolean)=>boolean {return (value:boolean):boolean=>value;}
function invert():(value:boolean)=>boolean {return (value:boolean):boolean=>!value;}
export function run(flag:boolean):boolean {
  const first=identity(); const second=invert(); return first(flag) && second(false);
}`, ["run"], (program, options, target) => target.handoff(program, options), [], { library });
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
    assert.equal(runNative(artifact, 'System.Console.Write($"{Module.run(false)}:{Module.run(true)}");'), "False:True");
  });
}
