/** Legacy/unknown values always fall back to the existing dark shell.
 * The console-blue preset is an Aster theme, not a console operating system.
 * First-run onboarding and startup imagery still use their two base themes. */
export function baseTheme(value: unknown): "dark" | "light" {
  return value === "light" ? "light" : "dark";
}

export function shellThemeClass(value: unknown): string {
  return value === "console-blue" ? "aster-dark aster-console-blue" : `aster-${baseTheme(value)}`;
}
