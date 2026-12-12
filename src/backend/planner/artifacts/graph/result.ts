export const accepted = Object.freeze({ kind: "accepted" as const });


export function rejected(reason: string): {
  readonly kind: "rejected";
  readonly reason: string;
} {
  return { kind: "rejected", reason };
}
