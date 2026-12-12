import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { checkNativeSource, compileCsharpInput, compileCsharpSession, compileReflectedSource, csharpPackageInput, csharpPackageRoot, defaultOptions, fixtureFiles, hostRoot, repoRoot, runNative, selectedPaths, withSelectedCsharpTarget } from "../helpers/native-source-package.mjs";
import { createCsharpSourceVirtualModulesProvider } from "@tsonic/target-csharp/source";
import { createDotnetSourceDeclarationProvider } from "@tsonic/target-csharp/provider/dotnet";
import { createDotnetReflectionTypeDataProvider } from "../helpers/dotnet-reflection-provider.mjs";

const nativeSelection = options => ({ providerId: "csharp-provider", capabilityIds: [], surfaceIds: [],
  target: { id: "csharp", surfaces: [], options } });
const emitScalarTarget = (program, options, target) => target.handoff(program, options);

function reflectedOwner(moduleSpecifier, exportedNames, references = []) {
  const reflection = createDotnetReflectionTypeDataProvider({ references });
  const declarations = createDotnetSourceDeclarationProvider({ provider: reflection });
  const context = { resolutionMode: "import", importSlice: { kind: "named",
    requestedExports: exportedNames.map(exportedName => ({ exportedName })) } };
  const resolution = declarations.resolveModule(moduleSpecifier, context);
  assert.equal(resolution.kind, "virtual", resolution.message);
  const model = declarations.getDeclarationModel(resolution, { context, materialization: { kind: "complete" } });
  assert.ok(Array.isArray(model.exports), model.message);
  return reflection;
}

function writeReturnedArtifacts(directory, artifacts) {
  for (const artifact of artifacts) {
    assert.equal(isAbsolute(artifact.path), false);
    const path = resolve(directory, artifact.path);
    assert.equal(relative(directory, path).startsWith(".."), false);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, artifact.text);
  }
}

for (const library of ["native", "es5"]) test(`a private carrier does not demand a cold field initializer on ${library}`, async () => {
  const source = `
    class Leaf { marker: string = "present"; }
    class Holder { child?: Leaf; }
    export function read(): string | undefined { const holder = new Holder(); return holder.child?.marker; }
  `;
  const compile = (text, entries) => compileReflectedSource(text, entries, emitScalarTarget, [], { library });
  const cold = await compile(source, ["read"]);
  assert.equal(cold.kind, "ok", cold.diagnostics[0]?.message);
  const artifact = cold.value.artifacts.find(row => row.kind === "source");
  const project = cold.value.artifacts.find(row => row.kind === "project" && !row.path.includes("/"));
  assert.ok(artifact && project);
  assert.match(artifact.text, /internal class Leaf\b/u);
  assert.match(artifact.text, /\.marker\b/u);
  assert.doesNotMatch(artifact.text, /"present"|\bnew global::Leaf\(/u);

  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(resolve(parent, "cold-carrier-"));
  writeReturnedArtifacts(resolve(root, "generated"), cold.value.artifacts);
  const driver = resolve(root, "driver");
  mkdirSync(driver);
  writeFileSync(resolve(driver, "Driver.csproj"), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>
<TargetFramework>net11.0</TargetFramework><OutputType>Exe</OutputType></PropertyGroup>
<ItemGroup><ProjectReference Include="../generated/${project.path}" /></ItemGroup></Project>`);
  writeFileSync(resolve(driver, "Program.cs"), "System.Console.Write(Module.read() is null);");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: driver });
  assert.equal(execFileSync("dotnet", ["run", "--configuration", "Release", "--no-build"], { cwd: driver, encoding: "utf8" }).trim(), "True");

  const visible = await compile(source.replace("class Leaf", "export class Leaf"), ["Leaf"]);
  assert.equal(visible.kind, "ok", visible.diagnostics[0]?.message);
  const exported = visible.value.artifacts.find(row => row.kind === "source");
  assert.ok(exported);
  assert.match(exported.text, /public class Leaf\b/u);
  assert.match(exported.text, /"present"/u);
  assert.equal(runNative(exported, "System.Console.Write(new Leaf().marker);"), "present");

  const behindPublicSignature = await compile(`${source}\nexport function identity(value: Leaf): Leaf { return value; }`, ["identity"]);
  assert.equal(behindPublicSignature.kind, "ok", behindPublicSignature.diagnostics[0]?.message);
  const signatureArtifact = behindPublicSignature.value.artifacts.find(row => row.kind === "source");
  assert.ok(signatureArtifact);
  assert.match(signatureArtifact.text, /public class Leaf\b/u);
  assert.equal(runNative(signatureArtifact, "var leaf = new Leaf(); System.Console.Write($\"{object.ReferenceEquals(Module.identity(leaf), leaf)}:{leaf.marker}\");"),
    "True:present");
});

test("numeric assertions retain the selected native carrier without narrowing an evaluated value", async () => {
  const source = `import type { int as Small, long as Wide } from "@tsonic/csharp/types.js";
    export function literal():Wide { return (9_007_199_254_740_993) as Wide; }
    export function stored(value:Small):Small { return <Small>value; }
    export function unchanged(value:number):number { return value as Small; }
    export function calculated(value:Small):Small { const last:Small = ((value = <Small>7), 11) as Small; return last + value; }`;
  const result = await compileReflectedSource(source, ["literal", "stored", "unchanged", "calculated"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
System.Func<int,int> stored = Module.stored;
System.Console.Write($"{Module.literal()}:{stored(-19)}:{Module.unchanged(1.5) == 1.5}:{Module.calculated(0)}");`), "9007199254740993:-19:True:18");
  const invalid = 'import type { int as Small } from "@tsonic/csharp/types.js"; export function outside():Small {return 2147483648 as Small;}';
  const refused = await compileReflectedSource(invalid, ["outside"], () => assert.fail("An out-of-range literal reached target emission."));
  assert.equal(refused.kind, "refused");
  assert.deepEqual(refused.diagnostics.map(row => [row.code.rendered, row.site.origin.start]),
    [["TSONIC_INCOMPATIBLE_NATIVE_FLOW", invalid.indexOf("2147483648")]]);
  const incompatible = 'import type { int as Small } from "@tsonic/csharp/types.js"; export function required(value:number):Small { return value as Small; }';
  const mismatch = await compileReflectedSource(incompatible, ["required"], () => assert.fail("An unconverted double reached an Int32 result."));
  assert.equal(mismatch.kind, "refused");
  assert.deepEqual(mismatch.diagnostics.map(row => [row.code.rendered, row.site.origin.start]),
    [["TSONIC_INCOMPATIBLE_NATIVE_FLOW", incompatible.indexOf("value as Small")]]);
});

test("compound assignment materializes an exact literal in the actual binary64 field", async () => {
  const source = `class Counter {
    constructor(public value:number) {}
    advance():number { this.value += 0.5; return this.value; }
  }
  export function run(start:number):number { const counter = new Counter(start); return counter.advance(); }`;
  const compiled = await compileReflectedSource(source, ["run"], emitScalarTarget);
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const emitted = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(emitted, 'System.Console.Write(Module.run(2.75) == 3.25 && Module.run(-0.5) == 0.0);'), "True");
  const invalid = source.replace("+= 0.5", "+= 9_007_199_254_740_993");
  const cut = await compileReflectedSource(invalid, ["run"], () => assert.fail("Inexact literal reached target emission."));
  assert.equal(cut.kind, "refused");
  assert.deepEqual(cut.diagnostics.map(row => [row.code.rendered, row.site.origin.start]),
    [["TSONIC_NATIVE_STORAGE_LITERAL_INEXACT", invalid.indexOf("9_007")]]);
});

test("the C# package's qualified unsafe marker scopes its operand or block without a runtime call", async () => {
  const source = `import { unsafe as permit } from "@tsonic/csharp/lang.js";
function unsafe(): void {}
export function block(flag: boolean): boolean { permit(); unsafe(); return flag; }
export function operand(flag: boolean): boolean { return permit(!flag); }`;
  const names = ["block", "operand"];
  const result = await compileReflectedSource(source, names, (program, options, target) =>
    target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.block(true)}:{Module.operand(true)}");'), "True:False");
  const invalid = source.replace("permit(); unsafe();", "unsafe(); permit();");
  const refused = await compileReflectedSource(invalid, names, () => assert.fail("Invalid block permission reached C#."));
  assert.equal(refused.kind, "refused");
  const error = refused.diagnostics.find(row => row.code.rendered === "TSONIC_UNSAFE_SCOPE_POSITION_INVALID");
  assert.ok(error);
  assert.equal(error.site.origin.start, invalid.indexOf("permit();"));
});

test("an unsafe alias follows the selected provider through a re-export, not the local name", async () => {
  const source = `import { permit } from "./permissions.js";
export function operand(flag: boolean): boolean { return permit(!flag); }`;
  const alias = 'export { unsafe as permit } from "@tsonic/csharp/lang.js";';
  const ordinary = 'export function permit(flag: boolean): boolean { return !flag; }';
  for (const [declaration, expected] of [[alias, "False"], [ordinary, "True"]]) {
    const result = await compileReflectedSource(source, ["operand"], emitScalarTarget, [],
      { sources: { "permissions.ts": declaration } });
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
    assert.equal(runNative(artifact, "System.Console.Write(Module.operand(true));"), expected);
  }
  const invalid = source.replace("return permit(!flag);", "const answer = !flag; permit(); return answer;");
  const refused = await compileReflectedSource(invalid, ["operand"], () => assert.fail("Invalid block permission reached C#."), [],
    { sources: { "permissions.ts": alias } });
  assert.equal(refused.kind, "refused");
  assert.deepEqual(refused.diagnostics.map(row => [row.code.rendered, row.site.origin.start]),
    [["TSONIC_UNSAFE_SCOPE_POSITION_INVALID", invalid.indexOf("permit();")]]);
});

test("a reflected Math method emits and runs from the selected bodyless Host endpoint", async () => {
  const reflection = reflectedOwner("@tsonic/dotnet/System.js", ["Math"]);
  const source = `import { Math } from "@tsonic/dotnet/System.js";
export function pick(value: number): number { return Math.BitIncrement(value); }
export function natural(value: number): number { return Math.Log(value); }
export function logarithm(value: number, radix: number): number { return Math.Log(value, radix); }`;
  const names = ["pick", "natural", "logarithm"];
  let handoffs = 0;
  const result = await compileReflectedSource(source, names, (program, options, target, providerPackage) => {
    handoffs += 1;
    function selected(name, width) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies)
        .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const calls = body.mir.blocks.map(block => block.terminator).filter(end => end.kind === "call");
      assert.equal(calls.length, 1);
      const [{ callee }] = calls;
      assert.equal(callee.kind, "direct");
      const { api } = callee.resolution.decision;
      assert.equal(api.role, "api-signature");
      assert.equal(api.body, null);
      assert.equal(callee.resolution.activation, null);
      const signature = program.index.types.signatures[api.signature];
      assert.deepEqual(signature.parameters.map(row => program.index.types.terms[row.type].primitive), Array(width).fill("float64"));
      assert.equal(program.index.types.terms[signature.result].primitive, "float64");
      const published = program.index.signatures.find(row => row.kind === "api-signature" &&
        row.definition === api.declaration && row.signature === api.signature);
      return { api, identity: published.provider };
    }
    const { api, identity } = selected("pick", 1);
    const [owner] = program.index.modules.filter(module => module.package === providerPackage
      && module.items.some(item => item.definition === api.declaration));
    assert.ok(owner, "the completed call names a declaration from the actual reflection provider");
    const chapter = program.modules.find(module => module.module === owner.module);
    assert.equal(chapter.tree.kind, "checked-root");
    assert.deepEqual(chapter.bodies, []);
    const math = chapter.tree.root.statements.nodes.find(row => row.kind === "ClassDeclaration" && row.name.text === "Math");
    const member = math.members.nodes.find(row => row.tsonic?.definition === api.declaration);
    assert.equal(member.name.text, "BitIncrement");
    assert.equal(member.body, null);
    assert.deepEqual(member.tsonic.core.provider, { kind: "available", value: api.declaration });
    assert.equal(identity.module.providerId, reflection.identity.id);
    assert.equal(identity.module.moduleSpecifier, "@tsonic/dotnet/System.js");
    assert.match(identity.exportId, /::System\.Math$/u);
    assert.match(identity.memberId, /#static#BitIncrement$/u);
    assert.match(identity.signatureId, /::System\.Math\.BitIncrement\(.*::System\.Double\)$/u);
    const declined = withSelectedCsharpTarget(nativeSelection(options), selectedPaths, cold => cold.handoff(program, options));
    assert.equal(declined.kind, "refused");
    assert.match(declined.diagnostics[0].message, /scalar direct callee/u);
    assert.equal(reflection.qualifiedMemberSignatures("@tsonic/dotnet/System.Collections.js", identity.module.providerModuleId,
      identity.exportId, identity.memberId, identity.signatureId).length, 0);
    assert.equal(reflection.qualifiedMemberSignatures(identity.module.moduleSpecifier, identity.module.providerModuleId,
      identity.exportId, identity.signatureId, identity.memberId).length, 0);
    const unary = selected("natural", 1).identity;
    const binary = selected("logarithm", 2).identity;
    assert.equal(unary.memberId, binary.memberId);
    assert.notEqual(unary.signatureId, binary.signatureId);
    assert.equal(reflection.qualifiedMemberSignatures(identity.module.moduleSpecifier, identity.module.providerModuleId,
      identity.exportId, identity.memberId, unary.signatureId).length, 0);
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  assert.equal(handoffs, 1);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /global::System\.Math\.BitIncrement\(/u);
  const driver = `System.Console.Write(System.BitConverter.DoubleToInt64Bits(Module.pick(1.0)));
System.Console.Write($":{Module.natural(1.0)}:{Module.logarithm(64.0, 2.0)}");`;
  assert.equal(runNative(artifact, driver), "4607182418800017409:0:6");
});

test("a reflected scalar ref call mutates the original caller cell", async () => {
  const reflection = reflectedOwner("@tsonic/dotnet/System.Threading.js", ["Interlocked"]);
  const source = `import { Interlocked } from "@tsonic/dotnet/System.Threading.js";
export function replace(value: number, next: number): number {
  let current: number = value;
  Interlocked.Exchange(current, next);
  return current;
}
export function previous(value: number, next: number): number {
  let current: number = value;
  return Interlocked.Exchange(current, next);
}
export function afterBarrier(value: number): number {
  Interlocked.MemoryBarrier();
  return value;
}`;
  const names = ["replace", "previous", "afterBarrier"];
  const result = await compileReflectedSource(source, names, (program, options, target) => {
    for (const name of ["replace", "previous"]) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies)
        .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const call = body.mir.blocks.map(block => block.terminator).find(end => end.kind === "call" && end.callee.kind === "direct");
      const [location, replacement] = call.arguments;
      assert.equal(location.kind, "place");
      assert.equal(location.passing, "byref-readwrite");
      assert.equal(body.mir.places[location.place].base.kind, "local");
      assert.equal(replacement.kind, "value");
      const { api } = call.callee.resolution.decision;
      assert.equal(call.callee.resolution.activation, null);
      const signature = program.index.types.signatures[api.signature];
      assert.deepEqual(signature.parameters.map(row => [row.passing, program.index.types.terms[row.type].primitive]),
        [["byref-readwrite", "float64"], ["by-value", "float64"]]);
      const { provider } = program.index.signatures.find(row => row.kind === "api-signature" &&
        row.definition === api.declaration && row.signature === api.signature);
      const { module, exportId, memberId, signatureId } = provider;
      const group = reflection.qualifiedMemberSignatures(module.moduleSpecifier, module.providerModuleId, exportId, memberId, signatureId);
      assert.equal(group.some(row => row.targetMember.parameters[0].type.name === "float32"), true);
      assert.equal(group.filter(row => row.targetMember.parameters[0].type.name === "float64").length, 1);
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal((artifact.text.match(/global::System\.Threading\.Interlocked\.Exchange\(ref local\d+, next\)/gu) ?? []).length, 2);
  assert.match(artifact.text, /global::System\.Threading\.Interlocked\.MemoryBarrier\(\);/u);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.replace(1.25, 2.5)}:{Module.previous(1.25, 2.5)}:{Module.afterBarrier(4.0)}");'),
    "2.5:1.25:4");

  for (const invalid of [source.replace("let current:", "const current:"), source.replace("Exchange(current, next)", "Exchange(1.25, next)")]) {
    const denied = await compileReflectedSource(invalid, names, () => assert.fail("no hidden temporary or writable copy may replace the original argument"));
    assert.equal(denied.kind, "refused");
    assert.deepEqual(denied.diagnostics.map(row => row.code.rendered), ["TSONIC_NO_APPLICABLE_NATIVE_CANDIDATE"]);
    assert.match(denied.diagnostics[0].message, /requires .* (storage operand|storage type)/u);
    assert.equal(denied.diagnostics[0].site.kind, "source");
  }
});

test("a reflected native output initializes the original local only on normal return", async () => {
  const source = `import { Double } from "@tsonic/dotnet/System.js";
export function parse(text: string): number {
  let value: number;
  Double.TryParse(text, value);
  return value;
}`;
  const result = await compileReflectedSource(source, ["parse"], (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "parse");
    const body = program.modules.flatMap(module => module.bodies)
      .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const call = body.mir.blocks.find(block => block.terminator.kind === "call").terminator;
    const returned = body.mir.blocks.find(block => block.terminator.kind === "return").terminator;
    const output = call.arguments[1];
    assert.equal(output.kind, "place");
    assert.equal(output.passing, "byref-writeonly-must-init");
    assert.equal(body.mir.places[output.place].base.kind, "local");
    assert.deepEqual(returned.value, { kind: "place", place: output.place });
    const { api, completion } = call.callee.resolution.decision;
    const { provider } = program.index.signatures.find(row => row.kind === "api-signature"
      && row.definition === api.declaration && row.signature === completion.signature);
    assert.match(provider.signatureId, /::System\.Double\.TryParse\(.*::System\.String,out .*::System\.Double\)$/u);
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /\{\s*var ignoredCall\d+ = global::System\.Double\.TryParse\(local\d+, out (local\d+)\);\s*\}\s+return \1;/u);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.parse("42")}:{Module.parse("not a number")}");', { nullable: true }), "42:0");

  const invalid = source.replace("Double.TryParse(text, value);",
    "try { Double.TryParse(text, value); } catch { return value; }");
  const denied = await compileReflectedSource(invalid, ["parse"], () => assert.fail("The unwind did not initialize the output."));
  assert.equal(denied.kind, "refused");
  assert.deepEqual(denied.diagnostics.map(row => [row.code.rendered, row.site.origin.start]),
    [["TSONIC_READ_BEFORE_INITIALIZATION", invalid.indexOf("return value;") + "return ".length]]);
});

test("a reflected call retains transitive canonical declarations without a public import facade", async () => {
  const source = `import { GC } from "@tsonic/dotnet/System.js";
export function collect(value: number): number { GC.Collect(); return value; }`;
  const result = await compileReflectedSource(source, ["collect"], (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "collect");
    const execution = program.modules.flatMap(module => module.bodies)
      .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const call = execution.mir.blocks.map(block => block.terminator)
      .find(end => end.kind === "call" && end.callee.kind === "direct");
    const { api } = call.callee.resolution.decision;
    const published = program.index.signatures.find(row => row.kind === "api-signature"
      && row.definition === api.declaration && row.signature === api.signature);
    assert.equal(published.provider.module.moduleSpecifier, "@tsonic/dotnet/System.js");
    assert.match(published.provider.signatureId, /::System\.GC\.Collect\(\)$/u);
    assert.equal(api.body, null);
    assert.equal(call.destination, null);
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /global::System\.GC\.Collect\(\);/u);
  assert.doesNotMatch(artifact.text, /IReadOnlyDictionary|WeakReference/u);
  assert.equal(runNative(artifact, "System.Console.Write(Module.collect(42.0));"), "42");
});

test("an escaping native throw preserves the actual exception object", async () => {
  const source = `import type { Exception } from "@tsonic/dotnet/System.js";
export function fail(error: Exception): void { throw error; }
export function keep(error: Exception): Exception { return error; }`;
  const result = await compileReflectedSource(source, ["fail", "keep"], (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "fail");
    const body = program.modules.flatMap(module => module.bodies)
      .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const throwing = body.mir.blocks.find(block => block.terminator.kind === "throw").terminator;
    assert.equal(throwing.unwind.kind, "escape");
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /throw error;/u);
  assert.equal(runNative(artifact, `var original = new System.InvalidOperationException("selected");
System.Console.Write(object.ReferenceEquals(original, Module.keep(original)) + ":");
try { Module.fail(original); }
catch (System.Exception error) { System.Console.Write(object.ReferenceEquals(original, error) + ":" + error.Message); }`),
  "True:True:selected");
});

test("native throw carrier legality belongs to the C# compiler", async () => {
  for (const [source, emittedType, nativeArgument] of [
    ['export function fail(error:string):void { throw error; }', 'string', '"test"'],
    ['class Error { label: string = "test"; } export function fail(error:Error):void { throw error; }', 'Error', 'new Error()'],
  ]) {
    const result = await compileReflectedSource(source, ["fail"], emitScalarTarget);
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
    assert.match(artifact.text, /throw error;/u);
    assert.throws(() => runNative(artifact, `Module.fail(${nativeArgument});`), error => error.status !== 0
      && new RegExp(`error CS0029:.*'${emittedType}'.*'System\\.Exception'`, "u").test(error.stdout));
  }
});

test("native protected exits preserve the saved return, actual unwinding and nested cleanup order", async () => {
  const source = `import { Console } from "@tsonic/dotnet/System.js";
import type { Exception } from "@tsonic/dotnet/System.js";
export function keep(value:boolean):boolean {
  Console.Write("before:");
  try {
    try { return value; }
    finally { value = !value; Console.Write(value); }
  } finally { Console.Write(":outer:"); }
}
export function fail(error:Exception):void {
  try { throw error; }
  finally { Console.Write("escape:"); }
}
export function recover(error:Exception):boolean {
  try { throw error; }
  catch (caught) { Console.Write("caught:"); return true; }
  finally { Console.Write("finally:"); }
}
export function replace(error:Exception, replacement:Exception):void {
  try { throw error; }
  finally { throw replacement; }
}
export function complete(value:boolean):boolean {
  try { value = !value; }
  catch { return true; }
  return value;
}
export function advance(again:boolean):boolean {
  let cleaned = false;
  outer: for (; again; again = false) {
    try { continue outer; }
    finally { cleaned = true; }
  }
  return cleaned;
}`;
  const names = ["keep", "fail", "recover", "replace", "complete", "advance"];
  const result = await compileReflectedSource(source, names, (program, options, target) => {
    const entries = program.index.initialization.external;
    for (const name of names) {
      const entry = entries.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies)
        .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const { blocks, tryRegions } = body.mir;
      assert.equal(tryRegions.length, name === "keep" ? 2 : 1);
      for (const { entry, handler, cleanup } of tryRegions) {
        assert.deepEqual(blocks[entry].tryPart, { kind: "try", region: entry });
        if (cleanup !== null) assert.deepEqual(blocks[cleanup].tryPart, { kind: "finally", region: entry });
        if (handler !== null) assert.equal(blocks[handler].tryPart.kind, "catch");
      }
      if (name === "keep") {
        assert.equal(blocks.find(block => block.terminator.kind === "call").tryPart, null, "the prelude is outside the protected region");
      } else if (name === "fail") {
        assert.equal(tryRegions[0].entry, body.mir.entries[0].block, "an empty entrance reuses the physical block");
        const thrown = blocks.find(block => block.terminator.kind === "throw").terminator;
        assert.equal(thrown.unwind.route, "lexical");
        assert.equal(blocks[thrown.unwind.target].tryPart, null, "the synthetic unwind landing is not emitted as source");
      }
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal((artifact.text.match(/\bfinally\b(?=\s*\{)/gu) ?? []).length, 6);
  assert.equal(runNative(artifact, `var original = new System.InvalidOperationException("selected");
System.Console.Write(Module.keep(true) + ":");
try { Module.fail(original); }
catch (System.Exception error) { System.Console.Write(object.ReferenceEquals(original, error) + ":"); }
System.Console.Write(Module.recover(original) + ":");
var replacement = new System.InvalidOperationException("replacement");
try { Module.replace(original, replacement); }
catch (System.Exception error) { System.Console.Write(object.ReferenceEquals(replacement, error) + ":"); }
System.Console.Write(Module.complete(true) + ":" + Module.advance(true) + ":" + Module.advance(false));`, { nullable: true }),
  "before:False:outer:True:escape:True:caught:finally:True:True:False:True:False");
});

test("a native await runs its authored finally after resumption, including a fault", async () => {
  const source = `import { Console } from "@tsonic/dotnet/System.js";
export async function receive(task:Promise<boolean>):Promise<boolean> {
  try { return await task; }
  finally { Console.Write("cleanup:"); }
}`;
  const result = await compileReflectedSource(source, ["receive"], emitScalarTarget, [], { library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /try\s*\{[^}]*\bawait\b[^}]*\}\s*finally\b/u);
  assert.equal(runNative(artifact, `using System.Threading.Tasks;
var signal = new TaskCompletionSource<bool>();
var pending = Module.receive(signal.Task);
System.Console.Write(pending.IsCompleted + ":");
signal.SetResult(true);
System.Console.Write(await pending);
var original = new System.InvalidOperationException("selected");
try { await Module.receive(Task.FromException<bool>(original)); }
catch (System.Exception error) { System.Console.Write(object.ReferenceEquals(original, error)); }`, { nullable: true }),
  "False:cleanup:Truecleanup:True");
});

test("bare native rethrow is only for the original unmodified exception of the nearest catch", async () => {
  const source = `import type { Exception } from "@tsonic/dotnet/System.js";
function origin(error:Exception):void { throw error; }
export function rethrow(error:Exception):void {
  try { origin(error); }
  catch (caught) { throw caught; }
}
export function crossed(error:Exception, replacement:Exception):void {
  try { origin(error); }
  catch (caught) {
    try { origin(replacement); }
    catch { throw caught; }
  }
}
export function rebound(error:Exception, replacement:Exception):void {
  try { origin(error); }
  catch (caught) {
    try { origin(replacement); }
    catch (other) { caught = other; }
    throw caught;
  }
}`;
  const result = await compileReflectedSource(source, ["rethrow", "crossed", "rebound"], (program, options, target) => {
    for (const [name, original] of [["rethrow", true], ["crossed", true], ["rebound", false]]) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies)
        .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const region = body.mir.tryRegions[0];
      const part = body.mir.blocks[region.handler].tryPart;
      assert.equal(part.kind, "catch");
      assert.equal(part.original, original);
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal((artifact.text.match(/\bthrow;/gu) ?? []).length, 1);
  assert.match(artifact.text, /catch \(global::System\.Exception (local\d+)\)[\s\S]*throw \1;/u);
  const rethrow = await compileReflectedSource(source, ["rethrow"], emitScalarTarget);
  assert.equal(rethrow.kind, "ok", rethrow.diagnostics[0]?.message);
  assert.equal(runNative(rethrow.value.artifacts[0], `var original = new System.InvalidOperationException();
try { Module.rethrow(original); }
catch (System.Exception error) {
  System.Console.Write(object.ReferenceEquals(original, error) + ":" + error.StackTrace!.Contains("Module.body"));
}`), "True:True");
});

test("lexical cleanup discards or resumes the selected pending native exit without running twice", async () => {
  const source = `import { Exception } from "@tsonic/dotnet/System.js";
import type { int } from "@tsonic/csharp/types.js";
let visits:int = 0;
export function count():int { return visits; }
export function always(value:boolean):boolean {
  try { return value; } finally { return !value; }
}
export function replace(overwrite:boolean, fail:boolean, original:Exception):boolean {
  try { if(fail) throw original; return true; }
  finally { visits = visits + 1; if(overwrite) return false; }
}
export function nested(value:boolean):boolean {
  try {
    try { return value; } finally { if(value) return false; }
  } finally { if(!value) return true; }
}
export function leave(value:boolean):boolean {
  for (;;) {
    try { return !value; } finally { if(value) break; }
  }
  return value;
}
export function preserved(overwrite:boolean, fail:boolean, value:boolean, original:Exception):boolean {
  let saved:boolean;
  try { if(fail) throw original; saved = value; }
  finally { if(overwrite) return !value; }
  return saved;
}
export function exceptionalOnly(overwrite:boolean, original:Exception):boolean {
  try { throw original; } finally { if(overwrite) return true; }
}
export function repeat(value:boolean):boolean {
  while(value) {
    try { return true; } finally { value = false; continue; }
  }
  return value;
}
export function caughtBeforeCleanup(replace:boolean, original:Exception):boolean {
  try { throw original; }
  catch(caught) { if(replace) throw caught; return false; }
  finally { if(replace) return true; }
}`;
  const names = ["always", "replace", "nested", "leave", "preserved", "exceptionalOnly", "repeat", "caughtBeforeCleanup"];
  const result = await compileReflectedSource(source, [...names, "count"], (program, options, target) => {
    for (const name of names) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies)
        .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      assert.equal(body.mir.blocks.some(block => block.tryPart?.kind === "finally" &&
        block.terminator.kind === "cleanup-discard"), true);
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal(runNative(artifact, `using System;
var original = new InvalidOperationException();
Console.Write($"{Module.always(true)}:{Module.replace(false, false, original)}:{Module.replace(true, true, original)}:");
try { Module.replace(false, true, original); }
catch (Exception error) { Console.Write($"{ReferenceEquals(original, error)}:{error.StackTrace!.Contains("Module.replace")}:"); }
Console.Write($"{Module.nested(false)}:{Module.nested(true)}:{Module.leave(false)}:{Module.leave(true)}:");
Console.Write($"{Module.preserved(false, false, false, original)}:{Module.preserved(true, true, false, original)}:{Module.count()}:");
Console.Write($"{Module.exceptionalOnly(true, original)}:{Module.repeat(true)}:");
try { Module.exceptionalOnly(false, original); }
catch (Exception error) { Console.Write(ReferenceEquals(original, error)); }
Console.Write($":{Module.caughtBeforeCleanup(false, original)}:{Module.caughtBeforeCleanup(true, original)}");`, { nullable: true }),
    "False:True:False:True:True:True:False:True:True:False:True:3:True:False:True:False:True");
});

test("a pending native await keeps its actual fault or a cleanup replacement", async () => {
  const source = `export async function receive(input:Promise<boolean>, overwrite:boolean):Promise<boolean> {
  try { return await input; } finally { if(overwrite) return true; }
}`;
  const result = await compileReflectedSource(source, ["receive"], emitScalarTarget, [], { library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal((artifact.text.match(/\bawait\b/gu) ?? []).length, 1);
  assert.doesNotMatch(artifact.text, /Task\.Run|TaskCompletionSource/u);
  assert.equal(runNative(artifact, `using System;
using System.Threading.Tasks;
var input = new TaskCompletionSource<bool>();
var output = Module.receive(input.Task, true);
var original = new InvalidOperationException();
Console.Write($"{output.IsCompleted}:");
input.SetException(original);
Console.Write($"{await output}:{await Module.receive(Task.FromResult(false), false)}:");
try { await Module.receive(Task.FromException<bool>(original), false); }
catch (Exception error) { Console.Write(ReferenceEquals(original, error)); }`, { nullable: true }),
    "False:True:False:True");
});

test("a selected native Promise awaits the supplied Task without an adapter", async () => {
  const source = `
export async function receive(task:Promise<boolean>):Promise<boolean> { return await task; }
export async function drain(task:Promise<void>):Promise<void> { await task; }`;
  const names = ["receive", "drain"];
  const result = await compileReflectedSource(source, names, (program, options, target) => {
    for (const name of names) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies)
        .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const end = body.mir.blocks.find(block => block.terminator.kind === "await").terminator;
      assert.equal(end.route, "native-promise");
      assert.equal(end.unwind.kind, "escape");
      const signature = program.index.types.signatures[body.tir.signature];
      const outward = program.index.types.terms[signature.result];
      assert.equal(outward.arguments?.length, 1, outward.kind);
      assert.equal(outward.arguments[0], body.tir.completion);
      assert.equal(body.mir.places[end.operand.place].storage, signature.result);
      if (name === "drain") assert.equal(end.destination, null);
      else assert.equal(body.mir.places[end.destination].storage, body.tir.completion);
    }
    return target.handoff(program, options);
  }, [], { library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /public static async global::System\.Threading\.Tasks\.Task<bool> receive\(global::System\.Threading\.Tasks\.Task<bool> task\)/u);
  assert.match(artifact.text, /public static async global::System\.Threading\.Tasks\.Task drain\(global::System\.Threading\.Tasks\.Task task\)/u);
  assert.equal((artifact.text.match(/\bawait task\b/gu) ?? []).length, 2);
  assert.doesNotMatch(artifact.text, /Task\.Run|TaskCompletionSource|ConfigureAwait/u);
  assert.equal(runNative(artifact, `using System.Threading.Tasks;
var input = new TaskCompletionSource<bool>();
var output = Module.receive(input.Task);
System.Console.Write(output.IsCompleted + ":");
input.SetResult(true);
System.Console.Write(await output);
System.Console.Write(":" + await Module.receive(Task.FromResult(false)));
var original = new System.InvalidOperationException("selected");
try { await Module.receive(Task.FromException<bool>(original)); }
catch (System.Exception error) { System.Console.Write(":" + object.ReferenceEquals(original, error)); }
var signal = new TaskCompletionSource();
var drained = Module.drain(signal.Task);
System.Console.Write(":" + drained.IsCompleted);
signal.SetResult();
await drained;
System.Console.Write(":" + drained.IsCompletedSuccessfully);`),
  "False:True:False:True:False:True");
});

test("selected async entries with no await run immediately and preserve native Task completion", async () => {
  const source = `import { Exception } from "@tsonic/dotnet/System.js";
let reached: boolean = false;
export async function completed(value:boolean):Promise<boolean> { reached = value; return !value; }
export async function failed(error:Exception):Promise<void> { throw error; }
export function called():boolean { return reached; }
export async function waiting(input:Promise<boolean>):Promise<boolean> { return await input; }`;
  const result = await compileReflectedSource(source, ["completed", "failed", "called", "waiting"],
    emitScalarTarget, [], { library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal((artifact.text.match(/^\s*#pragma warning disable CS1998$/gmu) ?? []).length, 2);
  assert.equal((artifact.text.match(/^\s*#pragma warning restore CS1998$/gmu) ?? []).length, 2);
  assert.equal((artifact.text.match(/\bawait\b/gu) ?? []).length, 1);
  assert.doesNotMatch(artifact.text, /Task\.(?:Run|FromResult|FromException)|TaskCompletionSource/u);
  assert.equal(runNative(artifact, `using System;
var completed = Module.completed(true);
Console.Write($"{Module.called()}:{completed.IsCompletedSuccessfully}:{await completed}");
var original = new InvalidOperationException();
var failed = Module.failed(original);
try { await failed; }
catch (Exception error) { Console.Write($":{failed.IsFaulted}:{ReferenceEquals(original, error)}"); }
var cancellation = new OperationCanceledException();
var canceled = Module.failed(cancellation);
try { await canceled; }
catch (Exception error) { Console.Write($":{canceled.IsCanceled}:{ReferenceEquals(cancellation, error)}"); }`),
  "True:True:False:True:True:True:True");
});

test("an intentionally discarded task runs eagerly without capturing an authored underscore", async () => {
  const source = `import type { int } from "@tsonic/csharp/types.js";
let argumentsSeen: int = 0;
let executions: int = 0;
function argument(): boolean { argumentsSeen++; return argumentsSeen === 2; }
async function produce(value: boolean): Promise<boolean> { executions++; return value; }
export async function run(_: boolean, pending: Promise<boolean>): Promise<boolean> {
  produce(argument());
  (produce(argument()));
  void produce(argument());
  const retained = produce(argument());
  const before = executions === 4 && argumentsSeen === 4;
  const supplied = await pending;
  return !(_ || await retained) && before && supplied;
}
export function count(): int { return executions; }`;
  const result = await compileReflectedSource(source, ["run", "count"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal((artifact.text.match(/\{\s*var ignoredCall\d+ = [^;]+;\s*\}/gu) ?? []).length, 3);
  assert.doesNotMatch(artifact.text, /Task\.Run|TaskCompletionSource|#pragma warning disable CS4014/u);
  assert.equal(runNative(artifact, `using System.Threading.Tasks;
var signal = new TaskCompletionSource<bool>();
var pending = Module.run(false, signal.Task);
System.Console.Write($"{pending.IsCompleted}:{Module.count()}:");
signal.SetResult(true);
System.Console.Write(await pending);`), "False:4:True");
});

test("a reflected task result is discarded without an authored task carrier", async () => {
  const source = `import { Task } from "@tsonic/dotnet/System.Threading.Tasks.js";
export async function run(signal: Promise<boolean>): Promise<boolean> { Task.Delay(1); return await signal; }`;
  const result = await compileReflectedSource(source, ["run"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /var ignoredCall\d+ = global::System\.Threading\.Tasks\.Task\.Delay\([^;]+;/u);
  assert.equal((artifact.text.match(/\bawait\b/gu) ?? []).length, 1);
  assert.doesNotMatch(artifact.text, /#pragma warning disable CS4014/u);
  assert.equal(runNative(artifact, "System.Console.Write(await Module.run(System.Threading.Tasks.Task.FromResult(true)));"), "True");
});

for (const library of ["native", "es5"]) test(`native async result carriers survive imported re-exports on ${library}`, async () => {
  const imports = 'import type { long, ulong } from "@tsonic/csharp/types.js";';
  const source = `${imports}
import { readSigned, readUnsigned } from "./public.js";
export async function run(): Promise<boolean> {
  const signed: long = await readSigned();
  const unsigned: ulong = await readUnsigned();
  return signed === 9007199254740993n && unsigned === 18446744073709551615n;
}
export function greater(left:ulong, right:ulong):boolean { return left > right; }`;
  const sources = {
    "producer.ts": `${imports}
export async function signed(): Promise<long> { return 9007199254740993n; }
export async function unsigned(): Promise<ulong> { return 18446744073709551615n; }`,
    "public.ts": 'export { signed as readSigned, unsigned as readUnsigned } from "./producer.js";',
  };
  const result = await compileReflectedSource(source, ["run", "greater"], emitScalarTarget, [], { library, sources });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const project = result.value.artifacts.find(row => row.kind === "project" && !row.path.includes("/"));
  assert.ok(project);
  const emitted = result.value.artifacts.filter(row => row.kind === "source").map(row => row.text).join("\n");
  assert.match(emitted, /Task<long>/u);
  assert.match(emitted, /Task<ulong>/u);
  assert.match(emitted, /9007199254740993L/u);
  assert.match(emitted, /18446744073709551615UL/u);
  assert.match(emitted, /left > right/u);
  assert.doesNotMatch(emitted, /Task<double>|Task<[^>]*BigInteger|\.Result\b|Task\.Run/u);

  const root = mkdtempSync(resolve(repoRoot, ".temp/native-async-reexport-"));
  writeReturnedArtifacts(resolve(root, "generated"), result.value.artifacts);
  const driver = resolve(root, "driver");
  mkdirSync(driver);
  writeFileSync(resolve(driver, "Driver.csproj"), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>
<TargetFramework>net11.0</TargetFramework><OutputType>Exe</OutputType><TreatWarningsAsErrors>true</TreatWarningsAsErrors>
</PropertyGroup><ItemGroup><ProjectReference Include="../generated/${project.path}" /></ItemGroup></Project>`);
  writeFileSync(resolve(driver, "Program.cs"), `System.Console.Write($"{await Module.run()}:{Module.greater(ulong.MaxValue, 0)}:{Module.greater(0, ulong.MaxValue)}");`);
  assert.equal(execFileSync("dotnet", ["run", "--configuration", "Release", "--disable-build-servers"],
    { cwd: driver, encoding: "utf8" }).trim(), "True:True:False");
});

test("selected string and Boolean equality and ordered string cases use their native operands", async () => {
  const source = `let reached:boolean = false;
function later():string { reached = true; return "later"; }
export function same(left:string, right:string):boolean { return left === right; }
export function different(left:string, right:string):boolean { return left !== right; }
export function flags(left:boolean, right:boolean):boolean { return left != right; }
export function equalFlags(left:boolean, right:boolean):boolean { return left == right; }
export function matched(subject:string):boolean {
  reached = false;
  switch (subject) {
    case "é": return true;
    default: return false;
    case later(): return reached;
    case "é": return false;
  }
}
export function called():boolean { return reached; }`;
  const names = ["same", "different", "flags", "equalFlags", "matched", "called"];
  const result = await compileReflectedSource(source, names, (program, options, target) => {
    for (const [index, name] of names.slice(0, 5).entries()) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies)
        .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const operations = body.mir.blocks.flatMap(block => block.statements)
        .filter(row => row.kind === "assign" && row.value.kind === "binary")
        .map(row => row.value.operation.decision.operation.kind);
      assert.deepEqual(operations, Array(name === "matched" ? 3 : 1).fill(index === 2 || index === 3 ? "boolean-operator" : "string-operator"));
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.doesNotMatch(artifact.text, /ReferenceEquals|StringComparison|Normalize|CompareTo|Comparer/u);
  assert.equal(runNative(artifact, `using System;
string first = new string(new[] { 'é' });
string second = new string(new[] { 'é' });
Console.Write($"{ReferenceEquals(first, second)}:{Module.same(first, second)}:{Module.different(first, "e\\u0301")}:{Module.different(first, second)}:");
Console.Write($"{Module.flags(false, true)}:{Module.flags(true, true)}:{Module.equalFlags(true, true)}:{Module.equalFlags(false, true)}:");
Console.Write($"{Module.matched(first)}:{Module.called()}:{Module.matched("e\\u0301")}:{Module.called()}:{Module.matched("later")}");`),
    "False:True:True:False:True:False:True:False:True:False:False:True:True");
});

test("selected runtime binary64 arithmetic delegates actual rounding and nonfinite values to C#", async () => {
  const source = `import type { int } from "@tsonic/csharp/types.js";
export function add(left:number, right:number):number { return left + right; }
export function subtract(left:number, right:number):number { return left - right; }
export function multiply(left:number, right:number):number { return left * right; }
export function divide(left:number, right:number):number { return left / right; }
export function remainder(left:number, right:number):number { return left % right; }
export function widened(left:int, right:number):number { return left + right; }`;
  const names = ["add", "subtract", "multiply", "divide", "remainder", "widened"];
  const result = await compileReflectedSource(source, names, (program, options, target) => {
    for (const [index, name] of names.entries()) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies)
        .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const selected = body.mir.blocks.flatMap(block => block.statements)
        .filter(row => row.kind === "assign" && row.value.kind === "binary");
      assert.equal(selected.length, 1);
      const { operation, execution } = selected[0].value.operation.decision;
      assert.equal(execution.kind, "pure");
      assert.deepEqual(operation, { kind: "floating-arithmetic", carrier: "float64", law: "target-runtime",
        operator: ["+", "-", "*", "/", "%", "+"][index], widening: name === "widened" ? "left" : null });
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.doesNotMatch(artifact.text, /BitConverter|BigInteger|Math\.|DivideByZeroException/u);
  assert.equal(runNative(artifact, `using System;
Console.Write($"{Module.add(1.25, -1.5)}:{Module.widened(int.MaxValue, 0.5)}:");
Console.Write($"{BitConverter.DoubleToUInt64Bits(Module.subtract(-0.0, 0.0)):x16}:");
Console.Write($"{BitConverter.DoubleToUInt64Bits(Module.multiply(double.Epsilon, 0.5)):x16}:");
Console.Write($"{double.IsPositiveInfinity(Module.multiply(double.MaxValue, 2))}:{double.IsNaN(Module.add(double.NaN, 1))}:");
Console.Write($"{Module.divide(7.5, 2)}:{double.IsNegativeInfinity(Module.divide(-1, 0))}:{double.IsNaN(Module.divide(0, 0))}:");
Console.Write($"{Module.remainder(-5.5, 2)}:{double.IsNaN(Module.remainder(1, 0))}:{BitConverter.DoubleToUInt64Bits(Module.remainder(-0.0, 2)):x16}");`),
    "-0.25:2147483647.5:8000000000000000:0000000000000000:True:True:3.75:True:True:-1.5:True:8000000000000000");
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const { analysisInput } = await import(fixtureFiles("front/analysis-input.mjs"));
  const fixture = await loadFrontFixture();
  const exact = analysisInput(fixture, "sdk-minimal", "export function add(left:number,right:number):number { return left + right; }", ["add"]);
  const crossed = compileCsharpInput(fixture, selectedPaths, { ...exact, snapshot: { ...exact.snapshot, selection: nativeSelection(defaultOptions) } },
    emitScalarTarget);
  assert.equal(crossed.kind, "refused");
  assert.equal(crossed.diagnostics[0].code.rendered, "CSHARP_UNSUPPORTED_SELECTED_OPERATION");
  assert.match(crossed.diagnostics[0].message, /binary operation/u);
});

test("native interpolation formats before the next call and preserves a lone string", async () => {
  const source = [
    'export function text(value:string):string {return `${value}`;}',
    'export function joined(first:string,next:()=>string):string {return `${first}${next()}`;}',
    'export function changed(first:string):string {return `${first}:${(first = "new")}`;}',
    'export function label(value:string, flag:boolean):string {return `λ${value}:{${flag}}`;}',
    'export function format(first:number, next:()=>string):string {return `${first}:${next()}`;}',
  ].join("\n");
  const result = await compileReflectedSource(source, ["text", "joined", "changed", "label", "format"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
using System;
using System.Globalization;
CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;
int calls = 0;
string Change() {
    ++calls;
    var changed = (CultureInfo)CultureInfo.InvariantCulture.Clone();
    changed.NumberFormat.NumberDecimalSeparator = "#";
    CultureInfo.CurrentCulture = changed;
    return "end";
}
string original = new string('a', 2);
Console.Write($"{Module.format(1.5, Change)}|{calls}|{Module.label(original, false)}|{object.ReferenceEquals(original, Module.text(original))}|{object.ReferenceEquals(original, Module.joined("", () => original))}|{Module.changed("old")}");`),
    "1.5:end|1|λaa:{False}|True|True|old:new");
});

test("native interpolation retains formatting across a real suspension and preserves an operand failure", async () => {
  const source = [
    'export async function suspended(first:number, pending:Promise<boolean>):Promise<string> {return `${first}:${await pending}!`;}',
    'export function lone(read:()=>string):string {return `${read()}`;}',
    'export function attempt(read:()=>string, later:()=>string):string {try {return `${read()}:${later()}`;} catch {return "caught";}}',
  ].join("\n");
  const result = await compileReflectedSource(source, ["suspended", "lone", "attempt"], emitScalarTarget, [], { library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
using System;
using System.Globalization;
using System.Threading.Tasks;
CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;
var wait = new TaskCompletionSource<bool>();
var result = Module.suspended(1.5, wait.Task);
Console.Write(result.IsCompleted + "|");
wait.SetResult(false);
string original = new string('a', 2);
int calls = 0;
string Later() { ++calls; return "late"; }
Console.Write($"{await result}|{object.ReferenceEquals(original, Module.lone(() => original))}|{Module.attempt(() => throw new Exception(), Later)}|{calls}");`),
    "False|1.5:False!|True|caught|0");
});

test("a lexical initializer joins a pending await in its caller without an extra task or capture cell", async () => {
  const source = `
export async function placed(pending: Promise<boolean>, initial: boolean, perform: boolean): Promise<boolean> {
  let cell = initial;
  const saved = perform ? (cell = await pending) : false;
  return cell && saved;
}`;
  const result = await compileReflectedSource(source, ["placed"], (program, options, target) => {
    const selected = program.modules.flatMap(module => module.bodies).filter(body => body.kind === "selected");
    const exposure = program.index.initialization.external.find(entry => entry.name === "placed");
    const owner = selected.find(body => body.tir.owner === exposure.definitions[0]);
    const joins = owner.mir.blocks.map(block => block.terminator)
      .filter(end => end.kind === "call" && end.callee.kind === "body" && end.callee.completion === "join");
    assert.equal(joins.length, 1);
    const [join] = joins;
    assert.equal(join.callee.captures.some(capture => capture.capture === "captured-location"), true);
    const initializer = selected.find(body => body.instance.body === join.callee.instance.body);
    assert.equal(initializer.tir.asynchronous, true);
    assert.equal(initializer.mir.blocks.filter(block => block.terminator.kind === "await").length, 1);
    return target.handoff(program, options);
  }, [], { library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal((artifact.text.match(/\basync\b/g) ?? []).length, 1, "only the authored callable needs a native async method");
  assert.equal((artifact.text.match(/\bawait\b/g) ?? []).length, 1, "the lexical await is not wrapped or duplicated");
  assert.equal(runNative(artifact, `
using System;
using System.Threading.Tasks;
var pending = new TaskCompletionSource<bool>();
var skipped = Module.placed(pending.Task, true, false);
if (!skipped.IsCompletedSuccessfully) throw new Exception("The unselected await opened its pending task.");
Console.Write(skipped.IsCompletedSuccessfully + "|" + (await skipped) + "|");
var running = Module.placed(pending.Task, false, true);
Console.Write(running.IsCompleted + "|");
pending.SetResult(true);
Console.Write((await running) + "|");
var fault = new TaskCompletionSource<bool>();
var rejected = Module.placed(fault.Task, false, true);
var failure = new InvalidOperationException("original");
fault.SetException(failure);
try { _ = await rejected; }
catch (InvalidOperationException error) { Console.Write(object.ReferenceEquals(failure, error)); }
`), "True|False|False|True|True");
});

test("selected native string concatenation preserves operand order and the actual unwind", async () => {
  const source = `let reached:boolean = false;
function first():string { reached = true; return "before"; }
function second():string { if (reached) return "!"; return "?"; }
export function joined():string {
  try { return first() + second(); } finally { reached = false; }
}
export function pair(left:string, right:string):string { return left + right; }
export function current():boolean { return reached; }`;
  const result = await compileReflectedSource(source, ["joined", "pair", "current"], (program, options, target) => {
    for (const name of ["joined", "pair"]) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies)
        .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const end = body.mir.blocks.map(block => block.terminator)
        .find(term => term.kind === "invoke" && term.operation.decision.operation.kind === "string-operator");
      assert.equal(end.operands.length, 2);
      assert.deepEqual(end.operation.decision.operation, { kind: "string-operator", operator: "+" });
      assert.deepEqual(end.operation.decision.execution, { kind: "invocation", writesStorage: false, failure: "unwind" });
      assert.equal(end.unwind.kind, name === "joined" ? "carry" : "escape");
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.doesNotMatch(artifact.text, /\b(?:new|ToString|Box|StringBuilder)\b/u);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.joined()}:{Module.current()}:{Module.pair(\"é\", \"😀\")}:{Module.pair(\"\", \"tail\")}");'),
    "before!:False:é😀:tail");
});

test("native string cell contents cross calls without replacing an earlier loaded operand", async () => {
  const source = `let left:string = "before";
function change():string { left = "after"; return "!"; }
export function joined():string {
  left = "before";
  try { return left + change(); } finally { left = "cleanup"; }
}
export function current():string { return left; }
export function relay():string { return current(); }`;
  const result = await compileReflectedSource(source, ["joined", "current", "relay"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.relay()}:{Module.joined()}:{Module.current()}:{Module.relay()}");'),
    "before:before!:cleanup:cleanup");
});

test("a string cell entry does not satisfy its own module's earlier initializer", async () => {
  const declaration = 'let text:string = "ready";';
  const read = 'export const chosen:string = load(); function load():string { return text; }';
  const rejected = await compileReflectedSource(`${read}\n${declaration}`, ["chosen"], () => {
    assert.fail("the native emitter does not receive a cell read before its own initialization");
  });
  assert.equal(rejected.kind, "refused");
  assert.deepEqual(rejected.diagnostics.map(row => row.code.rendered), ["TSONIC_STATIC_READ_BEFORE_INITIALIZATION"]);
  const ordered = await compileReflectedSource(`${declaration}\n${read}`, ["chosen"], (program, options, target) => target.handoff(program, options));
  assert.equal(ordered.kind, "ok", ordered.diagnostics[0]?.message);
  assert.equal(runNative(ordered.value.artifacts[0], "System.Console.Write(Module.chosen);"), "ready");
});

for (const library of ["native", "es5"]) test(`selected native string iteration keeps original UTF-16 units (${library})`, async () => {
  const source = `let pulls:int = 0;
function original(value:string):string { pulls = pulls + 1; return value; }
export function pieces(value:string):string {
  let output:string = "";
  for (const part of original(value)) {
    if (part === "_") continue;
    if (part === "!") break;
    output = output + part + "|";
  }
  return output;
}
export function calls():int { return pulls; }`;
  const result = await compileSource(source, ["pieces", "calls"], (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "pieces");
    const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const writes = body.mir.blocks.flatMap(block => block.statements).filter(row => row.kind === "assign" && row.value.kind === "binary"
      && row.value.operation.decision.operation.kind === "utf16-string-iteration");
    assert.deepEqual(writes.map(row => row.value.operation.decision.operation.step), ["test", "width"]);
    assert.equal(writes[0].value.left.place, writes[1].value.left.place);
    assert.equal(writes[0].value.right.place, writes[1].value.right.place);
    const values = body.mir.blocks.map(block => block.terminator).filter(term => term.kind === "invoke"
      && term.operation.decision.operation.kind === "utf16-string-iteration");
    assert.equal(values.length, 1);
    assert.deepEqual(values[0].operands, [writes[0].value.left, writes[0].value.right, { kind: "place", place: writes[1].place }]);
    assert.equal(values[0].unwind.kind, "escape");
    return target.handoff(program, options);
  }, defaultOptions, { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal((artifact.text.match(/\.Substring\(/gu) ?? []).length, 1);
  assert.doesNotMatch(artifact.text, /EnumerateRunes|ToCharArray|IEnumerable/u);
  assert.equal(runNative(artifact, String.raw`using System;
using System.Linq;
static string Units(string value) => string.Join(".", value.Select(unit => ((int)unit).ToString("x4")));
Console.Write($"{Units(Module.pieces("a\uD83D\uDE00_b!c"))}:{Units(Module.pieces("\uD800x\uDC00"))}:{Units(Module.pieces(""))}:{Module.calls()}");`),
    "0061.007c.d83d.de00.007c.0062.007c:d800.007c.0078.007c.dc00.007c::3");
});

test("native string element creation keeps the selected protected exit", async () => {
  const source = `let done:boolean = false;
export function first(value:string):string {
  done = false;
  try { for (const part of value) return part; return ""; }
  finally { done = true; }
}
export function cleaned():boolean { return done; }
export function literal():string { for (const part of "😀z") return part; return ""; }`;
  const result = await compileReflectedSource(source, ["first", "cleaned", "literal"], (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "first");
    const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const value = body.mir.blocks.map(block => block.terminator).find(term => term.kind === "invoke"
      && term.operation.decision.operation.kind === "utf16-string-iteration");
    assert.equal(value.operation.decision.operation.step, "value");
    assert.equal(value.unwind.kind, "carry");
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  assert.equal(runNative(result.value.artifacts[0], 'System.Console.Write($"{Module.first(\"😀z\")}:{Module.cleaned()}:{Module.first(\"\")}:{Module.cleaned()}:{Module.literal()}");'),
    "😀:True::True:😀");
});

test("a reflected derived class retains its imported canonical base without an executable body", async () => {
  const source = `import { Thread } from "@tsonic/dotnet/System.Threading.js";
export function barrier(value: number): number { Thread.MemoryBarrier(); return value; }`;
  const result = await compileReflectedSource(source, ["barrier"], (program, options, target) =>
    target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /global::System\.Threading\.Thread\.MemoryBarrier\(\);/u);
  assert.doesNotMatch(artifact.text, /CriticalFinalizerObject/u);
  assert.equal(runNative(artifact, "System.Console.Write(Module.barrier(42.0));"), "42");
});

test("a native nullable string overload is selected before an unconstrained object fallback", async () => {
  const reflection = reflectedOwner("@tsonic/dotnet/System.js", ["Console"]);
  const source = `import { Console } from "@tsonic/dotnet/System.js";
export function print(value: string): string {
  Console.WriteLine(value);
  Console.WriteLine(undefined);
  Console.WriteLine("literal");
  return value;
}`;
  const result = await compileReflectedSource(source, ["print"], (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "print");
    const execution = program.modules.flatMap(module => module.bodies)
      .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const calls = execution.mir.blocks.map(block => block.terminator).filter(end => end.kind === "call");
    assert.equal(calls.length, 3);
    for (const call of calls) {
      assert.equal(call.callee.kind, "direct");
      assert.deepEqual(call.arguments.map(argument => argument.kind), ["value"]);
      const { api } = call.callee.resolution.decision;
      const { provider } = program.index.signatures.find(row => row.kind === "api-signature"
        && row.definition === api.declaration && row.signature === api.signature);
      const { module, exportId, memberId, signatureId } = provider;
      const group = reflection.qualifiedMemberSignatures(module.moduleSpecifier, module.providerModuleId, exportId, memberId, signatureId);
      const representations = group.map(row => row.targetMember.parameters.map(({ type }) =>
        type.kind === "target-named" ? type.id : type.kind === "source-primitive" ? type.name : type.kind));
      assert.equal(representations.some(types => types[0] === "System.Object" || types[0] === "object"), false);
      assert.equal(representations.filter(types => types.length === 1 && types[0] === "System.String").length, 1);
      const signature = program.index.types.signatures[api.signature];
      const formal = program.index.types.terms[signature.parameters[0].type];
      assert.equal(formal.kind, "optional");
      assert.equal(program.index.types.terms[formal.value].kind, "string");
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal((artifact.text.match(/global::System\.Console\.WriteLine\(local\d+\);/gu) ?? []).length, 3);
  assert.equal(runNative(artifact, 'System.Console.Write(Module.print("native text"));', { nullable: true }), "native text\n\nliteral\nnative text");
});

test("reflected static generic calls use the completed native signature and exact type arguments", async () => {
  const source = `import { RuntimeHelpers } from "@tsonic/dotnet/System.Runtime.CompilerServices.js";
import { Activator } from "@tsonic/dotnet/System.js";
export function references(): boolean { return RuntimeHelpers.IsReferenceOrContainsReferences<string>(); }
export function values(): boolean { return RuntimeHelpers.IsReferenceOrContainsReferences<number>(); }
export function createValue(): number { return Activator.CreateInstance<number>(); }`;
  const result = await compileReflectedSource(source, ["references", "values", "createValue"], (program, options, target) => {
    const helpers = /::System\.Runtime\.CompilerServices\.RuntimeHelpers\.IsReferenceOrContainsReferences``1\(\)$/u;
    const activator = /::System\.Activator\.CreateInstance``1\(\)$/u;
    for (const [name, kind, endpoint] of [["references", "string", helpers], ["values", "primitive", helpers], ["createValue", "primitive", activator]]) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies)
        .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const call = body.mir.blocks.find(block => block.terminator.kind === "call").terminator;
      assert.equal(call.callee.kind, "direct");
      const { api, completion, implementationBindings } = call.callee.resolution.decision;
      assert.notEqual(api.signature, completion.signature);
      const record = program.index.signatures.find(row => row.kind === "api-signature" && row.definition === api.declaration
        && row.signature === completion.signature && row.bindings.kind === "instantiated"
        && row.bindings.bindings.methodBindings[0]?.type === implementationBindings.methodBindings[0]?.type);
      assert.match(record.provider.signatureId, endpoint);
      assert.equal(implementationBindings.methodBindings.length, 1);
      const [binding] = implementationBindings.methodBindings;
      assert.equal(binding.kind, "bound");
      const operand = program.index.types.terms[binding.type];
      assert.equal(operand.kind, kind);
      if (kind === "primitive") assert.equal(operand.primitive, "float64");
      if (name === "createValue") assert.equal(program.index.types.signatures[completion.signature].result, binding.type);
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /global::System\.Runtime\.CompilerServices\.RuntimeHelpers\.IsReferenceOrContainsReferences<string>\(\)/u);
  assert.match(artifact.text, /global::System\.Runtime\.CompilerServices\.RuntimeHelpers\.IsReferenceOrContainsReferences<double>\(\)/u);
  assert.match(artifact.text, /global::System\.Activator\.CreateInstance<double>\(\)/u);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.references()}:{Module.values()}:{Module.createValue()}");'), "True:False:0");
});

test("a reflected constrained generic call cannot bind the native decoy overload", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-constrained-provider-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace ScopedProvider;
public static class Api {
    public static double Choose<T>(string value) where T : struct => 7;
    public static double Choose<T>(object value) => 91;
}`);
  const output = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });

  const authored = type => `import { Api } from "@tsonic/dotnet/ScopedProvider.js";
export function chosen(value: string): number { return Api.Choose<${type}>(value); }`;
  let selected = 0;
  const handoff = (program, options, target) => {
    const reflection = reflectedOwner("@tsonic/dotnet/ScopedProvider.js", ["Api"], [output]);
    const entry = program.index.initialization.external.find(row => row.name === "chosen");
    const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const [call] = body.mir.blocks.map(block => block.terminator).filter(end => end.kind === "call");
    const { api, completion } = call.callee.resolution.decision;
    const { provider } = program.index.signatures.find(row => row.kind === "api-signature" &&
      row.definition === api.declaration && row.signature === completion.signature);
    const targets = reflection.qualifiedMemberSignatures(provider.module.moduleSpecifier, provider.module.providerModuleId,
      provider.exportId, provider.memberId, provider.signatureId);
    assert.equal(targets.length, 1);
    assert.equal(targets[0].targetMember.typeParameters[0].constraints.some(constraint => constraint.kind === "value-type"), true);
    selected += 1;
    return target.handoff(program, options);
  };
  const repeated = authored("number") + "\nexport function native(value: string): number { return Api.Choose<number>(value); }";
  const valid = await compileReflectedSource(repeated, ["chosen", "native"], handoff, [output]);
  assert.equal(valid.kind, "ok", valid.diagnostics[0]?.message);
  const invocation = 'System.Console.Write(Module.chosen("value"));';
  const [validArtifact] = valid.value.artifacts;
  assert.equal((validArtifact.text.match(/where TNative0 : struct/gu) ?? []).length, 1);
  assert.equal((validArtifact.text.match(/global::Module\.native_1<double>\(value\)/gu) ?? []).length, 2);
  assert.match(validArtifact.text, /global::ScopedProvider\.Api\.Choose<TNative0>\(argument0\)/u);
  assert.equal(runNative(validArtifact, invocation + 'System.Console.Write(":" + Module.native("other"));',
    { reference: output, nullable: true }), "7:7");

  const invalid = await compileReflectedSource(authored("string"), ["chosen"], handoff, [output]);
  assert.equal(invalid.kind, "ok", invalid.diagnostics[0]?.message);
  assert.match(invalid.value.artifacts[0].text, /global::Module\.native<string>\(value\)/u);
  assert.throws(() => runNative(invalid.value.artifacts[0], invocation, { reference: output, nullable: true }),
    error => error.status !== 0 && /\bCS0453\b/u.test(error.stdout));
  assert.equal(selected, 2);
  const missing = await compileReflectedSource(authored("number").replace("(value);", "(missing);"), ["chosen"],
    () => assert.fail("A refused source call cannot reach C# native emission."), [output]);
  assert.deepEqual(missing.diagnostics.map(row => row.code.rendered), ["TS2304"]);

  const paths = { ...selectedPaths };
  const linked = await compileReflectedSource(repeated, ["chosen", "native"], (...args) => {
    Object.defineProperty(paths, "projectDirectory", { get() { assert.fail("Emission reopened the caller's project path."); } });
    return handoff(...args);
  }, [], { paths, options: {
    kind: "record", fields: [["references", { kind: "record", fields: [["assemblies", [
      { kind: "record", fields: [["include", "ScopedProvider"], ["hintPath", relative(repoRoot, output)]] },
    ]]] }]],
  } });
  assert.equal(linked.kind, "ok", linked.diagnostics[0]?.message);
  assert.equal(linked.value.artifacts[0].text, validArtifact.text);
  function buildEmitted(result) {
    const directory = mkdtempSync(resolve(parent, "selected-provider-link-"));
    writeReturnedArtifacts(directory, result.value.artifacts);
    execFileSync("dotnet", ["build", result.value.artifacts[1].path, "--nologo", "--disable-build-servers"],
      { cwd: directory, encoding: "utf8" });
  }
  assert.doesNotMatch(valid.value.artifacts[1].text, /<Reference\s/u);
  assert.throws(() => buildEmitted(valid), error => error.status !== 0 && /CS0400.*ScopedProvider/u.test(error.stdout));
  assert.ok(linked.value.artifacts[1].text.includes(`HintPath="${output}"`));
  buildEmitted(linked);
});

test("invalid reflection settings refuse at their configured source path before checker preparation", async () => {
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const { analysisLimits } = await import(fixtureFiles("front/analysis-input.mjs"));
  const fixture = await loadFrontFixture();
  for (const [field, values, expected] of [
    ["directories", ["absent-directory-for-r1a"], /providerReferences\.directories\[0\].*does not exist/u],
    ["assemblies", [false], /providerReferences\.assemblies\[0\].*non-empty string/u],
  ]) {
    const selection = { providerId: "csharp-provider", capabilityIds: [], surfaceIds: [],
      target: { id: "csharp", surfaces: [], options: { kind: "record", fields: [
        ["providerReferences", { kind: "record", fields: [[field, values]] }],
      ] } } };
    const result = compileCsharpSession({ limits: analysisLimits(), targetModule: fixture.packageOf(csharpPackageRoot), selection, capabilityModules: [] },
      selectedPaths, () => assert.fail("Invalid configuration reached source preparation."), () => assert.fail("No program was checked."));
    assert.equal(result.kind, "refused");
    assert.deepEqual(result.diagnostics.map(row => row.code.rendered), ["CSHARP_PROJECT_OPTION_INVALID"]);
    assert.match(result.diagnostics[0].message, expected);
    assert.equal("value" in result, false);
  }
});

test("only the open C# session can emit with its own admitted options", () => {
  const poison = { get index() { assert.fail("An unauthorized handoff read the program."); } };
  const foreign = withSelectedCsharpTarget({ ...nativeSelection(defaultOptions),
    target: { id: "not-csharp", get options() { assert.fail("Read another target's options."); } } },
  { get projectDirectory() { assert.fail("Opened another target's project."); } }, () => assert.fail("Opened a C# session."));
  assert.equal(foreign.kind, "refused");
  assert.equal(foreign.diagnostics[0].message, "The selected target is not C#.");
  const foreignProvider = withSelectedCsharpTarget({ ...nativeSelection(defaultOptions), providerId: "peer-provider",
    target: { id: "csharp", get options() { assert.fail("Read another provider's options."); } } },
  { get projectDirectory() { assert.fail("Opened another provider's project."); } }, () => assert.fail("Opened a C# session."));
  assert.equal(foreignProvider.kind, "refused");
  assert.equal(foreignProvider.diagnostics[0].message, "The selected provider does not belong to the C# target.");
  const interrupted = new Error("source preparation interrupted");
  let handoff;
  assert.throws(() => withSelectedCsharpTarget(nativeSelection(defaultOptions), selectedPaths, target => {
    assert.deepEqual(Object.keys(target).sort(), ["handoff", "supplySource"]);
    handoff = target.handoff;
    const crossed = handoff(poison, structuredClone(defaultOptions));
    assert.equal(crossed.kind, "refused");
    assert.equal(crossed.diagnostics[0].message, "The handoff options do not belong to this C# session.");
    throw interrupted;
  }), error => error === interrupted);
  const closed = handoff(poison, defaultOptions);
  assert.equal(closed.kind, "refused");
  assert.equal(closed.diagnostics[0].message, "The C# session is closed.");
});

test("a reflected static interface slot uses its constrained implementation rather than a public decoy", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-static-slot-provider-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace SlotFixture {
public interface ISlot {
    static abstract bool Selected();
    static abstract Value Echo<Value>(Value value);
    static abstract bool Present { get; }
    static abstract bool Flag { get; set; }
}
public sealed class Good : ISlot {
    static bool saved;
    static bool ISlot.Selected() => true;
    static Value ISlot.Echo<Value>(Value value) => value;
    static bool ISlot.Present => true;
    static bool ISlot.Flag { get => saved; set => saved = !value; }
    public static bool Selected() => false;
    public static Value Echo<Value>(Value value) => default!;
    public static bool Present => false;
    public static bool Flag { get => false; set { } }
}
public sealed class Decoy {
    public static bool Selected() => false;
    public static bool Flag { get; set; }
}
}
namespace SlotPeer {
public interface ISlot { static abstract bool Selected(); }
public sealed class Good : ISlot { public static bool Selected() => false; }
}
`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const { getCompleteDotnetModule } = await import("../fixtures/dotnet-provider/dotnet-provider.helpers.mjs");
  const { createDotnetReflectionTypeDataProvider } = await import("../helpers/dotnet-reflection-provider.mjs");
  const moduleSpecifier = "@tsonic/dotnet/SlotFixture.js";
  const peerModule = "@tsonic/dotnet/SlotPeer.js";
  const provider = createDotnetReflectionTypeDataProvider({ references: [assembly] });
  function discover(specifier, owner, targetName, parameterCount) {
    const module = getCompleteDotnetModule(provider, specifier);
    assert.ok("exports" in module);
    const slot = module.exports.find(row => row.kind === "type" && row.metadataName === owner);
    assert.ok(slot);
    const adapter = module.exports.find(row => row.kind === "function" && row.targetBindingId === slot.targetId && row.targetName === targetName
      && (parameterCount === undefined || row.signatures[0]?.parameters.length === parameterCount));
    assert.ok(adapter);
    return adapter;
  }
  const selected = discover(moduleSpecifier, "SlotFixture.ISlot", "Selected");
  const echo = discover(moduleSpecifier, "SlotFixture.ISlot", "Echo");
  const present = discover(moduleSpecifier, "SlotFixture.ISlot", "Present");
  const peer = discover(peerModule, "SlotPeer.ISlot", "Selected");
  assert.notEqual(peer.targetId, selected.targetId);
  assert.equal(provider.qualifiedFunctionSignatures(peerModule, peerModule, peer.targetId, peer.signatures[0].sourceId).length, 1);
  assert.deepEqual(provider.qualifiedFunctionSignatures(peerModule, peerModule, selected.targetId, selected.signatures[0].sourceId), []);
  const compile = (adapter, implementation, formal, argument, typeArgument) => compileReflectedSource(`
import { ${adapter.sourceName}, type ${implementation} } from "${moduleSpecifier}";
export function read(${formal}): boolean { return ${adapter.sourceName}<${implementation}${typeArgument}>(${argument}); }
`, ["read"], (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "read");
    const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const [call] = body.mir.blocks.map(block => block.terminator).filter(end => end.kind === "call");
    const { api, completion } = call.callee.resolution.decision;
    const { provider: identity } = program.index.signatures.find(row => row.kind === "api-signature" && row.definition === api.declaration
      && row.signature === completion.signature);
    assert.equal(identity.exportId, adapter.targetId);
    assert.equal(identity.memberId, null);
    const projections = provider.qualifiedFunctionSignatures(moduleSpecifier, identity.module.providerModuleId, identity.exportId, identity.signatureId);
    assert.equal(projections.length, 1);
    const [projection] = projections;
    assert.equal(projection.targetMember.targetName, adapter.targetName);
    assert.deepEqual(projection.invocationTypeParameters, [{ sourceTypeParameterIndex: 0, targetTypeParameterIndex: 0 }]);
    assert.equal(projection.methodTypeParameters.length, typeArgument === "" ? 0 : 1);
    assert.deepEqual(provider.qualifiedFunctionSignatures(moduleSpecifier, peerModule, identity.exportId, identity.signatureId), []);
    return target.handoff(program, options);
  }, [assembly]);

  const invoke = 'System.Console.Write(Module.read());';
  const good = await compile(selected, "Good", "", "", "");
  assert.equal(good.kind, "ok", good.diagnostics[0]?.message);
  assert.match(good.value.artifacts[0].text, /where TDispatch : (?:global::)?SlotFixture\.ISlot/u);
  assert.match(good.value.artifacts[0].text, /return TDispatch\.Selected\(\);/u);
  assert.equal(runNative(good.value.artifacts[0], invoke, { reference: assembly }), "True");
  const generic = await compile(echo, "Good", "value: boolean", "value", ", boolean");
  assert.equal(generic.kind, "ok", generic.diagnostics[0]?.message);
  assert.match(generic.value.artifacts[0].text, /return TDispatch\.Echo<TNative0>\(argument0\);/u);
  assert.equal(runNative(generic.value.artifacts[0], 'System.Console.Write(Module.read(true));', { reference: assembly }), "True");
  const property = await compile(present, "Good", "", "", "");
  assert.equal(property.kind, "ok", property.diagnostics[0]?.message);
  assert.match(property.value.artifacts[0].text, /return TDispatch\.Present;/u);
  assert.equal(runNative(property.value.artifacts[0], invoke, { reference: assembly }), "True");
  const get = discover(moduleSpecifier, "SlotFixture.ISlot", "Flag", 0);
  const set = discover(moduleSpecifier, "SlotFixture.ISlot", "Flag", 1);
  assert.notEqual(get.targetId, set.targetId);
  const update = implementation => compileReflectedSource(`
import { ${get.sourceName}, ${set.sourceName}, type ${implementation} } from "${moduleSpecifier}";
export function update(value: boolean): boolean {
  ${set.sourceName}<${implementation}>(value);
  return ${get.sourceName}<${implementation}>();
}`, ["update"], (program, options, target) => {
    const arm = program.index.signatures.find(row => row.kind === "api-signature" && row.provider?.exportId === set.targetId);
    assert.equal(arm.provider.signatureId, set.signatures[0].sourceId);
    return target.handoff(program, options);
  }, [assembly]);
  const assigned = await update("Good");
  assert.equal(assigned.kind, "ok", assigned.diagnostics[0]?.message);
  assert.match(assigned.value.artifacts[0].text, /TDispatch\.Flag = argument0;/u);
  const invokeUpdate = 'System.Console.Write($"{Module.update(false)}:{Module.update(true)}");';
  assert.equal(runNative(assigned.value.artifacts[0], invokeUpdate, { reference: assembly }), "True:False");
  const crossed = await update("Decoy");
  assert.equal(crossed.kind, "ok", crossed.diagnostics[0]?.message);
  assert.throws(() => runNative(crossed.value.artifacts[0], invokeUpdate, { reference: assembly }),
    error => error.status !== 0 && /\bCS0311\b/u.test(error.stdout));
  const decoy = await compile(selected, "Decoy", "", "", "");
  assert.equal(decoy.kind, "ok", decoy.diagnostics[0]?.message);
  assert.throws(() => runNative(decoy.value.artifacts[0], invoke, { reference: assembly }),
    error => error.status !== 0 && /\bCS0311\b/u.test(error.stdout));
});

test("an inherited native overload retains its original declaring slot through the exposed receiver", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-inherited-native-provider-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace InheritedFixture;
public class Base { public virtual bool Select(bool value) => value; }
public class Link : Base { }
public class Derived : Link { public bool Select(string value) => false; }
public sealed class Override : Derived { public override bool Select(bool value) => !value; }
public sealed class Peer { public bool Select(bool value) => false; }
`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const result = await compileReflectedSource(`
import { type Derived, type Peer } from "@tsonic/dotnet/InheritedFixture.js";
export function read(value: Derived, select: boolean): boolean { return value.Select(select); }
export function peer(value: Peer, select: boolean): boolean { return value.Select(select); }`, ["read", "peer"],
  (program, options, target) => {
    const providerOf = name => {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const [call] = body.mir.blocks.map(block => block.terminator).filter(end => end.kind === "call");
      const { api, completion } = call.callee.resolution.decision;
      return program.index.signatures.find(row => row.kind === "api-signature" && row.definition === api.declaration
        && row.signature === completion.signature).provider;
    };
    const exposed = providerOf("read");
    const reflection = reflectedOwner("@tsonic/dotnet/InheritedFixture.js", ["Derived", "Peer"], [assembly]);
    const unrelated = providerOf("peer");
    const { module, exportId, memberId, signatureId } = exposed;
    const inherited = reflection.qualifiedMemberSignatures(module.moduleSpecifier, module.providerModuleId, exportId, memberId, signatureId);
    assert.equal(inherited.length, 1);
    const [selected] = inherited;
    assert.match(exportId, /::InheritedFixture\.Derived$/u);
    assert.equal(selected.inheritedReceiver, exportId);
    assert.match(selected.targetBinding.id, /::InheritedFixture\.Base$/u);
    assert.equal(selected.targetMember.declaringType.id, selected.targetBinding.id);
    assert.deepEqual(reflection.qualifiedMemberSignatures(module.moduleSpecifier, module.providerModuleId,
      unrelated.exportId, unrelated.memberId, signatureId), []);
    return target.handoff(program, options);
  }, [assembly]);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /\(\(global::InheritedFixture\.Base\)local\d+\)\.Select\(select\)/u);
  assert.equal(runNative(artifact, `
    System.Console.Write($"{Module.read(new InheritedFixture.Derived(), true)}:");
    System.Console.Write($"{Module.read(new InheritedFixture.Override(), true)}:");
    System.Console.Write(Module.peer(new InheritedFixture.Peer(), true));`, { reference: assembly }), "True:False:False");
});

test("native optional formals distinguish defaults, supplied values and supplied absence", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-native-default-provider-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace DefaultFixture;
public static class Api {
    public static bool Read(bool flag = true) => flag;
    public static bool Text(string? value = "near") => value == "near";
    public static bool Caller([System.Runtime.CompilerServices.CallerMemberName] string name = "") => name == "";
}
`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const provider = 'import { Api } from "@tsonic/dotnet/DefaultFixture.js";';
  const receive = (program, options, target) => target.handoff(program, options);
  const result = await compileReflectedSource(`${provider}
export function omitted(): boolean { return Api.Read(); }
export function supplied(): boolean { return Api.Read(false); }
export function missing(): boolean { return Api.Text(); }
export function absent(): boolean { return Api.Text(undefined); }
export function callerSupplied(): boolean { return Api.Caller(""); }`, ["omitted", "supplied", "missing", "absent", "callerSupplied"],
  (program, options, target) => {
    const forms = new Map();
    for (const entry of program.index.initialization.external) {
      const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const [call] = body.mir.blocks.map(block => block.terminator).filter(end => end.kind === "call");
      const { parameters, completion } = call.callee.resolution.decision;
      const [formal] = program.index.types.signatures[completion.signature].parameters;
      const [mapping] = parameters;
      assert.equal(formal.acceptsOmission, true);
      if (mapping.kind === "native-default") assert.equal(mapping.type, formal.type);
      forms.set(entry.name, [program.index.types.terms[formal.type].kind, call.arguments[0].kind,
        mapping.kind === "converted-argument" ? mapping.conversion.kind : mapping.kind]);
    }
    assert.deepEqual(forms.get("omitted"), ["primitive", "omitted", "native-default"]);
    assert.deepEqual(forms.get("supplied"), ["primitive", "value", "literal-fit"]);
    assert.deepEqual(forms.get("missing"), ["optional", "omitted", "native-default"]);
    assert.deepEqual(forms.get("absent"), ["optional", "value", "absence"]);
    return receive(program, options, target);
  }, [assembly]);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  assert.equal(runNative(result.value.artifacts[0],
    'System.Console.Write($"{Module.omitted()}:{Module.supplied()}:{Module.missing()}:{Module.absent()}:{Module.callerSupplied()}");',
    { reference: assembly, nullable: true }), "True:False:True:False:True");

  let handoffs = 0;
  const wrongType = await compileReflectedSource(`${provider}
export function invalid(): boolean { return Api.Read(undefined); }`, ["invalid"], (...args) => {
    handoffs += 1;
    return receive(...args);
  }, [assembly]);
  assert.equal(wrongType.kind, "refused");
  assert.equal(handoffs, 0);
  assert.equal(wrongType.diagnostics[0]?.code.rendered, "TSONIC_NO_APPLICABLE_NATIVE_CANDIDATE");
  const contextual = await compileReflectedSource(`${provider}
export function invalid(): boolean { return Api.Caller(); }`, ["invalid"], receive, [assembly]);
  assert.equal(contextual.kind, "refused");
  assert.match(contextual.diagnostics[0]?.message ?? "", /scalar direct callee/u);
});

test("native generic nominals use the supplied instance arguments at storage and the declaring slot", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-generic-native-provider-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace GenericFixture;
public class Item<T> {
    readonly T value;
    public Item(T value) => this.value = value;
    public virtual T Read() => value;
    public U Echo<U>(U value) => value;
}
public sealed class Override : Item<bool> {
    public Override() : base(false) { }
    public override bool Read() => true;
}
public static class Api {
    public static Item<bool> Keep(Item<bool> value) => value;
    public static Item<Item<bool>> Nested(Item<Item<bool>> value) => value;
}
`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const provider = 'import { Api, Item } from "@tsonic/dotnet/GenericFixture.js";';
  const authored = `${provider}
export function keep(value: Item<boolean>): Item<boolean> { return Api.Keep(value); }
export function nested(value: Item<Item<boolean>>): Item<Item<boolean>> { return Api.Nested(value); }
export function read(value: Item<boolean>): boolean { return value.Read(); }
export function echo(value: Item<string>, input: boolean): boolean { return value.Echo<boolean>(input); }`;
  const result = await compileReflectedSource(authored, ["keep", "nested", "read", "echo"],
    (program, options, target) => {
      const entry = program.index.initialization.external.find(row => row.name === "echo");
      const source = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const [call] = source.mir.blocks.map(block => block.terminator).filter(term => term.kind === "call");
      const { classBindings, methodBindings } = call.callee.resolution.decision.bindings;
      assert.equal(classBindings.length, 1);
      assert.equal(methodBindings.length, 1);
      assert.equal(program.index.types.terms[classBindings[0].type].kind, "string");
      assert.deepEqual(program.index.types.terms[methodBindings[0].type], { kind: "primitive", primitive: "bool" });
      return target.handoff(program, options);
    }, [assembly]);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /global::GenericFixture\.Item<global::GenericFixture\.Item<bool>>/u);
  assert.match(artifact.text, /global::GenericFixture\.Item<string>/u);
  assert.match(artifact.text, /\.Echo<bool>\(/u);
  assert.equal(runNative(artifact, `
    using System;
    var value = new GenericFixture.Item<bool>(false);
    var nested = new GenericFixture.Item<GenericFixture.Item<bool>>(value);
    Console.Write($"{ReferenceEquals(value, Module.keep(value))}:{ReferenceEquals(nested, Module.nested(nested))}:");
    Console.Write($"{Module.read(value)}:{Module.read(new GenericFixture.Override())}:{Module.echo(new GenericFixture.Item<string>("text"), true)}");
  `, { reference: assembly }), "True:True:False:True:True");
  const wrongArgument = await compileReflectedSource(`${provider}
export function invalid(value: Item<string>): Item<boolean> { return Api.Keep(value); }`,
  ["invalid"], () => assert.fail("A crossed native type argument must not reach emission"), [assembly]);
  assert.equal(wrongArgument.kind, "refused");
  assert.equal(wrongArgument.diagnostics[0]?.code.rendered, "TS2345");
});

test("qualified generic static adapters preserve native cells and forward opaque immutable results", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-static-owner-provider-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace StaticOwnerFixture;
public static class Slot<T> {
    public static T Field = default!;
    public static int Reads;
    public static T Observed { get { ++Reads; return Field; } }
    public static T Echo<U>(T value, U received) { Field = value; return Field; }
}
public static class Api {
    public static string? Maybe(bool present) => present ? "ready" : null;
    public static bool Accept(string? value) => value == "ready";
}
`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const { getCompleteDotnetModule } = await import("../fixtures/dotnet-provider/dotnet-provider.helpers.mjs");
  const { createDotnetReflectionTypeDataProvider } = await import("../helpers/dotnet-reflection-provider.mjs");
  const specifier = "@tsonic/dotnet/StaticOwnerFixture.js";
  const provider = createDotnetReflectionTypeDataProvider({ references: [assembly] });
  const module = getCompleteDotnetModule(provider, specifier);
  const owner = module.exports.find(row => row.kind === "type" && row.metadataName === "StaticOwnerFixture.Slot`1");
  assert.ok(owner);
  const adapters = module.exports.filter(row => row.kind === "function" && row.targetBindingId === owner.targetId);
  const getter = adapters.find(row => row.targetName === "Field" && row.signatures[0].parameters.length === 0);
  const setter = adapters.find(row => row.targetName === "Field" && row.signatures[0].parameters.length === 1);
  const observed = adapters.find(row => row.targetName === "Observed");
  const echo = adapters.find(row => row.targetName === "Echo");
  assert.ok(getter && setter && observed && echo);
  const result = await compileReflectedSource(`
import { Api, ${getter.sourceName}, ${setter.sourceName}, ${observed.sourceName}, ${echo.sourceName} } from "${specifier}";
export function read(value: boolean, text: string): boolean {
    ${setter.sourceName}<string>(text);
    ${observed.sourceName}<string>();
    return ${echo.sourceName}<boolean, string>(value, ${getter.sourceName}<string>());
}
export function stored(): string { return ${getter.sourceName}<string>(); }
export function forward(present: boolean): boolean { return Api.Accept(Api.Maybe(present)); }
function through(value: string | undefined): boolean { return Api.Accept(value); }
export function nested(present: boolean): boolean { return through(Api.Maybe(present)); }
`, ["read", "stored", "forward", "nested"], (program, options, target) => {
    for (const adapter of [getter, setter, observed, echo]) {
      const row = program.index.signatures.find(row => row.kind === "api-signature" && row.provider?.exportId === adapter.targetId);
      assert.equal(row.provider.signatureId, adapter.signatures[0].sourceId);
    }
    return target.handoff(program, options);
  }, [assembly]);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /global::StaticOwnerFixture\.Slot<string>\.Field = text;/u);
  assert.match(artifact.text, /string ignoredNative\d+ = global::StaticOwnerFixture\.Slot<string>\.Observed;/u);
  assert.match(artifact.text, /global::StaticOwnerFixture\.Slot<TNative0>\.Echo<TNative1>\(argument0, argument1\)/u);
  assert.equal(runNative(artifact, `
    System.Console.Write($"{Module.read(true, "kept")}:{StaticOwnerFixture.Slot<bool>.Field}:{Module.stored()}:");
    System.Console.Write($"{StaticOwnerFixture.Slot<string>.Reads}:{Module.forward(true)}:{Module.forward(false)}:{Module.nested(true)}:{Module.nested(false)}");
  `, { reference: assembly, nullable: true }), "True:True:kept:1:True:False:True:False");
});

test("a reflected constructor emits one native construction with its selected operands", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-native-constructor-provider-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace ConstructionFixture;
public static class Trace {
    public static string Log = "";
    public static bool Argument() { Log += "A"; return true; }
}
public class Token {
    readonly bool value;
    public Token(bool flag = true) { Trace.Log += "B"; value = flag; }
    public Token(string text) {
        Trace.Log += "S";
        if (text == "fail") throw new System.InvalidOperationException();
        value = text == "yes";
    }
    public bool Read() => value;
}
public struct Bit {
    readonly bool value;
    public Bit(bool flag) => value = flag;
    public bool Read() => value;
}
public class Holder<T> {
    readonly T value;
    public Holder(T input) => value = input;
    public T Read() => value;
}
`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const provider = 'import { Trace, Token, Bit, Holder } from "@tsonic/dotnet/ConstructionFixture.js";';
  const reflection = reflectedOwner("@tsonic/dotnet/ConstructionFixture.js", ["Token", "Bit", "Holder"], [assembly]);
  const result = await compileReflectedSource(`${provider}
export function make(value: boolean): Token { return new Token(value); }
export function defaulted(): Token { return new Token(); }
export function fromText(value: string): Token { return new Token(value); }
export function makeValue(value: boolean): Bit { return new Bit(value); }
export function makeGeneric(value: boolean): Holder<boolean> { return new Holder<boolean>(value); }
export function discard(): void { new Token(Trace.Argument()); }
`, ["make", "defaulted", "fromText", "makeValue", "makeGeneric", "discard"], (program, options, target) => {
    for (const entry of program.index.initialization.external) {
      const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const terms = body.mir.blocks.map(block => block.terminator);
      assert.equal(terms.some(term => term.kind === "allocate-reference"), false);
      const constructors = terms.filter(term => term.kind === "call" && term.callee.kind === "direct"
        && program.index.types.signatures[term.callee.resolution.decision.completion.signature].kind === "construct");
      assert.equal(constructors.length, 1);
      const [constructor] = constructors;
      const { api, completion, parameters } = constructor.callee.resolution.decision;
      assert.equal(api.body, null);
      assert.equal(constructor.receiver, null);
      assert.equal(constructor.unwind.kind, "escape");
      assert.equal(constructor.destination === null, entry.name === "discard");
      if (entry.name === "defaulted") assert.equal(parameters[0].kind, "native-default");
      const { provider } = program.index.signatures.find(row => row.kind === "api-signature" && row.definition === api.declaration
        && row.signature === completion.signature);
      assert.ok(provider.memberId && provider.signatureId);
      const members = reflection.qualifiedMemberSignatures(provider.module.moduleSpecifier, provider.module.providerModuleId,
        provider.exportId, provider.memberId, provider.signatureId);
      assert.deepEqual(members.map(row => row.targetMember.kind), ["constructor"]);
    }
    return target.handoff(program, options);
  }, [assembly]);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /new global::ConstructionFixture\.Holder<bool>\(/u);
  assert.equal(runNative(artifact, `
    using System; using ConstructionFixture;
    Console.Write($"{Module.make(false).Read()}:{Module.defaulted().Read()}:{Module.fromText("yes").Read()}:");
    Console.Write($"{Module.makeValue(true).Read()}:{Module.makeGeneric(false).Read()}:");
    Trace.Log = "";
    Module.discard();
    Console.Write($"{Trace.Log}:");
    try { _ = Module.fromText("fail"); } catch (InvalidOperationException) { Console.Write(Trace.Log); }
  `, { reference: assembly }), "False:True:True:True:False:AB:ABS");
  const rejected = await compileReflectedSource(`${provider}
export function invalid(): Token { return new Token(unresolved); }`, ["invalid"],
  () => assert.fail("A refused constructor operand must not reach emission"), [assembly]);
  assert.equal(rejected.kind, "refused");
  assert.equal(rejected.diagnostics[0]?.code.rendered, "TS2304");
});

test("closed native construction preserves its selected overload after declaring arguments coincide", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-constructor-overloads-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace ConstructorChoiceFixture;
public class Box<T> {
    readonly bool generic;
    public Box(T value) { generic = true; }
    public Box(bool value) { generic = false; }
    public bool Selected() => generic;
}
`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const result = await compileReflectedSource(`
import { Box } from "@tsonic/dotnet/ConstructorChoiceFixture.js";
function open<T>(value: T): Box<T> { return new Box<T>(value); }
function fixed<T>(value: boolean): Box<T> { return new Box<T>(value); }
export function generic(value: boolean): Box<boolean> { return open<boolean>(value); }
export function specific(value: boolean): Box<boolean> { return fixed<boolean>(value); }
export function distinct(value: string): Box<string> { return open<string>(value); }
`, ["generic", "specific", "distinct"], (program, options, target) => {
    const reflection = reflectedOwner("@tsonic/dotnet/ConstructorChoiceFixture.js", ["Box"], [assembly]);
    const forms = program.index.signatures.flatMap(record => {
      if (record.kind !== "api-signature" || record.bindings.kind !== "instantiated" || record.provider === null
        || program.index.types.signatures[record.signature].kind !== "construct") return [];
      const { module, exportId, memberId, signatureId } = record.provider;
      const candidates = reflection.qualifiedMemberSignatures(module.moduleSpecifier, module.providerModuleId, exportId, memberId, signatureId);
      assert.equal(candidates.length, 1);
      return candidates.map(candidate => candidate.targetMember.parameters[0].type.kind);
    });
    assert.deepEqual(forms.sort(), ["source-primitive", "type-parameter", "type-parameter"]);
    return target.handoff(program, options);
  }, [assembly]);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /new global::ConstructorChoiceFixture\.Box<TNative0>\(/u);
  assert.match(artifact.text, /new global::ConstructorChoiceFixture\.Box<string>\(/u);
  assert.equal(runNative(artifact, `System.Console.Write($"{Module.generic(false).Selected()}:{Module.specific(false).Selected()}:{Module.distinct("yes").Selected()}");`,
    { reference: assembly }), "True:False:True");
});

test("a selected native field updates its actual reference or in-place cell", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-native-field-provider-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace FieldFixture;
public class Shared<T> {
    public T Field;
    public T Peer;
    public readonly T ReadOnly;
    public Shared(T input) { Field = input; Peer = input; ReadOnly = input; }
}
public struct Cell<T> {
    public T Field;
}
`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const imports = 'import { type Shared, type Cell } from "@tsonic/dotnet/FieldFixture.js";';
  const result = await compileReflectedSource(`${imports}
export function shared(value: Shared<boolean>, next: boolean): boolean { value.Field = next; return value.Field; }
export function copied(value: Cell<boolean>, next: boolean): boolean { value.Field = next; return value.Field; }
export function peer(value: Shared<boolean>): boolean { return value.Peer; }
`, ["shared", "copied", "peer"], (program, options, target) => {
    const fields = program.modules.flatMap(module => module.bodies).flatMap(row => row.kind !== "selected" ? []
      : row.mir.places.flatMap(place => place.base.kind === "place" && place.base.projection.kind === "field"
        ? [place.base.projection] : []));
    assert.deepEqual(fields.map(field => field.member.decision.location.receiver).sort(),
      ["by-reference", "by-reference", "by-reference", "in-place", "in-place"]);
    assert.equal("nativeFields" in program.index, false);
    assert.equal(fields.some(field => field.provider?.memberId.endsWith("#ReadOnly")), false);
    const actual = fields.find(field => field.provider?.exportId.endsWith("::FieldFixture.Shared`1")
      && field.provider.memberId.endsWith("#Field"));
    assert.equal(actual !== undefined, true);
    const peer = fields.find(field => field.provider?.exportId === actual.provider.exportId
      && field.provider?.memberId.endsWith("#Peer"));
    assert.equal(peer !== undefined, true);
    const receiver = target.handoff;
    const crossed = receiver({ ...program, modules: program.modules.map(module => ({ ...module, bodies: module.bodies.map(row => {
      if (row.kind !== "selected") return row;
      return { ...row, mir: { ...row.mir, places: row.mir.places.map(place => place.base.kind === "place" && place.base.projection === actual
        ? { ...place, base: { ...place.base, projection: { ...actual, provider: peer.provider } } } : place) } };
    }) })) }, options);
    assert.equal(crossed.kind, "refused");
    assert.equal(crossed.diagnostics[0]?.code.rendered, "CSHARP_UNSUPPORTED_SELECTED_OPERATION");
    return receiver(program, options);
  }, [assembly]);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  assert.equal(runNative(result.value.artifacts[0], `
    var shared = new FieldFixture.Shared<bool>(false);
    var cell = new FieldFixture.Cell<bool>();
    System.Console.Write($"{Module.shared(shared, true)}:{shared.Field}:{shared.Peer}:{Module.copied(cell,true)}:{cell.Field}");
  `, { reference: assembly }), "True:True:False:True:False");
  const refused = await compileReflectedSource(`${imports}
export function crossed(value: Shared<boolean>): void { value.Field = unresolved; }`, ["crossed"],
  () => assert.fail("An invalid source field operand must not reach emission"), [assembly]);
  assert.equal(refused.kind, "refused");
  assert.equal(refused.diagnostics[0]?.code.rendered, "TS2304");
});

test("a selected native property invokes its getter and setter on the saved receiver", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-native-property-provider-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace PropertyFixture;
public class Cell {
    public bool Current;
    public Cell(bool initial) { Current = initial; }
    public virtual bool Item { get { Api.Record(2); return Current; } set { Api.Record(4); Current = !value; } }
    public bool Peer { get { Api.Record(5); return !Current; } }
}
public struct Slot<T> { public T Item { get; set; } }
public static class Api {
    public static int Trace;
    public static Cell Selected = new Cell(false);
    public static Cell Other = new Cell(true);
    public static void Record(int step) { Trace = Trace * 10 + step; }
    public static Cell Get() { Record(1); return Selected; }
    public static bool Rhs() { Record(3); Selected = Other; return true; }
}
`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const source = `import { type Cell, type Slot, Api } from "@tsonic/dotnet/PropertyFixture.js";
export function read(value: Cell): boolean { return value.Item; }
export function write(value: Cell, next: boolean): void { value.Item = next; }
export function assign(): boolean { return Api.Get().Item ||= Api.Rhs(); }
export function discard(value: Cell): void { value.Peer; }
export function copied(value: Slot<boolean>): boolean { value.Item = true; return value.Item; }`;
  const result = await compileReflectedSource(source, ["read", "write", "assign", "discard", "copied"], (program, options, target) => {
    const rows = program.index.signatures.filter(row => row.kind === "api-signature" && row.provider?.signatureId === null);
    const peer = rows.filter(row => row.provider.memberId.endsWith("#Peer"));
    assert.deepEqual(peer.map(row => row.ordinal), [0], "reading a property must not open a setter");
    const cell = rows.filter(row => row.provider.exportId.endsWith("::PropertyFixture.Cell") && row.provider.memberId.endsWith("#Item"));
    assert.deepEqual(cell.map(row => row.ordinal).sort(), [0, 1]);
    const setter = program.index.types.signatures[cell.find(row => row.ordinal === 1).signature];
    assert.equal(setter.parameters.length, 1);
    assert.equal(setter.parameters[0].declaration, null, "the ABI value is not an authored parameter");
    const receiver = target.handoff;
    const crossed = receiver({ ...program, index: { ...program.index, signatures: program.index.signatures.map(row =>
      row === cell.find(candidate => candidate.ordinal === 0) ? { ...row, signature: peer[0].signature } : row) } }, options);
    assert.equal(crossed.kind, "refused", "an equal-return peer's signature does not qualify this getter");
    return receiver(program, options);
  }, [assembly]);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  assert.equal(runNative(result.value.artifacts[0], `
    var cell = new PropertyFixture.Cell(true);
    var read = Module.read(cell);
    Module.write(cell, true);
    System.Console.Write($"{read}:{cell.Current}:{PropertyFixture.Api.Trace}|");
    PropertyFixture.Api.Trace = 0;
    var first = new PropertyFixture.Cell(false);
    var second = new PropertyFixture.Cell(true);
    PropertyFixture.Api.Selected = first;
    PropertyFixture.Api.Other = second;
    var assigned = Module.assign();
    System.Console.Write($"{assigned}:{first.Current}:{second.Current}:{PropertyFixture.Api.Trace}|");
    PropertyFixture.Api.Trace = 0;
    var skipped = Module.assign();
    System.Console.Write($"{skipped}:{second.Current}:{PropertyFixture.Api.Trace}|");
    Module.discard(cell);
    var slot = new PropertyFixture.Slot<bool>();
    System.Console.Write($"{PropertyFixture.Api.Trace}:{Module.copied(slot)}:{slot.Item}");
  `, { reference: assembly }), "True:False:24|True:False:True:1234|True:True:12|125:True:False");
});

test("a selected static property has no instance receiver and preserves each reached effect", async tester => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-native-static-property-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `namespace StaticPropertyFixture;
public static class Api {
    private static bool current;
    public static int Trace;
    public static void Reset(bool value) { current = value; Trace = 0; }
    public static bool Mark() { Trace = Trace * 10 + 1; return false; }
    public static bool Ready { get { Trace = Trace * 10 + 2; return current; } set { Trace = Trace * 10 + 4; current = !value; } }
    public static bool Next() { Trace = Trace * 10 + 3; return true; }
    public static bool Peer { get { Trace = Trace * 10 + 5; return !current; } }
}`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const propertyOnly = `import { Api } from "@tsonic/dotnet/StaticPropertyFixture.js";
export function read(): boolean { return Api.Ready; }
export function write(value: boolean): void { Api.Ready = value; }`;
  const { pipelineWiring } = await import(pathToFileURL(resolve(hostRoot, "packages/host/dist/pipeline/wiring.js")));
  const qualify = pipelineWiring.decls.qualifyAccessorArm;
  const inventory = tester.mock.method(pipelineWiring.decls, "membersOf", () => assert.fail("A selected native property does not open a receiver inventory."));
  const arm = tester.mock.method(pipelineWiring.decls, "qualifyAccessorArm", (deps, selection, unit) => qualify({ ...deps, declarations: {
    ...deps.declarations, classDescriptionOf: () => assert.fail("A selected native property does not open a class shape."),
  } }, selection, unit));
  try {
    const direct = await compileReflectedSource(propertyOnly, ["read", "write"], emitScalarTarget, [assembly]);
    assert.equal(direct.kind, "ok", direct.diagnostics[0]?.message);
    assert.deepEqual(arm.mock.calls.map(call => call.arguments[1].role), ["getter", "setter"]);
  } finally {
    arm.mock.restore();
    inventory.mock.restore();
  }
  const source = `${propertyOnly}
export function prefix(): boolean { return (Api.Mark(), Api).Ready; }
export function update(): boolean { return Api.Ready ||= Api.Next(); }
export function discard(): void { Api.Peer; }`;
  const result = await compileReflectedSource(source, ["read", "prefix", "write", "update", "discard"], (program, options, target) => {
    const index = program.index;
    const calls = program.modules.flatMap(module => module.bodies).flatMap(row => row.kind === "selected"
      ? row.mir.blocks.flatMap(block => block.terminator.kind === "call" && block.terminator.callee.kind === "accessor"
        ? [block.terminator] : []) : []);
    assert.equal(calls.length, 6);
    assert.ok(calls.every(call => call.receiver === null && call.arguments.length === (call.callee.role === "getter" ? 0 : 1)));
    const peer = index.signatures.find(row => row.kind === "api-signature" && row.provider?.memberId?.endsWith("#Peer"));
    const own = index.signatures.find(row => row.kind === "api-signature" && row.provider?.memberId?.endsWith("#Ready") && row.ordinal === 0);
    assert.ok(peer && own);
    assert.notEqual(peer.definition, own.definition);
    assert.equal(index.types.signatures[peer.signature].result, index.types.signatures[own.signature].result);
    const crossed = target.handoff({ ...program, index: { ...index, signatures: index.signatures.map(row =>
      row === own ? { ...row, signature: peer.signature } : row) } }, options);
    assert.equal(crossed.kind, "refused");
    return target.handoff(program, options);
  }, [assembly]);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
    StaticPropertyFixture.Api.Reset(false);
    var read = Module.read();
    System.Console.Write($"{read}:{StaticPropertyFixture.Api.Trace}|");
    StaticPropertyFixture.Api.Reset(false);
    var prefixed = Module.prefix();
    System.Console.Write($"{prefixed}:{StaticPropertyFixture.Api.Trace}|");
    StaticPropertyFixture.Api.Reset(false);
    Module.write(false);
    System.Console.Write($"{StaticPropertyFixture.Api.Trace}:{Module.read()}|");
    StaticPropertyFixture.Api.Reset(false);
    var changed = Module.update();
    System.Console.Write($"{changed}:{StaticPropertyFixture.Api.Trace}|");
    StaticPropertyFixture.Api.Reset(true);
    var skipped = Module.update();
    System.Console.Write($"{skipped}:{StaticPropertyFixture.Api.Trace}|");
    Module.discard();
    System.Console.Write(StaticPropertyFixture.Api.Trace);
  `, { reference: assembly }), "False:2|False:12|4:True|True:234|True:2|25");
});

test("reflected arity family applications use the selected declaring type", async tester => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-native-static-family-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `namespace StaticFamilyFixture;
public class Api {
    public static bool Value;
    public static int Trace;
    public static bool Before { get { Trace = Trace * 10 + 1; return false; } }
    public static bool Ready { get { Trace = Trace * 10 + 2; return Value; } set { Trace = Trace * 10 + 4; Value = value; } }
    public static bool Next { get { Trace = Trace * 10 + 3; return true; } }
    public static bool Choose(bool value) { Trace = Trace * 10 + 5; return !value; }
}
public class Api<T> { public static bool Other => false; }`);
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  const source = `import { Api as Family } from "@tsonic/dotnet/StaticFamilyFixture.js";
export function prefixed(): boolean { return (Family.Before, Family).Ready; }
export function update(): boolean { return Family.Ready ||= Family.Next; }
export function call(): boolean { return (Family.Before, Family).Choose(Family.Next); }`;
  const { pipelineWiring } = await import(pathToFileURL(resolve(hostRoot, "packages/host/dist/pipeline/wiring.js")));
  const inventory = tester.mock.method(pipelineWiring.decls, "membersOf", () => assert.fail("A static family application opens no class inventory."));
  const qualify = pipelineWiring.decls.qualifyAccessorArm;
  const arm = tester.mock.method(pipelineWiring.decls, "qualifyAccessorArm", (deps, selection, unit) => qualify({ ...deps, declarations: {
    ...deps.declarations, classDescriptionOf: () => assert.fail("A static family property opens no class description."),
  } }, selection, unit));
  try {
    const result = await compileReflectedSource(source, ["prefixed", "update", "call"], (program, options, target) => {
      const calls = program.modules.flatMap(module => module.bodies).flatMap(row => row.kind === "selected"
        ? row.mir.blocks.flatMap(block => block.terminator.kind === "call" ? [block.terminator] : []) : []);
      const properties = calls.filter(call => call.callee.kind === "accessor");
      const methods = calls.filter(call => call.callee.kind === "direct");
      assert.equal(calls.length, 8);
      assert.equal(properties.length, 7);
      assert.equal(methods.length, 1);
      assert.ok(properties.every(call => call.receiver === null && call.arguments.length === (call.callee.role === "setter" ? 1 : 0)));
      assert.equal(methods[0].receiver, null);
      assert.equal(methods[0].arguments.length, 1);
      return target.handoff(program, options);
    }, [assembly]);
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    assert.ok(arm.mock.calls.every(call => "operand" in call.arguments[1]));
    const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
    assert.equal(runNative(artifact, `
      System.Console.Write($"{Module.prefixed()}:{StaticFamilyFixture.Api.Trace}|");
      StaticFamilyFixture.Api.Trace = 0;
      System.Console.Write($"{Module.update()}:{StaticFamilyFixture.Api.Trace}|");
      StaticFamilyFixture.Api.Trace = 0;
      System.Console.Write($"{Module.update()}:{StaticFamilyFixture.Api.Trace}|");
      StaticFamilyFixture.Api.Trace = 0;
      System.Console.Write($"{Module.call()}:{StaticFamilyFixture.Api.Trace}");
    `, { reference: assembly }), "False:12|True:234|True:2|False:135");
  } finally {
    arm.mock.restore();
    inventory.mock.restore();
  }
});

test("a reflected Task property retains the actual declaring variant and native value", async () => {
  const source = `import { Task } from "@tsonic/dotnet/System.Threading.Tasks.js";
export function read(): Task { return Task.CompletedTask; }`;
  const result = await compileReflectedSource(source, ["read"], (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "read");
    const selected = program.modules.flatMap(module => module.bodies)
      .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const calls = selected.mir.blocks.map(block => block.terminator).filter(end => end.kind === "call");
    assert.equal(calls.length, 1);
    const [{ callee, receiver, arguments: arguments_ }] = calls;
    assert.equal(callee.kind, "accessor");
    assert.equal(callee.role, "getter");
    assert.equal(receiver, null);
    assert.equal(arguments_.length, 0);
    return target.handoff(program, options);
  }, [], { library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /global::System\.Threading\.Tasks\.Task\.CompletedTask/u);
  assert.equal(runNative(artifact, "System.Console.Write(Module.read().IsCompletedSuccessfully);"), "True");
});

test("selected layout operands use the Host's completed values without runtime layout queries", async () => {
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const { layoutInput } = await import(fixtureFiles("front/layout-input.mjs"));
  const fixture = await loadFrontFixture();
  const { create } = layoutInput(fixture);
  const input = create(`
const narrow = make<boolean>({ datalayout: Abi, bytesize: 4, bytealignment: 4, stride: 4, fields: [] });
const wide = make<boolean>({ datalayout: Abi, bytesize: 8, bytealignment: 8, stride: 8, fields: [] });
export function match(expectNarrow:number, expectWide:number):boolean {
  return measure(narrow) === expectNarrow && measure(wide) === expectWide;
}`);
  const result = compileCsharpInput(fixture, selectedPaths, { ...input, snapshot: { ...input.snapshot,
    selection: nativeSelection(defaultOptions), contributions: { ...input.snapshot.contributions,
      externalEntries: [{ module: input.snapshot.entryPoint, name: "match" }] } } }, (program, options, target) => {
    const chapter = program.modules.find(row => row.module === input.snapshot.entryPoint);
    const body = chapter.bodies.find(row => row.kind === "selected" && row.layoutValues !== null);
    assert.deepEqual(body.layoutValues.map(row => row.value).sort((left, right) => Number(left - right)), [4n, 8n]);
    assert.ok(body.layoutValues.every(row => body.mir.constants[row.constant].value.kind === "observation"));
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /4D/u);
  assert.match(artifact.text, /8D/u);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.match(4, 8)}:{Module.match(8, 4)}");'), "True:False");
});

test("a native unsigned layout operand retains its full value on the admitted platform", async () => {
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const { layoutInput } = await import(fixtureFiles("front/layout-input.mjs"));
  const fixture = await loadFrontFixture();
  const { create } = layoutInput(fixture, { nativeFields: true });
  function compileMeasure(size, platform) {
    const input = create(`
import type { nativeUint } from "native:layout";
const described = make<boolean>({ datalayout: Abi, bytesize: ${size}, bytealignment: 1, stride: ${size}, fields: [] });
export function measureNative():nativeUint { return measure(described); }`);
    const options = platform === null ? defaultOptions : { kind: "record", fields: [
      ["properties", { kind: "record", fields: [["PlatformTarget", platform]] }],
    ] };
    return compileCsharpInput(fixture, selectedPaths, { ...input, snapshot: { ...input.snapshot,
      selection: nativeSelection(options), contributions: { ...input.snapshot.contributions,
        externalEntries: [{ module: input.snapshot.entryPoint, name: "measureNative" }] } } }, (program, configured, target) => {
      const body = program.modules.find(row => row.module === input.snapshot.entryPoint).bodies
        .find(row => row.kind === "selected" && row.layoutValues !== null);
      assert.deepEqual(body.layoutValues.map(row => row.value), [size]);
      return target.handoff(program, configured);
    });
  }

  const portable = compileMeasure(4n, null);
  assert.equal(portable.kind, "ok", portable.diagnostics[0]?.message);
  const portableSource = portable.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(portableSource.text, /\(nuint\)4UL/u);
  assert.doesNotMatch(portableSource.text, /unchecked/u);
  const driver = "System.Console.Write(Module.measureNative());";
  assert.equal(runNative(portableSource, driver), "4");

  for (const platform of [null, "x86"]) {
    const narrow = compileMeasure(4294967297n, platform);
    assert.equal(narrow.kind, "refused");
    assert.deepEqual(narrow.diagnostics.map(row => row.code.rendered), ["CSHARP_UNSUPPORTED_SELECTED_OPERATION"]);
    assert.match(narrow.diagnostics[0].message, /return operand/u);
    assert.equal(Object.hasOwn(narrow, "value"), false);
  }

  const wide = compileMeasure(4294967297n, "x64");
  assert.equal(wide.kind, "ok", wide.diagnostics[0]?.message);
  const wideSource = wide.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(wideSource.text, /unchecked\(\(nuint\)4294967297UL\)/u);
  assert.match(wide.value.artifacts.find(row => row.kind === "project").text, /<PlatformTarget>x64<\/PlatformTarget>/u);
  assert.equal(runNative(wideSource, driver, { platform: "x64" }), "4294967297");
});

test("an admitted native platform selects and emits authored signed and unsigned literals at the same width", async () => {
  const platformOptions = platform => ({ kind: "record", fields: [
    ["properties", { kind: "record", fields: [["PlatformTarget", platform]] }],
  ] });
  const imports = 'import type { nint, nuint } from "@tsonic/csharp/types.js";';
  const wideSource = `${imports}
export function signedValue():nint { return -4294967297; }
export function signedLiteral():nint { return 4294967297; }
export function unsignedValue():nuint { return 4294967297; }
export function negate(value:nint):nint { return -value; }`;
  const names = ["signedValue", "signedLiteral", "unsignedValue", "negate"];
  const wide = await compileSource(wideSource, names, emitScalarTarget, platformOptions("x64"));
  assert.equal(wide.kind, "ok", wide.diagnostics[0]?.message);
  const artifact = wide.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /unchecked\(-value\)/u);
  assert.match(artifact.text, /unchecked\(\(nint\)4294967297L\)/u);
  assert.match(artifact.text, /unchecked\(\(nint\)\(-4294967297L\)\)/u);
  assert.match(artifact.text, /unchecked\(\(nuint\)4294967297UL\)/u);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.signedValue()}:{Module.signedLiteral()}:{Module.unsignedValue()}:{Module.negate(nint.MinValue)}");', { platform: "x64" }),
    "-4294967297:4294967297:4294967297:-9223372036854775808");

  const tooWide = await compileSource(wideSource, names, () => assert.fail("A literal outside x86's range reached the receiver."),
    platformOptions("x86"));
  assert.equal(tooWide.kind, "refused");
  assert.deepEqual(tooWide.diagnostics.map(row => row.code.rendered), [
    "TSONIC_NATIVE_STORAGE_LITERAL_INEXACT", "TSONIC_INCOMPATIBLE_NATIVE_FLOW", "TSONIC_INCOMPATIBLE_NATIVE_FLOW",
  ]);
  assert.equal(Object.hasOwn(tooWide, "value"), false);

  const small = await compileSource(`${imports} export function test():nuint { return 4; }`, ["test"], emitScalarTarget, platformOptions("x86"));
  assert.equal(small.kind, "ok", small.diagnostics[0]?.message);
  const smallArtifact = small.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(smallArtifact.text, /\(nuint\)4UL/u);
  assert.doesNotMatch(smallArtifact.text, /unchecked/u);
});

for (const library of ["native", "es5"]) test(`a signed native literal keeps its own carrier on ${library}`, async () => {
  const imports = 'import type { int } from "@tsonic/csharp/types.js";';
  const source = `${imports}
function keep(value: int): int { return value; }
export function direct(): int { return -2147483648; }
export function argument(): int { return keep(-((2147483648))); }
export function negate(value: int): int { return -value; }
export function addNegative(value: int): int { return value + -1; }
export function zeroInteger(): int { return keep(-0); }
export function zeroFloat(): number { return -0; }
export function hexFloat(): number { return -0x2A; }`;
  const result = await compileSource(source, ["direct", "argument", "negate", "addNegative", "zeroInteger", "zeroFloat", "hexFloat"],
    emitScalarTarget, defaultOptions, { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /\(-2147483648\)/u);
  assert.match(artifact.text, /unchecked\(-value\)/u);
  assert.doesNotMatch(artifact.text, /\(long\)|throw|FailFast/u);
  assert.equal(runNative(artifact, `System.Console.Write($"{Module.direct()}:{Module.argument()}:{Module.negate(int.MinValue)}:{Module.addNegative(2)}:{Module.zeroInteger()}:{System.BitConverter.DoubleToInt64Bits(Module.zeroFloat())}:{Module.hexFloat()}");`),
    "-2147483648:-2147483648:-2147483648:1:0:-9223372036854775808:-42");

  for (const written of ["+2147483648", "-2147483649"]) {
    const refused = await compileSource(`${imports} export function read(): int { return ${written}; }`, ["read"],
      () => assert.fail("An unrepresentable signed literal reached emission."), defaultOptions, { library });
    assert.equal(refused.kind, "refused");
    assert.deepEqual(refused.diagnostics.map(row => row.code.rendered), ["TSONIC_NATIVE_STORAGE_LITERAL_INEXACT"]);
    assert.equal(Object.hasOwn(refused, "value"), false);
  }
});

test("portable C# selects authored native integers without pretending to know the platform width", async () => {
  const imports = 'import type { nint, nuint } from "@tsonic/csharp/types.js";';
  const portable = await compileSource(`${imports}
export function signedValue():nint { return 2147483647; }
export function unsignedValue():nuint { return 4294967295; }`, ["signedValue", "unsignedValue"], emitScalarTarget);
  assert.equal(portable.kind, "ok", portable.diagnostics[0]?.message);
  const artifact = portable.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /\(nint\)2147483647L/u);
  assert.match(artifact.text, /\(nuint\)4294967295UL/u);
  assert.doesNotMatch(artifact.text, /unchecked/u);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.signedValue()}:{Module.unsignedValue()}");'), "2147483647:4294967295");

  for (const [carrier, value] of [["nint", "2147483648"], ["nuint", "4294967296"]]) {
    const refused = await compileSource(`${imports} export function large():${carrier} { return ${value}; }`, ["large"],
      () => assert.fail("A value outside the admitted portable domain reached emission."));
    assert.equal(refused.kind, "refused");
    assert.deepEqual(refused.diagnostics.map(row => row.code.rendered), ["TSONIC_INCOMPATIBLE_NATIVE_FLOW"]);
  }
});

for (const library of ["native", "es5"]) test(`portable native-word widening uses the same C# ABI on ${library}`, async () => {
  const source = `import type { int, nint, nuint, ushort, uint } from "@tsonic/csharp/types.js";
export function signed(value:int):nint { return value; }
export function unsigned(value:uint):nuint { return value; }
export function small(value:ushort):nint { return value; }`;
  const result = await compileSource(source, ["signed", "unsigned", "small"], (program, options, target) => {
    const owners = program.index.initialization.external.flatMap(row => row.definitions);
    const conversions = program.modules.flatMap(row => row.bodies).filter(row => row.kind === "selected" && owners.includes(row.tir.owner))
      .flatMap(row => row.mir.blocks.flatMap(block => block.statements.filter(statement => statement.kind === "assign" && statement.value.kind === "convert")
        .map(statement => statement.value.operation.decision)));
    assert.equal(conversions.length, 3);
    assert.ok(conversions.every(row => row.execution.kind === "pure" && row.operation.embedding.conversion === "numeric"
      && row.operation.embedding.check.kind === "none"));
    return target.handoff(program, options);
  }, defaultOptions, { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /\(nint\)value/u);
  assert.match(artifact.text, /\(nuint\)value/u);
  assert.doesNotMatch(artifact.text, /\(double\)|throw|FailFast/u);
  assert.equal(runNative(artifact, `
    nint signed = Module.signed(int.MinValue);
    nuint unsigned = Module.unsigned(uint.MaxValue);
    nint small = Module.small(ushort.MaxValue);
    System.Console.Write(signed.ToString() + ":" + unsigned.ToString() + ":" + small.ToString());
  `, { platform: "x64" }), "-2147483648:4294967295:65535");
});

test("C# emits selected whole-domain integer to binary64 conversions", async () => {
  const source = `import type { uint } from "@tsonic/csharp/types.js";
export function signed(value:int):number { return value; }
export function unsigned(value:uint):number { return value; }`;
  const names = ["signed", "unsigned"];
  const result = await compileSource(source, names, (program, options, target) => {
    const entries = program.index.initialization.external.map(row => row.definitions[0]);
    const selected = program.modules.flatMap(row => row.bodies)
      .filter(row => row.kind === "selected" && entries.includes(row.tir.owner));
    assert.equal(selected.length, 2);
    const conversions = selected.flatMap(row => row.mir.blocks.flatMap(block => block.statements.filter(statement =>
      statement.kind === "assign" && statement.value.kind === "convert").map(statement => statement.value)));
    assert.equal(conversions.length, 2);
    assert.ok(conversions.every(row => row.operation.decision.operation.embedding.conversion === "integer-to-float"
      && row.operation.decision.operation.embedding.check.kind === "none" && row.operand.kind === "place"));
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal([...artifact.text.matchAll(/\(double\)value/gu)].length, 2);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.signed(int.MinValue)}:{Module.unsigned(uint.MaxValue)}");'),
    "-2147483648:4294967295");

  const rejected = await compileSource("export function lossy():number { const value = 9_007_199_254_740_993; return value; }", ["lossy"],
  () => assert.fail("An integer carrier with lossy binary64 values reached C# emission."));
  assert.equal(rejected.kind, "refused");
  assert.deepEqual(rejected.diagnostics.map(row => row.code.rendered), ["TSONIC_INCOMPATIBLE_NATIVE_FLOW"]);
});

test("C# emits fixed integer literals on their selected signed and unsigned carriers", async () => {
  const source = `import type { byte, long, sbyte, short, uint, ulong, ushort } from "@tsonic/csharp/types.js";
export function smallSigned():sbyte { return 127; }
export function smallUnsigned():byte { return 255; }
export function shortSigned():short { return 32767; }
export function shortUnsigned():ushort { return 65535; }
export function unsigned():uint { return 4294967295; }
export function wideSigned():long { return 9223372036854775807n; }
export function wideUnsigned():ulong { return 18446744073709551615n; }`;
  const names = ["smallSigned", "smallUnsigned", "shortSigned", "shortUnsigned", "unsigned", "wideSigned", "wideUnsigned"];
  const result = await compileSource(source, names, emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  for (const [carrier, name] of [["sbyte", "smallSigned"], ["byte", "smallUnsigned"], ["short", "shortSigned"],
    ["ushort", "shortUnsigned"], ["uint", "unsigned"], ["long", "wideSigned"], ["ulong", "wideUnsigned"]]) {
    assert.ok(artifact.text.includes(`public static ${carrier} ${name}()`), name);
  }
  assert.match(artifact.text, /\(sbyte\)127/u);
  assert.match(artifact.text, /4294967295U\b/u);
  assert.match(artifact.text, /18446744073709551615UL\b/u);
  assert.doesNotMatch(artifact.text, /unchecked/u);
  const values = names.map(name => `{Module.${name}()}`).join(":");
  assert.equal(runNative(artifact, `System.Console.Write($"${values}");`),
    "127:255:32767:65535:4294967295:9223372036854775807:18446744073709551615");
});

test("authored classes use native allocation, constructor fields and the selected instance slot", async () => {
  const source = `
class Box { constructor(readonly flag:boolean) {} read():boolean { return this.flag; } }
class Inverter { constructor(readonly flag:boolean) {} read():boolean { return !this.flag; } }
class Fieldless { read(flag:boolean):boolean { return flag; } }
export function direct(flag:boolean):boolean { return new Box(flag).read(); }
export function inverted(flag:boolean):boolean { return new Inverter(flag).read(); }
export function plain(flag:boolean):boolean { return new Fieldless().read(flag); }`;
  const result = await compileSource(source, ["direct", "inverted", "plain"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  for (const name of ["Box", "Inverter", "Fieldless"]) {
    assert.ok(artifact.text.includes(`class ${name}`), name);
    assert.equal([...artifact.text.matchAll(new RegExp(`new global::${name}\\(`, "gu"))].length, 1, name);
  }
  assert.match(artifact.text, /readonly bool flag;/u);
  assert.match(artifact.text, /this\.flag = flag;/u);
  assert.match(artifact.text, /\.read\(/u);
  assert.equal(runNative(artifact,
    'System.Console.Write($"{Module.direct(true)}:{Module.direct(false)}:{Module.inverted(true)}:{Module.plain(false)}");'),
    "True:False:False:False");
});

test("an authored method can keep its name when it also names its declaring source class", async () => {
  const result = await compileSource(`
class Stamp { Stamp(flag:boolean):boolean { return !flag; } }
export function runName(flag:boolean):boolean { return new Stamp().Stamp(flag); }`, ["runName"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /bool Stamp\(/u);
  assert.equal(runNative(artifact, 'System.Console.Write(Module.runName(false));'), "True");
});

test("a field read on a fresh class instance uses its selected field and evaluates its constructor once", async () => {
  const result = await compileReflectedSource(`
import { Console, InvalidOperationException } from "@tsonic/dotnet/System.js";
let entered = false;
class Box {
  constructor(readonly value:boolean) {
    Console.WriteLine("Box");
    entered = !entered;
    if (!value) throw new InvalidOperationException();
  }
}
class Peer { constructor(readonly value:boolean) {} }
class WithDefault { readonly value:boolean = true; }
function make(flag:boolean):Box { return new Box(flag); }
export function read(flag:boolean):boolean { return (new Box(flag)).value; }
export function other(flag:boolean):boolean { return new Peer(!flag).value; }
export function returned(flag:boolean):boolean { return make(flag).value; }
export function fromDefault():boolean { return new WithDefault().value; }
export function after():boolean { return entered; }`, ["read", "other", "returned", "fromDefault", "after"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
System.Console.WriteLine($"{Module.read(true)}:{Module.after()}:{Module.other(true)}");
try { Module.read(false); System.Console.Write(":returned"); }
catch (System.InvalidOperationException) { System.Console.WriteLine($"caught:{Module.after()}"); }
System.Console.Write($"{Module.returned(true)}:{Module.after()}:{Module.fromDefault()}");
`), "Box\nTrue:True:False\nBox\ncaught:False\nBox\nTrue:True:True");
});

test("a selected own-constructor store keeps the authored C# field readonly", async () => {
  const result = await compileSource(`
class Box {
  readonly flag:boolean;
  constructor(flag:boolean) { this.flag = !flag; }
  read():boolean { return this.flag; }
}
export function runReadonly(flag:boolean):boolean { return new Box(flag).read(); }`, ["runReadonly"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /readonly bool flag;/u);
  assert.match(artifact.text, /this\.flag = local\d+;/u);
  assert.equal(runNative(artifact,
    'System.Console.Write($"{Module.runReadonly(false)}:{Module.runReadonly(true)}");'), "True:False");
});

test("selected field initializer bodies run in order on the object under construction", async () => {
  const result = await compileSource(`
let ready = false;
function mark():boolean { ready = true; return true; }
function observe(seed:boolean):boolean { return seed && ready; }
class Implicit {
  readonly first:boolean = mark();
  readonly second:boolean = observe(this.first);
  read():boolean { return this.second; }
}
class Explicit {
  readonly first:boolean = mark();
  readonly second:boolean = observe(this.first);
  constructor(readonly input:boolean) { ready = input; }
  read():boolean { return this.second !== ready; }
}
export function runImplicit():boolean {
  ready = false;
  const first = new Implicit().read();
  ready = false;
  return first && new Implicit().read();
}
export function runExplicit():boolean { ready = false; return new Explicit(false).read(); }`,
  ["runImplicit", "runExplicit"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal([...artifact.text.matchAll(/this\.first =/gu)].length, 2);
  assert.equal([...artifact.text.matchAll(/this\.second =/gu)].length, 2);
  assert.equal([...artifact.text.matchAll(/readonly bool second;/gu)].length, 2);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.runImplicit()}:{Module.runExplicit()}");'), "True:True");
});

test("a failed field initializer skips the remaining selected field bodies", async () => {
  const result = await compileReflectedSource(`
import { InvalidOperationException } from "@tsonic/dotnet/System.js";
let reached = false;
function fails():boolean { throw new InvalidOperationException(); }
function marks():boolean { reached = true; return true; }
class Box {
  readonly first:boolean = fails();
  readonly second:boolean = marks();
}
export function construct():void { new Box(); }
export function laterRan():boolean { return reached; }`, ["construct", "laterRan"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  const output = runNative(artifact, `
try { Module.construct(); System.Console.Write("returned"); }
catch (System.InvalidOperationException) { System.Console.Write(Module.laterRan()); }
`);
  assert.equal(output, "False");
});

test("a native base parameter borrows the same fresh or saved derived object", async () => {
  const result = await compileReflectedSource(`
class Base { constructor(public flag:boolean) {} }
class Derived extends Base { constructor(flag:boolean) { super(flag); } }
function through(value:Base):boolean { value.flag=!value.flag; return value.flag; }
export function direct(flag:boolean):boolean { return through(new Derived(flag)); }
export function saved(flag:boolean):boolean { const same=new Derived(flag); through(same); return same.flag; }`,
    ["direct", "saved"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal([...artifact.text.matchAll(/new global::Derived\(/gu)].length, 2);
  assert.doesNotMatch(artifact.text, /new global::Base\(/u);
  assert.equal(runNative(artifact, `
System.Console.Write($"{Module.direct(true)}:{Module.direct(false)}:{Module.saved(true)}:{Module.saved(false)}");`),
    "False:True:False:True");
});

test("a native virtual slot preserves explicit and implicit overrides through the declaring base", async () => {
  const result = await compileReflectedSource(`
class Base { constructor(readonly flag:boolean) {} read():boolean { return this.flag; } }
class Middle extends Base { constructor(flag:boolean) { super(flag); } }
class Flipped extends Middle {
  constructor(flag:boolean) { super(flag); }
  read():boolean { return !this.flag; }
  own():boolean { return this.flag; }
}
class Echo extends Base { constructor(flag:boolean) { super(flag); } override read():boolean { return this.flag; } }
function through(value:Base):boolean { return value.read(); }
export function flipped(flag:boolean):boolean { const saved=new Flipped(flag); return through(saved); }
export function echo(flag:boolean):boolean { return through(new Echo(flag)); }
export function own(flag:boolean):boolean { return new Flipped(flag).own(); }
`, ["flipped", "echo", "own"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal([...artifact.text.matchAll(/public override bool read\(/gu)].length, 2);
  assert.equal([...artifact.text.matchAll(/public virtual bool read\(/gu)].length, 1);
  assert.match(artifact.text, /public virtual bool own\(/u);
  assert.equal(runNative(artifact, `
System.Console.Write($"{Module.flipped(true)}:{Module.flipped(false)}:{Module.echo(true)}:{Module.echo(false)}:{Module.own(true)}");`),
    "False:True:True:False:True");
});

test("a derived parameter property initializes the selected base cell without hiding a field", async () => {
  const result = await compileReflectedSource(`
class Base { constructor(public flag:boolean) {} }
class Middle extends Base { constructor(flag:boolean) { super(flag); } }
class Derived extends Middle {
  extra:boolean;
  constructor(public override flag:boolean, public readonly other:boolean) { super(!flag); this.extra=this.flag; }
}
export function make(flag:boolean):Derived { return new Derived(flag,!flag); }
export function change(value:Base, flag:boolean):boolean { value.flag=flag; return value.flag; }
export function read(value:Derived):boolean { return value.flag; }`, ["make", "change", "read"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal([...artifact.text.matchAll(/\bpublic bool flag;/gu)].length, 1);
  assert.match(artifact.text, /\bpublic readonly bool other;/u);
  assert.equal(runNative(artifact, `
var value = Module.make(true);
System.Console.Write($"{((Base)value).flag}:{value.other}:{value.extra}:{Module.change(value,false)}:{Module.read(value)}");`),
    "True:False:True:False:False");
});

test("the native compiler rejects a derived write to the actual readonly base field", async () => {
  const result = await compileReflectedSource(`
class Base { constructor(readonly flag:boolean) {} read():boolean { return this.flag; } }
class Derived extends Base { constructor(override readonly flag:boolean) { super(!flag); } }
export function run(flag:boolean):boolean { return new Derived(flag).read(); }`, ["run"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal([...artifact.text.matchAll(/\bpublic readonly bool flag;/gu)].length, 1);
  assert.throws(() => runNative(artifact, "System.Console.Write(Module.run(true));"), error =>
    error.status !== 0 && error.stdout.includes("error CS0191"));
});

test("selected derived field initializers run before the base constructor on the same allocation", async () => {
  const result = await compileReflectedSource(`
import { InvalidOperationException } from "@tsonic/dotnet/System.js";
let called=false;
let entered=false;
let completed=false;
let baseField=false;
function capture():boolean {
  called=!called;
  if (!called) throw new InvalidOperationException();
  return entered;
}
function beginBase():boolean { baseField=!baseField; return called; }
class Base { readonly ready:boolean=beginBase(); constructor(flag:boolean) { entered=this.ready && flag; } }
class Derived extends Base {
  readonly literal:boolean=true;
  readonly before:boolean=capture();
  constructor(flag:boolean) { super(!flag); completed=!completed; }
}
export function run(flag:boolean):boolean { const actual=new Derived(flag); return actual.literal && actual.before; }
export function baseState():boolean { return entered; }
export function fieldState():boolean { return baseField; }
export function bodyState():boolean { return completed; }`, ["run", "baseState", "bodyState", "fieldState"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal([...artifact.text.matchAll(/\bnew global::Derived\(/gu)].length, 1);
  assert.equal(runNative(artifact, `
System.Console.Write($"{Module.run(false)}:{Module.baseState()}:{Module.bodyState()}:");
try { Module.run(true); } catch (System.InvalidOperationException) {
  System.Console.Write($"{Module.baseState()}:{Module.bodyState()}:{Module.fieldState()}:");
}
System.Console.Write($"{Module.run(true)}:{Module.baseState()}:{Module.bodyState()}:{Module.fieldState()}");`),
    "False:True:True:True:True:True:True:False:False:False");
});

for (const library of ["native", "es5"]) test(`base argument effects precede derived fields, including on either argument's exception (${library})`, async () => {
  const source = `
import { InvalidOperationException } from "@tsonic/dotnet/System.js";
let trace="";
function left(value:boolean):boolean { trace=trace+"L"; if (!value) throw new InvalidOperationException(); return !value; }
function right(value:boolean):boolean { trace=trace+"R"; if (!value) throw new InvalidOperationException(); return value; }
function field():boolean { trace=trace+"F"; return true; }
class Base { constructor(public first:boolean, public second:boolean) { trace=trace+"B"; } }
class Plain extends Base { constructor(value:boolean) { super(left(value),right(value)); trace=trace+"P"; } }
class Derived extends Base {
  ready=field();
  saved:boolean;
  constructor(baseArgument2_0:boolean, other:boolean) {
    super(left(baseArgument2_0),right(other)); this.saved=baseArgument2_0; trace=trace+"D";
  }
}
class Child extends Derived {}
export function make(first:boolean,second:boolean):Child { return new Child(first,second); }
export function plain(value:boolean):Plain { return new Plain(value); }
export function take():string { const saved=trace; trace=""; return saved; }`;
  const result = await compileReflectedSource(source, ["make", "plain", "take"], emitScalarTarget, [], { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /private Derived\(/u);
  assert.doesNotMatch(artifact.text, /private (?:Plain|Child)\(/u);
  assert.equal(runNative(artifact, `
var ok = Module.make(true,true);
System.Console.Write($"{Module.take()}:{ok.first}:{ok.second}:{ok.saved}:{ok.ready}|");
try { _ = new Derived(baseArgument2_0:false, other:true); } catch (System.InvalidOperationException) { System.Console.Write(Module.take()+"|"); }
try { _ = new Child(baseArgument2_0:true, other:false); } catch (System.InvalidOperationException) { System.Console.Write(Module.take()+"|"); }
_ = Module.plain(true);
System.Console.Write(Module.take());`), "LRFBD:False:True:True:True|L|LR|LRBP");
});

test("a failing native base operand does not run a derived field or constructor body", async () => {
  const source = `
import type { int } from "@tsonic/csharp/types.js";
let entered=false;
function field():boolean { entered=true; return true; }
class Base { constructor(readonly quotient:int) {} }
class Derived extends Base {
  readonly ready=field();
  constructor(left:int,right:int) {super(left/right);}
}
export function make(left:int,right:int):Derived {return new Derived(left,right);}
export function started():boolean {return entered;}`;
  const result = await compileReflectedSource(source, ["make", "started"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
try { Module.make(1,0); } catch (System.DivideByZeroException) { System.Console.Write(Module.started()+":"); }
try { Module.make(int.MinValue,-1); } catch (System.OverflowException) { System.Console.Write(Module.started()+":"); }
var ok=Module.make(-7,2); System.Console.Write($"{ok.quotient}:{ok.ready}:{Module.started()}");`), "False:False:-3:True:True");
});

test("native construction selects the omitted entry, retaining field and captured default order", async () => {
  const source = `
let trace="";
function field():boolean { trace=trace+"F"; return false; }
function fallback(flag:boolean):boolean { trace=trace+"A"; return !flag; }
class Base {
  readonly ready=field();
  constructor(flag:boolean, readonly value:boolean=fallback(flag), readonly extra?:boolean){ trace=trace+"B"; }
}
class Derived extends Base {
  constructor(flag:boolean){ super(flag); trace=trace+"D"; }
}
class Forward extends Base {}
export function partial(flag:boolean):Base {return new Base(flag);}
export function complete(flag:boolean):Base {return new Base(flag,flag,flag);}
export function derived(flag:boolean):Derived {return new Derived(flag);}
export function inherited(flag:boolean):Forward {return new Forward(flag,flag);}
export function take():string { const saved=trace; trace=""; return saved; }`;
  const result = await compileReflectedSource(source, ["partial","complete","derived","inherited","take"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var a=Module.partial(true); System.Console.Write($"{Module.take()}:{a.value}:{a.extra is null}|");
var b=Module.complete(true); System.Console.Write($"{Module.take()}:{b.value}:{b.extra}|");
var c=Module.derived(false); System.Console.Write($"{Module.take()}:{c.value}:{c.extra is null}|");
var d=Module.inherited(false); System.Console.Write($"{Module.take()}:{d.value}:{d.extra is null}");`),
    "FAB:False:True|FB:True:True|FABD:True:True|FB:False:True");
});

test("a derived constructor resolves omissions before fields and only forwards entries offered by its use or public declaration", async () => {
  const source = `
import { InvalidOperationException } from "@tsonic/dotnet/System.js";
let trace="";
function first(value:boolean):boolean {trace=trace+"A"; if (!value) throw new InvalidOperationException(); return !value;}
function second(value:boolean):boolean {trace=trace+"B"; return !value;}
function field():boolean {trace=trace+"F"; return false;}
class Base {constructor(readonly value:boolean){trace=trace+"C";}}
class Derived extends Base {
  readonly ready=field();
  constructor(flag:boolean, readonly a:boolean=first(flag), readonly b:boolean=second(a), readonly extra?:boolean){
    super(b); trace=trace+"D";
  }
}
class Forward extends Derived {}
export function short(flag:boolean):Forward {return new Forward(flag);}
export function supplied(flag:boolean):Derived {return new Derived(flag, flag);}
export function hidden(flag:boolean):boolean {return short(flag).b && supplied(flag).value;}
export function take():string {const saved=trace; trace=""; return saved;}`;
  const result = await compileReflectedSource(source, ["short","supplied","take"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var a=Module.@short(true);
System.Console.Write($"{Module.take()}:{a.a}:{a.b}:{a.value}:{a.extra is null}|");
try { _=Module.@short(false); } catch(System.InvalidOperationException) { System.Console.Write(Module.take()+"|"); }
var b=Module.supplied(false);
System.Console.Write($"{Module.take()}:{b.a}:{b.value}|{typeof(Derived).GetConstructors().Length}:{typeof(Forward).GetConstructors().Length}|");
var three=new Forward(flag:true,a:false,b:false);
var four=new Derived(flag:false,a:true,b:true,extra:false);
System.Console.Write($"{three.value}:{four.extra}:{Module.take()}");`),
    "ABFCD:False:True:True:True|A|BFCD:False:True|4:4|False:False:FCDFCD");
  const hidden = await compileReflectedSource(source, ["hidden","take"], emitScalarTarget);
  assert.equal(hidden.kind, "ok", hidden.diagnostics[0]?.message);
  assert.equal(runNative(hidden.value.artifacts.find(row => row.path === "Module.cs"), `
System.Console.Write($"{Module.hidden(true)}:{Module.take()}|{typeof(Derived).GetConstructors().Length}:{typeof(Forward).GetConstructors().Length}");`),
    "False:ABFCDBFCD|2:2");
});

test("a derived constructor forwards the updated earlier formal after evaluating its default", async () => {
  const compiled = await compileReflectedSource(`
class Base {constructor(readonly seen:boolean){}}
class Derived extends Base {
  constructor(public flag:boolean, public saved:boolean=(flag=!flag)){super(flag);}
}
export function omitted(flag:boolean):Derived{return new Derived(flag);}
export function provided(flag:boolean):Derived{return new Derived(flag, false);}
`, ["omitted", "provided"], emitScalarTarget);
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var first=Module.omitted(false);
var second=Module.provided(false);
System.Console.Write($"{first.flag}:{first.saved}:{first.seen}|{second.flag}:{second.saved}:{second.seen}");`),
    "True:True:True|False:False:False");
});

test("an authored native interface dispatches the advertised slot on the supplied reference", async () => {
  const result = await compileReflectedSource(`
interface Reader { read(flag:boolean):boolean; spare():boolean; }
class One implements Reader { read(flag:boolean):boolean {return flag;} spare():boolean {return true;} }
class Two implements Reader { read(flag:boolean):boolean {return !flag;} spare():boolean {return false;} }
function through(reader:Reader, flag:boolean):boolean {return reader.read(flag);}
export function same(reader:Reader):Reader {return reader;}
export function one():One {return new One();}
export function run(first:boolean):boolean {
  if (first) return through(new One(),true);
  return through(new Two(),true);
}`, ["one", "same", "run"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /public interface Reader\b/u);
  assert.match(artifact.text, /public class One\s*:\s*global::Reader/u);
  assert.match(artifact.text, /class Two\s*:\s*global::Reader/u);
  assert.equal(runNative(artifact, `
Reader caller = new Caller();
Reader same = Module.same(reader:caller);
System.Console.Write($"{Module.run(true)}:{Module.run(false)}:{object.ReferenceEquals(caller,same)}:{same.read(flag:true)}:{((Reader)Module.one()).spare()}");
sealed class Caller : Reader { public bool read(bool flag) => !flag; public bool spare() => false; }`), "True:False:True:False:True");
});

test("an uncalled interface property is declared without replacing an implementing native field", async () => {
  const compiled = await compileReflectedSource(`
interface Slot { value:boolean; readonly tag:string; }
class Base { constructor(public value:boolean, public readonly tag:string) {} }
class Cell extends Base implements Slot {}
class Lens implements Slot {
  constructor(public held:boolean, public readonly tag:string) {}
  get value():boolean {return !this.held;}
  set value(next:boolean) {this.held=!next;}
}
export function cell(value:boolean):Cell {return new Cell(value,"cell");}
export function lens(value:boolean):Lens {return new Lens(value,"lens");}
export function same(slot:Slot):Slot {return slot;}
`, ["cell", "lens", "same"], emitScalarTarget);
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var cell=Module.cell(false);
ref bool field=ref cell.value;
Slot first=Module.same(cell);
first.value=true;
var lens=Module.lens(true);
Slot second=Module.same(lens);
second.value=true;
System.Console.Write($"{object.ReferenceEquals(first,cell)}:{field}:{first.tag}|{second.value}:{lens.held}:{second.tag}|{typeof(Slot).GetProperty("tag")!.CanWrite}");`),
    "True:True:cell|True:False:lens|False");
});

test("one authored interface property dispatches to storage, accessors and an external implementation", async () => {
  const compiled = await compileReflectedSource(`
interface Slot { value:boolean; }
class Cell implements Slot { constructor(public value:boolean) {} }
class Lens implements Slot {
  constructor(public held:boolean) {}
  get value():boolean {return !this.held;}
  set value(next:boolean) {this.held=!next;}
}
export function update(slot:Slot, next:boolean):boolean {slot.value=next; return slot.value;}
export function cell(value:boolean):Cell {return new Cell(value);}
export function lens(value:boolean):Lens {return new Lens(value);}
`, ["update", "cell", "lens"], emitScalarTarget);
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var cell=Module.cell(false);
ref bool stored=ref cell.value;
var lens=Module.lens(true);
var external=new External();
System.Console.Write($"{Module.update(cell,true)}:{stored}|{Module.update(lens,true)}:{lens.held}|{Module.update(external,false)}:{external.Trace}");
sealed class External : Slot {
  public string Trace="";
  private bool stored;
  public bool value { get { Trace+="G"; return stored; } set { Trace+="S"; stored=value; } }
}`), "True:True|True:False|False:SG");
});

test("a logical interface property write observes the receiver, getter, RHS and setter in source order", async () => {
  const compiled = await compileReflectedSource(`
    interface Flag { value:boolean; }
    export function update(slot:Flag, supply:()=>boolean):boolean {return slot.value ||= supply();}
    export function observe(slot:Flag):void {slot.value;}
  `, ["update", "observe"], emitScalarTarget);
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var probe=new Probe();
bool Supply(){probe.Trace+="R"; return true;}
System.Console.Write($"{Module.update(probe,Supply)}:{probe.Trace}|");
probe.Trace="";
System.Console.Write($"{Module.update(probe,Supply)}:{probe.Trace}|");
probe.Stored=false; probe.Trace="";
var failure=new System.Exception();
try {Module.update(probe,()=>{probe.Trace+="R"; throw failure;});}
catch(System.Exception caught){System.Console.Write($"{object.ReferenceEquals(caught,failure)}:{probe.Trace}|");}
probe.Trace=""; Module.observe(probe); System.Console.Write(probe.Trace);
sealed class Probe : Flag {
  public bool Stored;
  public string Trace="";
  public bool value { get {Trace+="G"; return Stored;} set {Trace+="S"; Stored=value;} }
}`), "True:GRS|True:G|True:GR|G");
});

test("a readonly authored interface property has no setter and keeps its original checker diagnostic", async () => {
  const result = await compileReflectedSource(`
    interface Flag {readonly value:boolean;}
    export function set(slot:Flag):void {slot.value=true;}
  `, ["set"], emitScalarTarget);
  assert.equal(result.kind, "refused");
  assert.deepEqual(result.diagnostics.map(row => row.code.rendered), ["TS2540"]);
});

test("an interface property returns the exact reference supplied to its setter", async () => {
  const result = await compileReflectedSource(`
    interface Item { id():boolean; }
    interface Holder { value:Item; }
    export function exchange(holder:Holder, next:Item):Item {holder.value=next; return holder.value;}
  `, ["exchange"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var next=new Value();
var holder=new Container();
System.Console.Write($"{object.ReferenceEquals(next,Module.exchange(holder,next))}:{holder.Trace}");
sealed class Value : Item {public bool id()=>true;}
sealed class Container : Holder {
  private Item saved=new Value();
  public string Trace="";
  public Item value {get{Trace+="G";return saved;}set{Trace+="S";saved=value;}}
}`), "True:SG");
});

test("an optional interface property returns its native reference or absence unchanged", async () => {
  const result = await compileReflectedSource(`
    interface Item { value:boolean }
    interface Patch { readonly marked?:Item; readonly explicit:Item|undefined }
    export function marked(patch:Patch):Item|undefined { return patch.marked; }
    export function explicit(patch:Patch):Item|undefined { return patch.explicit; }
    export function guarded(patch:Patch|undefined):Item|undefined { return patch?.marked; }
  `, ["marked", "explicit", "guarded"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var patch=new Input();
var item=new Entry();
var first=Module.marked(patch);
var skipped=Module.guarded(null);
var missing=Module.guarded(patch);
patch.Current=item;
var second=Module.marked(patch);
var third=Module.@explicit(patch);
var selected=Module.guarded(patch);
System.Console.Write($"{first is null}:{skipped is null}:{missing is null}:{object.ReferenceEquals(second,item)}:{object.ReferenceEquals(third,item)}:{object.ReferenceEquals(selected,item)}:{patch.Trace}");
sealed class Entry : Item {public bool value {get;set;} }
sealed class Input : Patch {
  public Item? Current;
  public string Trace="";
  public Item? marked {get {Trace+="M";return Current;}}
  public Item? @explicit {get {Trace+="E";return Current;}}
}`, { nullable: true }), "True:True:True:True:True:True:MMMEM");
});

test("an optional member read skips the getter only on absence and retains getter failure", async () => {
  const source = `
    import type { int } from "@tsonic/csharp/types.js";
    interface Payload { readonly value:int }
    interface Patch { readonly nested?:Payload; readonly fallback:int }
    export function read(patch:Patch):int { return patch.nested?.value ?? patch.fallback; }
    export function readZero(patch:Patch):int { return patch.nested?.value ?? (0 as int); }
  `;
  const result = await compileReflectedSource(source, ["read", "readZero"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var patch=new Input();
System.Console.Write($"{Module.read(patch)}:{patch.Take()}|");
System.Console.Write($"{Module.readZero(patch)}:{patch.Take()}|");
patch.Current=new Item(patch);
System.Console.Write($"{Module.read(patch)}:{patch.Take()}|");
patch.Fails=true;
try { Module.read(patch); }
catch (System.InvalidOperationException) { System.Console.Write(patch.Take()); }
sealed class Input : Patch {
  public string Trace="";
  public bool Fails;
  public Payload? Current;
  public Payload? nested {get {Trace+="N";return Current;}}
  public int fallback {get {Trace+="F";return 9;}}
  public string Take() {var value=Trace;Trace="";return value;}
}
sealed class Item(Input input) : Payload {
  public int value {get {input.Trace+="V";if(input.Fails)throw new System.InvalidOperationException();return 0;}}
}`, { nullable: true }), "9:NF|0:N|0:NV|NV");

  const unsafe = await compileReflectedSource(source.replace("patch.nested?.value", "patch.nested.value"), ["read"], () =>
    assert.fail("a source-invalid access must not reach the C# session"));
  assert.equal(unsafe.kind, "refused");
  assert.deepEqual(unsafe.diagnostics.map(row => row.code.rendered), ["TS18048"]);
});

test("a continuous property chain skips its suffix only at an authored guard", async () => {
  const source = `
    export interface User { name: string; }
    export interface MaybeNamed { readonly name: string | undefined; }
    export interface Numbered { readonly values: string[]; }
    export interface Group { readonly user: User; }
    export function size(user: User | undefined): number { return user?.name.length ?? 0; }
    export function guarded(user: MaybeNamed | undefined): number { return user?.name?.length ?? 0; }
    export function arraySize(user: Numbered | undefined): number { return user?.values.length ?? 0; }
    export function member(group: Group | undefined): string { return group?.user.name ?? "missing"; }
  `;
  const result = await compileReflectedSource(source, ["size", "guarded", "arraySize", "member"], (program, options, target) => {
    const bodies = program.modules.flatMap(module => module.bodies).filter(body => body.kind === "selected"
      && body.tir.root.kind === "Block" && body.tir.root.statements.nodes[0]?.kind === "ReturnStatement");
    assert.equal(bodies.length, 4);
    const guards = bodies.map(({ tir, mir }) => {
      const expression = tir.root.statements.nodes[0].expression.left;
      const inner = expression.expression;
      const blocks = mir.blocks.flatMap(({ terminator }) => terminator.kind === "absence-test"
        && (terminator.tir.node === inner.id || terminator.tir.node === expression.id) ? [terminator] : []);
      assert.equal(blocks.some(block => block.tir.node === inner.id), true);
      assert.equal(blocks.some(block => block.tir.node === expression.id), expression.questionDotToken !== null);
      assert.equal(new Set(blocks.map(block => block.absent)).size, 1);
      return blocks.length;
    });
    assert.deepEqual(guards.sort(), [1, 1, 1, 2]);
    return target.handoff(program, options);
  }, [], { library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
    System.Console.Write($"{Module.size(null)}:{Module.size(new Named("name"))}:");
    try { Module.size(new Named(null)); }
    catch (System.NullReferenceException) { System.Console.Write("dereference:"); }
    System.Console.Write($"{Module.guarded(null)}:{Module.guarded(new Named(null))}:{Module.guarded(new Named(""))}:{Module.guarded(new Named("abc"))}:{Named.Reads}:");
    System.Console.Write($"{Module.arraySize(null)}:{Module.arraySize(new Collection())}:{Collection.Reads}:");
    System.Console.Write($"{Module.member(null)}:{Module.member(new Envelope(new Named("nested")))}:{Envelope.Reads}");
    sealed class Named(string? input) : User, MaybeNamed {
      public static int Reads;
      private string? current = input;
      public string name {get {Reads++; return current!;} set {current = value;}}
    }
    sealed class Collection : Numbered {
      public static int Reads;
      public string[] values {get {Reads++; return ["a", "b"];}}
    }
    sealed class Envelope(User item) : Group {
      public static int Reads;
      public User user {get {Reads++; return item;}}
    }
  `, { nullable: true }), "0:4:dereference:0:0:0:3:5:0:2:1:missing:nested:1");

  const broken = await compileReflectedSource(source.replace("user?.name.length", "(user?.name).length"), ["size"],
    () => assert.fail("parentheses cannot join a subsequent access to the chain"), [], { library: "es5" });
  assert.equal(broken.kind, "refused");
  assert.deepEqual(broken.diagnostics.map(row => row.code.rendered), ["TS2532"]);
});

test("a continuous physical field chain retains the declaring slots", async () => {
  const source = `
    export class Leaf { constructor(public label: string) {} }
    export class Root { constructor(public leaf: Leaf) {} }
    export function read(root: Root | undefined): string { return root?.leaf.label ?? "absent"; }
    export function guarded(root: Root | undefined): string { return root?.leaf?.label ?? "absent"; }
  `;
  const result = await compileReflectedSource(source, ["read", "guarded"], (program, options, target) => {
    for (const name of ["read", "guarded"]) {
      const owner = program.index.initialization.external.find(row => row.name === name).definitions[0];
      const { mir } = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === owner);
      const fields = mir.places.filter(place => place.base.kind === "place" && place.base.projection.kind === "field");
      assert.equal(fields.length, 2, name);
      assert.equal(mir.blocks.some(block => block.terminator.kind === "check"), false, name);
    }
    return target.handoff(program, options);
  }, [], { library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
    System.Console.Write($"{Module.read(null)}:{Module.read(new Root(new Leaf("one")))}:");
    try { Module.read(new Root(null!)); }
    catch (System.NullReferenceException) { System.Console.Write("dereference:"); }
    System.Console.Write($"{Module.guarded(null)}:{Module.guarded(new Root(null!))}:{Module.guarded(new Root(new Leaf("two")))}");
  `, { nullable: true }), "absent:one:dereference:absent:absent:two");
});

test("an optional physical field uses one saved receiver and the original native field", async () => {
  const source = `
    import type { int } from "@tsonic/csharp/types.js";
    class Payload { constructor(public value:int) {} }
    class Holder { constructor(public payload:Payload|undefined) {} }
    class Derived extends Payload { constructor(value:int) { super(value); } }
    let calls:int = 0;
    let fallbacks:int = 0;
    function remember(value:Payload|undefined):Payload|undefined { calls = calls + 1; return value; }
    function fallback():int { fallbacks = fallbacks + 1; return 9; }
    export function direct(value:Payload|undefined):int { return value?.value ?? fallback(); }
    export function fromCall(value:Payload|undefined):int { return remember(value)?.value ?? fallback(); }
    export function fromField(holder:Holder):int { return holder.payload?.value ?? fallback(); }
    export function inherited(value:Derived|undefined):int { return value?.value ?? fallback(); }
    export function counts():int { return calls * 10 + fallbacks; }
    export function fromSource(value:Payload|undefined):int { return direct(value); }
  `;
  const reads = ["direct", "fromCall", "fromField", "inherited"];
  const result = await compileReflectedSource(source, [...reads, "counts", "fromSource"], (program, options, target) => {
    const bodies = program.modules.flatMap(module => module.bodies);
    for (const name of reads) {
      const owner = program.index.initialization.external.find(row => row.name === name).definitions[0];
      const entry = bodies.find(row => row.kind === "selected" && row.tir.owner === owner);
      assert.ok(entry, name);
      const { places, blocks } = entry.mir;
      const field = places.find(place => place.base.kind === "place" && place.base.projection.kind === "field"
        && places[place.base.place].base.kind === "checked");
      assert.ok(field, name);
      const view = places[field.base.place];
      const guard = blocks.find(block => block.terminator.kind === "absence-test" && block.terminator.operand.kind === "place"
        && block.terminator.operand.place === view.base.place)?.terminator;
      assert.ok(guard, name);
      const readsField = block => block.statements.some(statement => statement.kind === "assign"
        && (statement.value.kind === "use" || statement.value.kind === "convert")
        && statement.value.operand.kind === "place" && statement.value.operand.place === field.id);
      assert.equal(readsField(blocks[guard.present]), true, name);
      assert.equal(readsField(blocks[guard.absent]), false, name);
      assert.equal(blocks.some(block => block.terminator.kind === "check"), false, name);
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var zero = new Payload(0);
System.Console.Write($"{Module.direct(zero)}:{Module.direct(null)}|");
System.Console.Write($"{Module.fromCall(zero)}:{Module.fromCall(null)}|");
System.Console.Write($"{Module.fromField(new Holder(new Payload(4)))}:{Module.fromField(new Holder(null))}|");
System.Console.Write($"{Module.inherited(new Derived(8))}:{Module.inherited(null)}|");
System.Console.Write($"{Module.fromSource(null)}:{Module.counts()}");
`, { nullable: true }), "0:9|0:9|4:9|8:9|9:25");

  const refused = await compileReflectedSource(source.replace("return value?.value", "return value.value"), ["direct"], () =>
    assert.fail("an unguarded optional field must not reach the native receiver"));
  assert.deepEqual(refused.diagnostics.map(row => row.code.rendered), ["TS18048"]);
});

test("a supplied nominal absence reaches the native formal without selecting its default", async () => {
  const source = `
    import type { int } from "@tsonic/csharp/types.js";
    class Payload { constructor(public value:int) {} }
    let defaults:int = 0;
    function fallback():Payload { defaults = defaults + 1; return new Payload(7); }
    function select(value:Payload|null|undefined = fallback()):int { return value?.value ?? (9 as int); }
    export function omitted():int { return select(); }
    export function suppliedUndefined():int { return select(undefined); }
    export function suppliedNull():int { return select(null); }
    export function count():int { return defaults; }
  `;
  const entries = ["omitted", "suppliedUndefined", "suppliedNull", "count"];
  const result = await compileReflectedSource(source, entries, (program, options, target) => {
    const bodies = program.modules.flatMap(module => module.bodies);
    for (const name of entries.slice(0, 3)) {
      const owner = program.index.initialization.external.find(row => row.name === name).definitions[0];
      const caller = bodies.find(row => row.kind === "selected" && row.tir.owner === owner);
      const calls = caller.mir.blocks.map(block => block.terminator).filter(row => row.kind === "call");
      assert.equal(calls.length, 1, name);
      assert.deepEqual(calls[0].arguments.map(argument => argument.kind), [name === "omitted" ? "omitted" : "value"], name);
      assert.equal(caller.mir.blocks.some(block => block.terminator.kind === "check"), false, name);
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `System.Console.Write($"{Module.suppliedUndefined()}:{Module.suppliedNull()}:{Module.count()}|{Module.omitted()}:{Module.count()}");`,
    { nullable: true }), "9:9:0|7:1");

  const invalid = `
    import type { int } from "@tsonic/csharp/types.js";
    class Payload { constructor(public value:int) {} }
    function select(value:Payload):int { return value.value; }
    export function suppliedUndefined():int { return select(undefined); }
    export function suppliedNull():int { return select(null); }
  `;
  const refused = await compileReflectedSource(invalid, ["suppliedUndefined", "suppliedNull"], () =>
    assert.fail("a supplied absence for a required reference must fail source checking"));
  assert.deepEqual(refused.diagnostics.map(row => [row.code.rendered, row.site.origin.start]), [
    ["TS2345", invalid.indexOf("undefined")], ["TS2345", invalid.indexOf("null")],
  ]);
});

test("a fixed optional formal consumes a constructed argument and its actual reference once", async () => {
  const source = `
    import type { int } from "@tsonic/csharp/types.js";
    let constructed:int = 0;
    class Payload {
      constructor(public value:int) { constructed = constructed + 1; }
    }
    function read(value:Payload|undefined):int { return value?.value ?? (9 as int); }
    export function inline():int { return read(new Payload(7)); }
    export function stored():int {
      const saved = new Payload(11);
      return read(saved);
    }
    export function count():int { return constructed; }
  `;
  const result = await compileReflectedSource(source, ["inline", "stored", "count"], (program, options, target) => {
    const bodies = program.modules.flatMap(module => module.bodies);
    for (const name of ["inline", "stored"]) {
      const owner = program.index.initialization.external.find(row => row.name === name).definitions[0];
      const caller = bodies.find(row => row.kind === "selected" && row.tir.owner === owner);
      const operations = caller.mir.blocks.map(row => row.terminator);
      const [invocation] = operations.filter(row => row.kind === "call" && row.callee.kind === "direct");
      const initializers = operations.filter(row => row.kind === "call" && row.callee.kind === "body");
      assert.equal(initializers.length, name === "stored" ? 1 : 0, name);
      const allocationBody = name === "inline" ? caller : bodies.find(row => row.kind === "selected"
        && row.instance.body === initializers[0].callee.instance.body);
      assert.equal(operations.filter(row => row.kind === "allocate-reference").length, name === "inline" ? 1 : 0, name);
      assert.equal(allocationBody.mir.blocks.filter(row => row.terminator.kind === "allocate-reference").length, 1, name);
      const injections = caller.mir.blocks.flatMap(row => row.statements).filter(row => row.kind === "assign"
        && row.value.kind === "convert" && row.value.operation.decision.operation.embedding.conversion === "optional-injection");
      assert.equal(injections.length, 1, name);
      assert.equal(program.index.types.terms[injections[0].value.to].kind, "optional");
      assert.deepEqual(invocation.arguments, [{ kind: "value", passing: "by-value", operand: { kind: "place", place: injections[0].place } }]);
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `System.Console.Write($"{Module.inline()}:{Module.count()}|{Module.stored()}:{Module.count()}");`,
    { nullable: true }), "7:1|11:2");
});

test("a user utility alias transports its concrete authored native carrier, not its unused type argument", async () => {
  const source = `
    import type { int } from "@tsonic/csharp/types.js";
    import type { OmitThisParameter, Peer } from "./types.js";
    export function localDetached(value:OmitThisParameter<(this: { value:int }) => string>):int { return value; }
    export function nativeNumber(value:Peer<int>):number { return value; }
  `;
  const sources = { "types.d.ts": `
    import type { int } from "@tsonic/csharp/types.js";
    type Native=int;
    export type OmitThisParameter<T> = Native;
    export type Peer<T> = number;
  ` };
  const result = await compileReflectedSource(source, ["localDetached", "nativeNumber"], emitScalarTarget, [], { sources });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /public static int localDetached\(int value\)/u);
  assert.match(artifact.text, /public static double nativeNumber\(double value\)/u);
  assert.equal(runNative(artifact, `System.Console.Write($"{Module.localDetached(-2147483648)}:{Module.nativeNumber(0.5)}");`),
    "-2147483648:0.5");
});

test("NoInfer preserves the selected native argument and the original checker refusal", async () => {
  const source = `
    function choose<C>(value:C, fallback:NoInfer<C>):C { void fallback; return value; }
    export function chooseLiteral():string { return choose("red", "red"); }
  `;
  const result = await compileReflectedSource(source, ["chooseLiteral"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.doesNotMatch(artifact.text, /\bNoInfer\b/u);
  assert.equal(runNative(artifact, "System.Console.Write(Module.chooseLiteral());"), "red");
  const invalid = source.replace("choose<C>", "choose<C extends string>").replace('"red", "red"', '"red", "wrong"');
  const refused = await compileReflectedSource(invalid, ["chooseLiteral"], () =>
    assert.fail("the original checker refusal must precede native emission"));
  assert.deepEqual(refused.diagnostics.map(row => row.code.rendered), ["TS2345"]);
});

test("a derived interface accesses the property declared by its native base interface", async () => {
  const result = await compileReflectedSource(`
    interface BaseSlot { value:boolean; }
    interface Slot extends BaseSlot { tag():boolean; }
    export function exchange(slot:Slot, next:boolean):boolean {slot.value=next;return slot.value;}
  `, ["exchange"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var cell=new External();
Slot selected=cell;
BaseSlot inherited=selected;
System.Console.Write($"{Module.exchange(selected,true)}:{inherited.value}:{cell.Trace}");
sealed class External : Slot {
  private bool current;
  public string Trace="";
  public bool tag()=>false;
  public bool value {get{Trace+="G";return current;}set{Trace+="S";current=value;}}
}`), "True:True:SGG");
});

test("a mapped getter returns its selected nominal reference without a new allocation", async () => {
  const result = await compileReflectedSource(`
    interface Item { readonly value:boolean }
    interface Model { nested:Item; tag:boolean }
    type ReadView = Pick<Partial<Model>, "nested">;
    export function read(view:ReadView):Item|undefined { return view.nested; }
    export function chain(view:ReadView):boolean {
      const selected = view.nested?.value ?? false;
      return selected;
    }
  `, ["read", "chain"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  const shape = /public interface (ObjectShape_[\da-f]+)<Property0>/u.exec(artifact.text)?.[1];
  assert.ok(shape);
  assert.equal(runNative(artifact, `
var view=new View();
var absent=Module.read(view);
var absentChain=Module.chain(view);
var item=new Entry();
view.nested=item;
var present=Module.read(view);
var presentChain=Module.chain(view);
System.Console.Write($"{absent is null}:{object.ReferenceEquals(item,present)}:{absentChain}:{presentChain}:{view.Reads}:{item.Reads}");
sealed class Entry : Item {
  public int Reads;
  public bool value {get {Reads++;return true;}}
}
sealed class View : ${shape}<Item?> {
  private Item? saved;
  public int Reads;
  public Item? nested {get {Reads++;return saved;}set {saved=value;}}
}`, { nullable: true }), "True:True:False:True:4:1");
});

test("an applied generic interface preserves each inherited property type for native callers", async () => {
  const result = await compileReflectedSource(`
    interface Slot<T> { value:T; echo(value:T):T; }
    interface Layer<U> extends Slot<U> {}
    interface Flags extends Layer<boolean> {}
    interface Words extends Layer<string> {}
    export function swapFlag(slot:Flags, next:boolean):boolean {slot.value=next;return slot.value;}
    export function swapWord(slot:Words, next:string):string {slot.value=next;return slot.value;}
    export function echoWord(slot:Slot<string>, value:string):string {return slot.echo(value);}
    export function echoFlag(slot:Flags, value:boolean):boolean {return slot.echo(value);}
  `, ["swapFlag", "swapWord", "echoWord", "echoFlag"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var cell=new External();
System.Console.Write($"{Module.swapFlag(cell,true)}:{Module.swapWord(cell,"native")}:{((Slot<bool>)cell).value}:{Module.echoWord(cell,"TS")}:{Module.echoFlag(cell,true)}");
sealed class External : Flags, Words {
  bool Slot<bool>.value { get; set; }
  string Slot<string>.value { get; set; } = "";
  string Slot<string>.echo(string value)=>value+"!";
  bool Slot<bool>.echo(bool value)=>!value;
}`), "True:native:True:TS!:False");
});

test("a public interface argument exposes the nested nominal even after another application of the same interface", async () => {
  const result = await compileReflectedSource(`
    interface Item { ready():boolean; }
    interface Box<Value> {get():Value;}
    export function flags(box:Box<boolean>):Box<boolean> {return box;}
    export function items(box:Box<Box<Item>>):Box<Box<Item>> {return box;}
  `, ["flags", "items"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var box=new Native<Box<Item>>(new Native<Item>(new Ready()));
System.Console.Write($"{object.ReferenceEquals(box,Module.items(box))}:{Module.items(box).get().get().ready()}:{Module.flags(new Native<bool>(false)).get()}");
sealed class Native<Value>(Value value) : Box<Value> {public Value get()=>value;}
sealed class Ready : Item {public bool ready()=>true;}`), "True:True:False");
});

test("generic member implementations serve independent native class applications", async () => {
  const result = await compileReflectedSource(`
    export class Box<T> {constructor(public value:T){} get():T{return this.value;}}
    export function flag(value:boolean):boolean{return new Box<boolean>(value).get();}
    export function text(value:string):string{return new Box<string>(value).get();}
  `, ["flag", "text"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
Box<long> box=new(value:long.MaxValue);
long number=box.get();
box.value=long.MinValue;
System.Console.Write($"{number}:{box.get()}:{Module.flag(true)}:{Module.text("open")}");`),
    "9223372036854775807:-9223372036854775808:True:open");
});

test("open class defaults and initializers preserve the actual field and virtual receiver", async () => {
  const result = await compileReflectedSource(`
    export class Cell<T> {
      ready:boolean=true;
      constructor(public value:T,public other:T=value){}
      helper():T{return this.other;}
      read():T{return this.helper();}
    }
    export function expose(value:Cell<boolean>):Cell<boolean>{return value;}
  `, ["expose"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var omitted=new Cell<long>(long.MaxValue);
var supplied=new Cell<long>(long.MaxValue,long.MinValue);
Cell<long> derived=new Changed(31);
System.Console.Write($"{omitted.ready}:{omitted.read()}:{supplied.read()}:{derived.read()}");
sealed class Changed(long value):Cell<long>(value){public override long helper()=>other+1;}`),
    "True:9223372036854775807:-9223372036854775808:32");
});

test("an exposed generic override dispatches on its object while super calls its declaring base", async () => {
  const result = await compileReflectedSource(`
    export class Base<T>{read(first:T,second:T):T{return first;}}
    export class Middle<V> extends Base<V>{}
    export class Derived<T> extends Middle<T>{
      read(first:T,second:T):T{return second;}
      original(first:T,second:T):T{return super.read(first,second);}
    }
    export class FlagBase{flag(value:boolean):boolean{return value;}}
    export class Flags<T> extends FlagBase{flag(value:boolean):boolean{return !value;}}
    export function expose(value:Derived<boolean>):Derived<boolean>{return value;}
    export function flags(value:Flags<boolean>):Flags<boolean>{return value;}
  `, ["expose", "flags"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var instance = new Derived<long>();
Base<long> parent = instance;
FlagBase flags = new Flags<string>();
System.Console.Write($"{parent.read(long.MinValue,long.MaxValue)}:{instance.original(long.MinValue,long.MaxValue)}:{flags.flag(true)}:{new FlagBase().flag(true)}");`),
    "9223372036854775807:-9223372036854775808:False:True");
});

test("an open derived constructor forwards its own default before invoking the applied generic base", async () => {
  const result = await compileReflectedSource(`
    export class Base<T>{constructor(public cell:T){}}
    export class Box<T> extends Base<T>{constructor(first:T,second:T=first){super(second);}}
    export function expose(value:Box<boolean>):Box<boolean>{return value;}
  `, ["expose"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
Base<long> omitted = new Box<long>(long.MaxValue);
Base<long> supplied = new Box<long>(long.MaxValue,long.MinValue);
System.Console.Write($"{omitted.cell}:{supplied.cell}");`), "9223372036854775807:-9223372036854775808");
});

test("an open method preserves its own type argument independently of the enclosing class", async () => {
  const result = await compileReflectedSource(`
    export class Box<T>{
      value<U>(first:T,second:U):U{return second;}
      through<V>(first:T,second:V):V{return this.value<V>(first,second);}
    }
    export function expose(box:Box<boolean>):Box<boolean>{return box;}
    export function run():boolean{const box=new Box<boolean>();return box.value<boolean>(false,true);}
  `, ["expose", "run"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var box=new Box<string>();
long integer=box.through<long>("first",long.MaxValue);
string reference=box.value<string>("left","right");
System.Console.Write($"{integer}:{reference}:{Module.run()}");`), "9223372036854775807:right:True");
});

test("only a method binder colliding with an emitted value is renamed, without capturing another binder", async () => {
  const result = await compileReflectedSource(`
    export class Box<U_2>{
      value<U,U_1>(U:U,peer:U_1):U{return U;}
      forward<V>(item:V):V{return this.value<V,boolean>(item,true);}
    }
    export function expose(box:Box<boolean>):Box<boolean>{return box;}
  `, ["expose"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  assert.equal(runNative(result.value.artifacts.find(row => row.path === "Module.cs"), `
var box=new Box<string>();
var types=typeof(Box<>).GetMethod("value")!.GetGenericArguments();
System.Console.Write($"{types[0].Name}:{types[1].Name}:{box.value<long,bool>(U:long.MaxValue,peer:true)}:{box.forward<string>("yes")}");`),
  "U_3:U_1:9223372036854775807:yes");
});

test("a virtual generic method and its lexical base use the same object and different implementations", async () => {
  const result = await compileReflectedSource(`
    export class Base<T>{value<U>(first:T,second:U,other:U):U{return second;}}
    export class Box<T> extends Base<T>{
      value<U>(first:T,second:U,other:U):U{return other;}
      original<U>(first:T,second:U,other:U):U{return super.value<U>(first,second,other);}
    }
    export function expose(value:Box<boolean>):Box<boolean>{return value;}
  `, ["expose"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  assert.equal(runNative(result.value.artifacts.find(row => row.path === "Module.cs"), `
var box=new Box<string>();
Base<string> parent=box;
System.Console.Write($"{parent.value<long>("x",1,2)}:{box.original<long>("x",1,2)}");`), "2:1");
});

test("a non-generic class publishes its uncalled generic method for the native caller", async () => {
  const result = await compileReflectedSource(`
    export class Box{value<U>(item:U):U{return item;}}
    export function expose(value:Box):Box{return value;}
  `, ["expose"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  assert.equal(runNative(result.value.artifacts.find(row => row.path === "Module.cs"),
    "System.Console.Write(new Box().value<long>(long.MaxValue));"), "9223372036854775807");
});

test("a public concrete class exposes its native constructor, field initializer and uncalled method", async () => {
  const result = await compileReflectedSource(`
    export class Box{
      ready:boolean=true;
      constructor(public flag:boolean){}
      read():boolean{if(this.ready)return this.flag;return false;}
    }
    class Peer{read():boolean{return false;}}
    export function expose(value:Box):Box{return value;}
  `, ["expose"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  assert.equal(runNative(result.value.artifacts.find(row => row.path === "Module.cs"), `
var box=new Box(flag:true);
var same=Module.expose(box);
System.Console.Write($"{object.ReferenceEquals(box,same)}:{same.read()}:");
box.ready=false;
System.Console.Write(same.read());`), "True:True:False");
});

test("an external native caller reaches classes through constructor fields, method results and inherited public slots", async () => {
  const result = await compileReflectedSource(`
    class Base{read():boolean{return true;}}
    class Cell extends Base{owner:Box|undefined;}
    class Peer{read():boolean{return false;}}
    class Box{constructor(public cell:Cell){} current(){return this.cell;}}
    export function expose(value:Box):Box{return value;}
  `, ["expose"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  assert.equal(runNative(result.value.artifacts.find(row => row.path === "Module.cs"), `
var cell = new Cell();
var box = Module.expose(new Box(cell:cell));
cell.owner = box;
System.Console.Write($"{box.cell.read()}:{object.ReferenceEquals(cell,box.current())}:{object.ReferenceEquals(box,box.current().owner)}");`),
    "True:True:True");
});

test("an incoming class method dispatches to the native caller's override and preserves its throw", async () => {
  const result = await compileReflectedSource(`
    class Box { read(flag:boolean):boolean{return flag;} }
    class Inverted extends Box { override read(flag:boolean):boolean{return !flag;} }
    function replace(box:Box):boolean{box=new Box(); return box.read(false);}
    export function changed():boolean{return replace(new Inverted());}
    export function run(box:Box,flag:boolean):boolean{return (box.read)(flag);}
  `, ["run", "changed"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  assert.equal(runNative(result.value.artifacts.find(row => row.path === "Module.cs"), `
System.Console.Write($"{Module.changed()}:{Module.run(new Box(),false)}:{Module.run(new Other(),false)}:");
var fault=new System.ArgumentException();
try { _=Module.run(new Throws(fault),false); } catch(System.ArgumentException caught) { System.Console.Write(object.ReferenceEquals(caught,fault)); }
sealed class Other : Box { public override bool read(bool flag) => !flag; }
sealed class Throws(System.ArgumentException fault) : Box { public override bool read(bool flag) => throw fault; }`),
    "False:False:True:True");
});

test("an incoming inherited property invokes the native override with the calculated value and original failure", async () => {
  const result = await compileReflectedSource(`
    class Base {
      held:boolean;
      get enabled():boolean{return this.held;}
      set enabled(value:boolean){this.held=value;}
    }
    class Child extends Base {}
    export function write(box:Child,value:boolean):boolean{box.enabled=value;return box.enabled;}
    export function ensure(box:Child):boolean{return box.enabled ||= true;}
  `, ["write", "ensure"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
#nullable enable
var box=new External();
System.Console.Write($"{Module.write(box,false)}:{box.trace}:");
box.trace=""; System.Console.Write($"{Module.ensure(box)}:{box.trace}:");
box.held=false; box.trace=""; System.Console.Write($"{Module.ensure(box)}:{box.trace}:");
box.trace=""; box.fault=new System.ArgumentException();
try { _=Module.write(box,true); } catch(System.ArgumentException error) { System.Console.Write($"{object.ReferenceEquals(error,box.fault)}:{box.trace}"); }
sealed class External : Child {
  public string trace="";
  public System.ArgumentException? fault;
  public override bool enabled {
    get { trace+="G"; return held; }
    set { trace+=value?"T":"F"; if(fault is not null)throw fault; held=!value; }
  }
}`), "True:FG:True:G:True:GT:True:T");
});

test("a generic method keeps its binder spelling when the same-named source local is not an emitted formal", async () => {
  const result = await compileReflectedSource(`
    class Box{value<U>(arg:U):U{const U=arg;return U;}}
    export function expose(value:Box):Box{return value;}
  `, ["expose"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /\bU value<U>\(U arg\)/u);
  assert.equal(runNative(artifact, "System.Console.Write(Module.expose(new Box()).value<long>(arg:long.MaxValue));"),
    "9223372036854775807");
});

test("placed local expressions use their own class and method type parameters, captures and original receiver", async () => {
  const result = await compileReflectedSource(`
    class Cell<T> {
      constructor(public stored:T){}
      first<U>(U:U, replacement:U):U {const saved=U; U=replacement; return saved;}
      second<U>(ignored:U):T {const saved=this.stored; return saved;}
    }
    export function expose(value:Cell<boolean>):Cell<boolean>{return value;}
  `, ["expose"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  assert.equal(runNative(result.value.artifacts.find(row => row.path === "Module.cs"), `
var cell=new Cell<string>(stored:"own");
var peer=new Cell<string>(stored:"peer");
System.Console.Write($"{cell.first<long>(U:long.MaxValue,replacement:0)}:{cell.second<bool>(true)}:{peer.second<int>(4)}");`),
    "9223372036854775807:own:peer");
});

test("an exposed generic class retains its uncalled members and distinct equal-applied binders", async () => {
  const result = await compileReflectedSource(`
    export class Pair<Left,Right> {
      constructor(public left:Left,public right:Right){}
      second():Right{return this.right;}
      first():Left{return this.left;}
    }
    export function echo(value:Pair<boolean,boolean>):Pair<boolean,boolean>{return value;}
  `, ["echo"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var probe=new Pair<string,long>(left:"a",right:long.MinValue);
string first=probe.first();
long second=probe.second();
var flags=new Pair<bool,bool>(true,false);
System.Console.Write($"{first}:{second}:{object.ReferenceEquals(flags,Module.echo(flags))}");`), "a:-9223372036854775808:True");
});

test("generic class heritage keeps open base arguments and closed native allocation types", async () => {
  const result = await compileReflectedSource(`
    export interface Named<Item> {value:Item[]|undefined;}
    export class Base<Element> {value:Element[]|undefined;}
    export class Middle<T> extends Base<T> implements Named<T> {}
    export class StringBox extends Middle<string> {}
    export function words(text:string[]|undefined):Base<string> {const box=new StringBox(); box.value=text; return box;}
    export function flags(input:boolean[]|undefined):Middle<boolean> {const box=new Middle<boolean>(); box.value=input; return box;}
    export function nameOf(value:Middle<boolean>):Named<boolean> {return value;}
  `, ["words", "flags", "nameOf"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
string[] input={"hello"};
Base<string> words=Module.words(input);
Middle<bool> flags=Module.flags(new bool[]{true});
ref bool[]? field=ref flags.value;
Named<bool> selected=Module.nameOf(flags);
System.Console.Write($"{words is StringBox}:{object.ReferenceEquals(input,((Named<string>)words).value)}:{object.ReferenceEquals(flags,selected)}:{field?[0]}");
selected.value=null;
System.Console.Write($":{field is null}:{Module.flags(null).value is null}");`, { nullable: true }), "True:True:True:True:True:True");
});

test("an inherited constructor forwards the declaring generic formal in the derived scope", async () => {
  const result = await compileReflectedSource(`
    export class Base<T> {constructor(public value:T){} read():T{return this.value;}}
    export class Middle<V> extends Base<V> {}
    export class StringBox extends Middle<string> {}
    export function make(value:string):StringBox{return new StringBox(value);}
  `, ["make"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
string text=Module.make("forwarded").read();
long wide=new Middle<long>(value:long.MaxValue).read();
System.Console.Write($"{text}:{wide}");`), "forwarded:9223372036854775807");
});

test("a class implements an applied interface property with its original native field", async () => {
  const result = await compileReflectedSource(`
    interface Slot<T> {value:T;}
    class Cell implements Slot<boolean> {constructor(public value:boolean){}}
    export function create(flag:boolean):Cell {return new Cell(flag);}
    export function write(slot:Slot<boolean>, value:boolean):boolean {slot.value=value;return slot.value;}
  `, ["create", "write"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var cell=Module.create(false);
ref bool saved=ref cell.value;
Slot<bool> slot=cell;
System.Console.Write($"{Module.write(slot,true)}:{saved}");
saved=false;
System.Console.Write($":{slot.value}");`), "True:True:False");
});

test("a diamond of base interfaces forwards one shared property to the same addressable field", async () => {
  const result = await compileReflectedSource(`
    interface BaseSlot {value:boolean;}
    interface Left extends BaseSlot {}
    interface Right extends BaseSlot {}
    interface Both extends Left,Right {}
    class Cell implements Both { value:boolean=false; }
    export function create():Cell {return new Cell();}
    export function set(slot:Both,next:boolean):void {slot.value=next;}
  `, ["create", "set"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var cell=Module.create();
Both both=cell;
Left left=both;
Right right=both;
ref bool field=ref cell.value;
Module.set(both,true);
System.Console.Write($"{field}:{left.value}:{right.value}|");
right.value=false;
System.Console.Write($"{field}:{left.value}");`), "True:True:True|False:False");
});

test("an inherited interface method dispatches to the original external implementation", async () => {
  const result = await compileReflectedSource(`
    interface Reader {read(flag:boolean):boolean;}
    interface Child extends Reader {peer():boolean;}
    export function run(value:Child,flag:boolean):boolean {return value.read(flag);}
  `, ["run"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var instance=new External();
System.Console.Write($"{Module.run(instance,true)}:{instance.Count}");
sealed class External : Child {
  public int Count;
  bool Reader.read(bool flag){Count++;return !flag;}
  public bool peer()=>true;
}`), "False:1");
});

test("an interface call on an incoming native object uses its declared slot and real exception", async () => {
  const compiled = await compileReflectedSource(`
interface Reader { read(flag:boolean):boolean; echo(value:Reader):Reader; }
export function invoke(reader:Reader, flag:boolean):boolean {return reader.read(flag);}
export function echo(reader:Reader, value:Reader):Reader {return reader.echo(value);}
`, ["invoke", "echo"], emitScalarTarget);
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
var good=new Good();
var bad=new Bad();
System.Console.Write($"{Module.invoke(good,false)}:{good.Count}:{object.ReferenceEquals(Module.echo(good,bad),bad)}|");
try {Module.invoke(bad,true);} catch(System.Exception error){System.Console.Write(object.ReferenceEquals(error,bad.Failure));}
sealed class Good : Reader {public int Count; public bool read(bool flag){Count++; return !flag;} public Reader echo(Reader value)=>value;}
sealed class Bad : Reader {public readonly System.Exception Failure=new(); public bool read(bool flag)=>throw Failure; public Reader echo(Reader value)=>this;}`),
    "True:1:True|True");
});

test("a nominal result returns the original object through its native interface", async () => {
  const result = await compileReflectedSource(`
interface Reader { read():boolean; }
class Base { read():boolean {return true;} }
class One extends Base implements Reader { constructor() {super();} }
class Two implements Reader { read():boolean {return false;} }
export function upcast(value:One):Reader {return value;}
export function make(first:boolean):Reader {
  if (first) return new One();
  return new Two();
}`, ["upcast", "make"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
One saved = new One();
Reader view = Module.upcast(value:saved);
System.Console.Write($"{object.ReferenceEquals(view,saved)}:{view.read()}:{Module.make(true).read()}:{Module.make(false).read()}");`),
    "True:True:True:False");
});

test("authored accessor calls retain native property slots, the setter value and virtual receiver", async () => {
  const result = await compileReflectedSource(`
class Base {
  constructor(public held:boolean) {}
  get enabled():boolean {return this.held;}
  set enabled(next:boolean){this.held=next;}
  read():boolean{return this.enabled;}
}
class Derived extends Base {
  override get enabled():boolean{return !this.held;}
  override set enabled(next:boolean){this.held=!next;}
}
export function make(flag:boolean):Derived {return new Derived(flag);}
export function run(flag:boolean):boolean {const item=new Derived(false); item.enabled=flag; return item.read();}
`, ["run","make"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /public virtual bool enabled\b/u);
  assert.match(artifact.text, /public override bool enabled\b/u);
  assert.equal(runNative(artifact, `Base value=Module.make(true); bool before=value.enabled; value.enabled=true;
Base original=new Base(held:false); original.enabled=true;
System.Console.Write($"{before}:{value.held}:{value.enabled}:{original.held}:{original.read()}:{Module.run(true)}:{Module.run(false)}");`),
    "False:False:True:True:True:True:False");
});

test("discarding an authored getter still executes it and does not expose its private setter", async () => {
  const result = await compileReflectedSource(`
let observed=false;
class Switch {
  constructor(private stored:boolean) {}
  get enabled():boolean {observed=!observed; return this.stored;}
  private set enabled(next:boolean){this.stored=next;}
  setAndRead(next:boolean):boolean {this.enabled=next; this.enabled; return this.stored;}
}
export function run(next:boolean):boolean {return new Switch(false).setAndRead(next);}
export function seen():boolean {return observed;}`, ["run","seen"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /private set\s*\{/u);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.run(true)}:{Module.seen()}:{Module.run(false)}:{Module.seen()}");'),
    "True:True:False:False");
});

test("calling a stored delegate selects the field value before evaluating a mutating argument", async () => {
  const result = await compileReflectedSource(`
class Holder {
  constructor(public callback:(value:boolean)=>boolean) {}
  replace(next:(value:boolean)=>boolean):boolean { this.callback=next; return true; }
}
export function run(first:(value:boolean)=>boolean, next:(value:boolean)=>boolean):boolean {
  const holder = new Holder(first);
  return holder.callback(holder.replace(next));
}`, ["run"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `int firstCalls = 0, nextCalls = 0;
bool result = Module.run(value => { firstCalls++; return value; }, value => { nextCalls++; return !value; });
var original = new System.Exception("original"); bool caught = false;
try { Module.run(value => throw original, value => value); } catch (System.Exception error) { caught = object.ReferenceEquals(error, original); }
System.Console.Write($"{result}:{firstCalls}:{nextCalls}:{caught}");`), "True:1:0:True");
});

test("an external caller supplies the only implementing object through a native parameter", async () => {
  const result = await compileReflectedSource(`
interface Reader { read():boolean; }
class One implements Reader { read():boolean {return true;} }
export function upcast(value:One):Reader { return value; }`, ["upcast"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `One supplied = new One(); Reader answer = Module.upcast(value:supplied);
System.Console.Write($"{answer.read()}:{object.ReferenceEquals(supplied,answer)}");`), "True:True");
});

for (const access of ["this.value", "this.read()"]) test(`an arrow binds its lexical class object for ${access} but not for an independent body`, async () => {
  const compiled = await compileReflectedSource(`
class Dial {
  constructor(public value:boolean) {}
  private read():boolean {return this.value;}
  bound():()=>boolean {return ()=>${access};}
  unbound():()=>boolean {return ():boolean=>true;}
}
export function capture(value:boolean):()=>boolean {return new Dial(value).bound();}
export function constant():()=>boolean {return new Dial(false).unbound();}`, ["capture","constant"], emitScalarTarget);
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `var left=new Dial(false); var right=new Dial(true);
var first=left.bound(); var second=left.bound(); var other=right.bound();
var pure=Module.constant(); bool before=first(); left.value=true;
System.Console.Write($"{before}:{first()}:{other()}:{object.ReferenceEquals(first.Target,left)}:{object.ReferenceEquals(other.Target,right)}:{!object.ReferenceEquals(first,second)}:{pure.Target is null}:{pure()}");`),
    "False:True:True:True:True:True:True:True");
});

test("immutable base views preserve the constructed object and its override on direct and supplied calls", async () => {
  const compiled = await compileReflectedSource(`
class Base { read():boolean {return false;} }
class Child extends Base { override read():boolean {return true;} }
function through(value:Base):boolean {return value.read();}
export function aliased():boolean {
  const child=new Child(); const view:Base=child; const same=view;
  return same.read() && through(same);
}
export function inline():boolean {const view:Base=new Child(); return view.read();}
export function original():boolean {const base=new Base(); return base.read();}
`, ["aliased", "inline", "original"], emitScalarTarget);
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const artifact = compiled.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.aliased()}:{Module.inline()}:{Module.original()}");'), "True:True:False");
});

test("implicit derived constructors forward the selected arguments and keep their own fields", async () => {
  const result = await compileReflectedSource(`
class Base { constructor(public flag:boolean){} }
class Mid extends Base { mark:boolean=true; }
class Child extends Mid { own:boolean=false; }
class Written extends Child { constructor(value:boolean) {super(value);} }
export function make(flag:boolean):Child {return new Child(flag);}
export function written(flag:boolean):Written {return new Written(flag);}`, ["make","written"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `var yes=Module.make(true); var no=new Child(flag:false); var written=Module.written(true);
System.Console.Write($"{yes.flag}:{no.flag}:{no.mark}:{no.own}:{written.flag}:{written.mark}");`), "True:False:True:False:True:True");
});

test("an implicit base runs its field placements once before the written continuation", async () => {
  const result = await compileReflectedSource(`
let derivedStarted:boolean = false;
let baseSawDerived:boolean = false;
let continued:boolean = false;
function enterDerived():boolean {derivedStarted = !derivedStarted; return true;}
function enterBase():boolean {baseSawDerived = derivedStarted; return baseSawDerived;}
class Base { baseValue:boolean = enterBase(); }
class Derived extends Base {
  own:boolean = enterDerived();
  constructor() {super(); continued = this.baseValue;}
}
export function run():boolean {new Derived(); return continued;}
export function started():boolean {return derivedStarted;}`, ["run", "started"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.run()}:{Module.started()}:{Module.run()}:{Module.started()}");'),
    "True:True:False:False");
});

test("a lexical base invocation uses the current object after its real argument completes", async () => {
  const result = await compileReflectedSource(`
import { InvalidOperationException } from "@tsonic/dotnet/System.js";
let evaluated=false;
let entered=false;
function argument(fail:boolean):boolean {
  evaluated=!evaluated;
  if (fail) throw new InvalidOperationException();
  return evaluated;
}
class Base {
  constructor(readonly flag:boolean) {}
  read(value:boolean):boolean { entered=true; return this.value()===value; }
  value():boolean { throw new InvalidOperationException(); }
}
class Middle extends Base { constructor(flag:boolean) { super(flag); } }
class Derived extends Middle {
  constructor(flag:boolean) { super(flag); }
  override read(value:boolean):boolean { return !super.read(argument(value)); }
  override value():boolean { return this.flag; }
}
export function run(flag:boolean, fail:boolean):boolean { return new Derived(flag).read(fail); }
export function argumentState():boolean { return evaluated; }
export function baseState():boolean { return entered; }`, ["run", "argumentState", "baseState"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal([...artifact.text.matchAll(/\bbase\.read\(/gu)].length, 1);
  assert.equal(runNative(artifact, `
try { Module.run(true, true); } catch (System.InvalidOperationException) {
  System.Console.Write($"{Module.argumentState()}:{Module.baseState()}:");
}
System.Console.Write($"{Module.run(true, false)}:{Module.argumentState()}:{Module.baseState()}:{Module.run(true, false)}");`),
    "True:False:True:False:True:False");
});

test("an inherited class uses its native base initializer and continues only after a normal exit", async () => {
  const result = await compileReflectedSource(`
import { InvalidOperationException } from "@tsonic/dotnet/System.js";
let continued = false;
class Base {
  constructor(readonly flag:boolean) { if (flag) throw new InvalidOperationException(); }
  read():boolean { return this.flag; }
}
class Derived extends Base {
  constructor(flag:boolean) { super(!flag); continued = true; }
}
export function run(flag:boolean):boolean { return new Derived(flag).read(); }
export function afterBase():boolean { return continued; }`, ["run", "afterBase"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /class Derived\s*:\s*global::Base/u);
  assert.match(artifact.text, /:\s*base\(!flag\)/u);
  assert.equal([...artifact.text.matchAll(/new global::Derived\(/gu)].length, 1);
  assert.doesNotMatch(artifact.text, /new global::Base\(/u);
  const output = runNative(artifact, `
try { Module.run(false); System.Console.Write("returned"); }
catch (System.InvalidOperationException) { System.Console.Write(Module.afterBase()); }
System.Console.Write($":{Module.run(true)}:{Module.afterBase()}");
`);
  assert.equal(output, "False:False:True");
});

test("a returned native location is evaluated once before later arguments and keeps its access mode", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-managed-location-provider-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace LocationFixture;
public static class Api {
    private static bool left, right, useRight;
    private static int borrows;
    public static void Reset() { left = right = useRight = false; borrows = 0; }
    public static ref bool Borrow() {
       borrows++;
       if (useRight) return ref right;
       return ref left;
    }
    public static ref readonly bool ReadOnly() => ref left;
    public static ref bool BorrowEmpty() { borrows++; return ref System.Runtime.CompilerServices.Unsafe.NullRef<bool>(); }
    public static bool Change(bool value) { useRight = true; return value; }
    public static void Write(ref bool destination, bool value) { destination = value; }
    public static bool Check(in bool source) => source;
    public static bool WroteLeft() => left && !right && borrows == 1;
    public static bool NoBorrow() => borrows == 0;
}
`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const authored = `import { inref } from "@tsonic/csharp/lang.js";
import { Api } from "@tsonic/dotnet/LocationFixture.js";
export function update(perform: boolean, choose: boolean): boolean {
  Api.Reset();
  if (!perform) return Api.NoBorrow();
  Api.Write(Api.Borrow(), Api.Change(choose) ? Api.Change(true) : Api.Change(false));
  return Api.WroteLeft();
}
export function observe(): boolean { return Api.Check(Api.ReadOnly()); }
export function observeMarked(): boolean { return Api.Check(inref(Api.ReadOnly())); }
export function discard(): boolean { Api.Reset(); Api.BorrowEmpty(); return !Api.NoBorrow(); }`;
  const result = await compileReflectedSource(authored, ["update", "observe", "observeMarked", "discard"], (program, options, target) => {
    const reflection = reflectedOwner("@tsonic/dotnet/LocationFixture.js", ["Api"], [assembly]);
    for (const [name, mode, passing] of [["update", "byref-readwrite", "byref-readwrite"], ["observe", "byref-readonly", "byref-readonly"],
      ["observeMarked", "byref-readonly", "byref-readonly"]]) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const locals = body.mir.locals.filter(local => local.role.kind === "returned-location");
      assert.deepEqual(locals.map(local => [local.mode, local.source]), [[mode, null]]);
      const [local] = locals;
      const place = body.mir.places.find(row => row.base.kind === "local" && row.base.local === local.id);
      const calls = body.mir.blocks.map(block => block.terminator).filter(end => end.kind === "call");
      const producer = calls.find(call => call.destination === place.id);
      const consumer = calls.find(call => call.arguments[0]?.kind === "place" && call.arguments[0].place === place.id);
      assert.ok(producer && consumer);
      const mapping = consumer.callee.resolution.decision.parameters[0];
      assert.deepEqual([mapping.kind, mapping.location, mapping.passing, consumer.arguments[0].passing],
        ["returned-location", mode, passing, passing]);
      const { api, completion } = producer.callee.resolution.decision;
      const { provider } = program.index.signatures.find(row => row.kind === "api-signature" && row.definition === api.declaration
        && row.signature === completion.signature);
      assert.equal(reflection.resultLocationOf(provider), mode);
      assert.equal(reflection.resultLocationOf({ ...provider, module: { ...provider.module, providerModuleId: "@tsonic/dotnet/System.js" } }), null);
    }
    return target.handoff(program, options);
  }, [assembly]);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  const slot = /ref bool (local\d+) = ref global::LocationFixture\.Api\.Borrow\(\);/u.exec(artifact.text);
  assert.ok(slot);
  assert.ok(artifact.text.indexOf(".Api.Change(", slot.index) > slot.index);
  assert.ok(artifact.text.includes(`.Api.Write(ref ${slot[1]},`));
  assert.match(artifact.text, /ref readonly bool local\d+ = ref global::LocationFixture\.Api\.ReadOnly\(\)/u);
  assert.match(artifact.text, /^\s*global::LocationFixture\.Api\.BorrowEmpty\(\);$/mu);
  assert.doesNotMatch(artifact.text, /\bunsafe\b|Unsafe\./u);
  assert.equal(runNative(artifact, `using System;
    Console.Write($"{Module.update(false, true)}:{Module.update(true, false)}:{Module.update(true, true)}:{Module.observe()}:{Module.observeMarked()}:{Module.discard()}");`,
  { reference: assembly }), "True:False:True:True:True:True");

  const readonly = await compileReflectedSource(authored.replace("Api.Write(Api.Borrow()", "Api.Write(Api.ReadOnly()"), ["update"],
    () => assert.fail("A readonly returned location cannot reach native emission as writable."), [assembly]);
  assert.equal(readonly.kind, "refused");
  assert.deepEqual(readonly.diagnostics.map(row => row.code.rendered), ["TSONIC_NO_APPLICABLE_NATIVE_CANDIDATE"]);
});

test("a supplied native delegate keeps its identity and actual indirect invocation", async () => {
  const source = `
export function apply(flag: boolean, code: (value: boolean) => boolean): boolean { return code(flag); }
export function notify(flag: boolean, action: (value: boolean) => void): void { action(flag); }`;
  const names = ["apply", "notify"];
  const result = await compileReflectedSource(source, names, (program, options, target) => {
    for (const name of names) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const [call] = body.mir.blocks.map(block => block.terminator).filter(end => end.kind === "call");
      assert.equal(call.callee.kind, "indirect");
      assert.equal(call.unwind.kind, "escape");
      assert.equal(call.arguments.length, 1);
      assert.equal(call.callee.operand.kind, "place");
      assert.equal(program.index.types.terms[body.mir.places[call.callee.operand.place].storage].kind, "callable");
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /global::System\.Func<bool, bool>/u);
  assert.match(artifact.text, /global::System\.Action<bool>/u);
  assert.doesNotMatch(artifact.text, /\b(?:new|unsafe)\b|\.DynamicInvoke\b/u);
  assert.equal(runNative(artifact, `using System;
    int calls = 0;
    Func<bool, bool> invert = value => { ++calls; return !value; };
    Action<bool> observe = value => { if (value) ++calls; };
    Console.Write($"{Module.apply(true, invert)}:{Module.apply(false, invert)}:");
    Module.notify(true, observe);
    var original = new InvalidOperationException();
    try { Module.apply(true, _ => throw original); }
    catch (InvalidOperationException error) { Console.Write($"{ReferenceEquals(error, original)}:{calls}"); }
  `), "False:True:True:3");
});

test("postfix assertions and present reads preserve the actual delegate reference", async () => {
  const result = await compileReflectedSource(`
    type Callback = (arg:boolean)=>boolean;
    export function keep(value:Callback|undefined):Callback { return value!; }
    export function choose(value:Callback|undefined, fallback:Callback):Callback {
      if (value === undefined) return fallback;
      return value!;
    }
    export function invoke(value:Callback|undefined, arg:boolean):boolean {
      if (value === undefined) return false;
      return (value!)(arg);
    }
  `, ["keep", "choose", "invoke"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.doesNotMatch(artifact.text, /GetValueOrDefault|NullReferenceException|DynamicInvoke/u);
  assert.equal(runNative(artifact, `using System;
    int calls = 0;
    Func<bool,bool> fn = value => { ++calls; return !value; };
    Console.Write($"{Module.keep(null) is null}:{ReferenceEquals(fn, Module.keep(fn))}:");
    Console.Write($"{ReferenceEquals(fn, Module.choose(null, fn))}:{ReferenceEquals(fn, Module.choose(fn, null!))}:");
    Console.Write($"{Module.invoke(null, false)}:{Module.invoke(fn, false)}:{calls}");
  `, { nullable: true }), "True:True:True:True:False:True:1");
});

test("an optional delegate is held before arguments and invoked only after they complete", async () => {
  const source = `
    type Callback = (flag:boolean)=>boolean;
    export function call(fn:Callback|undefined, arg:()=>boolean):boolean { return fn!(arg()); }
    export function replace(fn:Callback|undefined, later:Callback):boolean { return fn!((fn=later,true)); }
    export function caught(fn:Callback|undefined, arg:()=>boolean):boolean {
      try { return fn!(arg()); } catch { return false; }
    }
  `;
  const result = await compileReflectedSource(source, ["call", "replace", "caught"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.doesNotMatch(artifact.text, /NullReferenceException|== null|FailFast|DynamicInvoke/u);
  assert.equal(runNative(artifact, `using System;
    int arguments = 0, calls = 0;
    Func<bool> argument = () => { ++arguments; return true; };
    Func<bool,bool> original = value => { ++calls; return !value; };
    Func<bool,bool> later = value => throw new InvalidOperationException("replaced");
    Console.Write($"{Module.call(original, argument)}:{Module.replace(original, later)}:");
    try { Module.call(null, argument); } catch (NullReferenceException) { Console.Write("missing:"); }
    var failure = new InvalidOperationException("arg");
    try { Module.call(null, () => throw failure); } catch (Exception seen) { Console.Write($"{ReferenceEquals(failure, seen)}:"); }
    Console.Write($"{Module.caught(null, argument)}:{arguments}:{calls}");
  `, { nullable: true }), "False:False:missing:True:False:3:2");
  const abort = await compileReflectedSource(source, ["call", "replace", "caught"], emitScalarTarget, [],
    { selectNativeFacts: facts => ({ ...facts, absentAccessFailure: "abort" }) });
  assert.equal(abort.kind, "ok", abort.diagnostics[0]?.message);
  const [aborting] = abort.value.artifacts;
  assert.equal((aborting.text.match(/Environment\.FailFast\(/gu) ?? []).length, 3);
  assert.equal(runNative(aborting, "System.Console.Write(Module.call(arg => !arg, () => false));", { nullable: true }), "True");
});

test("asserted direct, saved and forwarded callees execute the selected native code", async () => {
  const result = await compileReflectedSource(`
    function named(flag:boolean, flip:boolean=false):boolean { return flip ? !flag : flag; }
    function through(code:(flag:boolean)=>boolean, flag:boolean):boolean { return ((code!)!)(flag); }
    export function run(flag:boolean):boolean {
      const saved=(value:boolean):boolean=>!value;
      return (named!)((saved!)(flag)) && (through!)(value=>!value, flag);
    }
  `, ["run"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.doesNotMatch(artifact.text, /DynamicInvoke|NullReferenceException|FailFast/u);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.run(false)}:{Module.run(true)}");'), "True:False");
});

test("a forwarded external callback preserves its arguments and exception across the helper", async () => {
  const result = await compileReflectedSource(`
    function through(code:(v:boolean)=>boolean, flag:boolean):boolean { return code(flag); }
    export function run(flag:boolean, peer:(v:boolean)=>boolean):boolean { return through(peer, flag); }
    export function caught(peer:(v:boolean)=>boolean):boolean { try { return through(peer,true); } catch { return false; } }
  `, ["run", "caught"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal(runNative(artifact, `using System;
    int calls = 0;
    Func<bool,bool> peer = value => { ++calls; return !value; };
    var thrown = new InvalidOperationException();
    Console.Write($"{Module.run(false, peer)}:{Module.run(true, peer)}:{calls}:");
    try { Module.run(false, value => throw thrown); } catch (Exception seen) { Console.Write(ReferenceEquals(thrown, seen)); }
    Console.Write($":{Module.caught(value => value)}:{Module.caught(value => throw thrown)}");
  `, { nullable: true }), "True:False:2:True:True:False");
});

test("singleton-returning delegates call through a boolean formal without an adapter", async () => {
  const result = await compileReflectedSource(`
    function through(code: () => boolean): boolean { return code(); }
    export function yes(): boolean { return through(() => true); }
    export function no(): boolean { return through(() => false); }
  `, ["yes", "no"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /global::System\.Func<bool>/u);
  assert.doesNotMatch(artifact.text, /DynamicInvoke|Convert\.ToBoolean/u);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.yes()}:{Module.no()}");'), "True:False");
});

test("returning a supplied delegate through its equal native ABI preserves reference identity", async () => {
  const source = `
type Original = (original: boolean) => boolean;
export function retain(code: Original): (result: boolean) => boolean { return code; }
export function relay(code: Original, flag: boolean): boolean { return retain(code)(flag); }`;
  const names = ["retain", "relay"];
  const result = await compileReflectedSource(source, names, (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "retain");
    const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const [copy] = body.mir.blocks.flatMap(block => block.statements).filter(statement => statement.kind === "assign" &&
      statement.value.kind === "convert" && statement.value.operation.decision.operation.embedding?.conversion === "callable");
    assert.notEqual(copy.value.operation.decision.operation.from, copy.value.to);
    assert.equal(copy.value.operation.decision.execution.kind, "pure");
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.doesNotMatch(artifact.text, /\b(?:new|unsafe)\b|\.DynamicInvoke\b/u);
  assert.equal(runNative(artifact, `using System;
    int calls = 0;
    Func<bool, bool> invert = value => { ++calls; return !value; };
    Console.Write($"{ReferenceEquals(Module.retain(invert), invert)}:{Module.relay(invert, true)}:{calls}");
  `), "True:False:1");
});

test("authored callable equality distinguishes distinct native delegates with the same invocation list", async () => {
  const result = await compileReflectedSource(`
type Callback = (value: string) => string;
export function same(left: Callback, right: Callback): boolean { return left === right; }
export function different(left: Callback, right: Callback): boolean { return left !== right; }`,
    ["same", "different"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
    static string identity(string value) => value;
    var first = new System.Func<string, string>(identity);
    var sameMethod = new System.Func<string, string>(identity);
    System.Console.Write($"{first == sameMethod}:{Module.same(first, first)}:{Module.same(first, sameMethod)}:{Module.different(first, sameMethod)}");
  `), "True:True:False:True");
});

test("returning a module-stored delegate reuses the original reference across imports", async () => {
  const source = `
import { saved, alias, retain, other } from "./producer.js";
export function first(): (value: string) => string { return retain(); }
export function second(): (value: string) => string { return other(); }
export function invoke(): string { return saved("one") + alias("two"); }`;
  const result = await compileReflectedSource(source, ["first", "second", "invoke"], (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "invoke");
    const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const invocations = body.mir.blocks.map(block => block.terminator).filter(end => end.kind === "call");
    assert.deepEqual(invocations.map(call => call.callee.kind), ["indirect", "indirect"]);
    const cells = body.mir.places.filter(place => place.base.kind === "static");
    assert.equal(cells.length, 2);
    assert.deepEqual(cells.map(place => place.base.definition.split(";").at(-1)).sort(), ["distinct]", "saved]"]);
    return target.handoff(program, options);
  }, [], { sources: { "producer.ts": `
export const saved = (value: string): string => "first:" + value;
const distinct = (value: string): string => "second:" + value;
export { distinct as alias };
export function retain(): (value: string) => string { return saved; }
export function other(): (value: string) => string { return distinct; }` } });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
    var first = Module.first();
    var second = Module.second();
    System.Console.Write($"{object.ReferenceEquals(first, Module.first())}:{object.ReferenceEquals(first, second)}:{first("x")}:{second("x")}:{Module.invoke()}");
  `), "True:False:first:x:second:x:first:onesecond:two");

  const early = `
export const premature: string = read();
const saved = (value: string): string => value;
function read(): string { return saved("early"); }`;
  const refused = await compileReflectedSource(early, ["premature"], () =>
    assert.fail("An early read of a callable cell must not reach emission"));
  assert.equal(refused.kind, "refused");
  assert.deepEqual(refused.diagnostics.map(diagnostic => diagnostic.code.rendered), ["TSONIC_STATIC_READ_BEFORE_INITIALIZATION"]);
  const [diagnostic] = refused.diagnostics;
  assert.equal(diagnostic.site.kind, "source");
  assert.equal(early.slice(diagnostic.site.origin.start, diagnostic.site.origin.start + diagnostic.site.origin.length), "saved");
});

test("saved inferred arrows retain their lexical receiver and their solved native result at invocation", async () => {
  const result = await compileReflectedSource(`
    class Holder {
      flag: boolean = true;
      make() { return () => this.flag; }
    }
    function integerFactory() { return () => 42; }
    function apply<T>(value: T, code: (argument: T) => T): T { return code(value); }
    export function flag(): boolean {
      const holder = new Holder();
      const read = holder.make();
      holder.flag = false;
      return read();
    }
    export function integer() { const read = integerFactory(); return read(); }
    export function flip(value: boolean): boolean { return apply<boolean>(value, (arg: boolean): boolean => !arg); }
  `, ["flag", "integer", "flip"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, 'long exact = Module.integer(); System.Console.Write($"{Module.flag()}:{exact}:{Module.flip(false)}");'), "False:42:True");
});

test("inferred generic results keep the selected argument carrier at each native entry", async () => {
  const result = await compileReflectedSource(`
    function second<Left, Right>(left: Left, right: Right) { return right; }
    export function text(flag: boolean, value: string): string { return second<boolean, string>(flag, value); }
    export function truth(flag: boolean, value: string): boolean { return second<string, boolean>(value, flag); }
  `, ["text", "truth"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
    string text = Module.text(false, "second");
    bool truth = Module.truth(true, "not the result");
    System.Console.Write($"{text}:{truth}");
  `), "second:True");
});

test("generic callbacks use native parameter types from written binders and independent arguments", async () => {
  const result = await compileReflectedSource(`
    function apply<Left, Right>(fn: (input: Right) => Left, value: Right): Left { return fn(value); }
    function pair<T>(first: T, fn: (input: T) => T, last: T): T { return fn(last); }
    export function truth(value: boolean): string { return apply<string, boolean>(input => input ? "on" : "off", value); }
    export function text(value: string): boolean { return apply<boolean, string>(input => input === "on", value); }
    export function reverse(value: boolean): boolean { const next = !value; return pair(value, input => !input, next); }
    export function repeat(value: string): string { return pair(value, input => input + "!", value); }
  `, ["truth", "text", "reverse", "repeat"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /global::System\.Func<bool, string>/u);
  assert.match(artifact.text, /global::System\.Func<string, bool>/u);
  assert.equal(runNative(artifact, `string off = Module.truth(false); bool on = Module.text("on");
    System.Console.Write($"{off}:{on}:{Module.reverse(false)}:{Module.repeat("word")}");
  `), "off:True:False:word!");
});

test("a written native generic argument keeps its carrier in a selected callback signature", async () => {
  const source = `
import type { int } from "@tsonic/csharp/types.js";
function transform<T, U>(value: T, fn: (input: T) => U): U { return fn(value); }
export function text(value: int): string { return transform<int, string>(value, input => \`N=\${input}\`); }
export function decimal(value: number): string { return transform<number, string>(value, input => \`N=\${input}\`); }`;
  const result = await compileReflectedSource(source, ["text", "decimal"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /global::System\.Func<int, string>/u);
  assert.match(artifact.text, /global::System\.Func<double, string>/u);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.text(7)}:{Module.@decimal(2.5)}");'), "N=7:N=2.5");

  const invalid = source.replace("input => `N=${input}`", "(input: string) => input");
  const rejected = await compileReflectedSource(invalid, ["text"], () => assert.fail("a different callback parameter reached C#"));
  assert.equal(rejected.kind, "refused");
  assert.deepEqual(rejected.diagnostics.map(row => row.code.rendered), ["TS2345"]);

  const concatenation = source.replace("input => `N=${input}`", 'input => "N=" + input');
  const mixed = await compileReflectedSource(concatenation, ["text"], () => assert.fail("implicit native string conversion reached C#"));
  assert.equal(mixed.kind, "refused");
  assert.deepEqual(mixed.diagnostics.map(row => row.code.rendered), ["TSONIC_NATIVE_STRING_OPERANDS"]);
});

test("an unwritten generic number binds its supplied native value, not the checker's erased number", async () => {
  const result = await compileReflectedSource(`
    function identity<T>(value:T):T {return value;}
    function second<A,B>(first:A, last:B):B {return last;}
    function pair<T>(first:T, code:(value:T)=>T, last:T):T {return code(last);}
    export function large() {return identity(9007199254740993);}
    export function local() {const value=-42; return identity(value);}
    export function decimalValue() {const value=0.25; return identity(value);}
    export function written() {return identity<number>(42);}
    export function contextual() {const value:number=identity(42); return value;}
    export function other() {return second("not the result", 43);}
    export function callback() {return pair(1, value=>value, 2);}
  `, ["large","local","decimalValue","written","contextual","other","callback"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /global::System\.Func<long, long>/u);
  assert.equal(runNative(artifact, `
    System.Func<long> large = Module.large, local = Module.local, other = Module.other, callback = Module.callback;
    System.Func<double> fraction = Module.decimalValue, written = Module.written, contextual = Module.contextual;
    System.Console.Write($"{large()}:{local()}:{fraction()}:{written()}:{contextual()}:{other()}:{callback()}");
  `), "9007199254740993:-42:0.25:42:42:43:2");
});

test("selected numeric singleton calls retain their native ABI and execute at the original site", async () => {
  const result = await compileReflectedSource(`
    let seen = false;
    function exact():42 {seen=!seen;return 42;}
    function identity<T>(value:T):T {return value;}
    function constrained<T extends number>(value:T):T {return value;}
    export function observed():boolean {return seen;}
    export function saved(){const value=exact();return identity((value));}
    export function nested(){return identity(exact());}
    export function written(){return identity<42>(42);}
    export function bounded(){return constrained(42);}
    export function fromFormal(value:42){return (value);}
  `, ["observed", "saved", "nested", "written", "bounded", "fromFormal"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
    System.Func<double> saved = Module.saved, nested = Module.nested, written = Module.written, bounded = Module.bounded;
    System.Func<double, double> formal = Module.fromFormal;
    System.Console.Write($"{Module.observed()}:{saved()}:{Module.observed()}:{nested()}:{Module.observed()}:{written()}:{bounded()}:{formal(42)}");
  `), "False:42:True:42:False:42:42:42");
  const wrong = await compileReflectedSource("function identity<T>(value:T):T{return value;} export function wrong(){return identity<41>(42);}",
    ["wrong"], () => assert.fail("A different singleton must not reach C# emission"));
  assert.equal(wrong.kind, "refused");
  assert.deepEqual(wrong.diagnostics.map(row => row.code.rendered), ["TS2345"]);
});

test("conditional expressions place only the chosen arm in their common native scalar result", async () => {
  const result = await compileReflectedSource(`
    let called: boolean = false;
    function word(): string { called = true; return "right"; }
    export function text(flag: boolean) { return flag ? "left" : word(); }
    export function observed(): boolean { return called; }
    export function truth(flag: boolean) { return flag ? false : true; }
    export function integer(flag: boolean) { return flag ? 1 : 2; }
    export function real(flag: boolean): number { return flag ? 0.25 : 0.5; }
  `, ["text", "observed", "truth", "integer", "real"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal(runNative(artifact, `
    string left = Module.text(true); bool before = Module.observed();
    string right = Module.text(false); bool after = Module.observed();
    long integer = Module.integer(false); double real = Module.real(true);
    System.Console.Write($"{left}:{before}:{right}:{after}:{Module.truth(false)}:{integer}:{real}");
  `), "left:False:right:True:True:2:0.25");
});

test("inferred callable locals invoke the actual saved delegate after assignment or a call result", async () => {
  const source = `
function select(callback:(input:boolean)=>boolean):(output:boolean)=>boolean {return callback;}
export function local(callback:(input:boolean)=>boolean, flag:boolean):boolean {const saved=callback; return saved(flag);}
export function returned(callback:(flag:boolean)=>boolean, flag:boolean):boolean {const saved=select(callback); return saved(flag);}`;
  const result = await compileReflectedSource(source, ["local", "returned"], (program, options, target) => {
    for (const name of ["local", "returned"]) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const indirect = body.mir.blocks.map(block => block.terminator).filter(end => end.kind === "call" && end.callee.kind === "indirect");
      assert.equal(indirect.length, 1, name);
      assert.equal(indirect[0].callee.operand.kind, "place");
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.doesNotMatch(artifact.text, /new global::System\.Func|\.DynamicInvoke\b/u);
  assert.equal(runNative(artifact, `using System;
    int calls = 0;
    Func<bool,bool> invert = value => { ++calls; return !value; };
    var original = new InvalidOperationException();
    Console.Write($"{Module.local(invert, true)}:{Module.returned(invert, false)}:{calls}:");
    try { Module.returned(_ => throw original, true); }
    catch (InvalidOperationException error) { Console.Write(ReferenceEquals(error, original)); }`), "False:True:2:True");
});

test("an authored managed delegate forms a fresh reference and does not execute its code", async () => {
  const source = `
let recorded: boolean = false;
export function observe(): boolean { return recorded; }
export function create(): (value: boolean) => boolean { return value => { recorded = value; return !value; }; }
export function discard(): boolean { ((value: boolean): boolean => { recorded = value; return value; }); return recorded; }`;
  const result = await compileReflectedSource(source, ["observe", "create", "discard"], (program, options, target) => {
    const bodies = program.modules.flatMap(module => module.bodies).filter(row => row.kind === "selected");
    for (const name of ["create", "discard"]) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const sourceBody = bodies.find(row => row.tir.owner === entry.definitions[0]);
      const allocations = sourceBody.mir.blocks.map(block => block.terminator)
        .filter(end => end.kind === "invoke" && end.operation.decision.operation.kind === "closure-allocate");
      assert.equal(allocations.length, 1, name);
      const [allocation] = allocations;
      const { instance, provided } = allocation.operation.decision.operation;
      const target = bodies.find(row => row.instance.body === instance.body);
      assert.deepEqual(target.instance, instance);
      assert.equal(target.mir.entries.some(entry => entry.provided === provided), true);
      assert.equal(provided, 1);
      assert.deepEqual(allocation.operands, []);
      assert.equal(allocation.unwind.kind, "escape");
      assert.equal(sourceBody.mir.blocks.some(block => block.terminator.kind === "call"), false);
    }
    return target.handoff(program, options);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal([...artifact.text.matchAll(/new global::System\.Func<bool, bool>\(/gu)].length, 2);
  assert.doesNotMatch(artifact.text, /\bunsafe\b|\.DynamicInvoke\b/u);
  assert.equal(runNative(artifact, `using System;
    var first = Module.create();
    var second = Module.create();
    Console.Write($"{ReferenceEquals(first, second)}:{Module.discard()}:{Module.observe()}:");
    Console.Write($"{first(true)}:{Module.observe()}:{second(false)}:{Module.observe()}");
  `), "False:False:False:False:True:True:False");
});

test("managed delegates snapshot their own scalar captures before supplied arguments", async () => {
  const source = `import type { ulong } from "@tsonic/csharp/types.js";
export function make(value: ulong): (extra: ulong) => ulong {
  const left: ulong = value; const right: ulong = 3n;
  return (extra: ulong): ulong => left - right + extra;
}
function read(value: string | ((extra:ulong) => ulong)): ulong { return typeof value === "function" ? value(9n) : 0n; }
export function run():boolean { const left:ulong=20n; const right:ulong=3n; return read((extra:ulong):ulong=>left - right + extra) === 26n; }`;
  const result = await compileReflectedSource(source, ["make", "run"], (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const module = result.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.ok(module);
  assert.match(module.text, /new global::System\.Func<ulong, ulong>\(\w+ => /u);
  assert.doesNotMatch(module.text, /(?<!")\b(?:dynamic|object)\b|\.DynamicInvoke\b/u);
  assert.equal(runNative(module, `using System;
    var first = Module.make(9007199254740993UL);
    var second = Module.make(40UL);
    Console.Write($"{ReferenceEquals(first, second)}:{second(5UL)}:{first(2UL)}:{first(4UL)}:{Module.run()}");
  `, { nullable: true }), "False:42:9007199254740992:9007199254740994:True");
});

test("a managed closure passed as a native formal invokes its own entry", async () => {
  const source = `
function through(flag: boolean, callback: (value: boolean) => boolean): boolean { return callback(flag); }
export function via(flag: boolean): boolean { return through(flag, value => !value); }`;
  const result = await compileReflectedSource(source, ["via"], (program, options, target) =>
    target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal([...artifact.text.matchAll(/new global::System\.Func<bool, bool>\(/gu)].length, 1);
  assert.equal(runNative(artifact, `using System;
    Console.Write($"{Module.via(true)}:{Module.via(false)}");
  `), "False:True");
});

test("selected native nominal formals and results forward the original qualified reference", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-nominal-provider-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace NominalFixture {
    public sealed class Token { public bool Flag; }
    public struct Cell { public bool Flag; }
    public static class Api {
        public static Token Keep(Token value) => value;
        public static object Keep(object value) => new object();
        public static bool Read(Token value) => value.Flag;
    }
}
namespace NominalPeer { public sealed class Token { public bool Flag; } }
`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const source = `
import { Api, type Token, type Cell } from "@tsonic/dotnet/NominalFixture.js";
import type { Token as Peer } from "@tsonic/dotnet/NominalPeer.js";
type Value = Cell;
export function keep(value: Token): Token { return Api.Keep(value); }
export function read(value: Token): boolean { return Api.Read(value); }
export function peer(value: Peer): Peer { return value; }
`;
  const result = await compileReflectedSource(source, ["keep", "read", "peer"], (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "keep");
    const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const [formal] = program.index.types.signatures[body.tir.signature].parameters;
    const carrier = program.index.types.terms[formal.type];
    assert.equal(carrier.kind, "declared");
    const selected = program.index.nativeNominals.find(row => row.definition === carrier.definition);
    const other = program.index.nativeNominals.find(row => row.provider.module.moduleSpecifier === "@tsonic/dotnet/NominalPeer.js");
    const cell = program.index.nativeNominals.find(row => row.provider.exportId.endsWith("::NominalFixture.Cell"));
    assert.equal(selected.holding, "by-reference");
    assert.equal(cell.holding, "in-place");
    assert.equal(other.holding, "by-reference");
    const receiver = target.handoff;
    const crossed = receiver({ ...program, index: { ...program.index, nativeNominals: program.index.nativeNominals.map(row =>
      row === selected ? { ...row, provider: { ...row.provider, module: other.provider.module } } : row) } }, options);
    assert.equal(crossed.kind, "refused");
    assert.equal(Object.hasOwn(crossed, "value"), false);
    return receiver(program, options);
  }, [assembly]);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /global::NominalFixture\.Token keep\(global::NominalFixture\.Token/u);
  assert.match(artifact.text, /global::NominalPeer\.Token peer\(global::NominalPeer\.Token/u);
  assert.match(artifact.text, /global::NominalFixture\.Api\.Keep\(/u);
  assert.doesNotMatch(artifact.text, /\b(?:new|unsafe)\b/u);
  assert.equal(runNative(artifact, `using System;
    var token = new NominalFixture.Token { Flag = true };
    var returned = Module.keep(token);
    var peer = new NominalPeer.Token();
    Console.Write($"{ReferenceEquals(token, returned)}:{Module.read(returned)}:{ReferenceEquals(peer, Module.peer(peer))}");
  `, { reference: assembly }), "True:True:True");
});

test("a selected native instance method uses the saved receiver and CLR virtual dispatch", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-instance-provider-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace InstanceFixture;
public class Token {
    public bool Flag;
    public virtual bool Set(bool value) { Flag = value; return Flag; }
    public bool Set(object value) { Flag = false; return false; }
}
public sealed class Derived : Token {
    public override bool Set(bool value) { Flag = !value; return Flag; }
}
`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const source = `
import type { Token } from "@tsonic/dotnet/InstanceFixture.js";
export function set(value: Token, flag: boolean): boolean { return value.Set(flag); }
export function change(value: Token, other: Token, flag: boolean): boolean {
  let current: Token = value;
  return current.Set((current = other, flag));
}
`;
  const result = await compileReflectedSource(source, ["set", "change"], (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "change");
    const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const [call] = body.mir.blocks.map(block => block.terminator).filter(row => row.kind === "call" && row.receiver !== null && row.callee.kind === "direct");
    assert.equal(call.callee.kind, "direct");
    assert.equal(call.callee.resolution.activation, null);
    assert.equal(call.receiver.kind, "place");
    const { base, storage } = body.mir.places[call.receiver.place];
    assert.equal(body.mir.locals[base.local].role.kind, "temporary");
    const [self] = call.callee.resolution.decision.implementationBindings.selfBindings;
    assert.equal(self.type, storage);
    assert.equal(call.arguments.length, 1);
    assert.equal(call.unwind.kind, "escape");
    return target.handoff(program, options);
  }, [assembly]);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /local\d+\.Set\(flag\)/u);
  assert.doesNotMatch(artifact.text, /\b(?:new|unsafe)\b/u);
  assert.equal(runNative(artifact, `using System;
    var token = new InstanceFixture.Token();
    var derived = new InstanceFixture.Derived();
    Console.Write($"{Module.set(token, true)}:{token.Flag}:{Module.set(derived, true)}:{derived.Flag}:");
    var original = new InstanceFixture.Token();
    var replacement = new InstanceFixture.Token();
    Console.Write($"{Module.change(original, replacement, true)}:{original.Flag}:{replacement.Flag}");
  `, { reference: assembly }), "True:True:False:False:True:True:False");
});

test("native struct copies keep nested references and mutating calls use the selected place", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-struct-provider-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace StructFixture;
public sealed class Token { public bool Flag; }
public struct Cell {
    public int Count;
    public Token Shared;
    public void Act(bool flag) { Count++; Shared.Flag = flag; }
}
public static class Api {
    public static Cell CopyIncrement(Cell cell) { cell.Count++; return cell; }
    public static void Replace(ref Cell cell, Cell replacement) { cell = replacement; cell.Count++; }
    public static void Initialize(out Cell cell, Cell seed) { cell = seed; cell.Count++; }
    public static bool Read(in Cell cell) => cell.Shared.Flag;
}
`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const source = `
import { Api, type Cell } from "@tsonic/dotnet/StructFixture.js";
export function update(value: Cell, flag: boolean): Cell {
  let current: Cell = value;
  current.Act(flag);
  return current;
}
export function copy(value: Cell): Cell { return Api.CopyIncrement(value); }
export function reorder(value: Cell, replacement: Cell, flag: boolean): Cell {
  let current: Cell = value;
  current.Act((current = replacement, flag));
  return current;
}
export function replace(value: Cell, replacement: Cell): Cell {
  let current: Cell = value;
  Api.Replace(current, replacement);
  return current;
}
export function initialize(seed: Cell): Cell {
  let current: Cell;
  Api.Initialize(current, seed);
  return current;
}
export function read(value: Cell): boolean { return Api.Read(value); }
export function keepAfterRead(value: Cell): Cell { Api.Read(value); return value; }
`;
  const { pipelineWiring } = await import(new URL("../pipeline/wiring.js", import.meta.resolve("@tsonic/host")));
  const summaries = [];
  const original = pipelineWiring.summaries.convergeComponent;
  pipelineWiring.summaries.convergeComponent = (...args) => {
    const result = original(...args);
    if (result.kind === "complete") for (const row of result.value) {
      if (row.result.kind === "ok" && !("kind" in row.result.value)) summaries.push(row.result.value);
    }
    return result;
  };
  const result = await compileReflectedSource(source, ["update", "copy", "reorder", "replace", "initialize", "read", "keepAfterRead"], (program, options, target) => {
    for (const name of ["update", "replace", "initialize", "keepAfterRead"]) {
      const [execution] = program.index.initialization.external.find(row => row.name === name).definitions;
      const row = program.modules.flatMap(module => module.bodies).find(body => body.kind === "selected" && body.tir.owner === execution);
      const summary = summaries.find(value => value.key.execution.instance.body === row.tir.body);
      const origins = summary.arena.origins[summary.result];
      if (name === "keepAfterRead") {
        assert.equal(origins.kind, "complete");
        assert.equal(origins.producers.length, 1);
      } else {
        const [call] = row.mir.blocks.map(block => block.terminator).filter(end => end.kind === "call" && end.callee.kind === "direct"
          && end.callee.resolution.activation === null);
        assert.equal(origins.kind, "open");
        assert.equal(origins.boundaries.some(id => {
          const boundary = summary.arena.boundaries[id];
          return boundary.kind === "opaque-invocation" && boundary.at.kind === "node" && boundary.at.node.kind === "body"
            && boundary.at.node.value.body === call.tir.body && boundary.at.node.value.node === call.tir.node;
        }), true, name);
      }
    }
    const entry = program.index.initialization.external.find(row => row.name === "update");
    const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const [method] = body.mir.blocks.map(block => block.terminator).filter(row => row.kind === "call" && row.receiver !== null);
    assert.equal(method.receiver.kind, "place");
    const place = body.mir.places[method.receiver.place];
    const selected = body.tir.root.statements.nodes.find(row => row.kind === "ExpressionStatement" && row.expression.id === method.tir.node);
    assert.equal(selected.expression.tsonic.application.decision.receiver.kind, "bound-place");
    assert.equal(selected.expression.tsonic.application.decision.receiver.carrier, place.storage);
    const local = place.base.local;
    assert.equal(body.mir.locals[local].role.kind, "user");
    return target.handoff(program, options);
  }, [assembly]).finally(() => { pipelineWiring.summaries.convergeComponent = original; });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /global::StructFixture\.Api\.CopyIncrement\(value\)/u);
  assert.match(artifact.text, /local\d+\.Act\(/u);
  assert.match(artifact.text, /global::StructFixture\.Api\.Replace\(ref local\d+, replacement\)/u);
  assert.match(artifact.text, /global::StructFixture\.Api\.Initialize\(out local\d+, seed\)/u);
  assert.match(artifact.text, /global::StructFixture\.Api\.Read\(in value\)/u);
  assert.doesNotMatch(artifact.text, /\b(?:new|unsafe)\b/u);
  assert.equal(runNative(artifact, `using System;
    var initial = new StructFixture.Cell { Count = 7, Shared = new StructFixture.Token() };
    var other = new StructFixture.Cell { Count = 2, Shared = new StructFixture.Token() };
    var updated = Module.update(initial, true);
    var copied = Module.copy(initial);
    var reordered = Module.reorder(initial, other, true);
    Console.Write($"{initial.Count}:{updated.Count}:{copied.Count}:{other.Count}:{reordered.Count}:");
    Console.Write($"{initial.Shared.Flag}:{other.Shared.Flag}:{ReferenceEquals(initial.Shared, updated.Shared)}:");
    var replaced = Module.replace(initial, other);
    var initialized = Module.initialize(initial);
    Console.Write($"{replaced.Count}:{initialized.Count}:{ReferenceEquals(replaced.Shared, other.Shared)}:{Module.read(initialized)}:{Module.keepAfterRead(initial).Count}");
  `, { reference: assembly }), "7:8:8:2:3:True:True:True:3:8:True:True:7");
  const failing = await compileReflectedSource(`
import { Api, type Cell } from "@tsonic/dotnet/StructFixture.js";
export function beforeWrite(seed: Cell): Cell {
  let current: Cell;
  try { Api.Initialize(current, seed); } catch { return current; }
  return seed;
}`, ["beforeWrite"], () => assert.fail("The unwind must not acquire the normal out initialization."), [assembly]);
  assert.equal(failing.kind, "refused");
  assert.equal(failing.diagnostics.some(row => row.code.rendered === "TSONIC_READ_BEFORE_INITIALIZATION"), true);
});

test("a value read of a native ref return precedes the later store without a pointer conversion", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-reference-result-provider-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace ReferenceFixture;
public static class Api {
    private static bool value;
    public static ref readonly bool Read() => ref value;
    public static ref bool Mutable() => ref value;
    public static void Update(bool flag) { value = flag; }
}
`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const source = `
import { Api } from "@tsonic/dotnet/ReferenceFixture.js";
export function read(flag: boolean): boolean {
  Api.Update(!flag); const snapshot: boolean = Api.Read(); Api.Update(flag); return snapshot;
}
export function mutable(flag: boolean): boolean {
  Api.Update(!flag); const snapshot: boolean = Api.Mutable(); Api.Update(flag); return snapshot;
}
`;
  const result = await compileReflectedSource(source, ["read", "mutable"], (program, options, target) => {
    const reflection = reflectedOwner("@tsonic/dotnet/ReferenceFixture.js", ["Api"], [assembly]);
    const modes = [];
    for (const row of program.index.signatures) {
      const identity = row.kind === "api-signature" ? row.provider : null;
      if (identity?.memberId == null || identity.signatureId == null) continue;
      const [selected] = reflection.qualifiedMemberSignatures(identity.module.moduleSpecifier, identity.module.providerModuleId,
        identity.exportId, identity.memberId, identity.signatureId);
      if (selected?.targetMember.csharpReturnPassing !== undefined) modes.push(selected.targetMember.csharpReturnPassing);
    }
    assert.deepEqual(modes.toSorted(), ["byref-readonly", "byref-readwrite"]);
    return target.handoff(program, options);
  }, [assembly]);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /local\d+ = global::ReferenceFixture\.Api\.Read\(\);/u);
  assert.match(artifact.text, /local\d+ = global::ReferenceFixture\.Api\.Mutable\(\);/u);
  assert.doesNotMatch(artifact.text, /\b(?:unsafe|ref)\b/u);
  assert.equal(runNative(artifact, 'System.Console.Write($"{Module.read(true)}:{Module.mutable(false)}");', { reference: assembly }), "False:True");

  const original = 'import { Console } from "@tsonic/dotnet/System.js"; export function fail(): void { Console.WriteLine(unresolved); }';
  const refused = await compileReflectedSource(original, ["fail"], () => assert.fail("An unresolved source argument must not reach emission."));
  assert.equal(refused.kind, "refused");
  assert.equal(refused.diagnostics.some(row => row.code.kind === "checker" && row.code.number === 2304), true,
    JSON.stringify(refused.diagnostics.map(row => [row.code.rendered, row.source, row.message])));
  assert.equal(refused.diagnostics.some(row => row.code.rendered === "TSEXT9000018"), false);
});

test("native event add and remove consume the same delegate without wrapping or omission", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "host-event-provider-"));
  writeFileSync(resolve(project, "ScopedProvider.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup></Project>');
  writeFileSync(resolve(project, "Api.cs"), `
namespace NativeEventFixture;
public delegate void NominalHandler(bool signal);
public static class Api {
    public static event System.Action<bool>? Notice;
    public static event NominalHandler? NominalNotice;
    public static void Raise(bool flag) { Notice?.Invoke(flag); NominalNotice?.Invoke(flag); }
}`);
  const assembly = resolve(project, "bin", "Release", "net11.0", "ScopedProvider.dll");
  execFileSync("dotnet", ["build", "--configuration", "Release", "--nologo", "--disable-build-servers"], { cwd: project });
  const source = `
import { Api } from "@tsonic/dotnet/NativeEventFixture.js";
export function run(flag: boolean, handler: (signal: boolean) => void): void {
  Api.addNotice(handler); Api.Raise(flag); Api.removeNotice(handler); Api.Raise(flag);
  Api.addNotice(undefined); Api.Raise(flag);
}`;
  const result = await compileReflectedSource(source, ["run"], (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "run");
    const bodies = program.modules.flatMap(module => module.bodies);
    const body = bodies.find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const roles = [];
    const reflection = reflectedOwner("@tsonic/dotnet/NativeEventFixture.js", ["Api"], [assembly]);
    for (const block of body.mir.blocks) {
      const call = block.terminator;
      if (call.kind !== "call") continue;
      const { api, completion } = call.callee.resolution.decision;
      const { provider } = program.index.signatures.find(row => row.kind === "api-signature" && row.definition === api.declaration
        && row.signature === completion.signature);
      const [native] = reflection.qualifiedMemberSignatures(provider.module.moduleSpecifier, provider.module.providerModuleId,
        provider.exportId, provider.memberId, provider.signatureId);
      const operation = native.targetMember.csharpInvocation;
      if (operation === undefined) continue;
      assert.equal(call.destination, null);
      assert.equal(call.arguments.length, 1);
      assert.equal(call.arguments[0].kind, "value");
      roles.push(operation.kind);
    }
    assert.deepEqual(roles, ["native-event-add", "native-event-remove", "native-event-add"]);
    return target.handoff(program, options);
  }, [assembly]);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /global::NativeEventFixture\.Api\.Notice \+=/u);
  assert.match(artifact.text, /global::NativeEventFixture\.Api\.Notice -=/u);
  assert.doesNotMatch(artifact.text, /\b(?:new|unsafe)\b|Api\.(?:add|remove)Notice/u);
  assert.equal(runNative(artifact, `using System;
    int observations = 0;
    Module.run(true, value => { if (value) ++observations; });
    NativeEventFixture.Api.Raise(true);
    Console.Write(observations);
  `, { reference: assembly, nullable: true }), "1");

  let crossedReceivers = 0;
  const crossed = await compileReflectedSource(source.replaceAll("addNotice", "addNominalNotice").replaceAll("removeNotice", "removeNominalNotice"),
    ["run"], (program, options, target) => {
      crossedReceivers += 1;
      return target.handoff(program, options);
    }, [assembly]);
  assert.equal(crossedReceivers, 1);
  assert.equal(crossed.kind, "refused");
  assert.equal(crossed.diagnostics[0].code.rendered, "CSHARP_UNSUPPORTED_SELECTED_OPERATION");
  assert.match(crossed.diagnostics[0].message, /scalar direct callee/u);
  assert.equal(Object.hasOwn(crossed, "value"), false);

  const authored = await compileReflectedSource(`
import { Api } from "@tsonic/dotnet/NativeEventFixture.js";
let observed: boolean = false;
export function own(flag: boolean): boolean {
  const handler = (signal: boolean): void => { observed = signal; };
  Api.addNotice(handler); Api.Raise(flag); Api.removeNotice(handler); Api.Raise(!flag);
  return observed;
}`, ["own"], (program, options, target) => target.handoff(program, options), [assembly]);
  assert.equal(authored.kind, "ok", authored.diagnostics[0]?.message);
  const [formed] = authored.value.artifacts;
  assert.equal([...formed.text.matchAll(/\bnew global::System\.Action<bool>\(/gu)].length, 1);
  assert.equal(runNative(formed, 'System.Console.Write($"{Module.own(true)}:{Module.own(false)}");',
    { reference: assembly, nullable: true }), "True:False");
});

test("the C# declaration provider preserves distinct primitive and language module identities", () => {
  const provider = createCsharpSourceVirtualModulesProvider();
  const context = { resolutionMode: "import" };
  const request = { context, materialization: { kind: "complete" } };
  const typeResolution = provider.resolveModule("@tsonic/csharp/types.js", context);
  const languageResolution = provider.resolveModule("@tsonic/csharp/lang.js", context);
  assert.equal(typeResolution.kind, "virtual");
  assert.equal(languageResolution.kind, "virtual");
  const types = provider.getDeclarationModel(typeResolution, request);
  const language = provider.getDeclarationModel(languageResolution, request);
  assert.deepEqual(types.exports.find(entry => entry.name === "int")?.type, { kind: "source-primitive", name: "int32" });
  assert.deepEqual(language.exports.find(entry => entry.name === "unsafe")?.signatures.map(signature => signature.id),
    ["unsafecontext()", "unsafecontext<T>(expression)"]);
  assert.equal(provider.getDeclarationModel({ ...typeResolution, providerModuleId: languageResolution.providerModuleId }, request).numericCode, 9100002);
  assert.equal(provider.getDeclarationModel({ ...languageResolution, virtualFileName: typeResolution.virtualFileName }, request).numericCode, 9100002);
});

test("the C# language provider owns its actual attribute builder declarations without a shared-core dependency", async () => {
  const quote = `
import { attribute } from "@tsonic/csharp/lang.js";
import { ObsoleteAttribute } from "@tsonic/dotnet/System.js";
interface Item { flag: boolean; }
attribute<Item>().property(owner => owner.flag).target("return").add(() => new ObsoleteAttribute());`;
  for (const [source, code] of [
    ['import { ref } from "@tsonic/csharp/lang.js"; export function alias(flag:boolean):boolean { return ref(flag); }', null],
    [quote, null], [quote.replace(".target(", ".unavailableTarget("), 2339],
  ]) {
    const checked = await checkNativeSource(source);
    assert.deepEqual(checked.diagnostics.map(row => row.code), code === null ? [] : [code]);
    const documents = checked.programSourceFiles.flatMap(node => {
      const document = checked.sourceFacts.getVirtualDeclarationDocument(checked.ast.getFileName(node));
      return document === undefined ? [] : [document];
    });
    assert.equal(documents.some(document => document.moduleSpecifier.startsWith("@tsonic/core/")), false);
    for (const name of ["attribute", "__TsonicAttributeBuilder", "__TsonicAttributeMemberBuilder"]) {
      const owners = documents.filter(document => document.artifactKind === "canonical-export-owner"
        && document.declarationModel.exports.some(row => row.name === name));
      assert.deepEqual(owners.map(owner => owner.moduleSpecifier), ["@tsonic/csharp/lang.js"]);
    }
  }
});

function compileSource(text, entries, handoff, options = defaultOptions, inputs = {}) {
  const source = `import type { int } from "@tsonic/csharp/types.js";\n${text}`;
  return compileReflectedSource(source, entries, (program, targetOptions, target, providerPackage, decodeModuleId) => {
    assert.equal(program.index.modules.some(module => {
      if (module.package !== providerPackage) return false;
      const qualified = decodeModuleId(module.module);
      return qualified.kind === "decoded" && qualified.value.path.startsWith("tsts-provider://");
    }), true,
      "the actual declaration provider's captured module reaches the Host handoff");
    return handoff(program, targetOptions, target);
  }, [], { ...inputs, options });
}

async function csharpMemoryInput(fixture, source, entries, permission) {
  const { installedMemoryInput } = await import(fixtureFiles("front/native-memory.mjs"));
  const input = installedMemoryInput(fixture, source, entries, permission);
  return { ...input, snapshot: { ...input.snapshot, selection: nativeSelection(defaultOptions) } };
}

test("the C# receiver emits the Host's selected pointer operations with no runtime permission call", async () => {
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const { installedUnsafeMarker } = await import(fixtureFiles("front/native-memory.mjs"));
  const fixture = await loadFrontFixture();
  const permission = installedUnsafeMarker(fixture);
  const source = `
    import { grant as permit } from "native:permissions";
    import { type Ptr, load, store } from "native-memory";
    export function update(pointer:Ptr<boolean>, value:boolean):boolean {
      permit(); store(pointer, value); return load(pointer);
    }
    export function read(pointer:Ptr<boolean>):boolean {
      return permit(load(pointer));
    }
  `;
  const input = await csharpMemoryInput(fixture, source, ["update", "read"], permission);
  const result = compileCsharpInput(fixture, selectedPaths, input, emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /public static unsafe bool update\(bool\* pointer, bool value\)/u);
  assert.match(artifact.text, /\*pointer = value;/u);
  assert.match(artifact.text, /local\d+ = \*pointer;/u);
  assert.doesNotMatch(artifact.text, /\b(?:permit|grant|store|load)\(/u);
  assert.doesNotMatch(artifact.text, /NullReferenceException|FailFast/u);
  const driver = `using System;
public class Entry {
    public static unsafe void Main() {
        bool cell = false;
        Console.WriteLine($"{Module.update(&cell, true)}:{Module.read(&cell)}:{cell}");
        Console.WriteLine($"{Module.update(&cell, false)}:{Module.read(&cell)}:{cell}");
    }
}`;
  assert.equal(runNative(artifact, driver, { allowUnsafe: true }), "True:True:True\nFalse:False:False");
  assert.throws(() => runNative(artifact, driver), error => error.status !== 0 && /CS0227/u.test(String(error.stdout)));
  let receiverCalls = 0;
  const denied = await csharpMemoryInput(fixture,
    source.replace("permit(); store(pointer, value); return load(pointer);", "store(pointer, value); return permit(load(pointer));"),
    ["update"], permission);
  const refusal = compileCsharpInput(fixture, selectedPaths, denied, (...args) => {
    receiverCalls += 1;
    return emitScalarTarget(...args);
  });
  assert.equal(refusal.kind, "refused");
  assert.equal(receiverCalls, 0);
  assert.deepEqual(refusal.diagnostics.map(row => row.code.rendered), ["TSONIC_UNSAFE_CONTEXT_REQUIRED"]);
});

test("a copied native address changes the original local without a runtime provider call", async () => {
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const { installedUnsafeMarker } = await import(fixtureFiles("front/native-memory.mjs"));
  const fixture = await loadFrontFixture();
  const source = `import { grant as permit } from "native:permissions";
    import { type Ptr, address, store } from "native-memory";
    export function update(flag:boolean,replacement:boolean):boolean {
      permit();
      let cell:boolean;
      let saved:Ptr<boolean>;
      let copy:Ptr<boolean>;
      cell=flag;
      saved=address(cell);
      copy=saved;
      store(copy,replacement);
      return cell;
    }`;
  const input = await csharpMemoryInput(fixture, source, ["update"], installedUnsafeMarker(fixture));
  const result = compileCsharpInput(fixture, selectedPaths, input, emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /public static unsafe bool update\(bool flag, bool replacement\)/u);
  assert.match(artifact.text, /local\d+ = &local\d+;/u);
  assert.doesNotMatch(artifact.text, /\b(?:permit|address|store)\(/u);
  assert.equal(runNative(artifact, `System.Console.WriteLine($"{Module.update(false,true)}:{Module.update(true,false)}");`, { allowUnsafe: true }), "True:False");
});

test("the optional pointer is one native cell and its absent branch does not dereference null", async () => {
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const { installedUnsafeMarker } = await import(fixtureFiles("front/native-memory.mjs"));
  const fixture = await loadFrontFixture();
  const source = `
    import { grant as permit } from "native:permissions";
    import { type Ptr, load, store } from "native-memory";
    export function update(pointer:Ptr<boolean>|undefined, value:boolean):boolean {
      permit();
      if (pointer === undefined) return false;
      store(pointer, value);
      return load(pointer);
    }
    export function present(pointer:Ptr<boolean>):Ptr<boolean>|undefined { return pointer; }
    export function absent():Ptr<boolean>|undefined { return undefined; }
    export function checked(pointer:Ptr<boolean>|undefined):boolean { return permit(load(pointer!)); }
  `;
  const input = await csharpMemoryInput(fixture, source, ["update", "present", "absent", "checked"], installedUnsafeMarker(fixture));
  for (const absence of ["unwind", "abort"]) {
    const selected = { ...input, snapshot: { ...input.snapshot,
      nativeFacts: { ...input.snapshot.nativeFacts, absentAccessFailure: absence } } };
    const result = compileCsharpInput(fixture, selectedPaths, selected, emitScalarTarget);
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const [artifact] = result.value.artifacts;
    assert.match(artifact.text, /public static unsafe bool update\(bool\* pointer, bool value\)/u);
    assert.match(artifact.text, /pointer == null/u);
    assert.match(artifact.text, /\*pointer = value;/u);
    assert.match(artifact.text, /local\d+ = \*pointer;/u);
    assert.match(artifact.text, absence === "unwind" ? /throw new .*NullReferenceException\(/u : /Environment.FailFast\(/u);
    assert.doesNotMatch(artifact.text, /\b(?:permit|grant|store|load|Nullable)\(/u);
    const driver = `using System;
public class Entry {
    public static unsafe void Main() {
        bool cell = false;
        Console.WriteLine($"{Module.update(null, true)}:{cell}");
        Console.WriteLine($"{Module.update(&cell, true)}:{cell}");
        Console.WriteLine($"{Module.present(&cell) == &cell}:{Module.absent() == null}");
        Console.WriteLine(Module.@checked(&cell));
        ${absence === "unwind" ? `try { Module.@checked(null); }
        catch (NullReferenceException) { Console.WriteLine("absent unwound"); }` : ""}
        Console.WriteLine($"{Module.update(&cell, false)}:{cell}");
    }
}`;
    assert.equal(runNative(artifact, driver, { allowUnsafe: true }),
      ["False:False", "True:True", "True:True", "True", ...absence === "unwind" ? ["absent unwound"] : [], "False:False"].join("\n"));
  }
});

test("a nullable pointer store evaluates its value before the addressed write can fail", async () => {
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const { installedUnsafeMarker } = await import(fixtureFiles("front/native-memory.mjs"));
  const fixture = await loadFrontFixture();
  const source = `import { grant as permit } from "native:permissions";
import { type Ptr, store } from "native-memory";
export function write(pointer:Ptr<boolean>|undefined, value:()=>boolean):void { permit(); store(pointer!, value()); }
export function saved(pointer:Ptr<boolean>|undefined, replacement:Ptr<boolean>|undefined):void {
  permit(); store(pointer!, (pointer = replacement) === undefined);
}
export function caught(pointer:Ptr<boolean>|undefined, value:boolean):boolean {
  permit(); try { store(pointer!, value); return true; } catch { return false; }
}
export function literal(value:boolean):boolean { permit(); try { store<boolean>(undefined!, value); return true; } catch { return false; } }
export function erased(pointer:Ptr<boolean>|undefined):Ptr<boolean> { return pointer!; }`;
  const permission = installedUnsafeMarker(fixture);
  const input = await csharpMemoryInput(fixture, source, ["write", "saved", "caught", "literal", "erased"], permission);
  const result = compileCsharpInput(fixture, selectedPaths, input, (program, options, target) => {
    for (const [entry, failure] of [["write", "escape"], ["caught", "handler"]]) {
      const exported = program.index.initialization.external.find(row => row.name === entry);
      const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === exported.definitions[0]);
      const operations = body.mir.blocks.map(block => block.terminator).filter(end => end.kind === "invoke"
        && end.operation.decision.operation.kind === "pointer-write");
      assert.equal(operations.length, 1);
      assert.equal(operations[0].operation.decision.execution.failure, "unwind");
      assert.equal(operations[0].unwind.kind, failure);
      assert.equal(body.mir.blocks.some(block => block.terminator.kind === "check"), false);
    }
    return emitScalarTarget(program, options, target);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal(runNative(artifact, `using System;
public class Entry {
  public static unsafe void Main() {
    var cell = false; var calls = 0;
    Func<bool> value = () => { ++calls; return true; };
    Module.write(&cell, value);
    try { Module.write(null, value); } catch (NullReferenceException) { Console.Write($"{cell}:{calls}:"); }
    var original = new InvalidOperationException();
    try { Module.write(null, () => throw original); } catch (Exception error) { Console.Write(ReferenceEquals(original, error)); }
    Console.Write($":{Module.caught(null, false)}:{Module.caught(&cell, false)}:{cell}:{Module.erased(null) == null}");
    Module.saved(&cell, null);
    Console.Write($":{cell}:{Module.literal(false)}");
  }
}`, { allowUnsafe: true }), "True:2:True:False:True:False:True:True:False");
  const invalid = await csharpMemoryInput(fixture, source.replace("store(pointer!, value())", "store(pointer, value())"), ["write"], permission);
  const denied = compileCsharpInput(fixture, selectedPaths, invalid, () => assert.fail("an invalid store reached the emitter"));
  assert.equal(denied.kind, "refused");
  assert.deepEqual(denied.diagnostics.map(row => row.code.rendered), ["TS2345"]);
});

test("the scalar C# planner consumes a genuine Host program and preserves integer laws in a checked project", async () => {
  const result = await compileSource(`
export const answer = 42;
export function add(left: int, right: int): int { return left + right; }
export function total(): int { return add(20, 22); }
export function count(limit: int): int {
  let current: int = 0;
  while (current < limit) current = current + 1;
  return current;
}
export function readAnswer() { return answer; }`, ["total", "count", "add", "readAnswer"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal(result.value.artifacts.length, 3);
  assert.equal(artifact.kind, "source");
  assert.deepEqual(Object.keys(result.value), ["artifacts"]);
  const generated = artifact.text;
  assert.match(generated, /public static int add\(int \w+, int \w+\)/u);
  assert.match(generated, /public static long readAnswer\(\)/u);
  assert.match(generated, /unchecked\(/u);
  const output = runNative(artifact, `
System.Console.WriteLine($"{Module.total()}:{Module.readAnswer()}:{Module.count(3)}:{Module.count(0)}:{Module.add(int.MaxValue, 1)}");`);
  assert.equal(output, "42:42:3:0:-2147483648");
});

test("selected static exports expose their native cell and preserve declaration mutability", async () => {
  const source = `
export { answer, current, replace, readStarts } from "./state.js";
export { current as alias } from "./bridge.js";`;
  const state = `
import type { int } from "@tsonic/csharp/types.js";
let starts: int = 0;
function setup(): int { starts = starts + 1; return 17; }
export const answer = 42;
export let current: int = setup();
export function replace(value: int): int { current = value; return current; }
export function readStarts(): int { return starts; }`;
  const names = ["answer", "current", "alias", "replace", "readStarts"];
  const result = await compileSource(source, names, (program, options, target) => {
    const entries = program.index.initialization.external;
    const answer = entries.find(row => row.name === "answer");
    const current = entries.find(row => row.name === "current");
    const alias = entries.find(row => row.name === "alias");
    assert.equal(answer.storage.length, 1);
    assert.equal(current.storage.length, 1);
    assert.deepEqual(alias.storage, current.storage);
    assert.equal(program.index.initialization.modules.length, 3);
    assert.notEqual(answer.storage[0].definition, current.storage[0].definition);
    const cells = program.modules.flatMap(module => module.bodies).filter(body => body.kind === "selected")
      .flatMap(body => body.mir.places.filter(place => place.base.kind === "static" && place.base.definition === answer.storage[0].definition));
    assert.equal(cells.length > 0 && cells.every(cell => program.index.types.terms[cell.storage].primitive === "int64"), true);
    return emitScalarTarget(program, options, target);
  }, defaultOptions, { sources: { "state.ts": state, "bridge.ts": 'export { current } from "./state.js";' } });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /public static long answer\b/u);
  assert.match(artifact.text, /public static int current\b/u);
  assert.match(artifact.text, /public static int alias\b/u);
  assert.equal((artifact.text.match(/internal set/gu) ?? []).length, 2);
  assert.equal(runNative(artifact, `
long answer = Module.answer;
System.Console.Write($"{answer}:{Module.current}:{Module.alias}:{Module.readStarts()}:");
Module.replace(23);
System.Console.Write($"{Module.current}:{Module.alias}:");
Module.alias = 31;
System.Console.Write($"{Module.current}:{Module.alias}:{Module.readStarts()}");
`), "42:17:17:1:23:23:31:31:1");
  assert.throws(() => runNative(artifact, "Module.answer = 2L;"),
    error => error.status !== 0 && /\bCS0200\b/u.test(error.stdout));

  const refused = await compileSource("export let unready: int;", ["unready"],
    () => assert.fail("An external storage cell without a completed initializer must never reach C# emission."));
  assert.deepEqual(refused.diagnostics.map(row => row.code.rendered), ["TSONIC_STATIC_READ_BEFORE_INITIALIZATION"]);
});

test("coalescing a native pointer evaluates the fallback only for null", async () => {
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const source = `
    import type { Ptr } from "native-memory";
    let called:boolean = false;
    function pick(pointer:Ptr<boolean>):Ptr<boolean> { called=true; return pointer; }
    export function choose(pointer:Ptr<boolean>|null, alternate:Ptr<boolean>):Ptr<boolean> {
      return pointer ?? pick(alternate);
    }
    export function fallbackCalled():boolean { return called; }
  `;
  const fixture = await loadFrontFixture();
  const input = await csharpMemoryInput(fixture, source, ["choose", "fallbackCalled"]);
  const compiled = compileCsharpInput(fixture, selectedPaths, input, emitScalarTarget);
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const [artifact] = compiled.value.artifacts;
  assert.match(artifact.text, /local\d+ == null/u);
  assert.doesNotMatch(artifact.text, /\?\?|Nullable/u);
  assert.equal(runNative(artifact, `using System;
public class Entry {
    public static unsafe void Main() {
        bool primary = false, alternate = true;
        Console.WriteLine($"{Module.choose(&primary, &alternate) == &primary}:{Module.fallbackCalled()}");
        Console.WriteLine($"{Module.choose(null, &alternate) == &alternate}:{Module.fallbackCalled()}");
    }
}`, { allowUnsafe: true }), "True:False\nTrue:True");
});

test("optional native values preserve zero and false separately from absence", async () => {
  const outcome = await compileSource(`
    let called:boolean = false;
    function missingInt():int { called=true; return 17; }
    function missingBool():boolean { called=true; return true; }
    export function pick(value:int|null):int { called=false; return value??missingInt(); }
    export function pickFlag(value:boolean|undefined):boolean { called=false; return value??missingBool(); }
    export function seen():boolean { return called; }
    export function lift(value:int, present:boolean):int|undefined { if(present)return value; return undefined; }
    export function isAbsent(value:int|undefined):boolean { return value===undefined; }
    export function pickFloat(value:number|undefined, fallback:number):number { return value??fallback; }
  `, ["pick", "pickFlag", "seen", "lift", "isAbsent", "pickFloat"], emitScalarTarget);
  assert.equal(outcome.kind, "ok", outcome.diagnostics[0]?.message);
  const [artifact] = outcome.value.artifacts;
  assert.match(artifact.text, /public static int pick\(int\? value\)/u);
  assert.match(artifact.text, /public static bool pickFlag\(bool\? value\)/u);
  assert.match(artifact.text, /public static int\? lift\(int value, bool present\)/u);
  assert.equal((artifact.text.match(/GetValueOrDefault\(\)/gu) ?? []).length, 3);
  assert.doesNotMatch(artifact.text, /\.Value\b|System\.Object|new\s+Nullable/u);
  assert.equal(runNative(artifact, `using System;
    Console.WriteLine($"{Module.pick(0)}:{Module.seen()}");
    Console.WriteLine($"{Module.pick(null)}:{Module.seen()}");
    Console.WriteLine($"{Module.pickFlag(false)}:{Module.seen()}");
    Console.WriteLine($"{Module.pickFlag(null)}:{Module.seen()}");
    Console.WriteLine($"{Module.lift(int.MinValue,true)}:{Module.lift(0,false) is null}");
    Console.WriteLine($"{Module.isAbsent(0)}:{Module.isAbsent(null)}");
    Console.WriteLine($"{double.IsNaN(Module.pickFloat(double.NaN,1))}:{BitConverter.DoubleToInt64Bits(Module.pickFloat(-0.0,1))}:{Module.pickFloat(null,1)}");
  `), "0:False\n17:True\nFalse:False\nTrue:True\n-2147483648:True\nFalse:True\nTrue:-9223372036854775808:1");
});

test("native strings preserve code units, empty storage and the single null state", async () => {
  const literal = "Ω\uD800\n\0";
  const source = `
    export function sample(): string { return ${JSON.stringify(literal)}; }
    export function echo(value: string): string { return value; }
    export function select(value: string|undefined, fallback: string): string { return value ?? fallback; }
    export function present(value: string|undefined): string { return value!; }
  `;
  const outcome = await compileSource(source, ["sample", "echo", "select", "present"], emitScalarTarget);
  assert.equal(outcome.kind, "ok", outcome.diagnostics[0]?.message);
  const [artifact] = outcome.value.artifacts;
  assert.match(artifact.text, /public static string select\(string\? value, string fallback\)/u);
  assert.match(artifact.text, /\\uD800/iu);
  assert.doesNotMatch(artifact.text, /GetValueOrDefault|System\.Object|new\s+Nullable/u);
  assert.equal(runNative(artifact, `using System;
    var sample = Module.sample();
    var held = new string('v', 3);
    Console.Write($"{sample.Length}:{(int)sample[0]}:{(int)sample[1]}:{(int)sample[2]}:{(int)sample[3]}:");
    Console.Write($"{ReferenceEquals(held,Module.echo(held))}:{Module.select(\"\",\"fallback\").Length}:{Module.select(null,\"fallback\")}:");
    if (Module.present(null) is null) Console.Write(\"absent\");
  `, { nullable: true }), "4:937:55296:10:0:True:0:fallback:absent");
});

for (const library of ["native", "es5"]) test(`source string relations use exact UTF-16 ordinal ordering (${library})`, async () => {
  const source = `
    export function compare(left: string, right: string): boolean[] {
      return [left < right, left <= right, left > right, left >= right];
    }
    export function supplementaryPrecedesPrivateUse(): boolean { return "𐀀" < ""; }
    export function observed(left: () => string, right: () => string): boolean { return left() < right(); }
  `;
  const result = await compileReflectedSource(source, ["compare", "supplementaryPrecedesPrivateUse", "observed"],
    emitScalarTarget, [], { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.equal((artifact.text.match(/\bCompareOrdinal\(/gu) ?? []).length, 6);
  assert.equal(runNative(artifact, `
    foreach (var (left,right) in new[] {("𐀀",""),("a","a"),("b","a"),("a","ab"),("e\u0301","é")})
      System.Console.Write(string.Join(",", Module.compare(left,right)) + ":");
    string trace = "";
    var observed = Module.observed(() => { trace += "L"; return "a"; }, () => { trace += "R"; return "b"; });
    System.Console.Write($"{Module.supplementaryPrecedesPrivateUse()}:{observed}:{trace}");
  `), "True,True,False,False:False,True,False,True:False,False,True,True:True,True,False,False:True,True,False,False:True:True:LR");

  const incompatible = "export function compare(left: string, right: number): boolean { return left < right; }";
  const refused = await compileReflectedSource(incompatible, ["compare"], () => assert.fail("mixed string and number reached C#"), [], { library });
  assert.equal(refused.kind, "refused");
  assert.deepEqual(refused.diagnostics.map(row => [row.code.rendered, row.site.origin.start, row.site.origin.length]),
    [["TS2365", incompatible.indexOf("left < right"), "left < right".length]]);
});

test("optional scalar comparisons use native lifted equality without extra runtime checks", async () => {
  const source = `import type { int, long, ulong } from "@tsonic/csharp/types.js";
    export function flag(value: boolean | undefined): int {
      switch (value) { case false: return 1; case true: return 2; default: return 0; }
    }
    export function truth(left: boolean | undefined, right: boolean | undefined): boolean { return left !== right; }
    export function text(left: string | undefined, right: string | undefined): boolean { return left === right; }
    export function signed(left: long | undefined, right: long): boolean { return left === right; }
    export function unsigned(left: ulong, right: ulong | undefined): boolean { return left === right; }
    export function number(left: number | undefined, right: number | undefined): boolean { return left === right; }
    export function zero(value: number | undefined): boolean { return value === 0; }
    export function floatCase(value: number | undefined): int {
      switch (value) { case 0: return 1; case undefined: return 2; default: return 0; }
    }
  `;
  const result = await compileReflectedSource(source, ["flag", "truth", "text", "signed", "unsigned", "number", "zero", "floatCase"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.doesNotMatch(artifact.text, /\.Value\b|\.HasValue\b|GetValueOrDefault|Boxing|NullReferenceException/u);
  assert.equal(runNative(artifact, `
    System.Console.Write($"{Module.flag(null)}:{Module.flag(false)}:{Module.flag(true)}:{Module.truth(null,null)}:{Module.truth(false,null)}:");
    System.Console.Write($"{Module.text(null,null)}:{Module.text(null,\"\")}:{Module.text(\"e\u0301\",\"é\")}:");
    System.Console.Write($"{Module.signed(9007199254740993L,9007199254740993L)}:{Module.signed(9007199254740992L,9007199254740993L)}:");
    System.Console.Write($"{Module.unsigned(ulong.MaxValue,ulong.MaxValue)}:{Module.unsigned(0UL,null)}:");
    System.Console.Write($"{Module.number(double.NaN,double.NaN)}:{Module.number(-0.0,0.0)}:{Module.number(null,null)}:");
    System.Console.Write($"{Module.zero(-0.0)}:{Module.zero(null)}:{Module.floatCase(-0.0)}:{Module.floatCase(null)}:{Module.floatCase(double.NaN)}");
  `, { nullable: true }), "0:1:2:False:True:True:False:False:True:False:True:False:False:True:True:True:False:1:2:0");
});

test("an optional closed string choice retains the same native reference through equality and coalescing", async () => {
  const source = `type Kind = "one" | "two" | "three";
    export function equals(value: Kind | undefined): boolean { return value === "one"; }
    export function absent(value: Kind | undefined): boolean { return value === undefined; }
    export function chosen(value: Kind | undefined, fallback: () => string): string { return value ?? fallback(); }
    export function asserted(value: Kind | undefined): Kind { return value!; }
    export function known(): boolean { return equals("one"); }
  `;
  const result = await compileReflectedSource(source, ["equals", "absent", "chosen", "asserted", "known"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.ok(artifact);
  assert.equal(runNative(artifact, `
    var text = new string(new[] { 't', 'w', 'o' });
    int calls = 0;
    string fallback() { calls++; return "fallback"; }
    System.Console.Write($"{Module.equals(null)}:{Module.equals(text)}:{Module.known()}:" +
      $"{Module.absent(null)}:{Module.absent(text)}:{object.ReferenceEquals(text, Module.chosen(text, fallback))}:{calls}:" +
      $"{Module.chosen(null, fallback)}:{calls}:{object.ReferenceEquals(text, Module.asserted(text))}:{Module.asserted(null) is null}");
  `, { nullable: true }), "False:False:True:True:False:True:0:fallback:1:True:True");

  const invalid = source.replace('equals("one")', 'equals("outside")');
  const refused = await compileReflectedSource(invalid, ["known"], () => assert.fail("An invalid choice reached native emission."));
  assert.equal(refused.kind, "refused");
  assert.deepEqual(refused.diagnostics.map(row => [row.code.rendered, row.site.origin.start, row.site.origin.length]),
    [["TS2345", invalid.indexOf('"outside"'), '"outside"'.length]]);
});

test("selected binary64 literals, signs and comparisons stay native in C#", async () => {
  const source = `
export function fraction(): number { return 1.25; }
export function positive(value: number): number { return +value; }
export function negative(value: number): number { return -value; }
export function less(left: number, right: number): boolean { return left < right; }
export function equal(left: number, right: number): boolean { return left === right; }
export function different(left: number, right: number): boolean { return left !== right; }`;
  const names = ["fraction", "positive", "negative", "less", "equal", "different"];
  const result = await compileSource(source, names, emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /\b1\.25D\b/u);
  assert.match(artifact.text, /local\d+ = -value;/u);
  assert.match(artifact.text, /local\d+ = left < right;/u);
  assert.equal(runNative(artifact, `
static string Bits(double value) => System.BitConverter.DoubleToUInt64Bits(value).ToString("x16");
double signal = System.BitConverter.UInt64BitsToDouble(0x7ff0000000000042UL);
double minimum = System.BitConverter.UInt64BitsToDouble(1UL);
System.Console.Write($"{Bits(Module.fraction())}:{Bits(Module.negative(0D))}:{Bits(Module.positive(signal))}:" +
  $"{Module.less(0D, minimum)}:{Module.less(signal, 0D)}:{Module.equal(-0D, 0D)}:{Module.different(signal, signal)}");
`), "3ff4000000000000:8000000000000000:7ff0000000000042:True:False:True:True");

  for (const [written, inexact, diagnosis] of [
    ["return 1.25;", "return 0.1;", "TSONIC_INCOMPATIBLE_NATIVE_FLOW"],
    ["return left < right;", "return left < 0.1;", "TSONIC_NATIVE_STORAGE_LITERAL_INEXACT"],
  ]) {
    const invalid = await compileSource(source.replace(written, inexact), names,
      () => assert.fail("An inexact source literal must not reach the native receiver."));
    assert.equal(invalid.kind, "refused");
    assert.deepEqual(invalid.diagnostics.map(row => row.code.rendered), [diagnosis]);
  }
});

test("selected signed arithmetic keeps its wrapping width in a checked C# project", async () => {
  const source = `
import type { long } from "@tsonic/csharp/types.js";
export function difference(left: int, right: int): int { return left - right; }
export function product(left: int, right: int): int { return left * right; }
export function negated(value: int): int { return -value; }
export function wideDifference(left: long, right: long): long { return left - right; }
export function wideProduct(left: long, right: long): long { return left * right; }
export function wideNegated(value: long): long { return -value; }`;
  const names = ["difference", "product", "negated", "wideDifference", "wideProduct", "wideNegated"];
  const result = await compileSource(source, names, (program, options, target) => {
    for (const [position, entryName] of names.entries()) {
      const entry = program.index.initialization.external.find(row => row.name === entryName);
      const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected"
        && row.tir.owner === entry.definitions[0]);
      const operations = body.mir.blocks.flatMap(block => block.statements).flatMap(statement => statement.kind === "assign"
        && (statement.value.kind === "unary" || statement.value.kind === "binary") ? [statement.value.operation.decision] : []);
      const operator = position % 3 === 1 ? "*" : "-";
      const carrier = position < 3 ? "int32" : "int64";
      assert.equal(operations.length, 1);
      assert.deepEqual(operations[0].operation, { kind: "native-operator", operator, carrier });
      assert.equal(program.index.types.terms[operations[0].result].primitive, carrier);
      assert.equal(operations[0].execution.kind, "pure");
    }
    return emitScalarTarget(program, options, target);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal((artifact.text.match(/\bunchecked\(/gu) ?? []).length, 6);
  assert.doesNotMatch(artifact.text, /\b(?:double|decimal|BigInteger)\b/u);
  assert.equal(runNative(artifact, `using System;
    Console.Write($"{Module.difference(int.MinValue, 1)}:{Module.product(int.MaxValue, 2)}:{Module.negated(int.MinValue)}:" +
      $"{Module.wideDifference(long.MinValue, 1L)}:{Module.wideProduct(long.MaxValue, 2L)}:{Module.wideNegated(long.MinValue)}");
  `), "2147483647:-2:-2147483648:9223372036854775807:-2:-9223372036854775808");
});

test("selected Boolean negation and signed bitwise operations keep their native carriers", async () => {
  const source = `
import type { long } from "@tsonic/csharp/types.js";
export function negate(flag: boolean): boolean { return !flag; }
export function and(left: int, right: int): int { return left & right; }
export function or(left: long, right: long): long { return left | right; }
export function xor(left: int, right: int): int { return left ^ right; }
export function complement32(value: int): int { return ~value; }
export function complement64(value: long): long { return ~value; }`;
  const names = ["negate", "and", "or", "xor", "complement32", "complement64"];
  const result = await compileSource(source, names, (program, options, target) => {
    const selected = new Map(program.modules.flatMap(module => module.bodies)
      .filter(body => body.kind === "selected").map(body => [body.tir.owner, body]));
    for (const [index, entryName] of names.entries()) {
      const entry = program.index.initialization.external.find(row => row.name === entryName);
      const body = selected.get(entry.definitions[0]);
      const matches = body.mir.blocks.flatMap(block => block.statements).filter(statement => statement.kind === "assign" &&
        (statement.value.kind === "unary" || statement.value.kind === "binary"));
      const operation = ["!", "&", "|", "^", "~", "~"][index];
      const carrier = ["bool", "int32", "int64", "int32", "int32", "int64"][index];
      assert.equal(matches.length, 1);
      const { decision } = matches[0].value.operation;
      assert.deepEqual(decision.operation, { kind: "native-operator", operator: operation, carrier });
      assert.equal(decision.execution.kind, "pure");
      assert.equal(program.index.types.terms[decision.result].primitive, carrier);
    }
    return emitScalarTarget(program, options, target);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /local\d+ = ~value;/u);
  assert.doesNotMatch(artifact.text, /\b(?:double|BigInteger|unsafe)\b/u);
  assert.equal(runNative(artifact, `
System.Console.Write($"{Module.negate(true)}:{Module.negate(false)}:{Module.and(-1, 5)}:{Module.or(long.MinValue, 1L)}:" +
  $"{Module.xor(-1, 0x40000000)}:{Module.complement32(int.MinValue)}:{Module.complement64(long.MinValue)}");
`), "False:True:5:-9223372036854775807:-1073741825:2147483647:9223372036854775807");
});

test("selected signed shifts use the native width and discard only unused count bits", async () => {
  const source = `
import type { long } from "@tsonic/csharp/types.js";
export function left32(value: int, count: int): int { return value << count; }
export function signed32(value: int, count: int): int { return value >> count; }
export function zero32(value: int, count: int): int { return value >>> count; }
export function left64(value: long, count: long): long { return value << count; }
export function signed64(value: long, count: long): long { return value >> count; }`;
  const names = ["left32", "signed32", "zero32", "left64", "signed64"];
  const result = await compileSource(source, names, (program, options, target) => {
    const selected = new Map(program.modules.flatMap(module => module.bodies)
      .filter(body => body.kind === "selected").map(body => [body.tir.owner, body]));
    for (const [index, entryName] of names.entries()) {
      const entry = program.index.initialization.external.find(row => row.name === entryName);
      const body = selected.get(entry.definitions[0]);
      const [shift] = body.mir.blocks.flatMap(block => block.statements).filter(statement => statement.kind === "assign" &&
        statement.value.kind === "binary");
      const carrier = index < 3 ? "int32" : "int64";
      const operator = ["<<", ">>", ">>>", "<<", ">>"][index];
      assert.deepEqual(shift.value.operation.decision.operation,
        { kind: "integer-shift", operator, carrier, count: { kind: "mask", mask: index < 3 ? 31n : 63n },
          ...(operator === "<<" ? { overflow: "wrap" } : {}) });
      assert.equal(shift.value.operation.decision.execution.kind, "pure");
      assert.equal(program.index.types.terms[shift.value.operation.decision.result].primitive, carrier);
    }
    return emitScalarTarget(program, options, target);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /value >>> count/u);
  assert.match(artifact.text, /long left64\(long value, long count\)/u);
  assert.equal(runNative(artifact, `
System.Console.Write($"{Module.left32(1, -1)}:{Module.signed32(int.MinValue, 32)}:{Module.zero32(-1, 1)}:" +
  $"{Module.left64(1L, 4294967359L)}:{Module.signed64(long.MinValue, 4294967360L)}");
`), "-2147483648:-2147483648:2147483647:-9223372036854775808:-9223372036854775808");
  let reached = false;
  const crossed = await compileSource(source, ["left32"], (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "left32");
    const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const { operation } = body.mir.blocks.flatMap(block => block.statements).find(row => row.value?.kind === "binary").value.operation.decision;
    assert.deepEqual(operation, { kind: "integer-shift", operator: "<<", carrier: "int32", overflow: "wrap", count: { kind: "mask", mask: 7n } });
    reached = true;
    return emitScalarTarget(program, options, target);
  }, defaultOptions, { selectNativeFacts: facts => ({ ...facts, invalidShiftCount: facts.invalidShiftCount.map(row =>
    row.carrier === "int32" ? { carrier: row.carrier, law: { kind: "mask", mask: 7n } } : row) }) });
  assert.equal(reached, true);
  assert.equal(crossed.kind, "refused");
  assert.match(crossed.diagnostics[0].message, /selected integer shift law/u);
});

test("selected signed division and remainder retain the complete native law and actual unwind", async () => {
  const source = `
import type { long } from "@tsonic/csharp/types.js";
export function divide(left: int, right: int): int { return left / right; }
export function wideDivide(left: long, right: long): long { return left / right; }
export function remainder(left: int, right: int): int { return left % right; }
export function wideRemainder(left: long, right: long): long { return left % right; }
export function caughtRemainder(left: int, right: int): int { try { return left % right; } catch { return right; } }`;
  const names = ["divide", "wideDivide", "remainder", "wideRemainder", "caughtRemainder"];
  const result = await compileSource(source, names, (program, options, target) => {
    for (const [position, entryName] of names.entries()) {
      const entry = program.index.initialization.external.find(row => row.name === entryName);
      const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected"
        && row.tir.owner === entry.definitions[0]);
      const [invoke] = body.mir.blocks.map(block => block.terminator).filter(end => end.kind === "invoke");
      const carrier = position === 1 || position === 3 ? "int64" : "int32";
      const common = { carrier, zero: "unwind", signedOverflow: "unwind" };
      const law = position < 2 ? { ...common, operator: "/", rounding: "toward-zero" } : { ...common, operator: "%", sign: "dividend" };
      assert.deepEqual(invoke.operation.decision.operation, { kind: "integer-division", law });
      assert.deepEqual(invoke.operation.decision.execution, { kind: "invocation", writesStorage: false, failure: "unwind" });
      assert.equal(invoke.unwind.kind, position === 4 ? "handler" : "escape");
      assert.deepEqual(body.mir.blocks[invoke.next].terminator.value, { kind: "place", place: invoke.destination });
    }
    return emitScalarTarget(program, options, target);
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal((artifact.text.match(/left \/ right/gu) ?? []).length, 2);
  assert.equal((artifact.text.match(/left % right/gu) ?? []).length, 3);
  assert.doesNotMatch(artifact.text, /\b(?:double|decimal|BigInteger|throw|unchecked|unsafe)\b/u);
  assert.equal(runNative(artifact, `using System;
    Console.Write($"{Module.divide(-7, 2)}:{Module.wideDivide(7L, -2L)}:{Module.remainder(-7, 3)}:{Module.wideRemainder(7, -3)}:");
    try { Module.divide(1, 0); } catch (DivideByZeroException) { Console.Write("zero32:"); }
    try { Module.wideDivide(1L, 0L); } catch (DivideByZeroException) { Console.Write("zero64:"); }
    try { Module.divide(int.MinValue, -1); } catch (OverflowException) { Console.Write("overflow32:"); }
    try { Module.wideDivide(long.MinValue, -1L); } catch (OverflowException) { Console.Write("overflow64:"); }
    try { Module.remainder(1, 0); } catch (DivideByZeroException) { Console.Write("remZero32:"); }
    try { Module.wideRemainder(1L, 0L); } catch (DivideByZeroException) { Console.Write("remZero64:"); }
    try { Module.remainder(int.MinValue, -1); } catch (OverflowException) { Console.Write("remOverflow32:"); }
    try { Module.wideRemainder(long.MinValue, -1L); } catch (OverflowException) { Console.Write("remOverflow64:"); }
    Console.Write(Module.caughtRemainder(int.MinValue, -1));
  `), "-3:-3:-1:1:zero32:zero64:overflow32:overflow64:remZero32:remZero64:remOverflow32:remOverflow64:-1");
  for (const [name, operator, against] of [["divide", "/", { rounding: "floor" }],
    ["remainder", "%", { sign: "nonnegative" }], ["remainder", "%", { signedOverflow: "zero" }]]) {
    let reached = false;
    const crossed = await compileSource(source, [name], (program, options, target) => {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected"
        && row.tir.owner === entry.definitions[0]);
      const { operation } = body.mir.blocks.map(block => block.terminator).find(end => end.kind === "invoke").operation.decision;
      assert.equal(operation.kind, "integer-division");
      assert.equal(operation.law.operator, operator);
      for (const [field, expected] of Object.entries(against)) assert.equal(operation.law[field], expected);
      reached = true;
      return emitScalarTarget(program, options, target);
    }, defaultOptions, { selectNativeFacts: facts => ({ ...facts, integerDivision: facts.integerDivision.map(law =>
      law.carrier === "int32" && law.operator === operator ? { ...law, ...against } : law) }) });
    assert.equal(reached, true);
    assert.equal(crossed.kind, "refused");
    assert.match(crossed.diagnostics[0].message, /selected signed integer division law or transfer/u);
  }
});

test("an authored integer remainder with an immediate zero divisor keeps its runtime handler", async () => {
  const source = `export function remainder() { try { return 19 % 0; } catch { return 1; } }`;
  const outcome = await compileSource(source, ["remainder"], (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "remainder");
    const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected"
      && row.tir.owner === entry.definitions[0]);
    const invoke = body.mir.blocks.map(block => block.terminator).find(end => end.kind === "invoke");
    assert.equal(invoke.operation.decision.operation.kind, "integer-division");
    assert.equal(invoke.operation.decision.operation.law.operator, "%");
    assert.equal(invoke.unwind.kind, "handler");
    const divisor = invoke.operands[1];
    assert.equal(divisor.kind, "constant");
    const constant = body.mir.constants[divisor.constant].value;
    assert.equal(constant.kind, "literal");
    assert.equal(constant.value.kind, "number");
    assert.equal(constant.value.value.numerator, 0n);
    return emitScalarTarget(program, options, target);
  });
  assert.equal(outcome.kind, "ok", outcome.diagnostics[0]?.message);
  const [artifact] = outcome.value.artifacts;
  assert.match(artifact.text, /% integerDivisor\d+/u);
  assert.equal(runNative(artifact, "System.Console.Write(Module.remainder());"), "1");
});

test("the selected native string extent counts UTF-16 code units without allocating", async () => {
  const source = String.raw`
export function count(text: string): number { return text.length; }
export function literalLength(): number { return ("🌱\uD800x").length; }`;
  const result = await compileSource(source + "\nexport function size(text:string|undefined):number {return text!.length;}",
    ["count", "literalLength", "size"], (program, options, target) => {
    for (const name of ["count", "literalLength"]) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected"
        && row.tir.owner === entry.definitions[0]);
      const extents = body.mir.blocks.flatMap(block => block.statements).filter(statement => statement.kind === "assign"
        && statement.value.kind === "unary" && statement.value.operation.decision.operation.kind === "string-extent");
      assert.equal(extents.length, 1);
      assert.equal(program.index.types.terms[extents[0].value.operation.decision.result].primitive, "float64");
    }
    return emitScalarTarget(program, options, target);
  }, defaultOptions, { library: "es5", selectNativeFacts: facts => ({ ...facts, absentAccessFailure: "unwind" }) });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal((artifact.text.match(/\.Length\b/gu) ?? []).length, 3);
  assert.doesNotMatch(artifact.text, /ToCharArray|Substring|EnumerateRunes/u);
  assert.equal(runNative(artifact, String.raw`
System.Console.Write($"{Module.count("")}:{Module.count("🌱\uD800x")}:{Module.literalLength()}:{Module.size("🌱")}:");
try { Module.size(null); } catch (System.NullReferenceException) { System.Console.Write("dereference"); }
`, { nullable: true }), "0:4:4:2:dereference");
});

test("an asserted managed array can return absence without changing the native ABI", async () => {
  const source = `export function original(values: readonly number[] | undefined): readonly number[] { return values!; }
export function absent(): readonly number[] { return undefined!; }
export function jagged(rows: readonly (readonly number[] | undefined)[] | undefined): readonly (readonly number[] | undefined)[] { return rows!; }`;
  const result = await compileSource(source, ["original", "absent", "jagged"], emitScalarTarget, defaultOptions, { library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /public static double\[\] original\(double\[\]\? values\)/u);
  assert.match(artifact.text, /public static double\[\]\?\[\] jagged\(double\[\]\?\[\]\? rows\)/u);
  assert.equal(runNative(artifact, `var values = new double[3];
double[]?[] rows = {values, null};
System.Console.Write($"{object.ReferenceEquals(values,Module.original(values))}:{Module.original(null) is null}:{Module.absent() is null}:{object.ReferenceEquals(rows,Module.jagged(rows))}:{Module.jagged(rows)[1] is null}");`,
    { nullable: true }), "True:True:True:True:True");
  const denied = await compileSource("export function invalid(values: readonly number[] | undefined): readonly number[] { return values; }",
    ["invalid"], () => assert.fail("unchecked absence reached C#"), defaultOptions, { library: "es5" });
  assert.equal(denied.kind, "refused");
  assert.deepEqual(denied.diagnostics.map(row => row.code.rendered), ["TS2322"]);
  const inline = await compileSource("export function invalid(values: readonly number[] | undefined): readonly number[] { return values!; }",
    ["invalid"], () => assert.fail("an absent in-place value reached C#"), defaultOptions, { library: "es5",
      selectNativeFacts: facts => ({ ...facts, carrierHolding: facts.carrierHolding.map(row => row.carrier === "array" ? { ...row, holding: "in-place" } : row) }) });
  assert.equal(inline.kind, "refused");
  assert.deepEqual(inline.diagnostics.map(row => row.code.rendered), ["TSONIC_INCOMPATIBLE_NATIVE_FLOW"]);
});

test("the length read, not the non-null assertion, owns an absent managed array's failure", async () => {
  const source = `export function size(values: readonly number[] | undefined) { return values!.length; }
    export function caught(values: readonly number[] | undefined): boolean {
      try { return values!.length > 0; } catch { return false; }
    }`;
  const result = await compileSource(source, ["size", "caught"], emitScalarTarget, defaultOptions,
    { library: "es5", selectNativeFacts: facts => ({ ...facts, absentAccessFailure: "unwind" }) });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /\.Length\b/u);
  assert.doesNotMatch(artifact.text, /NullReferenceException|== null|FailFast/u);
  assert.equal(runNative(artifact, `System.Console.Write($"{Module.size(new double[3])}:");
try { Module.size(null); } catch (System.NullReferenceException) { System.Console.Write("dereference:"); }
System.Console.Write($"{Module.caught(new double[1])}:{Module.caught(null)}");`,
    { nullable: true }), "3:dereference:True:False");
  const abort = await compileSource(source, ["size", "caught"], emitScalarTarget, defaultOptions,
    { library: "es5", selectNativeFacts: facts => ({ ...facts, absentAccessFailure: "abort" }) });
  assert.equal(abort.kind, "ok", abort.diagnostics[0]?.message);
  assert.equal((abort.value.artifacts[0].text.match(/Environment\.FailFast\(/gu) ?? []).length, 2);
});

test("unasserted optional array length retains the original checker error", async () => {
  const outcome = await compileSource("export function invalid(values: readonly number[] | undefined): number { return values.length; }",
    ["invalid"], () => assert.fail("invalid source reached C#"), defaultOptions, { library: "es5" });
  assert.equal(outcome.kind, "refused");
  assert.deepEqual(outcome.diagnostics.map(row => row.code.rendered), ["TS18048"]);
});

test("selected managed-array extents keep the original references and jagged element types", async () => {
  const source = `
export function numbers(values: readonly number[]) { return values.length; }
export function rows(values: readonly (readonly string[])[]) { return values.length; }
export function original(values: readonly number[]): readonly number[] { return values; }`;
  const result = await compileSource(source, ["numbers", "rows", "original"], (program, options, target) => {
    for (const name of ["numbers", "rows"]) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected"
        && row.tir.owner === entry.definitions[0]);
      const extents = body.mir.blocks.flatMap(block => block.statements).filter(statement => statement.kind === "assign"
        && statement.value.kind === "unary" && statement.value.operation.decision.operation.kind === "array-extent");
      assert.equal(extents.length, 1);
      const extent = extents[0].value;
      assert.equal(extent.operation.decision.operation.holding, "by-reference");
      assert.equal(program.index.types.terms[extent.operation.decision.result].primitive, "int32");
      assert.equal(extent.operand.kind, "place");
      const receiver = body.mir.places[extent.operand.place];
      assert.equal(receiver.base.kind, "local");
      assert.equal(body.mir.locals[receiver.base.local].role.kind, "parameter");
    }
    return emitScalarTarget(program, options, target);
  }, defaultOptions, { library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /public static int numbers\(double\[\] values\)/u);
  assert.match(artifact.text, /public static int rows\(string\[\]\[\] values\)/u);
  assert.equal((artifact.text.match(/\.Length\b/gu) ?? []).length, 2);
  assert.doesNotMatch(artifact.text, /\b(?:new|Clone|ToArray|CopyTo)\b/u);
  assert.equal(runNative(artifact, `using System;
    var values = new double[4];
    Console.Write($"{Module.numbers(Array.Empty<double>())}:{Module.numbers(values)}:" +
      $"{Module.rows(new[] { new[] { \"a\", \"b\" }, Array.Empty<string>() })}:{ReferenceEquals(values, Module.original(values))}");
  `), "0:4:2:True");
});

for (const library of ["native", "es5"])
test(`selected array iteration uses its saved receiver and one private native cursor (${library})`, async () => {
  const source = `
export function sum(values: readonly int[]):int {
  let total:int = 0;
  for (const value of values) total = total + value;
  return total;
}
export function walked(values:boolean[], replacement:boolean[]):boolean {
  let result = false;
  for (const value of values) {
    values = replacement;
    if (!value) break;
    result = !result;
    continue;
  }
  return result;
}`;
  const names = ["sum", "walked"];
  const result = await compileSource(source, names, (program, options, target) => {
    for (const name of names) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const { mir } = program.modules.flatMap(module => module.bodies)
        .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
      const iteration = mir.blocks.find(block => block.terminator.kind === "indexed-test").terminator;
      const view = mir.places[iteration.place].base;
      assert.equal(view.kind, "checked");
      assert.equal(view.projection.kind, "index");
      assert.notEqual(iteration.next, iteration.done);
      const receiver = mir.places[view.place].base;
      const cursor = mir.places[view.projection.operand.place].base;
      assert.deepEqual([receiver.kind, cursor.kind], ["local", "local"]);
      assert.deepEqual([receiver.local, cursor.local].map(local => mir.locals[local].role.kind), ["temporary", "temporary"]);
    }
    return target.handoff(program, options);
  }, defaultOptions, { library });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /local\d+\s*<\s*local\d+\.Length/u);
  assert.doesNotMatch(artifact.text, /GetEnumerator|\.ToArray\(|\.Clone\(/u);
  assert.equal(runNative(artifact, `System.Console.Write(Module.sum([]) + ":");
System.Console.Write(Module.sum([int.MaxValue, 1]) + ":");
System.Console.Write(Module.walked([true, false, true], [true]) + ":");
System.Console.Write(Module.walked([true, true], [false]) + ":");
System.Console.Write(Module.walked([], [true]));`), "0:-2147483648:True:False:False");
});

test("selected managed-array stores evaluate the value before the native bounds failure", async () => {
  const source = `
let reached: boolean = false;
function amount(flag: boolean): boolean { reached = flag; return flag; }
export function exchange(values: boolean[], key: int, flag: boolean): boolean {
  values[key] = amount(flag);
  return values[1];
}
export function load(values: readonly boolean[], key: int): boolean {
  let result: boolean;
  result = values[key];
  return result;
}
export function wide(values: readonly boolean[]): boolean {
  let key = 4294967296;
  return values[key];
}
export function last(): boolean { return reached; }`;
  const modes = { library: "es5" };
  const names = ["exchange", "load", "wide", "last"];
  const result = await compileSource(source, names, (program, options, target) => {
    const entry = program.index.initialization.external.find(row => row.name === "exchange");
    const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected"
      && row.tir.owner === entry.definitions[0]);
    const [call, store, read] = body.mir.blocks.map(block => block.terminator)
      .filter(end => end.kind === "call" || end.kind === "check");
    assert.deepEqual([call.kind, store.kind, read.kind], ["call", "check", "check"]);
    assert.equal(body.mir.blocks[call.next].terminator === store, true);
    assert.equal(store.unwind.kind, "escape");
    assert.equal(read.unwind.kind, "escape");
    const operation = body.mir.blocks[store.next].statements[0];
    assert.equal(operation.kind, "assign");
    assert.equal(operation.place, store.place);
    assert.deepEqual(operation.value, { kind: "use", operand: { kind: "place", place: call.destination } });
    return emitScalarTarget(program, options, target);
  }, defaultOptions, modes);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /public static bool (exchange|load)\(bool\[\] values, int key/u);
  assert.match(artifact.text, /long local\d+;/u);
  assert.equal((artifact.text.match(/\[local\d+\]|\[1L\]/gu) ?? []).length, 4);
  assert.doesNotMatch(artifact.text, /\.Length|\(int\)|System\.IndexOutOfRangeException/u);
  assert.equal(runNative(artifact, `using System;
    bool[] values = { true, true };
    Console.Write($"{Module.exchange(values, 0, false)}:{values[0]}:{Module.load(values, 1)}:");
    try { Module.exchange(values, -1, true); }
    catch (IndexOutOfRangeException) { Console.Write($"store bounds:{Module.last()}:{values[0]}:"); }
    try { Module.load(values, -1); }
    catch (IndexOutOfRangeException) { Console.Write("load bounds:"); }
    try { Module.wide(values); }
    catch (IndexOutOfRangeException) { Console.Write("wide bounds"); }
  `), "True:False:True:store bounds:True:False:load bounds:wide bounds");

  const denied = await compileSource("export function write(values: readonly boolean[]): void { values[0] = true; }", ["write"],
    () => assert.fail("A write to a readonly source array must not reach the native receiver."), defaultOptions, modes);
  assert.equal(denied.kind, "refused");
  assert.deepEqual(denied.diagnostics.map(row => row.code.rendered), ["TS2542"]);
});

test("selected array construction allocates one backing and copies the spread before the tail", async () => {
  const source = `
function before(range: boolean[]): boolean { range[0] = true; return false; }
function after(range: boolean[]): boolean { range[0] = false; return true; }
export function pack(range: boolean[]): boolean[] { return [before(range), ...range, after(range)]; }
export function copy(range: boolean[]): boolean[] { return [...range]; }
export function empty(): boolean[] { return []; }`;
  const names = ["pack", "copy", "empty"];
  const expected = { pack: [2, 1], copy: [0, 0], empty: [0, null] };
  const result = await compileSource(source, names, (program, options, target) => {
    for (const name of names) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected"
        && row.tir.owner === entry.definitions[0]);
      const starts = body.mir.blocks.filter(block => block.terminator.kind === "array-start");
      assert.equal(starts.length, 1);
      const [start] = starts;
      const { fixedCount, range } = start.terminator;
      assert.deepEqual([fixedCount, range?.part ?? null], expected[name]);
      assert.equal(start.terminator.extentFailure.kind, "escape");
      assert.equal(start.terminator.allocationFailure.kind, "escape");
      const end = body.mir.blocks.flatMap(block => block.statements).find(row => row.kind === "array-finish");
      assert.equal(end?.start, start.id);
      if (name === "pack") {
        const before = body.mir.blocks.find(block => block.terminator.kind === "call" && block.terminator.next === start.id);
        assert.ok(before);
        const copied = body.mir.blocks[start.terminator.next];
        assert.equal(copied.statements.some(row => row.kind === "array-range" && row.part === range.part), true);
        assert.equal(copied.terminator.kind, "call");
      }
    }
    return emitScalarTarget(program, options, target);
  }, defaultOptions, { library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.equal((artifact.text.match(/\bnew bool\[/gu) ?? []).length, 3);
  assert.equal((artifact.text.match(/\.Length\b/gu) ?? []).length, 2);
  assert.equal((artifact.text.match(/global::System\.Array\.Copy\(/gu) ?? []).length, 2);
  assert.match(artifact.text, /new bool\[checked\(arrayRangeLength\d+ \+ 2\)\]/u);
  assert.doesNotMatch(artifact.text, /Clone|ToArray|List</u);
  assert.equal(runNative(artifact, `using System;
    bool[] input = { false, true };
    var built = Module.pack(input);
    var copied = Module.copy(input);
    var empty = Module.empty();
    Console.Write($"{built.Length}:{built[0]}:{built[1]}:{built[2]}:{built[3]}:{input[0]}:" +
      $"{ReferenceEquals(input, copied)}:{copied[1]}:{empty.Length}:{ReferenceEquals(empty, Module.empty())}");
  `), "4:False:True:True:True:False:False:True:0:False");
});

test("a fresh native array uses the selected element carrier and refuses an incompatible native element before handoff", async () => {
  const imports = 'import type { long } from "@tsonic/csharp/types.js";';
  const source = `${imports}\nexport function pack(value: long): long[] { return [value]; }`;
  const result = await compileReflectedSource(source, ["pack"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.equal([...artifact.text.matchAll(/\bnew long\[/gu)].length, 1);
  assert.equal(runNative(artifact, `
    long[] values = Module.pack(9007199254740993L);
    System.Console.Write($"{values.Length}:{values[0]}");
  `), "1:9007199254740993");

  const invalid = `import type { float } from "@tsonic/csharp/types.js";\nexport function pack(value: number): float[] { return [value]; }`;
  const checked = await checkNativeSource(invalid);
  assert.deepEqual(checked.diagnostics, []);
  assert.deepEqual(checked.extensionDiagnostics, []);
  const denied = await compileReflectedSource(invalid, ["pack"],
    () => assert.fail("An incompatible native element must not reach the receiver."));
  assert.equal(denied.kind, "refused");
  assert.deepEqual(denied.diagnostics.map(row => [row.code.rendered, row.site.origin.start]),
    [["TSONIC_ARRAY_CONSTRUCTION", invalid.lastIndexOf("[value]")]]);
});

for (const [library, source] of [["es5", `
function count<T>(values: readonly T[]): number { return values.length; }
function select<T>(values: readonly T[]): readonly T[] { return values; }
export function run(): boolean { return count([]) === 0 && select([]).length === 0; }
`], ["native", `
function inspect<T>(_values: readonly T[]): boolean { return true; }
function select<T>(values: readonly T[]): readonly T[] { return values; }
export function run(): boolean { return inspect([]) && inspect(select([])); }
`]]) test(`empty generic arrays keep their uninhabited elements and fresh allocations on ${library}`, async () => {
  const outcome = await compileSource(source, ["run"], (program, options, target) => {
    const starts = program.modules.flatMap(row => row.bodies).filter(row => row.kind === "selected")
      .flatMap(row => row.mir.blocks.map(block => block.terminator).filter(term => term.kind === "array-start"));
    assert.deepEqual(starts.map(term => [term.fixedCount, term.range]), [[0, null], [0, null]]);
    assert.notEqual(starts[0].place, starts[1].place);
    return target.handoff(program, options);
  }, defaultOptions, { library });
  assert.equal(outcome.kind, "ok", outcome.diagnostics[0]?.message);
  const artifact = outcome.value.artifacts.find(row => row.path === "Module.cs");
  const project = outcome.value.artifacts.find(row => row.kind === "project" && !row.path.includes("/"));
  assert.ok(project);
  assert.equal((artifact.text.match(/new global::Tsonic\.CSharp\.Runtime\.Never\[0\]/gu) ?? []).length, 2);
  assert.doesNotMatch(artifact.text, /Array\.Empty|TsValue|\.ToArray\(|\.Clone\(|\.Value</u);

  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(resolve(parent, "empty-native-array-"));
  writeReturnedArtifacts(resolve(root, "generated"), outcome.value.artifacts);
  const driver = resolve(root, "driver");
  mkdirSync(driver);
  writeFileSync(resolve(driver, "Driver.csproj"), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>
<TargetFramework>net11.0</TargetFramework><OutputType>Exe</OutputType></PropertyGroup>
<ItemGroup><ProjectReference Include="../generated/${project.path}" /></ItemGroup></Project>`);
  writeFileSync(resolve(driver, "Program.cs"), "System.Console.Write(Module.run());");
  assert.equal(execFileSync("dotnet", ["run", "--configuration", "Release", "--nologo", "--disable-build-servers"],
    { cwd: driver, encoding: "utf8" }).trim(), "True");
});

test("a rejected array return and initializer retain their original source errors and notes", async () => {
  const source = `import type { long } from "@tsonic/csharp/types.js";
export function returned(flag: boolean): long[] { return [flag]; }
export function initialized(text: string): long[] { const result: long[] = [text]; return result; }`;
  const checked = await checkNativeSource(source);
  assert.deepEqual(checked.diagnostics.map(row => row.code), [2322, 2322]);
  const denied = await compileReflectedSource(source, ["returned", "initialized"],
    () => assert.fail("Rejected source writes must not reach the native receiver."));
  assert.equal(denied.kind, "refused");
  assert.deepEqual(denied.diagnostics.map(row => [row.code.rendered, row.site.origin.start, row.site.origin.length]),
    [["TS2322", source.indexOf("[flag]") + 1, "flag".length], ["TS2322", source.indexOf("[text]") + 1, "text".length]]);
  assert.deepEqual(denied.diagnostics.map(row => row.related.map(note => note.code.number)),
    checked.diagnostics.map(row => row.relatedInformation.map(note => note.code)));
  assert.equal(denied.diagnostics.every(row => row.related.length !== 0), true);
});

test("a provider collection constructor consumes the actual native array without an adapter", async () => {
  const imports = 'import { List } from "@tsonic/dotnet/System.Collections.Generic.js";';
  const source = `${imports}
export function copy(values:number[]):List<number> { return new List<number>(values); }
export function literal():List<number> { return new List<number>([1.5, 2.5]); }
export function sized():List<number> { return new List<number>(3); }`;
  const result = await compileReflectedSource(source, ["copy", "literal", "sized"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /new global::System\.Collections\.Generic\.List<double>\(\(global::System\.Collections\.Generic\.IEnumerable<double>\)/u);
  assert.equal([...artifact.text.matchAll(/\bnew double\[/gu)].length, 1);
  assert.doesNotMatch(artifact.text, /\.ToArray\(|\.Select\(|\.Clone\(|foreach/u);
  assert.equal(runNative(artifact, `using System;
using System.Collections.Generic;
double[] source = { 2.5, 4.5 };
List<double> copied = Module.copy(source);
source[0] = 9;
var literal = Module.literal();
var sized = Module.sized();
for (int iteration = 0; iteration < 256; iteration++) {
    GC.KeepAlive(Module.copy(source));
    GC.KeepAlive(new List<double>(source));
}
long start = GC.GetAllocatedBytesForCurrentThread();
for (int iteration = 0; iteration < 4096; iteration++) GC.KeepAlive(Module.copy(source));
long generated = GC.GetAllocatedBytesForCurrentThread() - start;
start = GC.GetAllocatedBytesForCurrentThread();
for (int iteration = 0; iteration < 4096; iteration++) GC.KeepAlive(new List<double>(source));
long handwritten = GC.GetAllocatedBytesForCurrentThread() - start;
Console.Write(copied[0] == 2.5 && copied[1] == 4.5 && literal[0] == 1.5 && literal[1] == 2.5 && sized.Count == 0 && sized.Capacity == 3);
Console.Write(":" + (generated == handwritten && generated > 0));`), "True:True");
  const invalid = `${imports} export function wrong(values:string[]):List<number> { return new List<number>(values); }`;
  const refused = await compileReflectedSource(invalid, ["wrong"], () => assert.fail("The rejected constructor reached C#."));
  assert.equal(refused.kind, "refused");
  assert.deepEqual(refused.diagnostics.map(row => row.code.rendered), ["TS2769"]);
  assert.match(refused.diagnostics[0].message, /No overload matches this call/u);
});

test("selected rest entries receive the completed native array even after fixed omission", async () => {
  const source = `
function select(flag: boolean = true, ...values: boolean[]): boolean[] {
  if (flag) return [true, ...values];
  return values;
}
export function omitted(): boolean[] { return select(); }
export function supplied(range: boolean[]): boolean[] { return select(false, false, ...range, true); }
export function direct(...values: boolean[]): boolean[] { return values; }`;
  const names = ["omitted", "supplied", "direct"];
  const result = await compileSource(source, names, (program, options, target) => {
    for (const name of ["omitted", "supplied"]) {
      const entry = program.index.initialization.external.find(row => row.name === name);
      const body = program.modules.flatMap(module => module.bodies).find(row => row.kind === "selected"
        && row.tir.owner === entry.definitions[0]);
      const call = body.mir.blocks.find(block => block.terminator.kind === "call").terminator;
      const start = body.mir.blocks.find(block => block.terminator.kind === "array-start").terminator;
      assert.deepEqual(call.arguments.map(argument => argument.kind), [name === "omitted" ? "omitted" : "value", "value"]);
      assert.deepEqual(call.arguments[1].operand, { kind: "place", place: start.place });
      assert.equal(call.callee.resolution.decision.parameters[1].kind, "array-rest");
    }
    return emitScalarTarget(program, options, target);
  }, defaultOptions, { library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /public static bool\[\] direct\(params bool\[\] values\)/u);
  assert.equal((artifact.text.match(/\bparams bool\[\]/gu) ?? []).length, 3);
  assert.equal((artifact.text.match(/\bnew bool\[/gu) ?? []).length, 4);
  assert.equal(runNative(artifact, `using System;
    bool[] input = { true, false };
    var omitted = Module.omitted();
    var supplied = Module.supplied(input);
    Console.Write($"{omitted.Length}:{omitted[0]}:{supplied.Length}:{supplied[0]}:{supplied[1]}:{supplied[2]}:{supplied[3]}:" +
      $"{ReferenceEquals(input, Module.direct(input))}");
  `), "1:True:4:False:True:False:True:True");
});

test("non-null assertions preserve native absence and evaluate only the authored operations", async () => {
  for (const failure of ["unwind", "abort"]) {
    const source = `
      let calls:int = 0;
      function next():int|undefined { calls = calls + 1; return undefined; }
      export function discard():int { next()!; return calls; }
      export function lifted(value:int|undefined):int|undefined { return value!; }
      export function required(value:int|undefined):int { if(value === undefined) return 7; return value!; }
      export function alreadyPresent(value:int):int { return value!; }
      export function reference(value:string|undefined):string { return value!; }
      export function absentReference():string { return undefined!; }
    `;
    const options = { selectNativeFacts: facts => ({ ...facts, absentAccessFailure: failure }) };
    const outcome = await compileSource(source, ["discard", "lifted", "required", "alreadyPresent", "reference", "absentReference"], emitScalarTarget, defaultOptions, options);
    assert.equal(outcome.kind, "ok", outcome.diagnostics[0]?.message);
    const [artifact] = outcome.value.artifacts;
    assert.match(artifact.text, /public static int required\(int\? value\)/u);
    assert.doesNotMatch(artifact.text, /NullReferenceException|FailFast|\.Value\b/u);
    assert.equal((artifact.text.match(/== null/gu) ?? []).length, 1);
    assert.equal(runNative(artifact, `using System;
      var held = new string('x',2);
      Console.Write($"{Module.discard()}:{Module.discard()}:{Module.lifted(null) is null}:{Module.lifted(0)}:{Module.required(null)}:{Module.required(int.MinValue)}:{Module.alreadyPresent(0)}:{Module.reference(null) is null}:{ReferenceEquals(held,Module.reference(held))}:{Module.absentReference() is null}");
    `, { nullable: true }), "1:2:True:0:7:-2147483648:0:True:True:True");
    const incompatible = await compileSource("export function required(value:int|undefined):int { return value!; }",
      ["required"], emitScalarTarget, defaultOptions, options);
    assert.equal(incompatible.kind, "refused");
    assert.deepEqual(incompatible.diagnostics.map(row => row.code.rendered), ["TSONIC_INCOMPATIBLE_NATIVE_FLOW"]);
    assert.equal("value" in incompatible, false);
  }
});

test("C# preserves selected switch edges and evaluates even a case-free subject once", async () => {
  const result = await compileSource(`
    let visits: int = 0;
    function tick(): boolean { visits = visits + 1; return false; }
    export function empty(): int { switch (tick()) {} return visits; }
    export function known(first: int, second: int): int {
      switch (false) { case false: return second; default: return first; }
    }
    export function fallthrough(flag: boolean, first: int, second: int): int {
      switch (flag) { default: first = second; case true: break; }
      return first;
    }
  `, ["empty", "known", "fallthrough"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  const driver = `using System;
public class Entry {
    public static void Main() {
        Console.WriteLine($"{Module.empty()}:{Module.empty()}:{Module.known(4, 9)}");
        Console.WriteLine($"{Module.fallthrough(true, 4, 9)}:{Module.fallthrough(false, 4, 9)}");
    }
}`;
  assert.equal(runNative(artifact, driver), "1:2:9\n4:9");
});

test("C# uses the selected provided entry and preserves the actual earlier formal in a default", async () => {
  const result = await compileSource(`
    let hits: int = 0;
    function next(): int { hits = hits + 1; return hits; }
    export function choose(value: int | undefined = next(), other: int = value ?? 0): int {
      return (value ?? 0) + other;
    }
    export function exercise(): int { return choose() + choose(undefined) + choose(4) + choose(3, 7); }
    export function seen(): int { return hits; }
  `, ["choose", "exercise", "seen"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /public static int choose\(\)/u);
  assert.match(artifact.text, /public static int choose\(int\? value\)/u);
  assert.match(artifact.text, /public static int choose\(int\? value, int other\)/u);
  assert.doesNotMatch(artifact.text, /\b(?:Func|Action|dynamic)\b/u);
  const driver = `using System;
public class Entry {
    public static void Main() {
        Console.WriteLine($"{Module.exercise()}:{Module.seen()}");
        Console.WriteLine($"{Module.choose(null, 7)}:{Module.seen()}");
        Console.WriteLine($"{Module.exercise()}:{Module.seen()}");
        Console.WriteLine($"{Module.choose()}:{Module.seen()}");
    }
}`;
  assert.equal(runNative(artifact, driver), "20:1\n7:1\n22:2\n6:3");
});

test("the C# receiver calls each selected scalar specialization of the same source body", async () => {
  const emit = (program, options, target) => {
    const chosen = program.modules.flatMap(module => module.bodies).filter(body => body.kind === "selected"
      && body.instance.bindings.kind === "instantiated" && body.instance.bindings.bindings.methodBindings.length !== 0);
    assert.equal(chosen.length, 2);
    assert.equal(chosen[0].instance.body, chosen[1].instance.body);
    assert.deepEqual(chosen.map(body => program.index.types.terms[body.mir.result].primitive).sort(), ["bool", "float64"]);
    return emitScalarTarget(program, options, target);
  };
  const result = await compileSource(`
function echo<T>(value:T):T { return value; }
export function booleanValue(value:boolean):boolean { return echo(value); }
export function numericValue(value:number):number { return echo(value); }`, ["booleanValue", "numericValue"], emit);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  const boolean = /internal static bool (body\w*)\(bool \w+\)/u.exec(artifact.text);
  const numeric = /internal static double (body\w*)\(double \w+\)/u.exec(artifact.text);
  assert.ok(boolean && numeric);
  assert.notEqual(boolean[1], numeric[1]);
  assert.match(artifact.text, new RegExp(`= global::Module\\.${boolean[1]}\\(value\\);`, "u"));
  assert.match(artifact.text, new RegExp(`= global::Module\\.${numeric[1]}\\(value\\);`, "u"));
  const observed = runNative(artifact, `using System;
Console.WriteLine($"{Module.booleanValue(true)}:{Module.booleanValue(false)}:{Module.numericValue(1.25) * 4}");
Console.WriteLine(BitConverter.DoubleToInt64Bits(Module.numericValue(-0.0)) == long.MinValue);
Console.WriteLine(double.IsNaN(Module.numericValue(double.NaN)));`);
  assert.equal(observed, "True:False:5\nTrue\nTrue");
});

test("the C# receiver compares selected int and long operands without floating rounding or truncation", async () => {
  const result = await compileSource(`
export function equal(value:int):boolean { let actual=1; return value===actual; }
export function huge(value:int):boolean { let actual=4294967296; return actual===value; }
export function before(value:int):boolean { let actual=1; return value<actual; }
export function different(value:int):boolean { let actual=0; return actual!==value; }
`, ["equal", "huge", "before", "different"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /public static bool equal\(int value\)/u);
  assert.match(artifact.text, /long local\d+;/u);
  assert.match(artifact.text, /value == local\d+/u);
  assert.match(artifact.text, /local\d+ != value/u);
  assert.doesNotMatch(artifact.text, /\bdouble\b|\(int\)/u);
  const output = runNative(artifact, `
System.Console.WriteLine($"{Module.equal(1)}:{Module.equal(0)}:{Module.huge(0)}:{Module.before(int.MinValue)}:{Module.before(1)}:{Module.different(-1)}:{Module.different(0)}");`);
  assert.equal(output, "True:False:False:True:False:True:False");
});

test("a cyclic import uses the completed Host schedule and only refuses an actual early read", async () => {
  const entry = (returned) => `
import { previous } from "./provider.js";
export function inspect(value: boolean): boolean { return ${returned}; }
export const current: boolean = previous;
`;
  const provider = `
import { inspect } from "./main.js";
export const previous: boolean = inspect(true);
`;
  const sources = { "provider.ts": provider };
  const accepted = await compileReflectedSource(entry("value"), ["current", "inspect"], emitScalarTarget, [], { sources });
  assert.equal(accepted.kind, "ok", accepted.diagnostics[0]?.message);
  assert.equal(runNative(accepted.value.artifacts[0], `using System;
public class Entry {
  public static void Main() { Console.WriteLine($"{Module.current}:{Module.inspect(false)}"); }
}`), "True:False");

  const earlier = entry("current");
  const refused = await compileReflectedSource(earlier, ["current", "inspect"], () =>
    assert.fail("a source read before initialization must not reach the C# receiver"), [], { sources });
  assert.equal(refused.kind, "refused");
  assert.equal(Object.hasOwn(refused, "value"), false);
  assert.deepEqual(refused.diagnostics.map(row => row.code.rendered), ["TSONIC_STATIC_READ_BEFORE_INITIALIZATION"]);
  const [diagnostic] = refused.diagnostics;
  assert.equal(diagnostic.source, "initialization");
  assert.equal(diagnostic.site.kind, "source");
  assert.equal(earlier.slice(diagnostic.site.origin.start, diagnostic.site.origin.start + diagnostic.site.origin.length), "current");
});

test("the C# receiver uses eager scalar dependencies in the completed Host module order", async () => {
  const program = `
import { read } from "./values.js";
import type { Result } from "types-dependency";
const captured: int = read() + 22;
export function total(): Result { return captured; }`;
  const dependencies = {
    sources: { "values.ts": `import type { int } from "@tsonic/csharp/types.js";
      const initial: int = 20;
      export function read(): int { return initial; }` },
    packages: { "types-dependency": `import type { int } from "@tsonic/csharp/types.js";
      import "./missing.js";
      export type Result = int;` },
  };
  let initializationCount = 0;
  const emit = (completed, options, target) => {
    initializationCount = completed.index.initialization.modules.length;
    const entry = completed.index.initialization.external.find(row => row.name === "total");
    const body = completed.modules.flatMap(module => module.bodies)
      .find(row => row.kind === "selected" && row.tir.owner === entry.definitions[0]);
    const signature = completed.index.types.signatures[body.tir.signature];
    assert.equal(completed.index.types.terms[signature.result].primitive, "int32");
    return emitScalarTarget(completed, options, target);
  };
  const result = await compileSource(program, ["total"], emit, defaultOptions, dependencies);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  assert.equal(initializationCount, 2);
  const [artifact] = result.value.artifacts;
  assert.equal(runNative(artifact, "System.Console.WriteLine(Module.total());"), "42");

  const eager = await compileSource('import "types-dependency";\n' + program, ["total"], () =>
    assert.fail("source refusal in an eager dependency must not invoke the receiver"), defaultOptions, dependencies);
  assert.equal(eager.kind, "refused");
  assert.deepEqual(eager.diagnostics.map(row => row.code.rendered), ["TS2882"]);
});

test("source refusal never invokes the receiver and unsupported scalar target inputs never emit", async () => {
  const source = await compileSource("export function total(): int { return missing; }", ["total"], () =>
    assert.fail("a source refusal must not call the C# receiver"));
  assert.equal(source.kind, "refused");
  assert.deepEqual(source.diagnostics.map(row => row.code.rendered), ["TS2304"]);

  const unsupported = await compileSource("export function total(): int { return 42; }", ["total"], emitScalarTarget,
    { kind: "record", fields: [["unknownSetting", "Selected"]] });
  assert.equal(unsupported.kind, "refused");
  assert.deepEqual(unsupported.diagnostics.map(row => row.code.rendered), ["CSHARP_UNSUPPORTED_SELECTED_OPERATION"]);
  assert.match(unsupported.diagnostics[0].message, /target option 'unknownSetting'/u);
  assert.equal(Object.hasOwn(unsupported, "value"), false);
});

test("selected C# project output keeps admitted options and never writes the user's project", async () => {
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(resolve(parent, "selected-project-artifacts-"));
  const dependency = resolve(root, "user-dependency", "Dependency.csproj");
  mkdirSync(resolve(root, "user-dependency"));
  writeFileSync(dependency, '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework></PropertyGroup></Project>');
  const options = { kind: "record", fields: [
    ["assemblyName", "Selected"],
    ["namespace", "Selected.Native"],
    ["nullable", false],
    ["properties", { kind: "record", fields: [["CheckForOverflowUnderflow", true]] }],
    ["references", { kind: "record", fields: [["projects", [relative(repoRoot, dependency)]]] }],
  ] };
  const source = "export function add(left: int, right: int): int { return left + right; }";
  const emitted = resolve(root, "emitted");
  const result = await compileSource(source, ["add"], emitScalarTarget, options, {
    paths: { ...selectedPaths, targetOutputRoot: emitted },
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [sourceFile, projectFile] = result.value.artifacts;
  assert.equal(projectFile.kind, "project");
  assert.equal(projectFile.path, "Selected.csproj");
  assert.match(projectFile.text, /<Nullable>disable<\/Nullable>/u);
  assert.match(projectFile.text, /<CheckForOverflowUnderflow>true<\/CheckForOverflowUnderflow>/u);
  assert.equal(projectFile.text.includes(`<ProjectReference Include="${dependency}" />`), true);
  assert.match(sourceFile.text, /namespace Selected\.Native/u);
  const runtime = result.value.artifacts.find(row => row.path.endsWith("/Tsonic.CSharp.Runtime.csproj"));
  assert.ok(runtime, "The generated project must return the selected core runtime project.");
  assert.equal(runtime.kind, "project");
  assert.ok(runtime.text.includes(fileURLToPath(import.meta.resolve("@tsonic/csharp-runtime/runtime.csproj"))));
  assert.ok(projectFile.text.includes(`<ProjectReference Include="${runtime.path}" />`));
  assert.deepEqual(result.value.artifacts.map(row => row.path), [sourceFile.path, projectFile.path, runtime.path]);
  assert.equal(existsSync(emitted), false, "Rendering must not publish any output.");
  writeReturnedArtifacts(emitted, result.value.artifacts);
  execFileSync("dotnet", ["build", projectFile.path, "--nologo", "--disable-build-servers"], {
    cwd: emitted, encoding: "utf8",
  });

  const userPath = resolve(root, "Owned.csproj");
  const original = "<Project Sdk=\"Microsoft.NET.Sdk\" />";
  writeFileSync(userPath, original);
  const owned = await compileSource(source, ["add"], emitScalarTarget, { kind: "record", fields: [["projectFile", userPath]] });
  assert.equal(owned.kind, "ok", owned.diagnostics[0]?.message);
  assert.deepEqual(owned.value.artifacts.map(artifact => artifact.kind), ["source"]);
  assert.equal(readFileSync(userPath, "utf8"), original);

  const reserved = await compileSource(source, ["add"], emitScalarTarget, {
    kind: "record", fields: [["properties", { kind: "record", fields: [["targetframework", "net9.0"]] }]],
  });
  assert.deepEqual(reserved.diagnostics.map(row => row.code.rendered), ["CSHARP_PROJECT_PROPERTY_OWNERSHIP_INVALID"]);
  assert.equal(Object.hasOwn(reserved, "value"), false);
  const invalid = withSelectedCsharpTarget(nativeSelection({ kind: "record", fields: [
    ["assemblyName", "invalid/name"], ["namespace", "A..B"],
    ["properties", { kind: "record", fields: [["TargetFramework", "net9.0"]] }],
  ] }), { ...selectedPaths, get cacheRoot() { assert.fail("An invalid project opened reflection."); } },
  () => assert.fail("An invalid project reached checking."));
  assert.deepEqual(invalid.diagnostics.map(row => row.code.rendered), ["CSHARP_PROJECT_ASSEMBLY_NAME_INVALID",
    "CSHARP_PROJECT_NAMESPACE_INVALID", "CSHARP_PROJECT_PROPERTY_OWNERSHIP_INVALID"]);
  assert.ok(invalid.diagnostics.every(row => row.evidence.includes("target.capability=csharp.project-model")));
  assert.equal(Object.hasOwn(invalid, "value"), false);
});

test("the selected JS surface returns a relocatable native runtime dependency graph", async () => {
  const result = await compileReflectedSource("export function retained(value:boolean):boolean { return value; }",
    ["retained"], emitScalarTarget, [], { library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [source, project, core, js] = result.value.artifacts;
  assert.equal(result.value.artifacts.length, 4);
  assert.equal(source.kind, "source");
  assert.ok(core.path.endsWith("/Tsonic.CSharp.Runtime.csproj"));
  assert.ok(js.path.endsWith("/Tsonic.CSharp.Js.csproj"));
  for (const runtime of [core, js]) assert.ok(project.text.includes(`<ProjectReference Include="${runtime.path}" />`));
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const emitted = mkdtempSync(resolve(parent, "selected-js-runtime-"));
  writeReturnedArtifacts(emitted, result.value.artifacts);
  const build = () => execFileSync("dotnet", ["build", project.path, "--nologo", "--disable-build-servers"], {
    cwd: emitted, encoding: "utf8",
  });
  build();
  build();
  for (const assembly of ["Tsonic.CSharp.Runtime", "Tsonic.CSharp.Js"])
    assert.equal(existsSync(resolve(emitted, "bin/Debug/net11.0", assembly + ".dll")), true);
});

test("the pack's own starter source and settings build and run without an authored Main", async () => {
  const { createCsharpStarterProject } = await import("@tsonic/target-csharp");
  const { loadFrontFixture } = await import(fixtureFiles("front/checked-module.mjs"));
  const { analysisLimits } = await import(fixtureFiles("front/analysis-input.mjs"));
  const fixture = await loadFrontFixture();
  const starter = createCsharpStarterProject({ projectName: "hello-csharp" });
  const sourceFiles = Object.fromEntries(starter.files.map(file => [relative("src", file.path), file.contents]));
  const options = { kind: "record", fields: Object.entries(starter.target.options) };
  const result = await compileCsharpSession({
    limits: analysisLimits(), selection: nativeSelection(options),
    targetModule: fixture.packageOf(csharpPackageRoot), capabilityModules: [],
  }, selectedPaths, () => fixture.captureProject({ sourceFiles, libraries: [], providerPackages: [csharpPackageInput()] }), emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const directory = mkdtempSync(resolve(repoRoot, ".temp/starter-executable-"));
  writeReturnedArtifacts(directory, result.value.artifacts);
  const project = result.value.artifacts.find(artifact => artifact.kind === "project" && artifact.path === "HelloCsharp.csproj");
  assert.ok(project);
  const output = execFileSync("dotnet", ["run", "--project", project.path, "--configuration", "Release", "--disable-build-servers"],
    { cwd: directory, encoding: "utf8", env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" } }).trim();
  assert.equal(output, "Hello from hello-csharp!");
});

test("readable strings retain exact UTF-16 through a callback and the generated executable", async () => {
  const source = [
    'import { Console } from "@tsonic/dotnet/System.js";',
    "class Func {}",
    "function apply(callback: (value: string) => string, value: string): string { return callback(value); }",
    'const readable = `first """ line',
    "  \\${value} 😀",
    "`;",
    'const escaped = "left\\r\\nright";',
    'Console.Write(apply((value: string): string => value, readable + "|" + escaped));',
  ].join("\n");
  const options = { kind: "record", fields: [["outputType", "Exe"]] };
  const result = await compileReflectedSource(source, [], emitScalarTarget, [], { options });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const projectFile = result.value.artifacts.find(artifact => artifact.kind === "project" && !artifact.path.includes("/"));
  assert.ok(projectFile);
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "exact-human-output-native-"));
  writeReturnedArtifacts(project, result.value.artifacts);
  const native = { cwd: project, encoding: "utf8", env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" } };
  execFileSync("dotnet", ["build", projectFile.path, "--configuration", "Release", "--disable-build-servers"], native);
  const output = execFileSync("dotnet", ["run", "--project", projectFile.path, "--configuration", "Release", "--no-build", "--no-restore"], native);
  assert.equal(output, 'first """ line\n  ${value} 😀\n|left\r\nright');
});

test("a generated executable starts the selected module schedule, not an authored Main", async () => {
  const source = `
import { step } from "./dependency.js";
import { Console } from "@tsonic/dotnet/System.js";
step();
Console.WriteLine("entry");
export function Main(): void { Console.WriteLine("authored decoy"); }`;
  const sources = { "dependency.ts": `
import { Console } from "@tsonic/dotnet/System.js";
Console.WriteLine("dependency");
export function step(): void { Console.WriteLine("step"); }` };
  const options = { kind: "record", fields: [["assemblyName", "SelectedExecutable"], ["namespace", "Δ.event"], ["outputType", "Exe"]] };
  const receiver = (program, settings, target) => {
    const { initialization } = program.index;
    assert.equal(initialization.modules.length, 2);
    const bodies = program.modules.flatMap(module => module.bodies).filter(row => row.kind === "selected");
    const last = bodies.find(row => row.instance.body === initialization.modules.at(-1).instance.body);
    assert.equal(last.tir.root.origin.module, initialization.entry);
    assert.equal(initialization.external.some(entry => entry.name === "Main"), true);
    return target.handoff(program, settings);
  };
  const result = await compileReflectedSource(source, ["Main"], receiver, [], { options, sources });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [sourceFile, projectFile] = result.value.artifacts;
  assert.match(sourceFile.text, /public static void Main\(\)/u);
  assert.match(sourceFile.text, /private static void Main\(\)/u);
  assert.doesNotMatch(sourceFile.text, /static Module\(\)/u);
  assert.equal(projectFile.path, "SelectedExecutable.csproj");
  assert.match(projectFile.text, /<StartupObject>Δ\.event\.TsonicEntrypoint<\/StartupObject>/u);
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "selected-executable-"));
  writeReturnedArtifacts(project, result.value.artifacts);
  const output = execFileSync("dotnet", ["run", "--project", projectFile.path, "--configuration", "Release", "--disable-build-servers"],
    { cwd: project, encoding: "utf8", env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" } }).trim();
  assert.equal(output, "dependency\nstep\nentry");

  const crossed = await compileReflectedSource(source, ["Main"], receiver, [], { sources, options: {
    kind: "record", fields: [...options.fields, ["properties", { kind: "record", fields: [["startupobject", "Decoy"]] }]],
  } });
  assert.deepEqual(crossed.diagnostics.map(row => row.code.rendered), ["CSHARP_PROJECT_PROPERTY_OWNERSHIP_INVALID"]);
  assert.equal(Object.hasOwn(crossed, "value"), false);
  const invalid = await compileReflectedSource(source + "\nunresolved;", ["Main"], () =>
    assert.fail("an invalid entry source must not emit or invoke dotnet"), [], { options, sources });
  assert.deepEqual(invalid.diagnostics.map(row => row.code.rendered), ["TS2304"]);
});

test("executable startup joins a dependency's initializer before reading its completed store", async () => {
  const source = `
import { Console } from "@tsonic/dotnet/System.js";
import { flag } from "./dependency.js";
if (flag) Console.WriteLine("entry after store");
else Console.WriteLine("entry before store");`;
  const sources = { "dependency.ts": `
import { Console } from "@tsonic/dotnet/System.js";
async function read(): Promise<boolean> { return true; }
Console.WriteLine("dependency before await");
export const flag: boolean = await read();
Console.WriteLine("dependency after store");` };
  const options = { kind: "record", fields: [["assemblyName", "JoinedDependency"], ["outputType", "Exe"]] };
  const result = await compileReflectedSource(source, [], emitScalarTarget, [], { sources, options, library: "es5" });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /private static async global::System\.Threading\.Tasks\.Task Main\(\)/u);
  assert.equal((artifact.text.match(/\basync\b/g) ?? []).length, 3, "only Main, the module, and the authored callable have native async methods");
  const project = result.value.artifacts.find(row => row.path === "JoinedDependency.csproj");
  assert.ok(project);
  const directory = mkdtempSync(resolve(repoRoot, ".temp/joined-dependency-"));
  writeReturnedArtifacts(directory, result.value.artifacts);
  const output = execFileSync("dotnet", ["run", "--project", project.path, "--configuration", "Release", "--disable-build-servers"],
    { cwd: directory, encoding: "utf8", env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" } }).trim();
  assert.equal(output, "dependency before await\ndependency after store\nentry after store");
  const library = await compileReflectedSource(source, [], emitScalarTarget, [], { sources, library: "es5" });
  assert.equal(library.kind, "refused");
  assert.deepEqual(library.diagnostics.map(row => row.code.rendered), ["CSHARP_ASYNC_LIBRARY_MODULE_INITIALIZATION_UNSUPPORTED"]);
  assert.equal(Object.hasOwn(library, "value"), false);
});

test("an authored class cannot capture the generated executable entry type", async () => {
  const source = `
import { Console } from "@tsonic/dotnet/System.js";
class TsonicEntrypoint { ready(flag:boolean):boolean { return !flag; } }
if (new TsonicEntrypoint().ready(false)) { Console.WriteLine("selected"); }`;
  const options = { kind: "record", fields: [["assemblyName", "NamedExecutable"], ["outputType", "Exe"]] };
  const result = await compileReflectedSource(source, [], emitScalarTarget, [], { options });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [sourceFile, projectFile] = result.value.artifacts;
  assert.match(projectFile.text, /<StartupObject>TsonicEntrypoint_1<\/StartupObject>/u);
  const parent = resolve(repoRoot, ".temp");
  mkdirSync(parent, { recursive: true });
  const project = mkdtempSync(resolve(parent, "selected-executable-name-"));
  writeReturnedArtifacts(project, result.value.artifacts);
  const output = execFileSync("dotnet", ["run", "--project", projectFile.path, "--configuration", "Release", "--disable-build-servers"],
    { cwd: project, encoding: "utf8", env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" } }).trim();
  assert.equal(output, "selected");
  assert.match(sourceFile.text, /new global::TsonicEntrypoint\(\)/u);
});

test("the admitted C# namespace qualifies generated declarations and every selected use", async () => {
  const program = `
    const answer: int = 42;
    export function Module(): int { return answer; }
    export function total(): int { return Module(); }`;
  const options = { kind: "record", fields: [["namespace", "Δ.event"]] };
  const result = await compileSource(program, ["Module", "total"], emitScalarTarget, options);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /namespace Δ\.@event/u);
  assert.match(artifact.text, /class Module_1/u);
  assert.match(artifact.text, /global::Δ\.@event\.Module_1\.Module\(/u);
  assert.match(artifact.text, /global::Δ\.@event\.Module_1\.field/u);
  assert.equal(runNative(artifact, "System.Console.Write(Δ.@event.Module_1.total());"), "42");

  for (const invalid of ["Δ..event", 42]) {
    const denied = await compileSource(program, ["Module", "total"], emitScalarTarget,
      { kind: "record", fields: [["namespace", invalid]] });
    assert.equal(denied.kind, "refused");
    assert.deepEqual(denied.diagnostics.map(row => row.code.rendered), ["CSHARP_PROJECT_NAMESPACE_INVALID"]);
    assert.equal(Object.hasOwn(denied, "value"), false);
  }
});

test("C# generated names cannot capture the selected authored member", async () => {
  for (const callable of ["local0", "signal"]) {
    const result = await compileSource(`
      export function ${callable}(value:int):int { return value; }
      export function total(input:int):int { return ${callable}(input); }
    `, [callable, "total"], emitScalarTarget);
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const [artifact] = result.value.artifacts;
    assert.match(artifact.text, new RegExp(`global::Module\\.${callable}\\(`, "u"));
    assert.equal(runNative(artifact, "System.Console.WriteLine(Module.total(42));"), "42");
  }

  const result = await compileSource(`
    export function Module(value:int):int { return value; }
    export function Δ(value:int):int { return Module(value); }
    export function event(value:int):int { return Δ(value); }
  `, ["Module", "Δ", "event"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  const holder = /public static class (Module_\d+)/u.exec(artifact.text)?.[1];
  assert.ok(holder);
  assert.match(artifact.text, /public static int Module\(/u);
  assert.match(artifact.text, /public static int Δ\(/u);
  assert.match(artifact.text, /public static int @event\(/u);
  assert.equal(runNative(artifact, `System.Console.WriteLine(${holder}.@event(42));`), "42");
});

test("equal export names from different source modules retain distinct native call destinations", async () => {
  const types = 'import type { int } from "@tsonic/csharp/types.js";';
  const source = `
    import { read as left } from "./left.js";
    import { read as right } from "./right.js";
    export function first():int { return left(); }
    export function second():int { return right(); }
  `;
  const sources = {
    "left.ts": types + "export function read():int { return 17; }",
    "right.ts": types + "export function read():int { return 25; }",
  };
  const reads = [{ path: "src/left.ts", name: "read" }, { path: "src/right.ts", name: "read" }];
  for (const [count, client, expected] of [
    [0, 'System.Console.Write($"{Module.first()}:{Module.second()}");', "17:25"],
    [1, 'System.Console.Write($"{Src_left.read()}:{Module.second()}");', "17:25"],
    [2, 'System.Console.Write($"{Src_right.read()}:{Module.first()}:{Module.second()}:{Src_left.read()}");', "25:17:25:17"],
  ]) {
    const result = await compileSource(source, ["first", "second", ...reads.slice(0, count)], emitScalarTarget, defaultOptions, { sources });
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    assert.equal(runNative(result.value.artifacts[0], client), expected);
  }
});

test("native callers retain authored named arguments and the accessible authored return type", async () => {
  const result = await compileReflectedSource(`
    export class Box { constructor(readonly flag:boolean) {} }
    class Detail { constructor(readonly value:boolean) {} read():boolean { return this.value; } }
    export function run(visibleFlag:boolean):Box { return new Box(visibleFlag); }
    export function collide(local1:boolean):boolean { return !local1; }
    export function read(event:boolean):boolean { return new Detail(event).read(); }
  `, ["run", "collide", "read"], emitScalarTarget);
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const [artifact] = result.value.artifacts;
  assert.match(artifact.text, /public class Box\b/u);
  assert.match(artifact.text, /internal class Detail\b/u);
  assert.equal(runNative(artifact, 'Box box = Module.run(visibleFlag:true); System.Console.Write($"{box.flag}:{new Box(flag:false).flag}:{Module.collide(local1:false)}:{Module.read(@event:true)}");'),
    "True:False:True:True");
});

test("a secondary public module starts the user-owned initializer schedule exactly once", async () => {
  const directory = mkdtempSync(resolve(repoRoot, ".temp", "native-module-init-"));
  const project = resolve(directory, "Owned.csproj");
  const original = '<Project Sdk="Microsoft.NET.Sdk" />';
  writeFileSync(project, original);
  const main = `import { read } from "./secondary.js"; import { Console } from "@tsonic/dotnet/System.js";
    Console.WriteLine("main"); export function run():boolean { return read(); }`;
  const result = await compileReflectedSource(main, ["run", { path: "src/secondary.ts", name: "read" }], emitScalarTarget, [], {
    options: { kind: "record", fields: [["projectFile", project]] },
    sources: { "secondary.ts": 'import { Console } from "@tsonic/dotnet/System.js"; Console.WriteLine("secondary"); export function read():boolean { return true; }' },
  });
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  assert.equal(readFileSync(project, "utf8"), original);
  assert.equal(runNative(result.value.artifacts[0], 'System.Console.Write($"{Src_secondary.read()}:{Module.run()}");'),
    "secondary\nmain\nTrue:True");
});
