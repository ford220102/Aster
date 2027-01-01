// Development-only preview data from Steam's public store, checked 2027-01-01.
// Real account data and trailers remain the native backend's responsibility.
import type { Art, Details } from "./types";
export const skatePreviewArt: Art = {
  "cover": [
    "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/3354750/8dd654efd195e289b91d1d3afe1cbb24123fe6b5/library_capsule.jpg"
  ],
  "hero": [
    "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/3354750/ff42e64f8beaf975b7f33323ee6c48d664c3e9c5/library_hero.jpg",
    "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/3354750/dd0208a0f3598b870ec0c086a9415d5b8610b1ba/page_bg_raw.jpg"
  ],
  "logo": [],
  "icon": [
    "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/3354750/79c5a87b61a396cc6e6b69e3a083727f175dea83/header.jpg"
  ]
};
const screenshots = [
  "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3354750/7adbf5cebfb27cb950588e11124d1c47763be7cf/ss_7adbf5cebfb27cb950588e11124d1c47763be7cf.1920x1080.jpg?t=1796831761",
  "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3354750/fe54b8c51239a678bdd113c029480fda808cb161/ss_fe54b8c51239a678bdd113c029480fda808cb161.1920x1080.jpg?t=1796831761",
  "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3354750/1408f241ced6a62e647e3a731886f0ac2c1e0190/ss_1408f241ced6a62e647e3a731886f0ac2c1e0190.1920x1080.jpg?t=1796831761"
];
export function skatePreviewDetails(language: string): Details {
  const pl = /^pl(?:[-_]|$)/i.test(language);
  return {
    description: pl ? "Odkrywaj San Vansterdam na deskorolce, ucz się trików i baw się z innymi graczami w otwartym mieście." : "Explore San Vansterdam on a skateboard, learn tricks and meet other players across an open city.",
    developers: ["Full Circle"], publishers: ["Electronic Arts"], releaseDate: "2025-09-16",
    genres: pl ? ["Akcja", "Sportowe", "Free to Play"] : ["Action", "Sports", "Free to Play"],
    features: pl ? ["Wieloosobowa", "Kooperacja przez Internet", "Międzyplatformowa rozgrywka", "Częściowa obsługa kontrolera"] : ["Multiplayer", "Online co-op", "Cross-platform", "Partial controller support"],
    screenshots: [...screenshots], background: skatePreviewArt.hero[0], videos: [], trailer: null,
    metacritic: null, userScore: null,
  };
}
