// Aster, © 2026 LoZazaMastro. GPL-3.0-or-later with the terms in NOTICE.md: keep this line.
import { useEffect, useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { api } from "../api";
import { errorText, t } from "../i18n";
import type { AccountsStatus } from "../types";
import { AccountCard } from "./AccountCard";
import { AsterLoader } from "./AsterLoader";
import "./steam-sign-in.css";

interface Challenge { request: string; url: string; userCode: string; expiresIn: number }

export function validXboxQr(challenge: Challenge): boolean {
  if (!challenge || typeof challenge.userCode !== "string" || !/^[A-Za-z0-9-]{1,32}$/.test(challenge.userCode)
      || typeof challenge.url !== "string" || challenge.url.length > 256 || !URL.canParse(challenge.url)) return false;
  const url = new URL(challenge.url);
  return url.protocol === "https:" && url.hostname === "www.microsoft.com" && url.pathname === "/link"
    && !url.port && !url.username && !url.password && !url.hash && [...url.searchParams.keys()].length === 1
    && url.searchParams.get("otc") === challenge.userCode
    && Number.isInteger(challenge.expiresIn) && challenge.expiresIn > 0 && challenge.expiresIn <= 900;
}

/** The Microsoft device code remains in Rust; the player sees only the official confirmation link. */
export function XboxPhoneSignIn({ onDone, onClose }: { onDone: (next: AccountsStatus) => void; onClose: () => void }) {
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    let live = true;
    let finished = false;
    const request = crypto.randomUUID();
    setChallenge(null);
    setError(null);
    const cancel = () => invoke<void>("xbox_cancel_phone_sign_in", { request }).catch(() => {});
    const events = listen<Challenge>("xbox-device-code", ({ payload }) => {
      if (!live || payload?.request !== request) return;
      if (!validXboxQr(payload)) {
        setError(t("Not signed in")); void cancel(); return;
      }
      setChallenge(payload);
    });
    void events.then(() => live ? api.xboxSignIn(request) : Promise.reject(null)).then(next => {
      if (!live) return;
      finished = true;
      if (!next.xboxGamertag) { setChallenge(null); setError(t("Not signed in")); return; }
      done.current(next);
    }, reason => {
      if (live && reason !== null) { setChallenge(null); setError(errorText(reason)); }
    });
    return () => {
      live = false;
      void events.then(stop => stop()).catch(() => {});
      if (!finished) void cancel();
    };
  }, [attempt]);

  const qr = useMemo(() => {
    if (!challenge || !validXboxQr(challenge)) return null;
    try {
      const code = qrcode(0, "M"); code.addData(challenge.url); code.make();
      return code.createDataURL(6, 16);
    } catch { return null; }
  }, [challenge]);

  return <AccountCard service="XBOX" title={t("Sign in with a QR code")} onClose={onClose}
    intro={t("Sign in with Microsoft")} feedback={error ?? undefined}
    actions={[
      ...(error ? [{ id: "retry", icon: "sync" as const, label: t("Retry"), run: () => setAttempt(n => n + 1) }] : []),
      { id: "cancel", icon: "back", label: t("Cancel"), run: onClose },
    ]} initialAction="cancel">
    <div className="steam-sign-in-code" aria-live="polite">
      {qr ? <img src={qr} alt={t("Sign in with a QR code")} width={232} height={232} className="steam-sign-in-qr" />
        : !error ? <AsterLoader decorative variant="block" /> : null}
    </div>
    {challenge && <><p className="keyflow-intro">microsoft.com/link</p><p className="keyflow-intro">{challenge.userCode}</p></>}
    <p className="keyflow-intro">{challenge ? t("Approve the sign-in on your phone") : error ? "" : t("Preparing the code…")}</p>
  </AccountCard>;
}
