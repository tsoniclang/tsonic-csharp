import assert from "node:assert/strict";
import test from "node:test";
import { checkNativeSource, compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

test("native declarations keep the authored names and their distinct references", async () => {
  const source = `
      export class http_response<valueType> {
        URLValue: valueType;
        constructor(inputValue: valueType) { this.URLValue = inputValue; }
        makeValue(unusedValue: boolean): valueType { return this.URLValue; }
      }
      export enum http_status { inProgress = 1, HTTP_OK = 2 }
      export const moduleValue = 3;
      export function makeValue(inputValue: number, unusedValue: string): number {
        const fooBar = inputValue;
        const foo_bar = 1;
        const event = fooBar + foo_bar;
        return event;
      }
`;
  const checked = await checkNativeSource(source);
  assert.deepEqual(checked.diagnostics, []);
  assert.deepEqual(checked.extensionDiagnostics, []);
  const file = checked.getSourceFile("/project/src/main.ts");
  assert.ok(file !== undefined);
  const { ast, checker, typeShape } = checked.getSourceFileQueries(file);
  const enumeration = ast.statements(file).find(node => ast.kindName(node) === "KindEnumDeclaration");
  assert.ok(enumeration !== undefined);
  const enumName = ast.name(enumeration);
  assert.equal(ast.text(enumName), "http_status");
  assert.equal(checker.getSymbolValueDeclaration(checker.getSymbolAtLocation(enumName)) === enumeration, true);
  assert.deepEqual(ast.members(enumeration).map(member => [ast.text(ast.name(member)), typeShape.getConstantValue(member)]),
    [["inProgress", 1], ["HTTP_OK", 2]]);
  const binary64 = source.replace("const foo_bar = 1;", "const foo_bar: number = 1;");
  const result = await compileReflectedSource(binary64, ["http_response", "moduleValue", "makeValue"],
    (program, options, target) => target.handoff(program, options));
  assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
  const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
  assert.match(artifact.text, /class http_response<valueType>/u);
  assert.equal(runNative(artifact, `
    var response = new http_response<string>(inputValue: "initial");
    System.Console.Write($"{response.makeValue(unusedValue: false)}:{response.URLValue}:");
    response.URLValue = "changed";
    System.Console.Write($"{response.makeValue(unusedValue: true)}:");
    System.Console.Write($"{Module.moduleValue}:{Module.makeValue(inputValue: 19.5, unusedValue: "unused")}");
  `), "initial:initial:changed:3:20.5");
});
