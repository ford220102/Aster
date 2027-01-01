import type { Game } from "./types";

/** EA's skate. Steam edition is explicitly Steam-native (EA's official PC requirements).
 * Never treat an artwork match as a license. Only this verified offer and exact Steam library entry qualify.
 * See https://www.ea.com/games/skate/skate/game-disclaimers and https://store.steampowered.com/app/3354750/.
 */
export function hasNativeSteamAlternative(game: Pick<Game, "source" | "sourceId">): boolean {
  return game.source === "ea" && game.sourceId === "Origin.OFR.50.0005734";
}

export function nativeSteamAlternative(game: Pick<Game, "source" | "sourceId">, games: Game[]): Game | undefined {
  if (!hasNativeSteamAlternative(game)) return undefined;
  return games.find(candidate => candidate.source === "steam" && candidate.id === "steam:3354750"
    && candidate.sourceId === "3354750" && candidate.steamAppId === 3354750 && !candidate.steamLicenseRevoked);
}

/** The alternate is a separate, verified Steam entitlement, never the EA license.
 * Do not launch an installed game or restart an already tracked transfer here. */
export function nativeSteamAlternativePlan(game: Pick<Game, "source" | "sourceId">, games: Game[], installs: Readonly<Record<string, unknown>>) {
  const alternative = nativeSteamAlternative(game, games);
  return alternative ? { game: alternative, install: !alternative.installed && !installs[alternative.id] } : undefined;
}
