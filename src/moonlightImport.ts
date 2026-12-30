export type MoonlightApp = { id: number; name: string };
export const MOONLIGHT_SELECTION_LIMIT = 80;

/** The preview is a read-only list of names/IDs; never interpret commands or URLs. */
export function safeMoonlightPreview(value: unknown): MoonlightApp[] | null {
  if (!Array.isArray(value) || value.length > 1000) return null;
  const ids = new Set<number>();
  const names = new Set<string>();
  const result: MoonlightApp[] = [];
  for (const app of value) {
    if (!app || typeof app !== "object" || !Number.isInteger(app.id) || app.id <= 0 || app.id > 2147483647 ||
        typeof app.name !== "string" || !app.name || app.name !== app.name.trim() ||
        [...app.name].length > 180 || app.name.startsWith("-") || /[\u0000-\u001f\u007f-\u009f]/u.test(app.name) ||
        ids.has(app.id) || names.has(app.name.toLowerCase())) return null;
    ids.add(app.id);
    names.add(app.name.toLowerCase());
    result.push({ id: app.id, name: app.name });
  }
  return result;
}

export function toggleMoonlightSelection(selected: ReadonlySet<number>, id: number): Set<number> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else if (next.size < MOONLIGHT_SELECTION_LIMIT) next.add(id);
  return next;
}

/** Never build executable arguments in the WebView: submit only preview rows. */
export function moonlightSelectedRows(apps: readonly MoonlightApp[], selected: ReadonlySet<number>): MoonlightApp[] {
  return apps.filter(app => selected.has(app.id)).map(({ id, name }) => ({ id, name }));
}
