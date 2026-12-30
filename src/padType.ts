export type XboxPadType = "xboxone" | "xbox360";
export type XboxPadChoice = XboxPadType | "default";

export function padTypeChoice(value: unknown): XboxPadChoice {
  return value === "xbox360" || value === "xboxone" ? value : "default";
}

export function resolvePadType(override: unknown, fallback: unknown): XboxPadType {
  const choice = padTypeChoice(override);
  return choice === "default" ? fallback === "xbox360" ? "xbox360" : "xboxone" : choice;
}

export function updatePadType(
  saved: Record<string, XboxPadType> | undefined, id: string, choice: XboxPadChoice,
): Record<string, XboxPadType> {
  const next = { ...saved };
  if (choice === "default") delete next[id];
  else Object.defineProperty(next, id, { value: choice, enumerable: true, writable: true, configurable: true });
  return next;
}
