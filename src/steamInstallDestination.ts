import type { StoreInstallOptions } from "./types";

type Library = NonNullable<StoreInstallOptions["steamLibraries"]>[number];

/** Remember only a currently registered Steam library. Prefer a usable library,
 * and leave the existing dialog's space check in charge when none can fit. */
export function chooseSteamInstallLibrary(libraries: readonly Library[], remembered?: string, sizeBytes?: number | null): Library | undefined {
  const required = (sizeBytes ?? 0) + 1;
  const preferred = libraries.find(item => item.location === remembered);
  const defaultLibrary = libraries.find(item => item.isDefault) ?? libraries[0];
  const fits = (item: Library | undefined): item is Library => !!item && (item.freeBytes == null || item.freeBytes >= required);
  return fits(preferred) ? preferred : fits(defaultLibrary) ? defaultLibrary : libraries.find(fits) ?? preferred ?? defaultLibrary;
}
