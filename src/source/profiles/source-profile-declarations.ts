import { csharpTargetId } from "../../target-model/identities/source.js";
import { sharedNoLibDeclarations, typescriptNoLibUtilityDeclarations } from "./common-declarations.js";

export const csharpSourceProfileOwnerId = csharpTargetId;
export const csharpJsSourceProfileOwnerId = "js";
const nativeExtentMember = "Length";

const csharpProfileDeclarations = `
${sharedNoLibDeclarations}

interface String {
  [Symbol.iterator](): IterableIterator<string>;
  readonly ${nativeExtentMember}: number;
  Split(separator: string): string[];
  StartsWith(value: string): boolean;
  EndsWith(value: string): boolean;
  Contains(value: string): boolean;
  Trim(): string;
  ToString(): string;
}

interface Array<T> extends Iterable<T> {
  readonly ${nativeExtentMember}: number;
  [index: number]: T;
}

interface ReadonlyArray<T> extends Iterable<T> {
  readonly ${nativeExtentMember}: number;
  readonly [index: number]: T;
}
`.trim();

export function csharpSourceProfileContributions(selectedSurfaces: readonly string[]) {
  const javascript = selectedSurfaces.includes(csharpJsSourceProfileOwnerId);
  const stringSearch: "ordinal-utf16" | null = javascript ? "ordinal-utf16" : null;
  return { extentMember: javascript ? "length" : nativeExtentMember, stringSearch, declarations: javascript ? [] : [
    { fileName: "typescript-utilities.d.ts", text: typescriptNoLibUtilityDeclarations },
    { fileName: "csharp-globals.d.ts", text: csharpProfileDeclarations },
  ] };
}
