import assert from "node:assert/strict";
import { test } from "node:test";
import { finalizeCsharpCompilationUnit } from "../../../dist/backend/planner/program/compilation-unit.js";
import { printCsharpCompilationUnit } from "../../../dist/print/source/index.js";

test("compilation-unit normalization selects exact readable multiline strings", () => {
  const value = 'first """ line\n  ${value} 😀\n';
  const finalized = finalizeCsharpCompilationUnit({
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
  }, "csharp14");
  const source = printCsharpCompilationUnit(finalized);
  assert.match(source, /return """"\n        first """ line\n          \$\{value\} 😀\n\n        """";/u);
  assert.doesNotMatch(source, /\\n/u);

  const escaped = finalizeCsharpCompilationUnit({
    kind: "CompilationUnit",
    usings: [],
    members: [{
      kind: "ClassDeclaration",
      name: "Strings",
      modifiers: ["public"],
      members: [{
        kind: "FieldDeclaration",
        name: "windows",
        modifiers: ["public"],
        type: { kind: "PredefinedType", name: "string" },
        initializer: { kind: "LiteralExpression", value: "left\r\nright" },
      }],
    }],
  }, "csharp14");
  assert.match(
    printCsharpCompilationUnit(escaped),
    /"left\\r\\nright"/u,
  );

  const shortNewline = finalizeCsharpCompilationUnit({
    kind: "CompilationUnit",
    usings: [],
    members: [{
      kind: "ClassDeclaration",
      name: "ShortNewline",
      modifiers: ["public"],
      members: [{
        kind: "FieldDeclaration",
        name: "value",
        modifiers: ["public"],
        type: { kind: "PredefinedType", name: "string" },
        initializer: { kind: "LiteralExpression", value: "\n" },
      }],
    }],
  }, "csharp14");
  assert.match(
    printCsharpCompilationUnit(shortNewline),
    /"\\n"/u,
  );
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
