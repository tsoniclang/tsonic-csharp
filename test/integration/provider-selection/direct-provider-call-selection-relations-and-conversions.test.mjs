import {
  assert,
  callEvidence,
  csharpObjectTargetType,
  csharpSourcePrimitiveTargetType,
  csharpStringTargetType,
  directProviderHost,
  passingFact,
  providerBinding,
  providerConstructor,
  providerDeclaration,
  providerFact,
  providerMethod,
  selectCsharpProviderCall,
  selectCsharpTargetCall,
  signatureRelation,
  sourceArgumentBinding,
  sourceParameter,
  targetParameter,
  test,
} from "../../fixtures/dotnet-provider/direct-provider-selection.helpers.mjs";
import {
  instantiateCsharpProviderCall,
} from "../../../dist/policy/operations/members/index.js";
import { translateSelectedTargetCall } from "../../../dist/backend/planner/expressions/target-members/selected-call/target.js";
import { planCsharpOptionalReceiverChain } from "../../../dist/backend/planner/expressions/target-members/selected-call/optional-chain.js";
import { printCsharpCompilationUnit } from "../../../dist/print/source/printer.js";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  csharpNullableReferenceTargetType,
  csharpNullableValueTargetType,
  csharpTargetNamedType,
} from "../../../dist/policy/types/index.js";

test("an exact selected provider signature closes one target call", () => {
  const fixture = createCallFixture({
    sourceArgumentTargets: [csharpStringTargetType()],
    targetParameters: [
      targetParameter("value", csharpStringTargetType()),
    ],
  });
  const selected = selectCsharpProviderCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );
  assert.equal(selected.kind, "resolved");
  assert.equal(selected.call.targetMember.id, fixture.member.id);
  assert.equal(selected.call.arguments[0].targetParameterIndex, 0);
  assert.equal(selected.call.origin, "provider");
});

test("same-spelling source calls without provider evidence remain source-owned", () => {
  const fixture = createCallFixture({
    includeProviderFact: false,
    sourceArgumentTargets: [csharpStringTargetType()],
    targetParameters: [
      targetParameter("value", csharpStringTargetType(), {
        csharpAcceptsCheckedSourceArgument: true,
      }),
    ],
  });
  const selected = selectCsharpTargetCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );
  assert.equal(selected.kind, "source-owned");
  assert.match(selected.reason, /no provider declaration evidence/u);
});

test("project-owned implicit constructors adapt an exact inherited provider signature", () => {
  const selectedCalleeDeclaration = {};
  const selectedSignature = {};
  const baseMember = providerConstructor();
  const projectMember = {
    ...baseMember,
    id: "tsonic.source:project::forward-constructor",
    declaringType: {
      kind: "target-named",
      id: "tsonic.source:project",
    },
  };
  const projectConstructors = new Map([[selectedCalleeDeclaration, new Map([[
    selectedSignature,
    {
      targetMember: projectMember,
      baseMemberId: baseMember.id,
    },
  ]])]]);
  const fixture = createCallFixture({
    selectedCalleeDeclaration,
    projectDeclarations: [selectedCalleeDeclaration],
    selectedSignature,
    member: baseMember,
    projectConstructors,
  });
  const selected = selectCsharpTargetCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );
  assert.equal(selected.kind, "resolved");
  assert.equal(selected.call.targetMember.id, projectMember.id);
  assert.equal(selected.call.targetMember.declaringType.id, "tsonic.source:project");
});

test("project-owned inherited provider signatures fail closed without an exact forwarding constructor", () => {
  const selectedCalleeDeclaration = {};
  const fixture = createCallFixture({
    selectedCalleeDeclaration,
    projectDeclarations: [selectedCalleeDeclaration],
  });
  const selected = selectCsharpTargetCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );
  assert.equal(selected.kind, "missing");
  assert.match(selected.reason, /no exact implicit constructor relation/u);
});

test("selected provider signatures do not search sibling overload identities", () => {
  const selectedDeclaration = providerDeclaration({
    signatureId: "provider.signature.string",
  });
  const siblingDeclaration = providerDeclaration({
    signatureId: "provider.signature.object",
  });
  const fixture = createCallFixture({
    declaration: selectedDeclaration,
    relations: [
      signatureRelation({
        declaration: siblingDeclaration,
        member: providerMethod({
          id: "Fixture.Target.Member(System.Object)",
          parameters: [targetParameter("value", csharpObjectTargetType())],
        }),
        sourceParameters: [parameterRelation()],
      }),
    ],
    sourceArgumentTargets: [csharpStringTargetType()],
    targetParameters: [
      targetParameter("value", csharpStringTargetType()),
    ],
  });
  const selected = selectCsharpProviderCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );
  assert.equal(selected.kind, "not-provider");
  assert.match(selected.reason, /no C# target relation/u);
});

