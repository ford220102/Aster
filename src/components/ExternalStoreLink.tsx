// Aster, © 2026 LoZazaMastro. GPL-3.0-or-later with the terms in NOTICE.md: keep this line.
import { useEffect, useRef, useState } from "react";
import { useEaConnection } from "../useEaConnection";
import { api } from "../api";
import {
  beginExternalStoreLink, finishExternalStoreLink, disconnectExternalStore, externalStoreStatus,
  linkStoreCatalog, linkAmazonLibrary, linkEpicLibrary, linkGogGalaxy, linkUbisoftAccount, syncExternalStore, ubisoftSignOut, type ExternalStore,
} from "../asterApi";
import { errorText, t } from "../i18n";
import { isGame, refreshAccountArtwork, rescan, toast, useStore } from "../store";
import { AccountCard, type AccountAction } from "./AccountCard";
import { AmazonLoginPanel } from "./AmazonLoginPanel";
import { TextPrompt } from "./TextPrompt";
import { externalStorePreview, scanInstalledEa } from "../asterApi";

const storeCatalog = [
  { id: "epic", name: "Epic Games", url: "https://www.epicgames.com/id/login" },
  { id: "gog", name: "GOG", url: "https://www.gog.com/" },
  { id: "ea", name: "EA app", url: "https://www.ea.com/ea-app" },
  { id: "ubisoft", name: "Ubisoft Connect", url: "https://ubisoftconnect.com/" },
  { id: "itch", name: "itch.io", url: "https://itch.io/app" },
  { id: "battlenet", name: "Battle.net", url: "https://account.battle.net/games" },
  { id: "amazon", name: "Amazon Games", url: "https://luna.amazon.com/" },
] as const satisfies readonly { id: ExternalStore; name: string; url: string }[];

// Keep existing itch.io libraries intact while new connections are hidden.
export const EXTERNAL_STORES = storeCatalog.filter(store => store.id !== "itch");

export type ExternalStoreState = Awaited<ReturnType<typeof externalStoreStatus>>;

export function usesInstalledStoreLibrary(provider: string, status?: ExternalStoreState) {
  return (provider === "epic" || provider === "gog") && status?.available === false && !status.galaxyAvailable && !status.connected;
}

