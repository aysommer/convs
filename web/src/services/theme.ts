export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";
export function themePreference(value: unknown): ThemePreference {
  return value === "dark" || value === "system" ? value : "light";
}
export function resolveTheme(
  preference: ThemePreference,
  systemDark: boolean,
): ResolvedTheme {
  return preference === "system" ? (systemDark ? "dark" : "light") : preference;
}
export function themeStorageKey(account?: string): string {
  return account ? `convs.theme.${account}` : "convs.theme.guest";
}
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

export function browserStorage(): Pick<Storage, "getItem" | "setItem"> {
  try {
    return window.localStorage;
  } catch {
    return { getItem: () => null, setItem: () => {} };
  }
}