test("multiple exact target relations remain ambiguous instead of being ranked", () => {
  const declaration = providerDeclaration();
  const firstMember = providerMethod({
    id: "Fixture.First.Member(System.String)",
    declaringTypeId: "Fixture.First",
    parameters: [targetParameter("value", csharpStringTargetType())],
  });
  const secondMember = providerMethod({
    id: "Fixture.Second.Member(System.String)",
    declaringTypeId: "Fixture.Second",
    parameters: [targetParameter("value", csharpStringTargetType())],
  });
  const fixture = createCallFixture({
    declaration,
    sourceArgumentTargets: [csharpStringTargetType()],
    targetParameters: firstMember.parameters,
    relations: [
      signatureRelation({
        declaration,
        binding: providerBinding({ id: "Fixture.First" }),
        member: firstMember,
      }),
      signatureRelation({
        declaration,
        binding: providerBinding({ id: "Fixture.Second" }),
        member: secondMember,
      }),
    ],
  });
  const selected = selectCsharpProviderCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );
  assert.equal(selected.kind, "ambiguous");
  assert.deepEqual(selected.candidates, [
    "Fixture.First::Fixture.First.Member(System.String)",
    "Fixture.Second::Fixture.Second.Member(System.String)",
  ]);
});

test("collapsed source overloads select the uniquely best implicit C# target conversion", () => {
  const declaration = providerDeclaration();
  const exactMember = providerMethod({
    id: "Fixture.Target.Member(System.Int32)",
    parameters: [
      targetParameter("value", csharpSourcePrimitiveTargetType("int32")),
    ],
  });
  const widenedMember = providerMethod({
    id: "Fixture.Target.Member(System.Double)",
    parameters: [
      targetParameter("value", csharpSourcePrimitiveTargetType("float64")),
    ],
  });
  const fixture = createCallFixture({
    declaration,
    sourceArgumentTargets: [csharpSourcePrimitiveTargetType("int32")],
    targetParameters: exactMember.parameters,
    relations: [
      signatureRelation({
        declaration,
        member: exactMember,
      }),
      signatureRelation({
        declaration,
        member: widenedMember,
      }),
    ],
  });

  const selected = selectCsharpProviderCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );

  assert.equal(selected.kind, "resolved");
  assert.equal(selected.call.targetMember.id, exactMember.id);
});

test("exact selected signatures reject incompatible target argument representations", () => {
  const fixture = createCallFixture({
    sourceArgumentTargets: [csharpSourcePrimitiveTargetType("int32")],
    targetParameters: [
      targetParameter("value", csharpStringTargetType()),
    ],
  });
  const selected = selectCsharpProviderCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );
  assert.equal(selected.kind, "missing");
  assert.match(
    selected.reason,
    /cannot satisfy exact target parameter 'value'/u,
  );
});

test("exact provider argument adapters close otherwise invalid target conversions", () => {
  const adapter = int32ProviderAdapter();
  const withoutAdapter = createCallFixture({
    sourceArgumentTargets: [csharpSourcePrimitiveTargetType("float64")],
    targetParameters: [
      targetParameter("value", csharpSourcePrimitiveTargetType("int32")),
    ],
  });
  const withAdapter = createCallFixture({
    sourceArgumentTargets: [csharpSourcePrimitiveTargetType("float64")],
    targetParameters: [
      targetParameter("value", csharpSourcePrimitiveTargetType("int32")),
    ],
    sourceParametersRelations: [parameterRelation({ argumentAdapter: adapter })],
  });

  const rejected = selectCsharpProviderCall(
    withoutAdapter.host,
    withoutAdapter.call,
    withoutAdapter.sourceFile,
  );
  const selected = selectCsharpProviderCall(
    withAdapter.host,
    withAdapter.call,
    withAdapter.sourceFile,
  );

  assert.equal(rejected.kind, "missing");
  assert.equal(selected.kind, "resolved");
  assert.equal(
    selected.call.argumentMappings[0]?.conversion.kind,
    "provider-argument-adapter",
  );
  assert.deepEqual(
    selected.call.argumentMappings[0]?.conversion.adapter,
    adapter,
  );
});

test("native integer arguments never pass through a floating provider adapter", () => {
  for (const sourceName of ["int64", "uint64", "int128", "uint128", "native-int", "native-uint"]) {
    for (const nullable of [false, true]) {
      const wrap = value => nullable ? csharpNullableValueTargetType(value) : value;
      const fixture = createCallFixture({
        sourceArgumentTargets: [wrap(csharpSourcePrimitiveTargetType(sourceName))],
        targetParameters: [targetParameter("value", wrap(csharpSourcePrimitiveTargetType("int32")))],
        sourceParametersRelations: [parameterRelation({ argumentAdapter: int32ProviderAdapter() })],
      });
      const selected = selectCsharpProviderCall(fixture.host, fixture.call, fixture.sourceFile);
      assert.equal(selected.kind, "resolved", `${sourceName}:${nullable}`);
      assert.equal(selected.call.argumentMappings[0]?.conversion.kind, "checked-native-integer");
    }
  }
});

