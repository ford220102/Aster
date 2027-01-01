// Development-only fixtures; verified public product facts, no actual download.
// GOG: https://www.gog.com/en/game/disco_elysium (2019-10-15, ZA/UM, 20 GB minimum disk space).
import type { Details } from "./types";
const polish = (language: string) => /^pl(?:[-_]|$)/i.test(language);
export const discoPreviewBytes = 20 * 1024 ** 3;
export function previewInstallNotice(language: string) {
  return polish(language) ? "Symulacja instalacji: rozmiar i postęp są przykładowe. Żadne pliki gry nie są pobierane." : "Simulated installation: size and progress are examples. No game files are downloaded.";
}
export function previewSpeedLabel(language: string) {
  return polish(language) ? "Symulowany postęp" : "Simulated progress";
}
export function discoPreviewDetails(language: string): Details {
  const pl = polish(language);
  return {
    description: pl ? "Detektywistyczna gra fabularna, w której śledztwo, rozmowy i decyzje kształtują losy bohatera." : "A detective role-playing game where investigation, conversations and decisions shape the protagonist's story.",
    developers: ["ZA/UM"], publishers: ["ZA/UM"], releaseDate: "2019-10-15",
    genres: pl ? ["Fabularne", "Detektywistyczne"] : ["Role-playing", "Detective"],
    features: pl ? ["Jeden gracz", "Obsługa kontrolera", "Zapisy w chmurze", "Osiągnięcia"] : ["Single player", "Controller support", "Cloud saves", "Achievements"],
    screenshots: [], videos: [], trailer: null, metacritic: null, userScore: null,
  };
}
export function unverifiedPreviewDetails(language: string): Details {
  return { description: polish(language) ? "Podgląd demonstracyjny. Dodatkowe informacje o tej grze nie zostały jeszcze zweryfikowane." : "Development preview. Additional information for this game has not been verified yet.", screenshots: [], videos: [], trailer: null, metacritic: null, userScore: null };
}