export function ExternalStoreLink({ provider, initialStatus, onStatus, onClose }: {
  provider: ExternalStore;
  initialStatus?: ExternalStoreState;
  onboarding?: boolean;
  onStatus: (status: ExternalStoreState) => void;
  onClose: () => void;
}) {
  const store = storeCatalog.find((item) => item.id === provider)!;
  const [status, setStatus] = useState(initialStatus);
  const amazon = provider === "amazon";
  const installedLibrary = usesInstalledStoreLibrary(provider, status);
  const local = installedLibrary;
  const installed = useStore((state) => (local || provider === "ea") ? state.games.filter((game) => game.source === provider && game.installed && isGame(game)).length : 0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [statusUnavailable, setStatusUnavailable] = useState(false);
  const [gogReturn, setGogReturn] = useState(false);
  const [retryAction, setRetryAction] = useState<string>();
  const mounted = useRef(true);
  const running = useRef(false);
  const revision = useRef(0);
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  const publish = (next: ExternalStoreState) => {
    if (!mounted.current) return;
    setStatusUnavailable(false);
    setStatus(next);
    onStatusRef.current(next);
  };

  useEaConnection(provider === "ea" && !busy, (next) => { if (!running.current) publish(next); },
    () => { if (mounted.current && !running.current) setStatusUnavailable(true); });
  useEffect(() => {
    mounted.current = true;
    if (provider === "ea") return () => { mounted.current = false; };
    let active = true;
    const before = revision.current;
    void externalStoreStatus(provider).then((next) => {
      if (active && before === revision.current) publish(next);
    }, () => {
      if (active && mounted.current && before === revision.current) setStatusUnavailable(true);
    });
    return () => { active = false; mounted.current = false; };
  }, [provider, amazon]);

  const run = async (id: string, operation: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    revision.current++;
    setBusy(id);
    setError("");
    setRetryAction(undefined);
    try { await operation(); }
    catch (reason) {
      if (mounted.current) {
        const message = errorText(reason);
        setError(message);
        // Google requires the system browser; offer a fresh browser flow without opening it unasked.
        if (provider === "gog" && (id === "gog-browser" || (id === "signin" && message === t("Sign in in your browser")))) {
          setRetryAction("gog-browser");
        }
        if (id === "sync" || id === "signout" || id === "signin" || id === "gog-browser") {
          try { publish(await externalStoreStatus(provider)); } catch { /* Keep the last known state. */ }
        }
      }
    } finally { running.current = false; if (mounted.current) setBusy(""); }
  };

  const start = () => run("signin", async () => {
    if (amazon || provider === "epic") {
      publish(await (amazon ? linkAmazonLibrary() : linkEpicLibrary()));
      useStore.setState({ games: await api.getLibrary(false) });
      refreshAccountArtwork();
      return;
    }
    publish(await linkStoreCatalog(provider));
    useStore.setState({ games: await api.getLibrary(false) });
    refreshAccountArtwork();
  });

  // Google and other identity providers may decline embedded WebViews. Use the existing
  // state-bound browser flow on explicit request; the callback is only held in memory.
  const gogBrowser = () => run("gog-browser", async () => {
    const link = await beginExternalStoreLink("gog");
    await api.openUrl(link.url);
    if (mounted.current) setGogReturn(true);
  });
  const completeGogBrowser = (value: string | null) => {
    setGogReturn(false);
    if (!value) return;
    void run("gog-browser", async () => {
      publish(await finishExternalStoreLink("gog", value));
      useStore.setState({ games: await api.getLibrary(false) });
      refreshAccountArtwork();
    });
  };

  const storefront = () => void run("browser", () => api.openUrl(installedLibrary && provider === "epic" ? "https://store.epicgames.com/" : store.url));
  const sync = () => void run("sync", async () => {
    if (local) await rescan(true);
    else {
      publish(await syncExternalStore(provider));
      useStore.setState({ games: await api.getLibrary(false) });
      refreshAccountArtwork();
    }
  });
  const disconnect = () => void run("signout", async () => {
    await disconnectExternalStore(provider);
    publish(await externalStoreStatus(provider));
    useStore.setState({ games: await api.getLibrary(false) });
    if (mounted.current) {
      toast(t("Signed out of {service}", { service: store.name }));
      onClose();
    }
  });
  const check = () => void run("check", async () => { publish(await externalStoreStatus(provider)); });

  const connected = !!status?.connected && !installedLibrary;
  // GOG signs in with its own account (Aster then installs the games); a GOG Galaxy library on this
  // PC stays a second option, and a library already linked that way keeps working until replaced.
  const galaxy = provider === "gog" && status?.galaxyAvailable && !connected;
  const galaxyLinked = provider === "gog" && !!status?.galaxyLinked && connected;
  const syncAction: AccountAction = { id: "sync", icon: "sync", label: t(busy === "sync" ? "Syncing…" : local ? "Refresh installed games" : "Sync now"), run: sync };
  const browser: AccountAction = { id: "browser", icon: "signin",
    label: t("Open {store}", { store: store.name }), run: storefront };
  const checkAction: AccountAction = { id: "check", icon: "sync", label: t("Check connection"), run: check };
  const actions: AccountAction[] = local ? [syncAction, checkAction, browser] : connected ? [
    syncAction, { id: "signout", icon: "signout", label: t(provider === "ubisoft" || provider === "itch" || status?.galaxyLinked ? "Disconnect library" : "Sign out"), run: disconnect },
  ] : status?.available ? [
    { id: "signin", icon: "signin", label: t(provider === "ubisoft" ? "Link Ubisoft Connect" : provider === "itch" ? "Link itch.io library" : "Sign in with your account"), run: () => void start() },
  ] : [checkAction, browser];
  if (provider === "ea") actions.push(
    { id: "installed", icon: "sync", label: t("Refresh installed games"), run: () => void run("installed", async () => {
      const n = await scanInstalledEa();
      useStore.setState({games: await api.getLibrary(false)});
      toast(t(n === 1 ? "1 installed game" : "{n} installed games", {n}));
    }) },
  );
  if (galaxyLinked) actions.push({ id: "signin", icon: "signin", label: t("Sign in with your account"), run: () => void start() });
  if (!externalStorePreview && provider === "gog" && (!connected || galaxyLinked) && status?.available) actions.push({ id: "gog-browser", icon: "signin", label: t("Sign in in your browser"), run: () => void gogBrowser() });
  // Ubisoft: beside the library, an account signed in to Aster lets it install, update and repair
  // the games itself, without the Ubisoft Connect window.
  const ubisoftAccount = provider === "ubisoft" ? status?.installAccount : undefined;
  if (provider === "ubisoft" && status?.available) {
    const accountAction: AccountAction = ubisoftAccount != null
    ? { id: "ubisoft-out", icon: "signout", label: t("Sign out of the Ubisoft account"), run: () => void run("ubisoft-out", async () => {
      publish(await ubisoftSignOut());
      useStore.setState({ games: await api.getLibrary(false) });
      if (mounted.current) toast(t("Signed out of {service}", { service: "Ubisoft" }));
    }) }
    : { id: "ubisoft-in", icon: "signin", label: t("Sign in to install with Aster"), run: () => void run("ubisoft-in", async () => {
      publish(await linkUbisoftAccount());
      useStore.setState({ games: await api.getLibrary(false) });
      refreshAccountArtwork();
    }) };
    // Aster's own sign-in is the primary route; don't promote a destructive sign-out.
    if (ubisoftAccount != null) actions.push(accountAction);
    else actions.unshift(accountAction);
  }
  if (galaxy) actions.push({ id: "galaxy", icon: "sync", label: t("Link GOG Galaxy library"), run: () => void run("galaxy", async () => {
    publish(await linkGogGalaxy());
    useStore.setState({ games: await api.getLibrary(false) });
    refreshAccountArtwork();
  }) });
  const summary = local
    ? t(installed === 1 ? "1 installed game" : "{n} installed games", { n: installed })
    : connected
      // Ubisoft: the library read from Ubisoft Connect is one thing, the account Aster installs with another.
      ? t(status!.games === 1 ? "Connected · 1 game" : "Connected · {n} games", { n: status!.games })
        + (provider === "ubisoft" && status?.available ? ` · ${ubisoftAccount != null ? t("Signed in to Ubisoft as {name}", { name: ubisoftAccount }) : t("Not signed in")}` : "")
      : ubisoftAccount ? t("Signed in to Ubisoft as {name}", { name: ubisoftAccount })
      : t(status == null ? "Checking store…" : status.available ? "Not signed in" : "Account linking unavailable");
  const intro = provider === "ubisoft" ? `${t("Sign in with your Ubisoft account to let Aster install, update and repair games itself, without the Ubisoft Connect window.")} ${t("Use the library synced by Ubisoft Connect on this PC.")}` : provider === "itch" ? t("Import owned games from the account signed in to the itch.io app.") : galaxyLinked ? `${t("Import owned games from the GOG Galaxy library on this PC.")} ${t("Sign in with your GOG account to let Aster install games itself.")}`
    : provider === "gog" && !connected && !installedLibrary ? t("Sign in with your GOG account: Aster syncs the games you own and installs them itself.") : installedLibrary ? t(provider === "gog"
    ? "Aster imports games installed through GOG. Online library linking is unavailable in this build."
    : "Aster imports games installed through Epic Games Launcher. Online library linking is unavailable in this build.")
    : amazon ? t("Sync the games you own with your Amazon account.")
    : t(connected ? "Sync the games from your connected account." : "Sign in to sync your games.");

  return <>
    <AccountCard service={store.name} title={local || provider === "ubisoft" || provider === "itch" || galaxyLinked ? t("Library") : connected ? t("Connected account") : t("Sign in to {service}", { service: store.name })}
      intro={externalStorePreview ? t("Preview only: test account, no real sign-in.") : intro}
      status={summary} connected={connected} busy={!!busy && busy !== "sync" && busy !== "installed" && busy !== "check"} active={!gogReturn && !(amazon && busy === "signin")} feedback={error || (statusUnavailable ? t("Store status unavailable") : "")} onClose={onClose}
      selectAction={retryAction} actions={actions.map((action) => ({ ...action, pending: busy === action.id }))} />
    {amazon && busy === "signin" && <AmazonLoginPanel />}
    {gogReturn && <TextPrompt title={t("Paste the GOG return address")} hint={t("Paste the full address copied after signing in to GOG.")}
      initial="" masked maxLength={8192} onDone={completeGogBrowser} />}
  </>;
}