test("a numeric adapter without an exact integral contract is not replaced by a cast", () => {
  const { nativeIntegerConversion, ...adapter } = int32ProviderAdapter();
  assert.equal(nativeIntegerConversion, "checked");
  const fixture = createCallFixture({
    sourceArgumentTargets: [csharpSourcePrimitiveTargetType("uint64")],
    targetParameters: [targetParameter("value", csharpSourcePrimitiveTargetType("int32"))],
    sourceParametersRelations: [parameterRelation({ argumentAdapter: adapter })],
  });
  const selected = selectCsharpProviderCall(fixture.host, fixture.call, fixture.sourceFile);
  assert.equal(selected.kind, "resolved");
  assert.equal(selected.call.argumentMappings[0]?.conversion.kind, "provider-argument-adapter");
});

test("provider calls accept exact lifted implicit conversions between nullable value carriers", () => {
  const fixture = createCallFixture({
    sourceArgumentTargets: [
      csharpNullableValueTargetType(
        csharpSourcePrimitiveTargetType("int32"),
      ),
    ],
    targetParameters: [
      targetParameter(
        "value",
        csharpNullableValueTargetType(
          csharpSourcePrimitiveTargetType("float64"),
        ),
      ),
    ],
  });

  const selected = selectCsharpProviderCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );

  assert.equal(selected.kind, "resolved");
  assert.deepEqual(selected.call.argumentMappings[0]?.conversion, {
    kind: "implicit",
    proof: "nullable",
  });
});

test("provider calls lift exact static argument adapters over nullable value carriers", () => {
  const sourceType = csharpNullableValueTargetType(
    csharpSourcePrimitiveTargetType("float64"),
  );
  const targetType = csharpNullableValueTargetType(
    csharpSourcePrimitiveTargetType("int32"),
  );
  const adapter = int32ProviderAdapter();
  const fixture = createCallFixture({
    sourceArgumentTargets: [sourceType],
    targetParameters: [targetParameter("value", targetType)],
    sourceParametersRelations: [parameterRelation({ argumentAdapter: adapter })],
  });

  const selected = selectCsharpProviderCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );

  assert.equal(selected.kind, "resolved");
  assert.deepEqual(selected.call.argumentMappings[0]?.conversion, {
    kind: "lifted-provider-argument-adapter",
    adapter,
    sourceElementType: csharpSourcePrimitiveTargetType("float64"),
    targetElementType: csharpSourcePrimitiveTargetType("int32"),
  });
});

test("provider calls reject nullable adapter lifting when element identities differ", () => {
  const fixture = createCallFixture({
    sourceArgumentTargets: [
      csharpNullableValueTargetType(
        csharpSourcePrimitiveTargetType("float64"),
      ),
    ],
    targetParameters: [
      targetParameter(
        "value",
        csharpNullableValueTargetType(
          csharpSourcePrimitiveTargetType("uint32"),
        ),
      ),
    ],
    sourceParametersRelations: [
      parameterRelation({ argumentAdapter: int32ProviderAdapter() }),
    ],
  });

  const selected = selectCsharpProviderCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );

  assert.equal(selected.kind, "missing");
  assert.match(
    selected.reason,
    /cannot relate 'target:System.Nullable`1<source:float64>' through 'source:float64' and 'source:int32' to 'target:System.Nullable`1<source:uint32>'/u,
  );
});

test("checked-source parameter acceptance is scoped to the exact provider relation", () => {
  const fixture = createCallFixture({
    sourceArgumentTargets: [csharpSourcePrimitiveTargetType("int32")],
    targetParameters: [
      targetParameter("callback", csharpStringTargetType(), {
        csharpAcceptsCheckedSourceArgument: true,
      }),
    ],
  });
  const selected = selectCsharpProviderCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );
  assert.equal(selected.kind, "resolved");
  assert.equal(
    selected.call.targetMember.parameters[0].csharpAcceptsCheckedSourceArgument,
    true,
  );
  assert.deepEqual(selected.call.argumentMappings, [{
    kind: "checked-source",
    effectiveArgumentIndex: 0,
    targetType: csharpStringTargetType(),
    proof: "selected-provider-signature",
  }]);
});

test("checked-source acceptance never discards an available exact conversion", () => {
  const fixture = createCallFixture({
    sourceArgumentTargets: [csharpSourcePrimitiveTargetType("int32")],
    targetParameters: [
      targetParameter("value", csharpObjectTargetType(), {
        csharpAcceptsCheckedSourceArgument: true,
      }),
    ],
  });

  const selected = selectCsharpProviderCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );

  assert.equal(selected.kind, "resolved");
  assert.deepEqual(selected.call.argumentMappings, [{
    kind: "by-value",
    effectiveArgumentIndex: 0,
    sourceType: csharpSourcePrimitiveTargetType("int32"),
    targetType: csharpObjectTargetType(),
    conversion: { kind: "implicit", proof: "reference" },
  }]);
});

