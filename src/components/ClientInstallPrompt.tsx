// Aster, c 2026 LoZazaMastro. GPL-3.0-or-later with the terms in NOTICE.md: keep this line.
import { Layer } from "../input";
import { t } from "../i18n";
import { gameById, installThroughClient, launchFromDetails, openGameDetails, sourceLabel, useStore } from "../store";
import { hasNativeSteamAlternative, nativeSteamAlternativePlan } from "../eaNativeAlternative";
import { ActionConfirmation } from "./ActionConfirmation";

export function ClientInstallPrompt() {
  const id = useStore(s => s.clientInstallAsk);
  const allowed = useStore(s => s.settings?.aster?.allowExternalInstallClient === true);
  const games = useStore(s => s.games);
  const installs = useStore(s => s.installs);
  const game = gameById(id);
  if (!id || !game || game.installed) return null;
  const close = () => useStore.setState({ clientInstallAsk: null });
  const alternative = nativeSteamAlternativePlan(game, games, installs);
  if (!allowed && hasNativeSteamAlternative(game)) {
    return <ActionConfirmation key={id} title={t("Steam version available")}
      description={alternative ? t("This Steam edition can install without EA app. An EA account is still required.")
        : t("Add the free Steam edition to your Steam library once, then refresh Aster. An EA account is still required.")}
      confirmLabel={alternative ? t(alternative.install ? "Install" : "View Steam edition") : t("OK")}
      showCancel={!!alternative} priority={Layer.modal + 2} close={close}
      confirm={() => {
        const current = gameById(id);
        const state = useStore.getState();
        const latest = current && nativeSteamAlternativePlan(current, state.games, state.installs);
        close();
        if (!latest) return;
        openGameDetails(latest.game);
        if (latest.install) void launchFromDetails(latest.game);
      }} />;
  }
  const partner = game.tags?.find(tag => tag.startsWith("partner:"))?.slice(8);
  const partners: Record<string, string> = { ea: "EA app", ubisoft: "Ubisoft Connect", battlenet: "Battle.net", riot: "Riot Games" };
  const store = partner ? partners[partner] ?? sourceLabel(game) : sourceLabel(game);
  return <ActionConfirmation key={id} title={t("This game is installed and played through another store's app")}
    description={allowed ? game.name : t("External game installers are disabled. {store} is required for this game.", { store })}
    confirmLabel={allowed ? t("Open {store}", { store }) : t("OK")}
    priority={Layer.modal + 2} showCancel={allowed} close={close} confirm={() => { close(); if (allowed) installThroughClient(id); }} />;
}
