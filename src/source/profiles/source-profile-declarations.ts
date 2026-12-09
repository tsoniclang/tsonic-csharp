import { csharpTargetId } from "../../target-model/identities/source.js";
import { sharedNoLibDeclarations, typescriptNoLibUtilityDeclarations } from "./common-declarations.js";

export const csharpSourceProfileOwnerId = csharpTargetId;
export const csharpJsSourceProfileOwnerId = "js";

const csharpProfileDeclarations = `
${sharedNoLibDeclarations}

interface String {
  [Symbol.iterator](): IterableIterator<string>;
  readonly Length: number;
  Split(separator: string): string[];
  StartsWith(value: string): boolean;
  EndsWith(value: string): boolean;
  Contains(value: string): boolean;
  Trim(): string;
  ToString(): string;
}

interface Array<T> extends Iterable<T> {
  readonly Length: number;
  [index: number]: T;
}

interface ReadonlyArray<T> extends Iterable<T> {
  readonly Length: number;
  readonly [index: number]: T;
}
`.trim();

export function csharpSourceProfileContributions(selectedSurfaces: readonly string[]) {
  return { declarations: selectedSurfaces.includes(csharpJsSourceProfileOwnerId) ? [] : [
    { fileName: "typescript-utilities.d.ts", text: typescriptNoLibUtilityDeclarations },
    { fileName: "csharp-globals.d.ts", text: csharpProfileDeclarations },
  ] };
}
