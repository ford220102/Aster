import { invoke } from "@tauri-apps/api/core";
import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { Layer, useInput } from "../input";
import { useScrollFocus } from "../hooks";
import { useStore } from "../store";
import type { Game } from "../types";
import { moonlightSelectedRows, safeMoonlightPreview, toggleMoonlightSelection, type MoonlightApp } from "../moonlightImport";
import { AsterLoader } from "./AsterLoader";
import { backdropDismiss } from "./backdropDismiss";
import { useHints } from "./Hints";
import { SetupScroll } from "./SetupScroll";
import { TextPrompt } from "./TextPrompt";
import "./add-game.css";

/** Explicit opt-in; pairing and playback stay in the installed Moonlight client. */
export function MoonlightImport({ onClose }: { onClose: () => void }) {
  const [host, setHost] = useState("");
  const [hostPrompt, setHostPrompt] = useState(true);
  const [apps, setApps] = useState<MoonlightApp[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const focus = Math.min(index, Math.max(0, apps.length - 1));
  useScrollFocus(list, focus);
  const picked = moonlightSelectedRows(apps, selected);

  async function load(address: string) {
    if (busy) return;
    setHost(address);
    setApps([]);
    setSelected(new Set());
    setIndex(0);
    setFailed(false);
    setBusy(true);
    try {
      const result = safeMoonlightPreview(await invoke<unknown>("list_moonlight_apps", { host: address }));
      if (!active.current) return;
      if (!result) setFailed(true);
      else setApps(result);
    } catch { if (active.current) setFailed(true); }
    finally { if (active.current) setBusy(false); }
  }

  async function add() {
    if (busy || !picked.length) return;
    setBusy(true);
    setFailed(false);
    try {
      const games = await invoke<Game[]>("import_moonlight_apps", { host, selected: picked });
      if (!active.current) return;
      useStore.setState({ games });
      onClose();
    } catch {
      // Changed lists require an explicit refresh; preserve previous entries
      // and the user's selection rather than silently importing a different title.
      if (active.current) setFailed(true);
    } finally { if (active.current) setBusy(false); }
  }

  useInput((action) => {
    if (busy) return "silent";
    if (action === "b") return onClose();
    if (action === "x") return setHostPrompt(true);
    if (action === "rb" && host) { void load(host); return; }
    if (action === "y") { void add(); return; }
    if (action === "up") return focus > 0 ? setIndex(focus - 1) : "edge";
    if (action === "down") return focus < apps.length - 1 ? setIndex(focus + 1) : "edge";
    if (action === "a" && apps[focus]) return setSelected(old => toggleMoonlightSelection(old, apps[focus].id));
    return "silent";
  }, Layer.modal + 1, !hostPrompt);
  useHints([["a", "Select"], ["x", "Change"], ["rb", "Refresh"], ["y", "Add selected games"], ["b", "Close"]],
    Layer.modal + 1, !hostPrompt && !busy);

  return <motion.div className="keyflow addgame-overlay" {...backdropDismiss(() => { if (!busy && !hostPrompt) onClose(); })}
    initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
    <div className="keyflow-card addgame" role="dialog" aria-modal="true" aria-busy={busy || undefined} aria-label="Moonlight">
      <h2 className="keyflow-title">{t("Streaming")} · Moonlight</h2>
      <div className="addgame-where">{host || "Sunshine / Apollo / Rubylight"}</div>
      <div className="addgame-where">
        <button type="button" className="btn btn-pill" disabled={busy} onClick={() => setHostPrompt(true)}>{t("Change")}</button>
        <button type="button" className="btn btn-pill" disabled={busy || !host} onClick={() => void load(host)}>{t("Refresh")}</button>
        <button type="button" className="btn btn-pill" disabled={busy || !picked.length} onClick={() => void add()}>
          {t("Add selected games")} ({picked.length})
        </button>
      </div>
      <SetupScroll className="addgame-list" frameClassName="is-panel-list" viewportRef={list} label="Moonlight">
        {busy && <div className="addgame-empty"><AsterLoader caption={t("Looking for games…")} /></div>}
        {failed && <div className="addgame-empty" role="alert">{t("Connection failed")} · Moonlight</div>}
        {!busy && !failed && host && !apps.length && <div className="addgame-empty">{t("No games found")}</div>}
        {!busy && apps.map((item, i) => <button key={item.id} type="button"
          className={`addgame-row ${i === focus ? "is-focused" : ""} ${selected.has(item.id) ? "is-added" : ""}`}
          aria-pressed={selected.has(item.id)} onClick={() => { setIndex(i); setSelected(old => toggleMoonlightSelection(old, item.id)); }}>
          <span className="addgame-text"><span className="addgame-name">{item.name}</span></span>
          {selected.has(item.id) && <span className="addgame-badge">✓</span>}
        </button>)}
      </SetupScroll>
    </div>
    {hostPrompt && <TextPrompt title={t("IP address") + " / " + t("Name")} hint="Moonlight / Sunshine · PC-NAME / 192.168.1.10" initial={host}
      maxLength={253} inputPriority={Layer.modal + 2} onDone={address => {
        setHostPrompt(false);
        if (address === null) { if (!host) onClose(); }
        else void load(address);
      }} />}
  </motion.div>;
}
