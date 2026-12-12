import assert from "node:assert/strict";
import test from "node:test";
import { compileReflectedSource, runNative } from "../../helpers/native-source-package.mjs";

const sources = {
  "models.ts": `
import type { ulong as uint64 } from "@tsonic/csharp/types.js";
export class Entry {
  value: uint64;
  constructor(value: uint64) { this.value = value; }
  advance(): uint64 { const unit: uint64 = 1n; this.value += unit; return this.value; }
}
export class EnhancedEntry extends Entry {
  readonly bonus: uint64;
  constructor(value: uint64) { super(value); this.bonus = value; }
}
export type Entries = Entry | readonly uint64[];
export type TextOrAction = string | ((value: uint64) => uint64);
export type Grouped = Entries | TextOrAction;
export type OptionalGrouped = Grouped | null | undefined;
`,
  "aliases.ts": `export { Entry, EnhancedEntry } from "./models.js";
export type { Entries, TextOrAction, Grouped, OptionalGrouped } from "./models.js";`,
};

for (const library of ["native", "es5"]) {
  test(`nested native union projections retain payload identity and one absence on ${library}`, { timeout: 300_000 }, async () => {
    const source = `
import type { ulong as uint64 } from "@tsonic/csharp/types.js";
import { Entry, EnhancedEntry } from "./aliases.js";
import type { Entries, TextOrAction, Grouped, OptionalGrouped } from "./aliases.js";
function read(value: Entries | TextOrAction): uint64 {
  if (value instanceof Entry) return value.advance();
  if (typeof value === "function") return value(3n);
  if (typeof value === "string") return 0n;
  return value[0];
}
function readOptional(value: OptionalGrouped): uint64 {
  if (value === null || value === undefined) return 0n;
  return read(value);
}
function present(value: Entries | TextOrAction | null | undefined): boolean {
  return value instanceof Entry;
}
function readBonus(value: Entries | TextOrAction): uint64 {
  if (value instanceof EnhancedEntry) return value.bonus;
  return 0n;
}
export function run(): boolean {
  const wide: uint64 = 9007199254740993n;
  const first: uint64 = 9007199254740994n;
  const second: uint64 = 9007199254740995n;
  const third: uint64 = 9007199254740996n;
  const entry = new Entry(wide);
  const selected: Grouped = entry;
  if (read(selected) !== first || entry.value !== first) return false;
  let calls = 0;
  const next = (): Grouped => { calls++; return entry; };
  const matched = next() instanceof Entry;
  if (!matched || calls !== 1) return false;
  return read([wide]) === wide && read("text") === 0n &&
    read((value: uint64): uint64 => wide + value) === third &&
    readOptional(null) === 0n && readOptional(undefined) === 0n &&
    readOptional(entry) === second && present(entry) &&
    !present(null) && !present(undefined) && !present("text") &&
    readBonus(new EnhancedEntry(wide)) === wide && readBonus(entry) === 0n && readBonus([wide]) === 0n;
}
`;
    const compiled = await compileReflectedSource(source, ["run"], (program, options, target) => target.handoff(program, options),
      [], { sources, library });
    assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
    const module = compiled.value.artifacts.find(artifact => artifact.path === "Module.cs");
    assert.ok(module);
    assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "True");
  });
}

test("a class test without a construction still names its internal class and base", async () => {
  const source = `
import { Entry, EnhancedEntry } from "./aliases.js";
function test(value: Entry | string): boolean {
  return value instanceof EnhancedEntry;
}
export function run(): boolean { return !test("other"); }
`;
  const compiled = await compileReflectedSource(source, ["run"], (program, options, target) => target.handoff(program, options),
    [], { sources, library: "native" });
  assert.equal(compiled.kind, "ok", compiled.diagnostics[0]?.message);
  const module = compiled.value.artifacts.find(artifact => artifact.path === "Module.cs");
  assert.ok(module);
  assert.equal(runNative(module, "System.Console.Write(Module.run());", { nullable: true }), "True");
});
