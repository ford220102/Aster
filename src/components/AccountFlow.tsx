import { useEffect, useRef, useState } from "react";
import { api, isTauri } from "../api";
import { externalStorePreview } from "../asterApi";
import { errorText, t } from "../i18n";
import { rescan, toast } from "../store";
import { forgetSteamDownloadsStatus, lastSteamDownloadsStatus, steamDownloadsSignOut, steamDownloadsStatus, type SteamDownloadsStatus } from "../steamDownloads";
import type { AccountsStatus } from "../types";
import { AccountCard } from "./AccountCard";
import { SteamDownloadsSheet } from "./SteamDownloadsSheet";
import { SteamSignIn } from "./SteamSignIn";
import { XboxPhoneSignIn } from "./XboxPhoneSignIn";

type Action = "signin" | "qr" | "sync" | "downloads" | "signout";

export interface AccountCopy {
  service: string;
  /** Who's signed in, or null. */
  connectedAs: string | null;
  status: string;
  intro: { connected: string; signedOut: string };
  steps: string[];
  signInLabel: string;
  signIn: () => Promise<AccountsStatus>;
  disconnect: "steam" | "xbox";
}

/** The Steam sheet, as Settings and setup show it. */
export function steamCopy(accounts: AccountsStatus | null): AccountCopy {
  const steam = accounts?.steam;
  return {
    service: "Steam",
    connectedAs: steam?.connected ? steam.user ?? t("Steam account") : null,
    status: steam?.connected ? (steam.owned === 1 ? t("Connected · 1 game") : t("Connected · {n} games", { n: steam.owned })) : t("Not signed in"),
    intro: {
      connected: t("Aster sees every game you own and your playtime from all devices. Games you haven't installed are under Library → Not installed."),
      signedOut: t("Adds every game you own, installed or not, and playtime from all your devices. You sign in on Steam's own page: Aster never sees your password, and email Steam Guard codes work."),
    },
    steps: [t("A Steam window opens above Aster"), t("Sign in and enter the code Steam emails you"), t("The window closes by itself when you're in")],
    signInLabel: t("Sign in with Steam"),
    signIn: api.steamSignIn,
    disconnect: "steam",
  };
}

/** The Xbox sheet, as Settings and setup show it. */
export function xboxCopy(accounts: AccountsStatus | null): AccountCopy {
  return {
    service: "XBOX",
    connectedAs: accounts?.xboxGamertag ?? null,
    status: accounts?.xboxGamertag ? t("Signed in as {gamertag}", { gamertag: accounts.xboxGamertag }) : t("Not signed in"),
    intro: {
      connected: t("Aster sees your Xbox play history and minutes played. PC games you've played but haven't installed are under Library → Not installed."),
      signedOut: t("Brings in your Xbox play history and minutes played, and lists PC games you've played but haven't installed. You sign in on Microsoft's own page: Aster never sees your password."),
    },
    steps: [t("A Microsoft window opens above Aster"), t("Sign in and confirm on Microsoft's page"), t("The window closes by itself when you're in")],
    signInLabel: t("Sign in with Microsoft"),
    signIn: api.xboxSignIn,
    disconnect: "xbox",
  };
}

/**
 * A store account sheet: sign in on the store's own page in a Aster window (the password
 * never passes through Aster), or sync and sign out once connected.
 */
