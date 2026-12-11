import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../../helpers/native-source-package.mjs";

test("an imported native declaration does not run its module unless an eager edge reaches it", async () => {
  const source = `
    import { User } from "./models/user.js";
    export function name(user: User): string { return user.name; }
  `;
  const sources = { "models/user.ts": `
    import { Console } from "@tsonic/dotnet/System.js";
    Console.Write("dependency|");
    export class User {
      constructor(publicName: string) { this.name = publicName; }
      name: string;
    }
  ` };
  for (const eager of [false, true]) {
    const entry = eager ? `import "./models/user.js";\n${source}` : source;
    const result = await compileReflectedSource(entry, ["name"], (program, options, target, _provider, decodeModuleId) => {
      const { initialization } = program.index;
      const bodies = program.modules.flatMap(module => module.bodies).filter(body => body.kind === "selected");
      const schedule = initialization.modules.map(execution => {
        const body = bodies.find(row => row.instance.body === execution.instance.body);
        assert.ok(body);
        return body.tir.root.origin.module;
      });
      assert.equal(schedule.at(-1), initialization.entry);
      assert.equal(schedule.length, eager ? 2 : 1);
      if (eager) {
        const dependency = decodeModuleId(schedule[0]);
        assert.equal(dependency.kind, "decoded");
        assert.ok(dependency.value.path.endsWith("/models/user.ts"));
      }
      return target.handoff(program, options);
    }, [], { sources });
    assert.equal(result.kind, "ok", result.diagnostics[0]?.message);
    const artifact = result.value.artifacts.find(row => row.path === "Module.cs");
    assert.ok(artifact);
    assert.equal(/ModuleInitializerAttribute/u.test(artifact.text), eager);
    assert.equal(runNative(artifact, 'System.Console.Write(Module.name(new User("native")));'),
      eager ? "dependency|native" : "native");
  }
});