test("optional source and target parameters may be omitted only when both contracts agree", () => {
  const parameterType = csharpStringTargetType();
  const parameterDeclaration = {};
  const fixture = createCallFixture({
    sourceParameters: [
      sourceParameter({
        parameterDeclaration,
        selectedType: {},
        acceptsOmission: true,
      }),
    ],
    argumentExpressions: [],
    argumentTypes: [],
    bindings: [],
    targetParameters: [
      targetParameter("value", parameterType, { optional: true }),
    ],
    sourceParametersRelations: [
      parameterRelation({
        sourceAcceptsOmission: true,
        targetAcceptsOmission: true,
      }),
    ],
  });
  const selected = selectCsharpProviderCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );
  assert.equal(selected.kind, "resolved");
  assert.deepEqual(selected.call.arguments, []);
});

test("optional omission fails closed when the target parameter remains required", () => {
  const fixture = createCallFixture({
    sourceParameters: [
      sourceParameter({
        selectedType: {},
        acceptsOmission: true,
      }),
    ],
    argumentExpressions: [],
    argumentTypes: [],
    bindings: [],
    targetParameters: [
      targetParameter("value", csharpStringTargetType()),
    ],
    sourceParametersRelations: [
      parameterRelation({
        sourceAcceptsOmission: true,
        targetAcceptsOmission: false,
      }),
    ],
  });
  const selected = selectCsharpProviderCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );
  assert.equal(selected.kind, "missing");
  assert.match(selected.reason, /does not supply every required parameter/u);
});

test("provider generic selection leaves native constraint verdicts to C#", () => {
  const cases = [
    {
      name: "value type",
      constraint: { kind: "value-type" },
      accepted: csharpSourcePrimitiveTargetType("int32"),
      rejected: csharpStringTargetType(),
    },
    {
      name: "reference type",
      constraint: { kind: "reference-type" },
      accepted: csharpStringTargetType(),
      rejected: csharpSourcePrimitiveTargetType("int32"),
    },
    {
      name: "unmanaged",
      constraint: { kind: "unmanaged" },
      accepted: csharpSourcePrimitiveTargetType("int32"),
      rejected: {
        kind: "array",
        element: csharpSourcePrimitiveTargetType("int32"),
      },
    },
    {
      name: "notnull",
      constraint: {
        kind: "target-specific",
        target: "csharp",
        name: "notnull",
      },
      accepted: csharpStringTargetType(),
      rejected: csharpNullableReferenceTargetType(
        csharpStringTargetType(),
      ),
    },
  ];

  for (const row of cases) {
    for (const target of [row.accepted, row.rejected]) {
      const fixture = createConstrainedMethodFixture(row.constraint, target);
      const selection = selectCsharpProviderCall(fixture.host, fixture.call, fixture.sourceFile);
      assert.equal(selection.kind, "resolved", row.name);
      assert.deepEqual(selection.call.targetMethodTypeArguments.map(argument => argument.targetType), [target], row.name);
      assert.deepEqual(selection.call.targetMember.typeParameters[0].constraints, [row.constraint], row.name);
    }
  }
});

test("provider constructor and interface constraints retain the selected type without a local verdict", () => {
  const concreteType = csharpTargetNamedType("Fixture.Concrete");
  const abstractType = csharpTargetNamedType("Fixture.Abstract");
  const contractType = csharpTargetNamedType("Fixture.IContract");
  const implementingType = csharpTargetNamedType("Fixture.Implementation");
  const definitions = new Map([
    [
      concreteType.id,
      {
        kind: "class",
        abstract: false,
        publicParameterlessConstructor: true,
      },
    ],
    [
      abstractType.id,
      {
        kind: "class",
        abstract: true,
        publicParameterlessConstructor: true,
      },
    ],
    [
      implementingType.id,
      {
        kind: "class",
        abstract: false,
        publicParameterlessConstructor: true,
      },
    ],
  ]);
  const directSupertypes = new Map([
    [implementingType.id, [contractType]],
  ]);

  const constructible = createConstrainedMethodFixture(
    { kind: "constructible" },
    concreteType,
    { projectTypeDefinitions: definitions },
  );
  assert.equal(
    selectCsharpProviderCall(
      constructible.host,
      constructible.call,
      constructible.sourceFile,
    ).kind,
    "resolved",
  );
  const abstract = createConstrainedMethodFixture(
    { kind: "constructible" },
    abstractType,
    { projectTypeDefinitions: definitions },
  );
  const abstractSelection = selectCsharpProviderCall(
    abstract.host,
    abstract.call,
    abstract.sourceFile,
  );
  assert.equal(abstractSelection.kind, "resolved");
  assert.deepEqual(abstractSelection.call.targetMethodTypeArguments.map(argument => argument.targetType), [abstractType]);

  const implementing = createConstrainedMethodFixture(
    {
      kind: "implements",
      contract: contractType,
    },
    implementingType,
    {
      projectTypeDefinitions: definitions,
      projectDirectSupertypes: directSupertypes,
    },
  );
  assert.equal(
    selectCsharpProviderCall(
      implementing.host,
      implementing.call,
      implementing.sourceFile,
    ).kind,
    "resolved",
  );
  const unrelated = createConstrainedMethodFixture(
    {
      kind: "implements",
      contract: contractType,
    },
    concreteType,
    {
      projectTypeDefinitions: definitions,
      projectDirectSupertypes: directSupertypes,
    },
  );
  const unrelatedSelection = selectCsharpProviderCall(
    unrelated.host,
    unrelated.call,
    unrelated.sourceFile,
  );
  assert.equal(unrelatedSelection.kind, "resolved");
  assert.deepEqual(unrelatedSelection.call.targetMethodTypeArguments.map(argument => argument.targetType), [concreteType]);
});

