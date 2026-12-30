export type DashboardAudioTarget = { handle: number; pid: number; created: string };
export type DashboardAudioLevel = { level: number; token: string };

export function dashboardAudioTarget(entry: { handle: number; pid: number; created?: string; home?: boolean; youtube?: boolean }): DashboardAudioTarget | null {
  if (entry.home || entry.youtube || !Number.isSafeInteger(entry.handle) || entry.handle === 0 ||
      !Number.isInteger(entry.pid) || entry.pid <= 0 || entry.pid > 0xffffffff ||
      typeof entry.created !== "string" || !/^[1-9][0-9]{0,19}$/.test(entry.created)) return null;
  return { handle: entry.handle, pid: entry.pid, created: entry.created };
}

export function sameDashboardAudioTarget(left: DashboardAudioTarget, right: DashboardAudioTarget | null) {
  return right !== null && left.handle === right.handle && left.pid === right.pid && left.created === right.created;
}

export function dashboardAudioResult(result: unknown): DashboardAudioLevel | null {
  if (!result || typeof result !== "object" || !("level" in result) || !("token" in result)) return null;
  const { level, token } = result;
  return typeof level === "number" && Number.isInteger(level) && level >= 0 && level <= 100 &&
    typeof token === "string" && /^[0-9a-f]{64}$/.test(token) ? { level, token } : null;
}

export function dashboardAudioWrite(target: DashboardAudioTarget, state: DashboardAudioLevel | null, level: number) {
  const validated = dashboardAudioResult(state);
  if (!dashboardAudioTarget(target) || !validated || !Number.isInteger(level) || level < 0 || level > 100 ||
      level === validated.level) return null;
  return { ...target, token: validated.token, level };
}
