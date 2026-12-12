import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  createDotnetModuleSpecifierPolicy,
  csharpDotnetProviderContributionKind,
} from "../../../dist/public/provider-dotnet.js";
import {
  createDotnetReflectionTypeDataProvider,
} from "../../helpers/dotnet-reflection-provider.mjs";
import {
  assertCsharpCompilationSucceeded,
  compileCsharpSource,
} from "../../helpers/direct-csharp-session.mjs";
import { executeCsharpConstruction } from "../../helpers/native-construction.mjs";
import {
  buildUnsupportedMemberFixture,
  getCompleteDotnetModule,
} from "../../fixtures/dotnet-provider/dotnet-provider.helpers.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const packageName = "@fixture/advanced-native";
const moduleSpecifier = `${packageName}/ProviderUnsupportedMemberFixtures.js`;

test("advanced .NET API contracts close through provider selection and C# syntax", async context => {
  const assembly = buildUnsupportedMemberFixture();
  const provider = createDotnetReflectionTypeDataProvider({
    references: [assembly],
    disablePersistentCache: true,
  });
  const module = getCompleteDotnetModule(
    provider,
    "@tsonic/dotnet/ProviderUnsupportedMemberFixtures.js",
    {},
  );
  assert.equal("exports" in module, true);
  const staticInterface = requireType(module, "IStaticInterfaceMember");
  const genericHolder = requireType(module, "GenericHolder");
  const createAdapter = requireFunction(module, staticInterface.targetId, "Create");
  const countAdapter = requireFunction(module, staticInterface.targetId, "StaticCount");
  const echoAdapter = requireFunction(module, genericHolder.targetId, "Echo");
  const valueAdapter = requireFunction(module, genericHolder.targetId, "StaticValue");

  const compiled = compileCsharpSource({
    capabilities: [fixtureCapability(dirname(assembly))],
    sourceText: `
      import {
        ByRefReturnSignatures,
        EventSignatures,
        FunctionPointerSignatures,
        GenericNumber,
        MultiIndexer,
        PointerDelegate,
        PointerSignatures,
        RankedArraySignatures,
        RefReturnDelegate,
        StaticInterfaceImplementation,
        ${createAdapter.sourceName},
        ${countAdapter.sourceName},
        ${echoAdapter.sourceName},
        ${valueAdapter.sourceName},
      } from "${moduleSpecifier}";
      import {
        loadptr,
        storeptr,
        unsafecontext,
      } from "@tsonic/core/lang.js";
      import type { int32 } from "@tsonic/core/types.js";
      import type { ptr } from "@tsonic/csharp/lang.js";

      export function ranked(value: RankedArraySignatures): number {
        const matrix = value.MatrixReturn();
        matrix.set(0, 1, 42);
        value.AcceptMatrix(matrix);
        return matrix.get(0, 1);
      }

      export function indexer(value: MultiIndexer): number {
        return value.get(2, 3);
      }

      export function references(value: ByRefReturnSignatures): number {
        const slot = value.ValueRef();
        storeptr(slot, 9);
        return loadptr(value.ReadonlyValueRef());
      }

      export function functionPointers(value: FunctionPointerSignatures): void {
        value.Echo(value.CallbackProperty);
      }

      export function nativePointers(value: PointerSignatures): number {
        unsafecontext();
        const pointer = value.PointerReturn();
        return value.ReadPointer(pointer);
      }

      export function pointerDelegate(
        callback: PointerDelegate,
        pointer: ptr<int32>,
      ): number {
        unsafecontext();
        return callback(pointer);
      }

      export function refReturnDelegate(callback: RefReturnDelegate): number {
        const slot = callback();
        storeptr(slot, 11);
        return loadptr(slot);
      }

      export function events(value: EventSignatures, callback: (value: int32) => void): void {
        value.addChanged(callback);
        value.removeChanged(callback);
      }

      export function operators(left: GenericNumber<int32>, right: GenericNumber<int32>): GenericNumber<int32> {
        return left.operatorAdd(right);
      }

      export function staticMembers(value: int32): int32 {
        const created = ${createAdapter.sourceName}<StaticInterfaceImplementation>();
        const count = ${countAdapter.sourceName}<StaticInterfaceImplementation>();
        const echoed = ${echoAdapter.sourceName}<int32>(value);
        const stored = ${valueAdapter.sourceName}<int32>();
        return created + count + echoed + stored;
      }
    `,
  });

  assertCsharpCompilationSucceeded(compiled);
  const output = compiled.artifacts.get("src/Index.cs") ?? "";
  await context.test("both selected static interface slots use their constrained receiver", () => {
    for (const [local, member] of [["created", "Create\\(\\)"], ["count", "StaticCount"]]) {
      const call = output.match(new RegExp(`int ${local} = (\\w+)<ProviderUnsupportedMemberFixtures\\.StaticInterfaceImplementation>\\(\\);`));
      assert.ok(call, local);
      assert.match(output, new RegExp(`private static int ${call[1]}<(\\w+)>\\(\\)\\s+where \\1 : ProviderUnsupportedMemberFixtures\\.IStaticInterfaceMember\\s*\\{\\s*return \\1\\.${member};`));
    }
    assert.doesNotMatch(output, /StaticInterfaceImplementation\.(?:Create|StaticCount)\b/);
  });
  assert.match(output, /matrix\[0, 1\] = 42/);
  assert.match(output, /return matrix\[0, 1\]/);
  assert.match(output, /return value\[2, 3\]/);
  assert.match(output, /ref int slot = ref value\.ValueRef\(\)/);
  assert.match(output, /slot = 9/);
  assert.match(output, /value\.Changed \+= callback;/);
  assert.match(output, /value\.Changed -= callback;/);
  assert.match(output, /events\([^)]*Action<int> callback\)/);
  assert.match(output, /return left \+ right/);
  assert.match(output, /GenericHolder<int>\.Echo\(value\)/);
  assert.match(output, /GenericHolder<int>\.StaticValue/);
  assert.match(output, /value\.Echo\(value\.CallbackProperty\)/);
  assert.match(output, /int\* pointer = value\.PointerReturn\(\)/);
  assert.match(output, /return value\.ReadPointer\(pointer\)/);
  assert.match(output, /return callback\(pointer\)/);
  assert.match(output, /ref int slot = ref callback\(\)/);
  assert.match(output, /slot = 11/);
  assert.match(output, /return slot/);
});

