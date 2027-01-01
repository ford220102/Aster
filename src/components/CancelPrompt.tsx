import { useEffect, useRef } from "react";
import { useSurfaceDialog, useSurfaceSuspended } from "../surface";
import { Layer } from "../input";
import { HintBar } from "./Hints";
import "./action-confirmation.css";
import { t } from "../i18n";
import { cancelInstall, gameById, useStore } from "../store";
import { size } from "../util";
import { AccountCard } from "./AccountCard";
import { canStopLauncherWait, stopLauncherWaitPrompt } from "../storeInstall";

/** Asks before throwing a download away, with Aster's standard confirmation card.
 *  Going on is the default: that's what costs nothing. */
export function CancelPrompt() {
  const id = useStore((s) => s.cancelAsk);
  const install = useStore((s) => (s.cancelAsk ? s.installs[s.cancelAsk] : undefined));
  const game = gameById(id);
  const open = !!id && !!install && !!game;
  useEffect(() => {
    if (id && !open) useStore.setState({ cancelAsk: null });
  }, [id, open]);
  if (!open || !game || !install) return null;
  return <CancelCard key={game.id} id={game.id} name={game.name} downloaded={install.downloaded}
    launcher={canStopLauncherWait(game, install) ? stopLauncherWaitPrompt(game.source) : undefined} />;
}

function CancelCard({ id, name, downloaded, launcher }: {
  id: string; name: string; downloaded: number; launcher?: ReturnType<typeof stopLauncherWaitPrompt>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const settled = useRef(false);
  const suspended = useSurfaceSuspended();
  useSurfaceDialog(dialog, ".keyflow-step.is-focused");
  const finish = (discard: boolean) => {
    if (suspended || settled.current || useStore.getState().cancelAsk !== id) return;
    settled.current = true;
    const game = gameById(id);
    const install = useStore.getState().installs[id];
    useStore.setState({ cancelAsk: null });
    if (discard && game && install) cancelInstall(game);
  };
  return <dialog ref={dialog} className="action-confirm cancel-download-dialog" aria-label={launcher?.title ?? t("Cancel download?")}
    onCancel={event => { event.preventDefault(); finish(false); }}>
    <div className="action-confirm-layer">
      <AccountCard role="alertdialog" active={!suspended} immediate service={name} title={launcher?.title ?? t("Cancel download?")}
        intro={launcher?.description ?? t("About {size} of downloaded data will be discarded.", { size: size(downloaded) })}
        inputPriority={Layer.modal + 1} initialAction="keep" onClose={() => finish(false)} actions={[
          { id: "keep", icon: "installed", label: t(launcher ? "No" : "Keep downloading"), run: () => finish(false) },
          { id: "cancel", icon: "cancel", danger: true, label: t(launcher ? "Yes" : "Cancel download"), run: () => finish(true) },
        ]} />
      <HintBar />
    </div>
  </dialog>;
}
