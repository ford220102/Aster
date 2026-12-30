/** Player-declared status: deliberately independent of a running session, installation, or playtime. */
export const gameProgressStates = [
  ["playing", "Playing"], ["paused", "Paused"], ["backlog", "Backlog"], ["completed", "Completed"],
] as const;
export type GameProgress = typeof gameProgressStates[number][0];
export type GameProgressMap = Partial<Record<string, GameProgress>>;

function validId(id: string) {
  return typeof id === "string" && id.length > 0 && id.length <= 512 &&
    !/[\x00-\x1f\x7f]/.test(id) && !["__proto__", "constructor", "prototype"].includes(id);
}

export function isGameProgress(value: unknown): value is GameProgress {
  return gameProgressStates.some(([id]) => id === value);
}

function asMap(value: unknown): GameProgressMap {
  return value && typeof value === "object" && !Array.isArray(value) ? value as GameProgressMap : {};
}

export function gameProgressFor(saved: unknown, id: string): GameProgress | "" {
  const values = asMap(saved);
  if (!validId(id) || !Object.hasOwn(values, id)) return "";
  const value = values[id];
  return isGameProgress(value) ? value : "";
}

/** The one changed ID only: preserve unrelated/future saved choices, and never merge a prototype. */
export function changeGameProgress(saved: GameProgressMap | undefined, id: string, value: string): GameProgressMap {
  const old = asMap(saved);
  if (!validId(id) || (value !== "" && !isGameProgress(value))) return old;
  const next = Object.fromEntries(Object.entries(old).filter(([key]) => key !== id));
  if (isGameProgress(value)) next[id] = value;
  return next;
}

/** Visible library entries only. Unmarked games are not automatically made Backlog;
    hidden games and apps never become a status collection. */
export function gameProgressCollections<T extends { id: string; hidden?: boolean; kind?: string | null }>(
  games: readonly T[], saved: unknown, prefix = "",
) {
  return gameProgressStates.flatMap(([id, label]) => {
    const seen = new Set<string>();
    const selected = games.filter(game => {
      if (game.hidden || game.kind === "app" || seen.has(game.id) || gameProgressFor(saved, game.id) !== id) return false;
      seen.add(game.id);
      return true;
    });
    return selected.length ? [{ id: prefix + "progress:" + id, label, games: selected, signIn: [] }] : [];
  });
}
