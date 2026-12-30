import type { Achievement } from "./types";

export type AwNextReport = { id: string; name: string; achievements: Achievement[] };

const LIMIT = 512 * 1024;
const MAX_ROWS = 5_000;
const REQUEST_ID = "aster-local-game";

type JsonObject = Record<string, unknown>;
const object = (value: unknown): value is JsonObject => !!value && typeof value === "object" && !Array.isArray(value);
const boundedText = (value: unknown, limit: number, allowEmpty = false): value is string =>
  typeof value === "string" && value.length <= limit && (allowEmpty || !!value.trim()) &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
const identity = (value: unknown, limit: number): value is string =>
  boundedText(value, limit) && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const count = (value: unknown, max = MAX_ROWS): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
const title = (value: string) => value.normalize("NFC").trim().toLowerCase();

/**
 * Read-only AW Next report, not a store achievement record. An unmatched,
 * malformed or ambiguous/inconsistent response exposes no rows. Provider
 * URLs are intentionally ignored; this view must not make any outbound fetch.
 */
export function parseAwNextReport(raw: string, expectedGameName: string, now = Date.now()): AwNextReport | null {
  if (typeof raw !== "string" || raw.length > LIMIT || !boundedText(expectedGameName, 512) || !Number.isFinite(now)) return null;
  let envelope: unknown;
  try { envelope = JSON.parse(raw); } catch { return null; }
  if (!object(envelope) || envelope.cmd !== "bridge-game" || envelope.id !== REQUEST_ID ||
      envelope.bridge !== 1 || envelope.found !== true || !object(envelope.game)) return null;
  const game = envelope.game;
  if (!identity(game.id, 128) || !boundedText(game.name, 512) || title(game.name) !== title(expectedGameName) ||
      !count(game.total) || !count(game.unlocked) || game.unlocked > game.total ||
      !Array.isArray(game.achievements) || game.achievements.length !== game.total) return null;
  const seen = new Set<string>();
  const achievements: Achievement[] = [];
  for (const row of game.achievements) {
    if (!object(row) || !identity(row.id, 256) || seen.has(row.id) ||
        !boundedText(row.name, 512) || !boundedText(row.description, 4096, true) ||
        typeof row.hidden !== "boolean" || typeof row.unlocked !== "boolean") return null;
    seen.add(row.id);
    let rarity: number | null = null;
    if (row.rarity !== undefined && row.rarity !== null) {
      if (typeof row.rarity !== "number" || !Number.isFinite(row.rarity) || row.rarity < 0 || row.rarity > 100) return null;
      rarity = row.rarity;
    }
    let unlockedAt: number | null = null;
    if (row.unlockedAt !== undefined && row.unlockedAt !== null && row.unlockedAt !== 0) {
      if (!row.unlocked || !count(row.unlockedAt, Math.floor(now / 1000)) || row.unlockedAt <= 0) return null;
      unlockedAt = row.unlockedAt;
    }
    let progress: Achievement["progress"] = null;
    if (row.progress !== undefined && row.progress !== null) {
      if (!object(row.progress) || !count(row.progress.current, Number.MAX_SAFE_INTEGER) ||
          !count(row.progress.max, Number.MAX_SAFE_INTEGER) || row.progress.max === 0 || row.progress.current > row.progress.max) return null;
      progress = { current: row.progress.current, target: row.progress.max };
    }
    achievements.push({
      providerId: `aw-next:${game.id}:${row.id}`, name: row.name, description: row.description,
      icon: null, rarity, unlocked: row.unlocked, unlockedAt, secret: row.hidden, progress,
    });
  }
  if (achievements.filter(row => row.unlocked).length !== game.unlocked) return null;
  return { id: game.id, name: game.name, achievements };
}
