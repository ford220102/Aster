export function deadZonePercent(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 50 ? value : 0;
}
