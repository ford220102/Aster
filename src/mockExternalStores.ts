// Aster, c 2026 LoZazaMastro. GPL-3.0-or-later with the terms in NOTICE.md: keep this line.
import type { ExternalStore, ExternalStoreStatus } from "./asterApi";
import type { Game } from "./types";

/** Explicit development-only account preview. No network, credentials, cookies or persistence. */
export function shouldPreviewStoreAccounts(dev: boolean, native: boolean, search: string) {
  return dev && !native && new URLSearchParams(search).get("mockStores") === "1";
}
export function createMockExternalStores(read: () => Promise<readonly Game[]>) {
  const linked = new Set<ExternalStore>();
  let ubisoftInstall = false;
  const status = async (provider: ExternalStore): Promise<ExternalStoreStatus> => {
    const connected = linked.has(provider);
    const games = connected ? (await read()).filter(game => game.source === provider && game.kind !== "app").length : 0;
    return { available: true, connected, games, ...(provider === "ubisoft" && ubisoftInstall ? { installAccount: "Demo player" } : {}) };
  };
  return {
    status,
    async link(provider: ExternalStore) { linked.add(provider); return status(provider); },
    async sync(provider: ExternalStore) { if (!linked.has(provider)) throw new Error("Not signed in"); return status(provider); },
    async disconnect(provider: ExternalStore) { linked.delete(provider); if (provider === "ubisoft") ubisoftInstall = false; },
    async linkUbisoft() { ubisoftInstall = true; linked.add("ubisoft"); return status("ubisoft"); },
    async unlinkUbisoft() { ubisoftInstall = false; return status("ubisoft"); },
    async installedEa() { return (await read()).filter(game => game.source === "ea" && game.kind !== "app" && game.installed).length; },
  };
}
