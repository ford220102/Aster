import type { Achievement, Achievements } from "./types";

/** Rounding must not present an incomplete count as 100% completion. */
export function achievementCountPercent(unlocked: number, total: number): number | null {
  if (!Number.isSafeInteger(unlocked) || !Number.isSafeInteger(total) || total <= 0 ||
      unlocked < 0 || unlocked > total) return null;
  return unlocked === total ? 100 : Math.min(99, Math.round(100 * unlocked / total));
}

export const REPORTED_COMPLETION_WINDOW_MS = 60_000;

/**
 * Snapshot-only completion note, not a platform award. It is absent for a
 * cached/offline/public list, unknown/conflicting totals, duplicate or missing
 * source IDs, invalid flags, or an expired read. No trophies are generated.
 */
export function reportedAchievementCompletion(list: Achievement[] | null, summary: Achievements | null | undefined,
  readAt: number | undefined, now: number, error: string | null, catalogOnly: boolean): boolean {
  if (error || catalogOnly || readAt === undefined || !Number.isFinite(readAt) || !Number.isFinite(now) ||
      readAt > now || now - readAt >= REPORTED_COMPLETION_WINDOW_MS || !list?.length || !summary) return false;
  if (achievementCountPercent(summary.unlocked, summary.total) !== 100 || summary.total !== list.length) return false;
  const ids = new Set<string>();
  for (const achievement of list) {
    const id = achievement.providerId;
    if (achievement.unlocked !== true || typeof id !== "string" || !id.trim() || ids.has(id)) return false;
    ids.add(id);
  }
  return true;
}

/** A secret is revealed only by the actual personal unlock, not by public metadata. */
export function hideAchievementName(achievement: Pick<Achievement, "secret" | "unlocked">, catalogOnly: boolean): boolean {
  return achievement.secret && (catalogOnly || achievement.unlocked !== true);
}
