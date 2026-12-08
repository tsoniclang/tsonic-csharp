import type { ArgumentPassingMode } from "@tsonic/tsts";

export function csharpArgumentPassing(mode: ArgumentPassingMode): "in" | "ref" | "out" | undefined | null {
  switch (mode) {
    case "by-value": return undefined;
    case "byref-readonly": return "in";
    case "byref-readwrite": return "ref";
    case "byref-writeonly-must-init": return "out";
    default: return null;
  }
}