test("static-interface dispatch validates the exact selected invocation type", () => {
  const selectedType = {};
  const contract = csharpTargetNamedType("Fixture.IStaticContract");
  const implementation = csharpTargetNamedType("Fixture.StaticImplementation");
  const member = providerMethod({
    id: "Fixture.IStaticContract.Create()",
    static: true,
    declaringType: contract,
    csharpInvocation: {
      kind: "static-member",
      operation: "call",
      receiver: {
        kind: "invocation-type-argument",
        index: 0,
      },
    },
  });
  const fixture = createCallFixture({
    declaration: providerDeclaration({
      memberId: null,
      memberStatic: null,
      memberKey: null,
    }),
    member,
    receiver: false,
    methodTypeArguments: [{ selectedType }],
    invocationTypeParameters: [{
      sourceTypeParameterIndex: 0,
      targetTypeParameterIndex: 0,
    }],
    selectedTypeParameterCount: 1,
    additionalSemanticTypes: [[selectedType, implementation]],
    projectTypeDefinitions: new Map([[
      implementation.id,
      {
        kind: "class",
        abstract: false,
        publicParameterlessConstructor: true,
      },
    ]]),
    projectDirectSupertypes: new Map([[
      implementation.id,
      [contract],
    ]]),
  });
  const selection = selectCsharpProviderCall(
    fixture.host,
    fixture.call,
    fixture.sourceFile,
  );
  assert.equal(selection.kind, "resolved");
  assert.deepEqual(
    selection.call.targetInvocationTypeArguments.map((argument) =>
      argument.targetType),
    [implementation],
  );
});

function createConstrainedMethodFixture(
  constraint,
  targetType,
  options = {},
) {
  const selectedType = {};
  const member = providerMethod({
    typeParameters: [{ identity: "T", name: "T", constraints: [constraint] }],
  });
  return createCallFixture({
    member,
    methodTypeArguments: [{ selectedType }],
    additionalSemanticTypes: [[selectedType, targetType]],
    ...options,
  });
}