test("native events preserve the supplied delegate for both add and remove", async context => {
  const assembly = buildUnsupportedMemberFixture();
  const references = [resolve(repoRoot, "test/fixtures/dotnet-provider/unsupported-members/UnsupportedMembersProviderFixture.csproj")];
  const native = `
    var fixture = new ProviderUnsupportedMemberFixtures.EventSignatures();
    int observed = 0;
    Tsonic.Generated.Index.events(fixture, value => observed += value);
    fixture.Raise(100);
    System.Console.WriteLine(observed);`;
  for (const carrier of ["int32", "number"]) await context.test(carrier, () => {
    const compiled = compileCsharpSource({
      capabilities: [fixtureCapability(dirname(assembly))],
      sourceText: `
        import { EventSignatures } from "${moduleSpecifier}";
        import type { int32 } from "@tsonic/core/types.js";
        export function events(value: EventSignatures, callback: (value: ${carrier}) => void): void {
          value.addChanged(callback);
          value.Raise(7);
          value.removeChanged(callback);
        }`,
    });
    assertCsharpCompilationSucceeded(compiled);
    const generated = compiled.artifacts.get("src/Index.cs");
    assert.match(generated, /value\.Changed \+= callback;/);
    assert.match(generated, /value\.Changed -= callback;/);
    const run = () => executeCsharpConstruction(compiled, `native-event-${carrier}`, false, false, references, native);
    if (carrier === "int32") assert.equal(run().trim(), "7");
    else assert.throws(run, /error CS0029: Cannot implicitly convert type 'System\.Action<double>' to 'System\.Action<int>'/u);
  });
});

function fixtureCapability(referenceDirectory) {
  const moduleSpecifierPolicy = createDotnetModuleSpecifierPolicy(packageName);
  return {
    kind: "target-capability",
    id: packageName,
    targetId: "csharp",
    displayName: "Advanced native fixture",
    moduleOwnership: [{ specifierPrefix: moduleSpecifierPolicy.modulePrefix }],
    createTargetContributions() {
      return [{
        kind: csharpDotnetProviderContributionKind,
        providerIdentity: {
          id: "fixture.advanced-native.provider",
          version: "1.0.0",
          target: "csharp",
          displayName: "Advanced native fixture provider",
        },
        moduleSpecifierPolicy,
        referenceDirectoryUrl: pathToFileURL(`${referenceDirectory}/`).href,
        assemblySourcePackages: [{
          assemblyName: "UnsupportedMembersProviderFixture",
          packageName,
        }],
        targetFramework: "net11.0",
      }];
    },
  };
}

function requireType(module, sourceName) {
  const matches = [...module.exports, ...(module.targetOnlyTypes ?? [])]
    .filter((declaration) =>
      declaration.kind === "type" && declaration.sourceName === sourceName);
  assert.equal(matches.length, 1, `Missing exact type '${sourceName}'.`);
  return matches[0];
}

function requireFunction(module, targetBindingId, targetName) {
  const matches = module.exports.filter((declaration) =>
    declaration.kind === "function" &&
    declaration.targetBindingId === targetBindingId &&
    declaration.targetName === targetName);
  assert.equal(matches.length, 1, `Missing exact function '${targetName}'.`);
  return matches[0];
}
