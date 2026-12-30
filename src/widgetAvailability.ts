import { useDiscordSession } from "./discord";
import { useLosslessScaling } from "./losslessScaling";
import { useOpenSenseInstalled } from "./opensense";
import { useStore } from "./store";
import type { WidgetId } from "./types";

// Only visibility depends on the current session and library. Keep the saved
// choices and layout intact across sign-out, removal and later reinstallation.
export function useWidgetAvailability() {
  const discord = useDiscordSession();
  const steam = useStore(s => !!s.accounts?.steam?.connected);
  const apps = useStore(s => s.games.some(game => game.kind === "app" && !game.hidden));
  const lossless = useLosslessScaling(true).installed;
  const opensense = useOpenSenseInstalled();
  return (id: WidgetId) => id === "discord" ? discord : id === "steamFriends" ? steam : id === "apps" ? apps : id === "lossless" ? lossless : id === "opensense" ? opensense : true;
}