test("Roslyn calls the selected static slot and cannot reselect a decoy overload", context => {
  const type = name => csharpTargetNamedType("Fixture." + name, undefined, { kind: "named", namespace: ["Fixture"], name });
  const base = resolve(".temp");
  mkdirSync(base, { recursive: true });
  const directory = mkdtempSync(resolve(base, "bound-member-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(resolve(directory, "test.csproj"), '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework><OutputType>Exe</OutputType></PropertyGroup></Project>');
  writeFileSync(resolve(directory, "Api.cs"), `namespace Fixture;
public interface ISlot { static abstract int Create(); }
public class Good : ISlot { public static int Create() => 7; }
public class Explicit : ISlot { static int ISlot.Create() => 7; public static int Create() => 91; }
public class Other { public static int Create() => 91; }
public interface IRefSlot { static abstract ref int Create(); }
public interface IReadSlot { static abstract ref readonly int Create(); }
public class Cell : IRefSlot, IReadSlot { public static int Value=7; static ref int IRefSlot.Create()=>ref Value; static ref readonly int IReadSlot.Create()=>ref Value; }
public class Optional { public static int Reads, Args; public static Optional Read(bool present) { ++Reads; return present ? new Optional() : null; } public static string Arg(){ ++Args; return ""; } public int Choose<T>(string value) where T : struct => 7; public int Choose<T>(object value) => 91; }
public struct Counter { public int Value; public int Choose<T>(string value) where T : struct => ++Value; public int Choose<T>(object value) => 91; }
public class Api { public static int Default<T>(decimal price = 12345678901234567890.120M) where T : struct => decimal.GetBits(price)[3] >> 16; public static int Default<T>() => 91; public static int Choose<T>(string value) where T : struct => 7; public static int Choose<T>(object value) => 91; }
`);
  for (const [name, dispatch, argument, expected] of [
    ["implicit", true, type("Good"), 7], ["explicit", true, type("Explicit"), 7], ["unrelated", true, type("Other"), "CS0311"],
    ["cell", true, type("Cell"), 13], ["read-cell", true, type("Cell"), 7], ["cannot-write", true, type("Cell"), "CS8331"],
    ["optional", false, csharpSourcePrimitiveTargetType("int32"), 721], ["struct-storage", false, csharpSourcePrimitiveTargetType("int32"), 1], ["struct-temporary", false, csharpSourcePrimitiveTargetType("int32"), 1],
    ["omitted", false, csharpSourcePrimitiveTargetType("int32"), 3], ["bad-default", false, csharpStringTargetType(), "CS0453"],
    ["eligible", false, csharpSourcePrimitiveTargetType("int32"), 7], ["ineligible", false, csharpStringTargetType(), "CS0453"],
  ]) {
    const selectedType = {};
    const int32 = csharpSourcePrimitiveTargetType("int32");
    const optional = name === "optional";
    const counter = name.startsWith("struct-");
    const omitted = name === "omitted" || name === "bad-default";
    const returnRef = name === "cell" ? "ref" : name === "read-cell" || name === "cannot-write" ? "ref readonly" : undefined;
    const slot = returnRef === "ref" ? "IRefSlot" : returnRef === "ref readonly" ? "IReadSlot" : "ISlot";
    const member = { ...providerMethod({ static: !counter && !optional, returnType: int32, ...(dispatch ? {
      id: "Fixture." + slot + ".Create()", declaringType: type(slot), targetName: "Create",
      csharpInvocation: { kind: "static-member", operation: "call", receiver: { kind: "invocation-type-argument", index: 0 } },
    } : {
      id: omitted ? "Fixture.Api.Default<T>(decimal)" : optional ? "Fixture.Optional.Choose<T>(string)" : counter ? "Fixture.Counter.Choose<T>(string)" : "Fixture.Api.Choose<T>(string)", declaringType: type(counter ? "Counter" : optional ? "Optional" : "Api"), targetName: omitted ? "Default" : "Choose",
      typeParameters: [{ identity: "T", name: "T", constraints: [{ kind: "value-type" }, { kind: "constructible" }] }],
      parameters: omitted ? [{ ...targetParameter("price", csharpSourcePrimitiveTargetType("decimal"), { optional: true }),
        defaultValue: { kind: "source-primitive", name: "decimal", value: "12345678901234567890.120" } }] : [targetParameter("value", csharpStringTargetType())],
      ...(counter || optional ? {} : { csharpInvocation: { kind: "static-member", operation: "call", receiver: { kind: "declaring-type" } } }),
    }) }), ...(returnRef === undefined ? {} : { csharpReturnPassing: returnRef === "ref" ? "byref-readwrite" : "byref-readonly" }) };
    const actual = createCallFixture({ declaration: counter || optional ? providerDeclaration() : providerDeclaration({ memberId: null, memberStatic: null, memberKey: null }),
      member, ...(counter ? { binding: providerBinding({ id: "Fixture.Counter", kind: "struct" }), receiverTarget: type("Counter") } : optional ? { binding: providerBinding({ id: "Fixture.Optional" }), receiverTarget: type("Optional") } : { receiver: false }), methodTypeArguments: [{ selectedType }], additionalSemanticTypes: [[selectedType, argument]],
      ...(dispatch ? { invocationTypeParameters: [{ sourceTypeParameterIndex: 0, targetTypeParameterIndex: 0 }], selectedTypeParameterCount: 1 }
        : omitted ? { sourceParameters: [sourceParameter({ selectedType: {}, acceptsOmission: true })], argumentExpressions: [], bindings: [],
          sourceParametersRelations: [parameterRelation({ sourceAcceptsOmission: true, targetAcceptsOmission: true })] }
          : { sourceArgumentTargets: [csharpStringTargetType()] }) });
    const selected = selectCsharpProviderCall(actual.host, actual.call, actual.sourceFile);
    assert.equal(selected.kind, "resolved");
    const generatedMethods = new Map();
    const input = { scope: { generatedMethods }, names: { temporaryName: value => value }, program: {
      source: { ast: { is: { IsNewExpression: () => false, IsCallExpression: () => false }, pos: () => 3, end: () => 9 } }, operations: { call: () => undefined, nativeRefReturn: () => ({ kind: "not-native" }), property: () => undefined } } };
    const diagnostics = [];
    const invoke = (method, args = []) => ({ kind: "InvocationExpression", callee: { kind: "SimpleMemberAccessExpression",
      receiver: { kind: "IdentifierName", name: "Optional" }, name: method }, arguments: args.map(expression => ({ kind: "Argument", expression })) });
    const receiverExpression = () => optional ? invoke("Read", [{ kind: "IdentifierName", name: "present" }])
      : !counter ? assert.fail("no instance receiver") : name === "struct-storage" ? { kind: "IdentifierName", name: "counter" }
        : { kind: "ObjectCreationExpression", type: { kind: "IdentifierName", name: "Counter" }, arguments: [] };
    const argumentExpression = () => ({ expression: optional ? invoke("Arg") : { kind: "LiteralExpression", value: "arg" } });
    const translate = (node, context, expressions, args) => translateSelectedTargetCall(node, actual.source, selected.call,
      actual.sourceFile, context, diagnostics, expressions, args);
    if (optional) input.program.operations.call = node => node === actual.call ? { target: selected, jsValue: { kind: "not-applicable" },
      optionalReceiver: { expression: actual.source.sourceReceiver.expression, guard: true, type: type("Optional"),
        storage: csharpNullableReferenceTargetType(type("Optional")) }, selectedResultType: csharpNullableValueTargetType(int32) } : undefined;
    const expression = optional ? planCsharpOptionalReceiverChain(actual.call, actual.sourceFile, input, diagnostics,
      receiverExpression, argumentExpression, translate).expression : translate(actual.call, input, receiverExpression, argumentExpression);
    assert.deepEqual(diagnostics, []);
    const output = printCsharpCompilationUnit({ kind: "CompilationUnit", usings: [], members: [
      { kind: "NamespaceDeclaration", name: "Fixture", members: [{ kind: "ClassDeclaration", name: "Selected", modifiers: ["public", "static"],
        members: [...generatedMethods.values(), { kind: "MethodDeclaration", name: "Run", modifiers: ["public", "static"],
          returnRef, returnType: optional ? { kind: "NullableType", inner: { kind: "PredefinedType", name: "int" } } : { kind: "PredefinedType", name: "int" }, parameters: optional ? [{ name: "present", type: { kind: "PredefinedType", name: "bool" } }] : name === "struct-storage" ? [{ name: "counter", type: { kind: "IdentifierName", name: "Counter" }, passing: "ref" }] : [],
          body: { kind: "Block", statements: [{ kind: "ReturnStatement", expression, byRef: returnRef !== undefined }] } }] }] }] });
    writeFileSync(resolve(directory, "Selected.cs"), output);
    const main = optional ? "if (Selected.Run(false) != null) throw new System.Exception(); System.Console.WriteLine(100 * Selected.Run(true) + 10 * Optional.Reads + Optional.Args);" : name === "struct-storage" ? "var counter = new Counter(); Selected.Run(ref counter); System.Console.WriteLine(counter.Value);" : name === "cell" || name === "cannot-write"
      ? "Selected.Run() = 13; System.Console.WriteLine(Cell.Value);" : "System.Console.WriteLine(Selected.Run());";
    writeFileSync(resolve(directory, "Main.cs"), "namespace Fixture; class Program { static void Main() { " + main + " } }");
    const run = spawnSync("dotnet", ["run", "--project", "test.csproj", "--verbosity", "quiet"], { cwd: directory, encoding: "utf8" });
    const log = run.stdout + run.stderr;
    if (typeof expected === "number") {
      assert.equal(run.status, 0, name + ": " + log);
      assert.equal(run.stdout.trim().split(/\r?\n/).at(-1), String(expected), name);
    } else {
      assert.notEqual(run.status, 0, name);
      assert.match(log, new RegExp(expected), name + ": " + log);
    }
  }
});

function createCallFixture(options = {}) {
  const declaration = options.declaration ?? providerDeclaration();
  const binding = options.binding ?? providerBinding();
  const member = options.member ?? providerMethod({
    parameters: options.targetParameters ?? [],
    declaringTypeId: binding.id,
    static: options.static ?? false,
  });
  const source = callEvidence({
    ...(options.selectedSignature === undefined
      ? {}
      : { selectedSignature: options.selectedSignature }),
    ...(options.sourceParameters === undefined
      ? {}
      : { parameters: options.sourceParameters }),
    ...(options.argumentExpressions === undefined
      ? {}
      : { argumentExpressions: options.argumentExpressions }),
    argumentTypes: options.argumentTypes ??
      (options.sourceArgumentTargets ?? []).map(() => ({})),
    ...(options.bindings === undefined ? {} : { bindings: options.bindings }),
    ...(options.methodTypeArguments === undefined
      ? {}
      : { methodTypeArguments: options.methodTypeArguments }),
    ...(options.receiver === false ? { receiver: false } : {}),
    ...(options.selectedCalleeDeclaration === undefined
      ? {}
      : {
          selectedCalleeDeclaration: options.selectedCalleeDeclaration,
        }),
  });
  const relation = signatureRelation({
    declaration,
    binding,
    member,
    ...(options.receiver === undefined || options.receiver === false
      ? {}
      : { receiver: options.receiver }),
    ...(options.sourceParametersRelations === undefined
      ? {}
      : { sourceParameters: options.sourceParametersRelations }),
    ...(options.bindingTypeArgumentSource === undefined
      ? {}
      : { bindingTypeArgumentSource: options.bindingTypeArgumentSource }),
    ...(options.bindingTypeParameters === undefined
      ? {}
      : { bindingTypeParameters: options.bindingTypeParameters }),
    ...(options.methodTypeParameters === undefined
      ? {}
      : { methodTypeParameters: options.methodTypeParameters }),
    ...(options.invocationTypeParameters === undefined
      ? {}
      : { invocationTypeParameters: options.invocationTypeParameters }),
    ...(options.selectedTypeParameterCount === undefined
      ? {}
      : {
          selectedTypeParameterCount:
            options.selectedTypeParameterCount,
        }),
  });
  const relations = options.relations ?? [relation];
  const sourceArgumentTargets = options.sourceArgumentTargets ?? [];
  const receiverTarget = options.receiverTarget ?? {
    kind: "target-named",
    id: binding.id,
    ...(binding.typeParameters === undefined
      ? {}
      : {
          typeArguments: binding.typeParameters.map(() =>
            csharpStringTargetType()),
        }),
  };
  const nodeTypes = [
    ...source.evidence.sourceArguments.map((argument, index) => [
      argument.expression,
      sourceArgumentTargets[index],
    ]),
    ...(source.evidence.sourceReceiver === undefined
      ? []
      : [[source.evidence.sourceReceiver.expression, receiverTarget]]),
    ...(options.additionalNodeTypes ?? []),
  ].filter((entry) => entry[1] !== undefined);
  const semanticTypes = [
    ...source.evidence.sourceArguments.map((argument, index) => [
      argument.type,
      sourceArgumentTargets[index],
    ]),
    ...(source.evidence.sourceReceiver === undefined
      ? []
      : [[source.evidence.sourceReceiver.type, receiverTarget]]),
    [source.evidence.sourceResultType, member.returnType],
    ...(options.additionalSemanticTypes ?? []),
  ].filter((entry) => entry[1] !== undefined);
  const facts = [
    ...(options.includeProviderFact === false
      ? []
      : [providerFact(source.signatureDeclaration, declaration)]),
    ...(options.additionalFacts ?? []),
  ];
  const direct = directProviderHost({
    relations,
    facts,
    calls: [[source.call, source.evidence]],
    signatureDeclarations: [[
      source.evidence.selectedSignature,
      source.signatureDeclaration,
    ]],
    nodeTypes,
    semanticTypes,
    ...(options.objectShapes === undefined
      ? {}
      : { objectShapes: options.objectShapes }),
    ...(options.projectDeclarations === undefined
      ? {}
      : { projectDeclarations: options.projectDeclarations }),
    ...(options.projectConstructors === undefined
      ? {}
      : { projectConstructors: options.projectConstructors }),
    ...(options.projectTypeDefinitions === undefined
      ? {}
      : { projectTypeDefinitions: options.projectTypeDefinitions }),
    ...(options.projectDirectSupertypes === undefined
      ? {}
      : { projectDirectSupertypes: options.projectDirectSupertypes }),
    ...(options.effectiveTypeArguments === undefined
      ? {}
      : { effectiveTypeArguments: options.effectiveTypeArguments }),
    ...(options.typeSymbols === undefined
      ? {}
      : { typeSymbols: options.typeSymbols }),
    ...(options.symbolDeclarations === undefined
      ? {}
      : { symbolDeclarations: options.symbolDeclarations }),
  });
  return {
    ...direct,
    call: source.call,
    source: source.evidence,
    declaration,
    binding,
    member,
    relation,
  };
}

function parameterRelation(options = {}) {
  return {
    sourceParameterIndex: options.sourceParameterIndex ?? 0,
    targetParameterIndex: options.targetParameterIndex ?? 0,
    sourcePassingMode: options.sourcePassingMode ?? "by-value",
    targetPassingMode: options.targetPassingMode ?? "by-value",
    sourceAcceptsOmission:
      options.sourceAcceptsOmission ?? options.sourceRest ?? false,
    targetAcceptsOmission:
      options.targetAcceptsOmission ?? options.targetParamsArray ?? false,
    sourceRest: options.sourceRest ?? false,
    targetParamsArray: options.targetParamsArray ?? false,
    ...(options.argumentAdapter === undefined
      ? {}
      : { argumentAdapter: options.argumentAdapter }),
  };
}

function int32ProviderAdapter() {
  return {
    kind: "static-method",
    nativeIntegerConversion: "checked",
    id: "System.Convert.ToInt32(System.Double)",
    declaringType: {
      kind: "target-named",
      id: "System.Convert",
      csharpRender: {
        kind: "named",
        namespace: ["System"],
        name: "Convert",
      },
    },
    targetName: "ToInt32",
    inputType: csharpSourcePrimitiveTargetType("float64"),
    resultType: csharpSourcePrimitiveTargetType("int32"),
  };
}
