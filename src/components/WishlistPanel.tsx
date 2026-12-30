import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { errorText, locale, t } from "../i18n";
import { Layer, useInput } from "../input";
import { commitSettings, toast, useStore } from "../store";
import { addWish, igdbWishlistResults, readWishlist, removeWish, wishlistHas, type WishEntry } from "../wishlist";
import { useScrollFocus } from "../hooks";
import { AsterLoader } from "./AsterLoader";
import { InlineKeyboard } from "./InlineKeyboard";
import { SetupScroll } from "./SetupScroll";
import { useHints } from "./Hints";
import "./wishlist.css";

const PRIORITY = Layer.view + 1;
export function WishlistPanel({ active }: { active: boolean }) {
  const saved = useStore(state => state.settings?.aster?.wishlist);
  const items = useMemo(() => readWishlist(saved), [saved]);
  const language = useStore(state => state.settings?.language);
  const [query, setQuery] = useState("");
  const [response, setResponse] = useState<{ key: string; hits: WishEntry[]; failed?: boolean }>();
  const [selected, setSelected] = useState("search");
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const pendingWrite = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const term = query.trim();
  const key = locale() + ":" + term;
  useEffect(() => {
    if (!active || term.length < 2) return;
    let live = true;
    const timer = window.setTimeout(() => {
      // Only a query the player typed. No credentials, account changes or automatic import.
      void api.metadataSourceSearch("igdb", term, locale()).then(hits => {
        if (live) setResponse({ key, hits: igdbWishlistResults(hits) });
      }, () => {
        if (live) setResponse({ key, hits: [], failed: true });
      });
    }, 480);
    return () => { live = false; window.clearTimeout(timer); };
  }, [active, key, term, language]);
  const found = active && term.length >= 2 && response?.key === key ? response : undefined;
  const loading = active && term.length >= 2 && !found;
  const hits = (found?.hits ?? []).filter(entry => !wishlistHas(saved, entry.id));
  const options = ["search", ...hits.map(entry => "add:" + entry.id), ...items.map(entry => "remove:" + entry.id)];
  const index = Math.max(0, options.indexOf(selected));
  const focused = options[index];
  useScrollFocus(list, focused);
  const updateQuery = (text: string) => { setQuery(text); setSelected("search"); };
  const save = async (entry: WishEntry, removing: boolean) => {
    if (pendingWrite.current || !useStore.getState().settings) return;
    pendingWrite.current = true;
    setSaving(true);
    try {
      await commitSettings(settings => ({
        ...settings, aster: { ...settings.aster, wishlist: removing
          ? removeWish(settings.aster?.wishlist, entry.id) : addWish(settings.aster?.wishlist, entry) },
      }));
      setSelected("search");
    } catch (error) {
      toast(errorText(error), "warn");
    } finally { pendingWrite.current = false; setSaving(false); }
  };
  const activate = () => {
    if (focused === "search") return setEditing(true);
    const add = hits.find(entry => focused === "add:" + entry.id);
    const remove = items.find(entry => focused === "remove:" + entry.id);
    if (add) void save(add, false);
    if (remove) void save(remove, true);
  };
  useInput((action, repeat) => {
    // The existing Library ribbon owns LB/RB, and global Search still owns Y.
    if (action === "lb" || action === "rb" || action === "y" || action === "b") return false;
    if (saving) return "silent";
    if (action === "a" && !repeat) return activate();
    if (action === "up" || action === "down") {
      const next = options[index + (action === "up" ? -1 : 1)];
      if (!next) return "edge";
      if (next !== "search") field.current?.blur();
      setSelected(next);
      return;
    }
    return "silent";
  }, PRIORITY, active && !editing);
  useHints([["a", focused === "search" ? "Edit" : "Select"], [["lb", "rb"], "Tabs"], ["y", "Search"]], PRIORITY, active && !editing);

  const row = (entry: WishEntry, removing: boolean) => {
    const id = (removing ? "remove:" : "add:") + entry.id;
    const label = t(removing ? "Remove from wishlist" : "Add to wishlist");
    return <button type="button" className={"setting" + (focused === id ? " is-focused" : "")}
      disabled={saving} key={id} onFocus={() => setSelected(id)} onClick={() => { setSelected(id); void save(entry, removing); }}>
      <span className="setting-text"><span className="setting-label">{entry.title}</span>
        <span className="setting-sub">IGDB{entry.year ? " · " + entry.year : ""}</span></span>
      <span className="setting-value">{label}</span>
    </button>;
  };
  return <section className="library-wishlist" aria-label={t("Wishlist")} aria-busy={loading || saving}>
    <label className="library-wishlist-search">
      <span>IGDB</span>
      <input ref={field} type="search" className={"prompt-input aster-keyboard-field" + (focused === "search" ? " is-focused" : "")}
        aria-label={t("Enter a game title")} placeholder={t("Enter a game title")} maxLength={120} value={query} disabled={saving}
        onFocus={() => setSelected("search")} onChange={event => updateQuery(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing && !editing) {
            event.preventDefault(); event.stopPropagation();
            if (options[1]) { field.current?.blur(); setSelected(options[1]); }
          }
        }} />
    </label>
    {loading && <AsterLoader variant="block" delay={200} />}
    {found?.failed && <p role="status">{t("Game catalog unavailable")}</p>}
    {found && !found.failed && found.hits.length === 0 && <p role="status">{t("No editions found")}</p>}
    <SetupScroll viewportRef={list} label={t("Wishlist")} frameClassName="library-wishlist-scroll" className="library-wishlist-rows">
      {hits.map(entry => row(entry, false))}
      <h2>{t("Wishlist")}</h2>
      {items.length ? items.map(entry => row(entry, true)) : <p>{t("Nothing here")}</p>}
    </SetupScroll>
    {editing && <InlineKeyboard field={field} value={query} onChange={updateQuery} onConfirm={value => {
      updateQuery(value); setEditing(false);
    }} onCancel={() => setEditing(false)} maxLength={120} search />}
  </section>;
}
