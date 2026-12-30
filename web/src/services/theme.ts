/** Stored display choice, including the system setting. */
export type ThemePreference = "light" | "dark" | "system";
/** Concrete theme applied to the document. */
export type ResolvedTheme = "light" | "dark";
/** Uses the light theme when a stored choice is invalid. */
export function themePreference(value: unknown): ThemePreference {
  return value === "dark" || value === "system" ? value : "light";
}
/** Consults the system setting only for the automatic preference. */
export function resolveTheme(
  preference: ThemePreference,
  systemDark: boolean,
): ResolvedTheme {
  return preference === "system" ? (systemDark ? "dark" : "light") : preference;
}
/** Keeps guest and member preferences in separate storage entries. */
export function themeStorageKey(account?: string): string {
  return account ? `convs.theme.${account}` : "convs.theme.guest";
}
/** Reads a saved choice even when persistent storage may be disabled. */
export function loadTheme(
  storage: Pick<Storage, "getItem">,
  account?: string,
): ThemePreference {
  try {
    return themePreference(storage.getItem(themeStorageKey(account)));
  } catch {
    return "light";
  }
}
/** Preserves the current visit if persistent storage rejects the write. */
export function saveTheme(
  storage: Pick<Storage, "setItem">,
  preference: ThemePreference,
  account?: string,
): void {
  try {
    storage.setItem(themeStorageKey(account), preference);
  } catch {
    /* The choice remains active for this visit. */
  }
}

/** Provides a no-op adapter when the browser denies storage access. */
export function browserStorage(): Pick<Storage, "getItem" | "setItem"> {
  try {
    return window.localStorage;
  } catch {
    return { getItem: () => null, setItem: () => {} };
  }
}
