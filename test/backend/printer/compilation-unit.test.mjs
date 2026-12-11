import assert from "node:assert/strict";
import { test } from "node:test";
import { finalizeCsharpCompilationUnit } from "../../../dist/backend/planner/program/compilation-unit.js";
import { printCsharpCompilationUnit, printCsharpExpression } from "../../../dist/print/source/index.js";

test("the printer selects exact readable multiline strings from their value", () => {
  const value = 'first """ line\n  ${value} 😀\n';
  const source = printCsharpCompilationUnit({
    kind: "CompilationUnit",
    usings: [],
    members: [{
      kind: "ClassDeclaration",
      name: "Strings",
      modifiers: ["public", "static"],
      members: [{
        kind: "MethodDeclaration",
        name: "read",
        modifiers: ["public", "static"],
        returnType: { kind: "PredefinedType", name: "string" },
        parameters: [],
        body: {
          kind: "Block",
          statements: [{
            kind: "ReturnStatement",
            expression: { kind: "LiteralExpression", value },
          }],
        },
      }],
    }],
  });
  assert.match(source, /return """"\n        first """ line\n          \$\{value\} 😀\n\n        """";/u);
  assert.doesNotMatch(source, /\\n/u);

  for (const [escaped, token] of [
    ["left\r\nright", '"left\\r\\nright"'],
    ["left\nright\ud800", '"left\\nright\\ud800"'],
    ["left\nright\udc00", '"left\\nright\\udc00"'],
    ["left\nright\u2028", '"left\\nright\\u2028"'],
    ["\n", '"\\n"'],
    ["one\n \t\n", '"one\\n \\t\\n"'],
  ]) {
    assert.equal(printCsharpExpression({ kind: "LiteralExpression", value: escaped }), token);
  }
});

test("compilation-unit normalization retains only exact required using directives", () => {
  const qualifiedOnly = finalizeCsharpCompilationUnit({
    kind: "CompilationUnit",
    usings: [{ kind: "UsingDirective", namespace: "System" }],
    members: [{
      kind: "ClassDeclaration",
      name: "QualifiedOnly",
      modifiers: ["public"],
      members: [{
        kind: "FieldDeclaration",
        name: "value",
        modifiers: ["public"],
        type: {
          kind: "QualifiedName",
          left: { kind: "IdentifierName", name: "System" },
          name: "String",
        },
      }],
    }],
  }, "csharp14");
  assert.equal(qualifiedOnly.usings.length, 0);

  const required = finalizeCsharpCompilationUnit({
    kind: "CompilationUnit",
    usings: [],
    members: [{
      kind: "ClassDeclaration",
      name: "Delegates",
      modifiers: ["public"],
      members: [{
        kind: "FieldDeclaration",
        name: "callback",
        modifiers: ["public"],
        type: {
          kind: "IdentifierName",
          name: "Func",
          requiredUsingNamespace: "System",
          typeArguments: [{ kind: "PredefinedType", name: "int" }],
        },
      }],
    }],
  }, "csharp14");
  assert.deepEqual(required.usings, [{
    kind: "UsingDirective",
    namespace: "System",
  }]);

  const collision = finalizeCsharpCompilationUnit({
    kind: "CompilationUnit",
    usings: [],
    members: [{
      kind: "ClassDeclaration",
      name: "Func",
      modifiers: ["public"],
      members: [],
    }, {
      kind: "ClassDeclaration",
      name: "Delegates",
      modifiers: ["public"],
      members: [{
        kind: "FieldDeclaration",
        name: "callback",
        modifiers: ["public"],
        type: {
          kind: "IdentifierName",
          name: "Func",
          requiredUsingNamespace: "System",
          typeArguments: [{ kind: "PredefinedType", name: "int" }],
        },
      }],
    }],
  }, "csharp14");
  assert.deepEqual(collision.usings, []);
  assert.match(
    printCsharpCompilationUnit(collision),
    /global::System\.Func<int> callback/u,
  );
  assert.doesNotMatch(
    printCsharpCompilationUnit(collision),
    /extern alias global/u,
  );
});
