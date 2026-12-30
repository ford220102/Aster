import { useEffect, useRef, useState } from "react";
import { invoke } from "../asterApi";
import { t } from "../i18n";
import { useInput } from "../input";
import { useHints } from "./Hints";
import { VolumeSlider } from "./VolumeSlider";
import { dashboardAudioResult, dashboardAudioWrite, type DashboardAudioLevel, type DashboardAudioTarget } from "./dashboardAudio";

// The parent keys this panel by the frozen selected HWND/PID/creation. Never silently
// follow another card or a replacement session, and never retry a rejected write.
export function DashboardAppVolume({ target, title, priority, close }: {
  target: DashboardAudioTarget; title: string; priority: number; close: () => void;
}) {
  const [state, setState] = useState<DashboardAudioLevel | null>(null);
  const [pending, setPending] = useState(true);
  const live = useRef(false);
  const busy = useRef(true);
  const serial = useRef(0);
  const slider = useRef<HTMLInputElement>(null);

  useEffect(() => {
    live.current = true;
    const request = ++serial.current;
    busy.current = true;
    setPending(true);
    setState(null);
    void invoke<unknown>("dashboard_audio_level", { ...target }).then(result => {
      if (live.current && request === serial.current) setState(dashboardAudioResult(result));
    }, () => {
      if (live.current && request === serial.current) setState(null);
    }).finally(() => {
      if (live.current && request === serial.current) { busy.current = false; setPending(false); }
    });
    return () => { live.current = false; serial.current++; busy.current = true; };
  }, [target]);

  useEffect(() => {
    if (state && !pending) slider.current?.focus({ preventScroll: true });
  }, [!!state, pending]);

  function adjust(level: number) {
    if (!live.current || busy.current) return;
    const args = dashboardAudioWrite(target, state, level);
    if (!args) return;
    const request = ++serial.current;
    busy.current = true;
    setPending(true);
    // Keep the last confirmed value while the write is outstanding.
    void invoke<unknown>("dashboard_audio_level", args).then(result => {
      if (!live.current || request !== serial.current) return;
      const next = dashboardAudioResult(result);
      setState(next?.token === args.token ? next : null);
    }, () => {
      if (live.current && request === serial.current) setState(null);
    }).finally(() => {
      if (live.current && request === serial.current) { busy.current = false; setPending(false); }
    });
  }

  useInput((action, repeat) => {
    if (!repeat && (action === "b" || action === "menu")) { close(); return; }
    if ((action === "left" || action === "right") && state && !busy.current) {
      adjust(Math.min(100, Math.max(0, state.level + (action === "right" ? 5 : -5))));
      return;
    }
    return "silent";
  }, priority);
  useHints([["b", "Back"]], priority);

  return <div className="window-dashboard-options" aria-label={t("Volume")} aria-busy={pending}>
    <span>{title}: {state ? state.level + "%" : t("Volume")}</span>
    <VolumeSlider ref={slider} label={t("Volume") + ": " + title} value={state?.level ?? 0}
      disabled={!state || pending} focused={!!state && !pending} onChange={adjust} step={5} />
    {!pending && !state && <span role="status">{t("Could not adjust the audio level")}</span>}
  </div>;
}
