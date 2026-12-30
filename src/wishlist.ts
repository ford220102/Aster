/** A wishlist record is a reference to public metadata, never a playable/owned Game. */
export type WishEntry = { id: string; title: string; year?: number };
export type Wishlist = Partial<Record<string, WishEntry>>;
const idPattern = /^igdb:[1-9][0-9]{0,14}$/;
const titleValid = (title: unknown): title is string => typeof title === "string" &&
  title.trim() === title && title.length > 0 && title.length <= 180 && !/[\x00-\x1f\x7f\\]/.test(title) &&
  !title.includes("://") && !/^file:/i.test(title) && !/^[A-Za-z]:\//.test(title);
const yearValid = (year: unknown): year is number => typeof year === "number" &&
  Number.isInteger(year) && year >= 1970 && year <= 2100;

export function wishFromIgdb(hit: { key: unknown; title: unknown; year?: unknown }): WishEntry | null {
  const id = typeof hit.key === "string" ? "igdb:" + hit.key : "";
  if (!idPattern.test(id) || !titleValid(hit.title)) return null;
  return { id, title: hit.title, ...(yearValid(hit.year) ? { year: hit.year } : {}) };
}

export function readWishlist(saved: unknown): WishEntry[] {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return [];
  return Object.entries(saved).flatMap(([id, value]) => {
    if (!idPattern.test(id) || !value || typeof value !== "object" || value.id !== id || !titleValid(value.title)) return [];
    return [{ id, title: value.title, ...(yearValid(value.year) ? { year: value.year } : {}) }];
  });
}

export function wishlistHas(saved: unknown, id: string) {
  return readWishlist(saved).some(entry => entry.id === id);
}

function asMap(saved: unknown): Wishlist {
  return saved && typeof saved === "object" && !Array.isArray(saved) ? saved as Wishlist : {};
}

export function addWish(saved: Wishlist | undefined, entry: WishEntry): Wishlist {
  const old = asMap(saved);
  // Only an explicitly selected, valid public IGDB result, and never replace an existing choice.
  if (!readWishlist({ [entry.id]: entry }).length || wishlistHas(old, entry.id)) return old;
  const [clean] = readWishlist({ [entry.id]: entry });
  return { ...old, [clean.id]: clean };
}

export function removeWish(saved: Wishlist | undefined, id: string): Wishlist {
  const old = asMap(saved);
  if (!wishlistHas(old, id)) return old;
  return Object.fromEntries(Object.entries(old).filter(([key]) => key !== id));
}

export function igdbWishlistResults(hits: readonly { key: unknown; title: unknown; year?: unknown }[]) {
  const found = new Map<string, WishEntry>();
  for (const hit of hits) {
    const entry = wishFromIgdb(hit);
    if (entry && !found.has(entry.id)) found.set(entry.id, entry);
  }
  return [...found.values()];
}