export function AccountFlow({ copy, onboarding, onChange, onClose }: { copy: AccountCopy; onboarding?: boolean; onChange: (s: AccountsStatus) => void; onClose: () => void }) {
  const connected = copy.connectedAs !== null;
  // Steam signs in by QR. Chosen once, so the sheet stays through its check mark after the sign-in.
  const [qrSignIn] = useState(() => !externalStorePreview && copy.disconnect === "steam" && !connected);
  // Steam only: the second sign-in that installs games without the Steam window.
  const steamDownloads = !externalStorePreview && connected && copy.disconnect === "steam";
  const [downloads, setDownloads] = useState<SteamDownloadsStatus | null>(() => copy.disconnect === "steam" ? lastSteamDownloadsStatus() : null);
  const [downloadsSheet, setDownloadsSheet] = useState(false);
  useEffect(() => {
    if (!steamDownloads) return;
    let live = true;
    void steamDownloadsStatus().then((status) => { if (live) setDownloads(status); }, () => {});
    return () => { live = false; };
  }, [steamDownloads]);
  // After a QR sign-in the installs are part of the one sign-in: Sign out ends both.
  const downloadsSwitch = steamDownloads && downloads && !downloads.withSignIn;
  const actions: Action[] = connected ? (downloadsSwitch ? ["sync", "downloads", "signout"] : ["sync", "signout"]) : copy.disconnect === "xbox" && isTauri ? ["qr", "signin"] : ["signin"];
  const [busy, setBusy] = useState<Action | null>(null);
  const running = useRef(false);
  const [error, setError] = useState<string | null>(null);
  // Xbox: the Store on this PC tells which games are bought, and it answers only for the account that has
  // signed in to the Xbox app. Said once before Microsoft's window opens, wherever the sign-in starts from.
  const [xboxNote, setXboxNote] = useState(false);
  const [xboxPhone, setXboxPhone] = useState(false);

  const run = async (a: Action) => {
    if (running.current) return;
    if ((a === "signin" || a === "qr") && copy.disconnect === "xbox" && !xboxNote && !externalStorePreview) { setXboxNote(true); return; }
    if (a === "qr") { setXboxPhone(true); return; }
    running.current = true;
    setBusy(a);
    setError(null);
    try {
      if (a === "signin") {
        const next = await copy.signIn();
        onChange(next);
        if (!(copy.disconnect === "steam" ? next.steam.connected : next.xboxGamertag)) {
          setError(t("Not signed in"));
          return;
        }
        toast(t("{service} connected", { service: copy.service }), "good");
        rescan(true);
        onClose();
      } else if (a === "sync") {
        await rescan();
        onChange(await api.accountsStatus());
      } else if (a === "downloads") {
        if (!downloads?.linked) {
          setDownloadsSheet(true);
          return;
        }
        setDownloads(await steamDownloadsSignOut());
        toast(t("Installs without the Steam window are off"));
      } else {
        onChange(await api.disconnectAccount(copy.disconnect));
        if (copy.disconnect === "steam") forgetSteamDownloadsStatus();
        toast(t("Signed out of {service}", { service: copy.service }));
        rescan(true);
        onClose();
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  const label: Record<Action, string> = {
    signin: busy === "signin" && !externalStorePreview ? t("Finish signing in in the {service} window…", { service: copy.service }) : copy.signInLabel,
    qr: t("Sign in with a QR code"),
    sync: busy === "sync" ? t("Syncing…") : t("Sync now"),
    downloads: downloads?.linked ? t("Stop installing without the Steam window") : t("Install without the Steam window"),
    signout: t("Sign out"),
  };
  const baseStatus = onboarding && connected ? t("Connected") : copy.status;
  const status = steamDownloads && downloads?.linked && downloads.sameAccount
    ? `${baseStatus} · ${t("Installs without the Steam window: on")}` : baseStatus;

  if (qrSignIn) return <SteamSignIn signInAnotherWay={copy.signIn} onChange={onChange} onClose={onClose} />;
  if (xboxPhone) return <XboxPhoneSignIn onClose={() => setXboxPhone(false)} onDone={(next) => { onChange(next); rescan(true); onClose(); }} />;
  if (xboxNote && !connected && !busy && !error) return <AccountCard key="xbox-note" service={copy.service} title={t("Before you sign in")}
    intro={t("The Xbox app for Windows on this PC must have been signed in with your account at least once. If you have already signed in to your Xbox app, continue; otherwise do it now.")}
    onClose={() => setXboxNote(false)}
    actions={[...(isTauri ? [{ id: "xbox-note-qr", icon: "signin" as const, label: t("Sign in with a QR code"), run: () => void run("qr") }] : []), { id: "xbox-note-ok", icon: "signin", label: t("Sign in with Microsoft"), run: () => void run("signin") }]} />;
  return <>
    <AccountCard service={copy.service}
      title={onboarding && connected ? t("Connected account") : copy.connectedAs ?? t("Sign in to {service}", { service: copy.service })}
      intro={externalStorePreview ? t("Preview only: test account, no real sign-in.") : connected ? copy.intro.connected : copy.intro.signedOut}
      status={status} connected={connected} steps={connected || externalStorePreview ? undefined : copy.steps}
      busy={!!busy && busy !== "sync"} feedback={error} onClose={onClose} active={!downloadsSheet}
      actions={actions.map((id) => ({ id, icon: id === "downloads" ? "installed" : id === "qr" ? "signin" : id, label: label[id], run: () => void run(id), pending: busy === id }))}>
      {steamDownloads && downloads?.linked && !downloads.sameAccount
        && <p className="keyflow-intro">{t("This second sign-in belongs to another Steam account, so Steam installs as usual")}</p>}
    </AccountCard>
    {downloadsSheet && <SteamDownloadsSheet onClose={() => setDownloadsSheet(false)}
      onDone={(next) => { setDownloads(next); setDownloadsSheet(false); }} />}
  </>;
}