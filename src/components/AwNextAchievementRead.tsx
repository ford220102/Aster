import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import type { Game } from "../types";
import { parseAwNextReport, type AwNextReport } from "../awNextAchievements";
import { AchievementList } from "./AchievementList";

/** This component exists only after the user selects the AW Next action. */
export function AwNextAchievementRead({ game, onClose }: { game: Game; onClose: () => void }) {
  const request = useRef<Promise<AwNextReport | null> | null>(null);
  const [result, setResult] = useState<AwNextReport | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    // StrictMode's second effect reuses the same one-shot request.
    request.current ??= invoke<string>("read_aw_next_local_game", { id: game.id })
      .then(raw => parseAwNextReport(raw, game.name)).catch(() => null);
    void request.current.then(report => {
      if (!active) return;
      if (report) setResult(report);
      else setFailed(true);
    });
    return () => { active = false; };
  }, [game.id, game.name]);
  // The AW Next title is explicitly visible, no data is merged into the Aster
  // game or passed to rememberAchievements/notifications/completion awards.
  return <AchievementList game={{ ...game, name: result?.name ?? game.name, achievements: undefined }}
    sourceNote={t("Local achievements from {emulator}", { emulator: "Achievement Watcher Next" }) + (result ? ` · ${result.id}` : "")}
    list={result?.achievements ?? null} error={failed ? t("Achievements unavailable") : null}
    onChanged={() => {}} onClose={onClose} />;
}
